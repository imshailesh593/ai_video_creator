"""Devanagari conjuncts must join. Run on the production image, not only locally."""

import os
import subprocess

from app.stitch import stitch

FONT = os.environ.get("OVERLAY_FONT") or ("Nirmala UI" if os.name == "nt" else "Noto Sans Devanagari")


def text_width(folder, text: str) -> int:
    folder.mkdir()
    source = folder / "black.mp4"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=360x640:d=2", str(source)], check=True
    )
    output = folder / "out.mp4"
    stitch([source], [text], "360p", "9:16", FONT, output)
    frame = subprocess.run(
        ["ffmpeg", "-v", "error", "-ss", "1", "-i", str(output), "-frames:v", "1", "-f", "rawvideo",
         "-pix_fmt", "gray", "-"],
        check=True, capture_output=True,
    ).stdout
    lit = [i % 360 for i, value in enumerate(frame) if value > 200]
    assert lit, "no text was drawn"
    return max(lit) - min(lit)


def test_conjuncts_are_joined(tmp_path):
    conjuncts = "क्ष त्र श्र"
    # A zero-width non-joiner forces the broken-apart form, which is wider.
    broken = conjuncts.replace("\u094d", "\u094d\u200c")
    assert text_width(tmp_path / "joined", conjuncts) < text_width(tmp_path / "broken", broken) - 5
