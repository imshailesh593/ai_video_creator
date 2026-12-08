"""Run once the client's API key exists (costs roughly US$0.30):

    GEMINI_API_KEY=... python -m app.check_gemini

Writes a script, a 3-second 360p draft and a 3-second 720p render of the same
scene into ./gemini-check/ so the draft and final can be compared by eye.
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
    for resolution in ("360p", "720p"):
        request = ClipRequest(
            style=script.style, visual=scene.visual, voiceover=scene.voiceover, language="mr",
            seconds=3, resolution=resolution, aspect_ratio="9:16", output_key="unused",
        )
        ref = provider.clip(request, [], out / f"{resolution}.mp4")
        print(f"{resolution} ok, interaction {ref}")


if __name__ == "__main__":
    main()
