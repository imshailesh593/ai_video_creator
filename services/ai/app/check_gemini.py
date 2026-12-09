"""Run once the client's API key exists (costs roughly US$0.50):

    GEMINI_API_KEY=... python -m app.check_gemini

Writes a script, a spoken Marathi line (Cloud Text-to-Speech, needs Google credentials)
and a 3-second 720p clip of the same scene from each video model
(Gemini Omni and Veo) into ./gemini-check/, so they can be compared by eye.
"""

import os
from pathlib import Path

from .models import Brief, ClipRequest, ScriptRequest
from .providers import GeminiProvider


def main() -> None:
    provider = GeminiProvider(
        os.environ.get("GEMINI_API_KEY", ""),
        os.environ.get("GEMINI_VIDEO_MODEL", "gemini-omni-1.2-flash"),
        os.environ.get("GEMINI_TEXT_MODEL", "gemini-3.8-flash"),
        os.environ.get("VEO_MODEL", "veo-3.1-lite-generate-preview"),
    )
    out = Path("gemini-check")
    out.mkdir(exist_ok=True)

    script = provider.script(
        ScriptRequest(
            brief=Brief(business_name="Sai Sweets", business_type="sweet shop", offer="Fresh pedha every morning"),
            language="mr",
            scene_seconds=[3],
        )
    )
    (out / "script.json").write_text(script.model_dump_json(indent=2), encoding="utf-8")
    print("script ok")

    scene = script.scenes[0]
    for model in ("omni", "veo"):
        request = ClipRequest(
            model=model, style=script.style, visual=scene.visual, language="mr",
            seconds=3, resolution="720p", aspect_ratio="9:16", output_key="unused",
        )
        ref = provider.clip(request, [], out / f"{model}.mp4")
        print(f"{model} ok, reference {ref}")

    from .providers import GoogleTts

    voices = {"mr": os.environ.get("TTS_VOICE_MR", "mr-IN-Wavenet-A")}
    GoogleTts(voices).speak(scene.voiceover, "mr", out / "voice.wav")
    print("text-to-speech ok")


if __name__ == "__main__":
    main()
