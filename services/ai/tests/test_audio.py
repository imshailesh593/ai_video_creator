"""A silent or mute clip must not break a video that has already been paid for."""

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
