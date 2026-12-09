"""Joins generated clips into one video with fades, even loudness and on-screen text."""

import json
import re
import subprocess
from pathlib import Path

FADE = 0.25  # dip through black between scenes; keeps the total length exact
VOICE_DELAY = 0.3  # the voice starts just after the scene does
VOICE_TAIL = 0.3  # and ends before the next fade
BACKGROUND = 0.3  # the model's own sound sits under the voice
MAX_SPEEDUP = 1.3  # a voiceover that is too long is sped up this much, then cut
END_CARD_SECONDS = 3.0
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


def _on_light(hex_colour: str) -> bool:
    red, green, blue = (int(hex_colour[i : i + 2], 16) for i in (1, 3, 5))
    return 0.299 * red + 0.587 * green + 0.114 * blue > 150


def card_events(card: dict, start: float, width: int, height: int) -> list[str]:
    """Subtitle lines for the closing card: name, a short bar, then the call to action and contact."""
    ink = "&H00000000&" if _on_light(card["color"]) else "&H00FFFFFF&"
    centre = width // 2
    begin, end = _timestamp(start + 0.3), _timestamp(start + END_CARD_SECONDS - 0.3)

    def line(y: float, alignment: int, style: str, text: str) -> str:
        position = f"{{\\an{alignment}\\pos({centre},{round(height * y)})\\c{ink}}}"
        return f"Dialogue: 1,{begin},{end},{style},,0,0,0,,{position}{_clean(text)}"

    events = [line(0.44, 2, "CardTitle", card["title"])]
    half, thick, top = round(width * 0.09), max(4, round(height * 0.004)), round(height * 0.47)
    shape = f"m {centre - half} {top} l {centre + half} {top} {centre + half} {top + thick} {centre - half} {top + thick}"
    events.append(f"Dialogue: 1,{begin},{end},CardTitle,,0,0,0,,{{\\an7\\pos(0,0)\\c{ink}\\p1}}{shape}{{\\p0}}")
    if _clean(card.get("tagline", "")):
        events.append(line(0.51, 8, "CardSub", card["tagline"]))
    if _clean(card.get("contact", "")):
        events.append(line(0.60, 8, "CardSub", card["contact"]))
    return events


def overlay_file(
    texts: list[str], durations: list[float], width: int, height: int, font: str, card: dict | None = None
) -> str:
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
    if card:
        side, short = round(width * 0.1), min(width, height)
        card_style = "Style: {},{},{},&H00FFFFFF,&H00000000,&H00000000,{},0,0,0,2,{},{},0,1"
        at = lines.index("[Events]") - 1
        lines[at:at] = [
            card_style.format("CardTitle", font, round(short * 0.095), 1, side, side),
            card_style.format("CardSub", font, round(short * 0.055), 0, side, side),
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
    if card:
        lines += card_events(card, start, width, height)
    return "\n".join(lines) + "\n"


def _voice_chain(source: str, spoken: float, scene: float) -> str:
    """Fits a spoken line inside its scene: starts shortly after the cut, ends before the fade."""
    room = max(scene - VOICE_DELAY - VOICE_TAIL, 0.5)
    speed = min(max(spoken / room, 1.0), MAX_SPEEDUP)
    delay_ms = round(VOICE_DELAY * 1000)
    return (
        f"{source}aresample=48000,aformat=channel_layouts=stereo,atempo={speed:.4f},"
        f"adelay={delay_ms}|{delay_ms},atrim=0:{scene - VOICE_TAIL:.3f},"
        f"afade=t=out:st={max(scene - VOICE_TAIL - 0.15, 0):.3f}:d=0.15,apad,atrim=0:{scene:.3f}"
    )


def stitch(
    clips: list[Path], texts: list[str], resolution: str, aspect_ratio: str, font: str, output: Path,
    voices: list[Path | None] | None = None, end_card: dict | None = None,
) -> float:
    """voices[i] is a recording of scene i's voiceover, or None for a scene with no voice.

    end_card, if given, adds a closing card (title, tagline, contact, color) after the last scene."""
    width, height = dimensions(resolution, aspect_ratio)
    voices = voices or [None] * len(clips)
    durations, has_audio = [], []
    for clip in clips:
        info = probe(clip)
        video = next(s for s in info["streams"] if s["codec_type"] == "video")
        durations.append(float(video.get("duration") or info["format"]["duration"]))
        has_audio.append(any(s["codec_type"] == "audio" for s in info["streams"]))

    inputs, filters, pads = [], [], ""
    for clip in clips:
        inputs += ["-i", str(clip.resolve())]
    voice_input = {}  # scene index -> ffmpeg input number
    for index, voice in enumerate(voices):
        if voice:
            voice_input[index] = len(inputs) // 2
            inputs += ["-i", str(voice.resolve())]
    for index, (duration, audio) in enumerate(zip(durations, has_audio)):
        out_at = max(duration - FADE, 0)
        filters.append(
            f"[{index}:v]scale={width}:{height}:force_original_aspect_ratio=decrease,"
            f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p,"
            f"fade=t=in:d={FADE},fade=t=out:st={out_at:.3f}:d={FADE}[v{index}]"
        )
        source = f"[{index}:a]" if audio else f"anullsrc=r=48000:cl=stereo:d={duration:.3f},"
        filters.append(
            f"{source}aresample=48000,aformat=channel_layouts=stereo,apad,atrim=0:{duration:.3f}"
            + (f",volume={BACKGROUND}[bg{index}]" if index in voice_input else f"[bg{index}]")
        )
        if index in voice_input:
            spoken = float(probe(voices[index])["format"]["duration"])
            filters.append(_voice_chain(f"[{voice_input[index]}:a]", spoken, duration) + f"[vo{index}]")
            filters.append(f"[bg{index}][vo{index}]amix=inputs=2:duration=first:normalize=0[mix{index}]")
        mixed = f"[mix{index}]" if index in voice_input else f"[bg{index}]"
        filters.append(f"{mixed}afade=t=in:d={FADE},afade=t=out:st={out_at:.3f}:d={FADE}[a{index}]")
        pads += f"[v{index}][a{index}]"

    segments = len(clips)
    if end_card:
        card_input = len(inputs) // 2
        colour = end_card["color"][1:]
        inputs += ["-f", "lavfi", "-i", f"color=c=0x{colour}:s={width}x{height}:r=30:d={END_CARD_SECONDS}"]
        filters.append(
            f"[{card_input}:v]format=yuv420p,setsar=1,fade=t=in:d={FADE},"
            f"fade=t=out:st={END_CARD_SECONDS - FADE:.3f}:d={FADE}[vcard]"
        )
        filters.append(f"anullsrc=r=48000:cl=stereo:d={END_CARD_SECONDS},aformat=channel_layouts=stereo[acard]")
        pads += "[vcard][acard]"
        segments += 1

    # The subtitle file is referenced by a bare name (ffmpeg runs in its folder),
    # so no user text or path ever appears inside the filter string.
    workdir = output.parent
    (workdir / "overlay.ass").write_text(
        overlay_file(texts, durations, width, height, font, end_card), encoding="utf-8"
    )
    filters.append(f"{pads}concat=n={segments}:v=1:a=1[joined][sound]")
    # shaping=complex is required: some builds default to the simple shaper, which
    # leaves Devanagari conjuncts broken apart.
    filters.append("[joined]ass=overlay.ass:shaping=complex[vout]")
    # loudnorm produces invalid samples on pure silence and the encode fails.
    loud = bool(voice_input) or any(has and audible(clip) for clip, has in zip(clips, has_audio))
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
