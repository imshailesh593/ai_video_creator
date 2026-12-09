import os
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3] if len(Path(__file__).resolve().parents) > 3 else Path("/")


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name) or default


@dataclass(frozen=True)
class Settings:
    production: bool
    token: str
    provider: str
    gemini_api_key: str
    video_model: str
    veo_model: str
    text_model: str
    storage: str
    storage_dir: Path
    r2_account_id: str
    r2_access_key_id: str
    r2_secret_access_key: str
    r2_bucket: str
    overlay_font: str
    tts_voices: dict[str, str]


def load_settings() -> Settings:
    settings = Settings(
        production=_env("APP_ENV") == "production",
        token=_env("AI_SERVICE_TOKEN"),
        provider=_env("AI_PROVIDER", "fake"),
        gemini_api_key=_env("GEMINI_API_KEY"),
        video_model=_env("GEMINI_VIDEO_MODEL", "gemini-omni-1.2-flash"),
        veo_model=_env("VEO_MODEL", "veo-3.1-lite-generate-preview"),
        text_model=_env("GEMINI_TEXT_MODEL", "gemini-3.8-flash"),
        storage=_env("STORAGE", "local"),
        storage_dir=Path(_env("STORAGE_DIR") or REPO_ROOT / ".storage"),
        r2_account_id=_env("R2_ACCOUNT_ID"),
        r2_access_key_id=_env("R2_ACCESS_KEY_ID"),
        r2_secret_access_key=_env("R2_SECRET_ACCESS_KEY"),
        r2_bucket=_env("R2_BUCKET"),
        tts_voices={
            # Google Cloud voice names; check them against the voice list for the project.
            "en": _env("TTS_VOICE_EN", "en-IN-Neural2-A"),
            "hi": _env("TTS_VOICE_HI", "hi-IN-Neural2-A"),
            "mr": _env("TTS_VOICE_MR", "mr-IN-Wavenet-A"),
        },
        overlay_font=_env("OVERLAY_FONT", "Nirmala UI" if os.name == "nt" else "Noto Sans Devanagari"),
    )
    if len(settings.token) < 32:
        raise RuntimeError("AI_SERVICE_TOKEN must be at least 32 characters")
    if settings.production and (settings.provider == "fake" or settings.storage == "local"):
        raise RuntimeError("Production needs AI_PROVIDER=gemini and STORAGE=r2")
    return settings
