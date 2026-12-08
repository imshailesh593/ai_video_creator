from typing import Literal

from pydantic import BaseModel, Field

Resolution = Literal["360p", "720p", "1080p"]
AspectRatio = Literal["9:16", "16:9"]
Language = Literal["en", "hi", "mr"]

LANGUAGE_NAMES = {"en": "English", "hi": "Hindi", "mr": "Marathi"}


class Brief(BaseModel):
    business_name: str = Field(max_length=100)
    business_type: str = Field(max_length=100)
    offer: str = Field(max_length=600)
    audience: str = Field(default="", max_length=300)
    call_to_action: str = Field(default="", max_length=200)
    tone: str = Field(default="friendly", max_length=60)


class ScriptRequest(BaseModel):
    brief: Brief
    language: Language
    scene_seconds: list[int] = Field(min_length=1, max_length=6)


class Scene(BaseModel):
    visual: str = Field(description="What the camera shows, in English")
    voiceover: str = Field(description="Words spoken during this scene, in the requested language")
    overlay_text: str = Field(description="Short on-screen headline in the requested language")


class Script(BaseModel):
    style: str = Field(description="In English: setting, people, colours and lighting shared by every scene")
    scenes: list[Scene]


class ClipRequest(BaseModel):
    style: str = Field(max_length=1000)
    visual: str = Field(max_length=1500)
    voiceover: str = Field(default="", max_length=600)
    language: Language
    seconds: int = Field(ge=3, le=15)
    resolution: Resolution
    aspect_ratio: AspectRatio
    reference_keys: list[str] = Field(default_factory=list, max_length=3)
    output_key: str


class StitchClip(BaseModel):
    key: str
    overlay_text: str = Field(default="", max_length=200)


class StitchRequest(BaseModel):
    clips: list[StitchClip] = Field(min_length=1, max_length=6)
    resolution: Resolution
    aspect_ratio: AspectRatio
    output_key: str
