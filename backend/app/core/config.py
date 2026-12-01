from pathlib import Path

from pydantic import AliasChoices, Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_BACKEND_DIR = Path(__file__).resolve().parents[2]
_PROJECT_ROOT = _BACKEND_DIR.parent


class Settings(BaseSettings):
    """Application configuration (env + optional `.env` at repo root)."""

    model_config = SettingsConfigDict(
        env_file=str(_PROJECT_ROOT / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    virustotal_api_key: str | None = None
    openai_api_key: str | None = None
    openai_model: str = "gpt-4o-mini"
    openai_base_url: str | None = None

    # Google AI Studio / Gemini — same key works for Generative Language API
    google_api_key: str | None = Field(
        default=None,
        validation_alias=AliasChoices("GOOGLE_API_KEY", "GEMINI_API_KEY"),
    )
    google_gemini_model: str = "gemini-2.0-flash"

    # Groq (OpenAI-compatible API) — https://console.groq.com/keys
    # Note: full secret is shown only once at creation (dashboard table is masked).
    groq_api_key: str | None = Field(
        default=None,
        validation_alias=AliasChoices("GROQ_API_KEY", "GROK_API_KEY"),
    )
    groq_model: str = "llama-3.3-70b-versatile"

    @field_validator(
        "virustotal_api_key",
        "openai_api_key",
        "google_api_key",
        "groq_api_key",
        mode="before",
    )
    @classmethod
    def _strip_api_secrets(cls, v: object) -> str | None:
        if v is None:
            return None
        if isinstance(v, str):
            s = v.strip().strip('"').strip("'")
            return s if s else None
        return v

    expected_region_default: str = "SA"

    security_scans_dir: Path = _BACKEND_DIR / "security_scans"

    httpx_timeout_seconds: float = 30.0
    max_redirects: int = 20
    playwright_timeout_ms: int = 45_000
    virustotal_poll_interval_seconds: float = 1.5
    virustotal_max_poll_attempts: int = 50


def get_settings() -> Settings:
    """Reloads from `.env` on each call — safe when you change env without restarting Uvicorn."""
    return Settings()
