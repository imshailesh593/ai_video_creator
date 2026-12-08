"""Joins generated clips into one video with fades, even loudness and on-screen text."""

import json
import re
import subprocess
from pathlib import Path

FADE = 0.25  # dip through black between scenes; keeps the total length exact
_SHORT_SIDE = {"360p": 360, "720p": 720, "1080p": 1080}


def dimensions(resolution: str, aspect_ratio: str) -> tuple[int, int]:
    short = _SHORT_SIDE[resolution]
    long = short * 16 // 9
    return (short, long) if aspect_ratio == "9:16" else (long, short)


def probe(path: Path) -> dict:
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)],
        check=True, capture_output=True, timeout=60,
    )
    return json.loads(result.stdout)


def audible(path: Path) -> bool:
    result = subprocess.run(
        ["ffmpeg", "-hide_banner", "-i", str(path), "-vn", "-af", "volumedetect", "-f", "null", "-"],
        check=True, capture_output=True, timeout=300,
    )
    peak = re.search(rb"max_volume: (-?[\d.]+) dB", result.stderr)
    return peak is not None and float(peak.group(1)) > -70


def _clean(text: str) -> str:
    # Braces and backslashes are ASS formatting commands; user text must not contain them.
    return " ".join(text.replace("{", "").replace("}", "").replace("\\", "").split())


def _timestamp(seconds: float) -> str:
    centis = round(seconds * 100)
    hours, rest = divmod(centis, 360_000)
    minutes, rest = divmod(rest, 6_000)
    secs, cs = divmod(rest, 100)
    return f"{hours}:{minutes:02d}:{secs:02d}.{cs:02d}"


def overlay_file(texts: list[str], durations: list[float], width: int, height: int, font: str) -> str:
    size = round(min(width, height) * 0.075)
    margin_x, margin_y = round(width * 0.07), round(height * 0.12)
    lines = [
        "[Script Info]", "ScriptType: v4.00+", f"PlayResX: {width}", f"PlayResY: {height}", "WrapStyle: 0", "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, Bold, BorderStyle, "
        "Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        f"Style: Headline,{font},{size},&H00FFFFFF,&H00000000,&H80000000,1,1,{max(2, size // 14)},1,2,"
        f"{margin_x},{margin_x},{margin_y},1",
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]
    start = 0.0
    for text, duration in zip(texts, durations):
        cleaned = _clean(text)
        if cleaned:
            lines.append(
                f"Dialogue: 0,{_timestamp(start + 0.4)},{_timestamp(start + duration - 0.3)},"
                f"Headline,,0,0,0,,{cleaned}"
            )
        start += duration
    return "\n".join(lines) + "\n"


def stitch(clips: list[Path], texts: list[str], resolution: str, aspect_ratio: str, font: str, output: Path) -> float:
    width, height = dimensions(resolution, aspect_ratio)
    durations, has_audio = [], []
    for clip in clips:
        info = probe(clip)
        video = next(s for s in info["streams"] if s["codec_type"] == "video")
        durations.append(float(video.get("duration") or info["format"]["duration"]))
        has_audio.append(any(s["codec_type"] == "audio" for s in info["streams"]))

    inputs, filters, pads = [], [], ""
    for index, clip in enumerate(clips):
        inputs += ["-i", str(clip.resolve())]
    for index, (duration, audio) in enumerate(zip(durations, has_audio)):
        out_at = max(duration - FADE, 0)
        filters.append(
            f"[{index}:v]scale={width}:{height}:force_original_aspect_ratio=decrease,"
            f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p,"
            f"fade=t=in:d={FADE},fade=t=out:st={out_at:.3f}:d={FADE}[v{index}]"
        )
        source = f"[{index}:a]" if audio else f"anullsrc=r=48000:cl=stereo:d={duration:.3f},"
        filters.append(
            f"{source}aresample=48000,aformat=channel_layouts=stereo,apad,atrim=0:{duration:.3f},"
            f"afade=t=in:d={FADE},afade=t=out:st={out_at:.3f}:d={FADE}[a{index}]"
        )
        pads += f"[v{index}][a{index}]"

    # The subtitle file is referenced by a bare name (ffmpeg runs in its folder),
    # so no user text or path ever appears inside the filter string.
    workdir = output.parent
    (workdir / "overlay.ass").write_text(overlay_file(texts, durations, width, height, font), encoding="utf-8")
    filters.append(f"{pads}concat=n={len(clips)}:v=1:a=1[joined][sound]")
    # shaping=complex is required: some builds default to the simple shaper, which
    # leaves Devanagari conjuncts broken apart.
    filters.append("[joined]ass=overlay.ass:shaping=complex[vout]")
    # loudnorm produces invalid samples on pure silence and the encode fails.
    loud = any(has and audible(clip) for clip, has in zip(clips, has_audio))
    normalise = "loudnorm=I=-16:TP=-1.5:LRA=11," if loud else ""
    filters.append(f"[sound]{normalise}aresample=48000[aout]")

    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y", *inputs,
            "-filter_complex", ";".join(filters),
            "-map", "[vout]", "-map", "[aout]",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart",
            str(output.resolve()),
        ],
        cwd=workdir, check=True, capture_output=True, timeout=1500,
    )
    return float(probe(output)["format"]["duration"])
