import pytest
from fastapi.testclient import TestClient

from app.stitch import audible, overlay_file, probe

TOKEN = "t" * 40
AUTH = {"Authorization": f"Bearer {TOKEN}"}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("AI_SERVICE_TOKEN", TOKEN)
    monkeypatch.setenv("AI_PROVIDER", "fake")
    monkeypatch.setenv("STORAGE", "local")
    monkeypatch.setenv("STORAGE_DIR", str(tmp_path))
    monkeypatch.delenv("APP_ENV", raising=False)
    from app.main import create_app

    return TestClient(create_app())


def clip(key: str, visual: str = "a shop") -> dict:
    return {
        "style": "warm", "visual": visual, "language": "mr", "seconds": 3,
        "resolution": "360p", "aspect_ratio": "9:16", "output_key": key,
    }


def test_requires_the_service_token(client):
    assert client.post("/v1/clips", json=clip("a/1.mp4")).status_code == 401


def test_refuses_keys_that_escape_the_storage_folder(client):
    response = client.post("/v1/clips", json=clip("../outside.mp4"), headers=AUTH)
    assert response.status_code == 422


def test_reports_a_content_block(client):
    response = client.post("/v1/clips", json=clip("a/1.mp4", "[block]"), headers=AUTH)
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "BLOCKED"


def test_generates_and_stitches_with_marathi_text(client, tmp_path):
    for n in (1, 2):
        assert client.post("/v1/clips", json=clip(f"job/clip{n}.mp4", f"scene {n}"), headers=AUTH).status_code == 200
    body = {
        "clips": [{"key": f"job/clip{n}.mp4", "overlay_text": "आजच भेट द्या {\\b0}", "voiceover": "आजच भेट द्या"} for n in (1, 2)],
        "language": "mr",
        "resolution": "360p", "aspect_ratio": "9:16", "output_key": "job/final.mp4",
    }
    response = client.post("/v1/stitch", json=body, headers=AUTH)
    assert response.status_code == 200, response.text
    assert response.json()["seconds"] == pytest.approx(6, abs=0.2)

    streams = {s["codec_type"]: s for s in probe(tmp_path / "job/final.mp4")["streams"]}
    assert (streams["video"]["width"], streams["video"]["height"]) == (360, 640)
    assert streams["audio"]["sample_rate"] == "48000"
    assert audible(tmp_path / "job/final.mp4")


def test_overlay_text_cannot_inject_formatting_commands():
    text = overlay_file(["Sale {\\fs200}\nDialogue: x"], [3], 360, 640, "Noto Sans")
    events = [line for line in text.splitlines() if line.startswith("Dialogue:")]
    assert len(events) == 1
    assert "{" not in events[0] and "\\" not in events[0]


def test_production_refuses_the_fake_provider(monkeypatch):
    monkeypatch.setenv("AI_SERVICE_TOKEN", TOKEN)
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("AI_PROVIDER", "fake")
    from app.settings import load_settings

    with pytest.raises(RuntimeError):
        load_settings()


def test_veo_clips_are_at_most_8_seconds(client):
    body = {**clip("v/1.mp4"), "model": "veo", "seconds": 9}
    assert client.post("/v1/clips", json=body, headers=AUTH).status_code == 422
    assert client.post("/v1/clips", json={**body, "seconds": 7}, headers=AUTH).status_code == 200
    assert client.post("/v1/clips", json={**clip("o/1.mp4"), "seconds": 15}, headers=AUTH).status_code == 200


def test_veo_asks_for_the_next_size_up():
    from app.providers import veo_seconds

    assert [veo_seconds(n) for n in (3, 4, 5, 6, 7, 8)] == [4, 4, 6, 6, 8, 8]


def test_google_tts_asks_for_the_right_voice(tmp_path):
    from types import SimpleNamespace

    from app.providers import GoogleTts

    seen = {}
    tts = GoogleTts.__new__(GoogleTts)
    from google.cloud import texttospeech

    tts.api = texttospeech
    tts.voices = {"mr": "mr-IN-Test"}
    tts.client = SimpleNamespace(
        synthesize_speech=lambda **kw: seen.update(kw) or SimpleNamespace(audio_content=b"RIFFdata")
    )
    target = tmp_path / "v.wav"
    tts.speak("नमस्कार", "mr", target)
    assert seen["voice"].language_code == "mr-IN" and seen["voice"].name == "mr-IN-Test"
    assert seen["input"].text == "नमस्कार" and target.read_bytes() == b"RIFFdata"


def test_stitch_adds_the_end_card_when_asked(client, tmp_path):
    assert client.post("/v1/clips", json=clip("card/clip.mp4"), headers=AUTH).status_code == 200
    body = {
        "clips": [{"key": "card/clip.mp4"}], "language": "mr", "resolution": "360p", "aspect_ratio": "9:16",
        "output_key": "card/final.mp4",
        "end_card": {"title": "साई स्वीट्स", "tagline": "आजच भेट द्या", "contact": "", "color": "#F5C542"},
    }
    response = client.post("/v1/stitch", json=body, headers=AUTH)
    assert response.status_code == 200, response.text
    assert response.json()["seconds"] == pytest.approx(3 + 3, abs=0.2)

    bad = {**body, "output_key": "card/bad.mp4", "end_card": {**body["end_card"], "color": "red"}}
    assert client.post("/v1/stitch", json=bad, headers=AUTH).status_code == 422
