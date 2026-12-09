"""The closing card: right length, right colour, and the text is really drawn."""

import subprocess

import pytest

from app.models import EndCard
from app.stitch import END_CARD_SECONDS, card_events, stitch

CARD = {"title": "साई स्वीट्स", "tagline": "आजच भेट द्या", "contact": "9876543210 · Kothrud, Pune", "color": "#1F3A5F"}


def clip(folder):
    path = folder / "clip.mp4"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=white:s=360x640:d=3", "-f", "lavfi",
         "-i", "sine=duration=3", "-shortest", str(path)],
        check=True,
    )
    return path


def frame(video, at: float, folder):
    out = folder / f"frame{at}.rgb"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-ss", str(at), "-i", str(video), "-frames:v", "1", "-f", "rawvideo",
         "-pix_fmt", "rgb24", str(out)],
        check=True,
    )
    return out.read_bytes()


def test_card_is_added_after_the_last_scene(tmp_path):
    seconds = stitch([clip(tmp_path)], [""], "360p", "9:16", "Arial", tmp_path / "out.mp4", None, CARD)
    assert seconds == pytest.approx(3 + END_CARD_SECONDS, abs=0.2)

    pixels = frame(tmp_path / "out.mp4", 3 + END_CARD_SECONDS / 2, tmp_path)
    background = (0x1F, 0x3A, 0x5F)
    corner = tuple(pixels[:3])
    assert all(abs(a - b) < 12 for a, b in zip(corner, background))
    # Text and the bar are drawn in white or black on top: some pixels are far from the background.
    far = sum(1 for i in range(0, len(pixels), 3) if abs(pixels[i] - background[0]) > 120)
    assert far > 200


def test_no_card_means_no_extra_time(tmp_path):
    seconds = stitch([clip(tmp_path)], [""], "360p", "9:16", "Arial", tmp_path / "out.mp4")
    assert seconds == pytest.approx(3, abs=0.2)


def test_card_text_cannot_inject_formatting_commands():
    events = card_events({**CARD, "title": r"Sale {\fs500} \N end", "tagline": r"{\p1}x"}, 3, 360, 640)
    for event in events[:1] + events[2:]:
        text = event.split(",,0,0,0,,", 1)[1].split("}", 1)[1]
        assert "{" not in text and "\\" not in text


def test_colour_must_be_a_hex_code():
    with pytest.raises(ValueError):
        EndCard(title="x", color="red;drop")
