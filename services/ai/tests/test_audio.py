"""A silent or mute clip must not break a video that has already been paid for."""

import re
import subprocess

import pytest

from app.stitch import stitch

AUDIO = {
    "tone": ["-f", "lavfi", "-i", "sine=frequency=440:duration=3"],
    "silent": ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "3"],
    "none": [],
}


def make(folder, name: str, kind: str):
    path = folder / f"{name}.mp4"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=gray:s=360x640:d=3", *AUDIO[kind],
         "-shortest", str(path)],
        check=True,
    )
    return path


@pytest.mark.parametrize(
    "kinds",
    [["silent"], ["none"], ["silent", "none"], ["silent", "tone"], ["tone", "silent"], ["none", "tone"]],
)
def test_stitches_any_mix_of_audio(tmp_path, kinds):
    clips = [make(tmp_path, f"clip{i}", kind) for i, kind in enumerate(kinds)]
    seconds = stitch(clips, [""] * len(clips), "360p", "9:16", "Arial", tmp_path / "out.mp4")
    assert seconds == pytest.approx(3 * len(kinds), abs=0.2)


def loudness_between(path, start: float, end: float) -> float:
    result = subprocess.run(
        ["ffmpeg", "-hide_banner", "-ss", str(start), "-to", str(end), "-i", str(path), "-vn", "-af", "volumedetect",
         "-f", "null", "-"],
        check=True, capture_output=True,
    )
    return float(re.search(rb"mean_volume: (-?[\d.]+) dB", result.stderr).group(1))


def voice(folder, seconds: float):
    path = folder / f"voice{seconds}.wav"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"sine=frequency=880:duration={seconds}", str(path)], check=True
    )
    return path


def test_voice_is_laid_over_the_scene_and_keeps_the_length(tmp_path):
    clips = [make(tmp_path, "a", "tone"), make(tmp_path, "b", "none")]
    seconds = stitch(clips, ["", ""], "360p", "9:16", "Arial", tmp_path / "out.mp4", [voice(tmp_path, 2.0), None])
    assert seconds == pytest.approx(6, abs=0.2)
    # Scene 2 has no voice and no sound of its own, so it is silent; scene 1 is not.
    assert loudness_between(tmp_path / "out.mp4", 0.5, 2.5) > -50


def test_a_voice_that_is_too_long_is_cut_to_its_scene(tmp_path):
    clips = [make(tmp_path, "a", "none"), make(tmp_path, "b", "none")]
    seconds = stitch(clips, ["", ""], "360p", "9:16", "Arial", tmp_path / "out.mp4", [voice(tmp_path, 9.0), None])
    assert seconds == pytest.approx(6, abs=0.2)
    assert loudness_between(tmp_path / "out.mp4", 3.5, 5.5) < -60  # nothing spills into scene 2
