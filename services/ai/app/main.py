"""Internal service. Only the API calls it; it keeps no state of its own."""

import hmac
import logging
import tempfile
from pathlib import Path

from fastapi import Depends, FastAPI, Header, HTTPException

from .models import ClipRequest, Script, ScriptRequest, StitchRequest
from .providers import Blocked, FakeProvider, FakeTts, GeminiProvider, GoogleTts, QuotaExceeded, Rejected
from .settings import load_settings
from .stitch import stitch
from .storage import check_key, create_storage

log = logging.getLogger("ai")
MIME = {".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp"}


def create_app() -> FastAPI:
    settings = load_settings()
    storage = create_storage(settings)
    provider = (
        GeminiProvider(settings.gemini_api_key, settings.video_model, settings.text_model, settings.veo_model)
        if settings.provider == "gemini"
        else FakeProvider()
    )

    speech = GoogleTts(settings.tts_voices) if settings.provider == "gemini" else FakeTts()

    def authorised(authorization: str = Header(default="")) -> None:
        if not hmac.compare_digest(authorization.encode(), f"Bearer {settings.token}".encode()):
            raise HTTPException(401, "Not allowed")

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/health")
    def health():
        return {"ok": True, "provider": settings.provider}

    def guarded(work):
        """Tells the API whether a failure is worth retrying."""
        try:
            return work()
        except Blocked as error:
            raise HTTPException(422, {"code": "BLOCKED", "message": str(error)[:300]})
        except Rejected as error:
            raise HTTPException(422, {"code": "REJECTED", "message": str(error)[:300]})
        except QuotaExceeded as error:
            raise HTTPException(429, {"code": "QUOTA", "message": str(error)[:300]})
        except ValueError as error:
            raise HTTPException(422, {"code": "REJECTED", "message": str(error)[:300]})
        except Exception as error:
            log.exception("generation step failed")
            raise HTTPException(502, {"code": "TRANSIENT", "message": type(error).__name__})

    @app.post("/v1/script", dependencies=[Depends(authorised)], response_model=Script)
    def script(request: ScriptRequest):
        return guarded(lambda: provider.script(request))

    @app.post("/v1/clips", dependencies=[Depends(authorised)])
    def clips(request: ClipRequest):
        def work():
            # A retry after a lost response must not pay for the same clip twice.
            if storage.exists(check_key(request.output_key)):
                return {"key": request.output_key, "provider_ref": None}
            with tempfile.TemporaryDirectory() as folder:
                references = []
                for index, key in enumerate(request.reference_keys):
                    local = Path(folder) / f"reference{index}{Path(key).suffix}"
                    storage.get_file(key, local)
                    references.append((local.read_bytes(), MIME[local.suffix]))
                target = Path(folder) / "clip.mp4"
                ref = provider.clip(request, references, target)
                storage.put_file(request.output_key, target, "video/mp4")
            return {"key": request.output_key, "provider_ref": ref}

        return guarded(work)

    @app.post("/v1/stitch", dependencies=[Depends(authorised)])
    def join(request: StitchRequest):
        def work():
            with tempfile.TemporaryDirectory() as folder:
                local = []
                for index, clip in enumerate(request.clips):
                    path = Path(folder) / f"in{index}.mp4"
                    storage.get_file(clip.key, path)
                    local.append(path)
                voices = []
                for index, clip in enumerate(request.clips):
                    text = " ".join(clip.voiceover.split())
                    if text:
                        voice = Path(folder) / f"voice{index}.wav"
                        speech.speak(text, request.language, voice)
                        voices.append(voice)
                    else:
                        voices.append(None)
                output = Path(folder) / "final.mp4"
                seconds = stitch(
                    local, [c.overlay_text for c in request.clips], request.resolution,
                    request.aspect_ratio, settings.overlay_font, output, voices,
                    request.end_card.model_dump() if request.end_card else None,
                )
                storage.put_file(request.output_key, output, "video/mp4")
                return {"key": request.output_key, "seconds": seconds, "bytes": output.stat().st_size}

        return guarded(work)

    return app
