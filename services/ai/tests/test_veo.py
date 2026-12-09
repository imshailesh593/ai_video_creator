"""The Veo call, with Google's client replaced by a stand-in."""
import subprocess
from types import SimpleNamespace

import pytest

from app.models import ClipRequest
from app.providers import Blocked, GeminiProvider
from app.stitch import probe


@pytest.fixture
def source(tmp_path):
    path = tmp_path / "veo.mp4"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=gray:s=360x640:d=8",
         "-f", "lavfi", "-i", "sine=duration=8", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(path)],
        check=True,
    )
    return path.read_bytes()


class FakeModels:
    def __init__(self, result):
        self.result = result
        self.calls = []

    def generate_videos(self, **kwargs):
        self.calls.append(kwargs)
        return self.result


def provider(result):
    instance = GeminiProvider.__new__(GeminiProvider)
    instance.veo_model = "veo-test"
    instance.client = SimpleNamespace(
        models=FakeModels(result), operations=SimpleNamespace(get=lambda op: op), files=SimpleNamespace(download=lambda file: None)
    )
    return instance


def request(seconds):
    return ClipRequest(
        model="veo", style="warm", visual="a shop", voiceover="hello", language="en",
        seconds=seconds, resolution="720p", aspect_ratio="9:16", output_key="k.mp4",
    )


def test_asks_for_a_legal_length_and_trims_to_the_scene(source, tmp_path):
    video = SimpleNamespace(video_bytes=source)
    done = SimpleNamespace(done=True, error=None, name="operations/1", response=SimpleNamespace(generated_videos=[SimpleNamespace(video=video)]))
    veo = provider(done)
    target = tmp_path / "clip.mp4"

    assert veo.clip(request(7), [(b"img", "image/png")], target) == "operations/1"

    call = veo.client.models.calls[0]
    assert call["model"] == "veo-test"
    assert call["config"].duration_seconds == 8
    assert call["config"].aspect_ratio == "9:16" and call["config"].resolution == "720p"
    assert call["image"].image_bytes == b"img"
    assert float(probe(target)["format"]["duration"]) == pytest.approx(7, abs=0.3)


def test_no_video_means_the_filter_refused(tmp_path):
    empty = SimpleNamespace(done=True, error=None, name="operations/2", response=SimpleNamespace(generated_videos=[]))
    with pytest.raises(Blocked):
        provider(empty).clip(request(6), [], tmp_path / "clip.mp4")
