from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from pydantic import BaseModel, Field, HttpUrl, field_validator


class ScanRequest(BaseModel):
    url: HttpUrl
    expected_region: str | None = Field(
        default=None,
        description="Expected hosting region as ISO 3166-1 alpha-2 (e.g. SA). "
        "If omitted, server default is used.",
        min_length=2,
        max_length=2,
    )

    @field_validator("expected_region", mode="before")
    @classmethod
    def _normalize_region(cls, value: object) -> str | None:
        if value is None or value == "":
            return None
        if not isinstance(value, str):
            raise TypeError("expected_region must be a string")
        code = value.strip().upper()
        if len(code) != 2:
            raise ValueError("expected_region must be exactly 2 letters (ISO 3166-1 alpha-2).")
        return code


class RedirectHop(BaseModel):
    url: str
    status_code: int
    location_header: str | None = None


class GeoIpReport(BaseModel):
    ip: str | None = None
    country_code: str | None = None
    country: str | None = None
    region: str | None = None
    city: str | None = None
    isp: str | None = None
    raw_provider_response: dict[str, Any] | None = None
    lookup_error: str | None = None


class ContextMismatchReport(BaseModel):
    flagged: bool = False
    reasons: list[str] = Field(default_factory=list)
    hostname_tld: str | None = None
    high_risk_tld: bool = False
    expected_region: str | None = None
    observed_country_code: str | None = None


class VirusTotalStats(BaseModel):
    malicious: int = 0
    suspicious: int = 0
    harmless: int = 0
    undetected: int = 0
    timeout: int = 0
    total_engines: int = 0


class VirusTotalReport(BaseModel):
    analyzed_url: str
    permalink: str | None = None
    stats: VirusTotalStats | None = None
    status: str = "unavailable"
    error: str | None = None


class MetaTag(BaseModel):
    name: str = ""
    content: str = ""


class PlaywrightReport(BaseModel):
    attempted: bool = False
    skipped_reason: str | None = None
    final_navigation_url: str | None = None
    page_title: str | None = None
    meta_tags: list[MetaTag] = Field(default_factory=list)
    screenshot_path: str | None = None
    screenshot_filename: str | None = Field(
        default=None,
        description="Basename only; served at GET /security-scans/{filename} when present.",
    )
    error: str | None = None


class LLMExplanation(BaseModel):
    text_ar: str | None = None
    model: str | None = None
    error: str | None = None


class TechnicalPayloadForLlm(BaseModel):
    """Structured summary passed to the LLM (also useful for debugging)."""

    original_url: str
    final_url: str
    redirect_hops: list[RedirectHop]
    geo: GeoIpReport
    context_mismatch: ContextMismatchReport
    virustotal: VirusTotalReport
    browser: PlaywrightReport
    transport_notes: list[str] = Field(default_factory=list)


class ScanResponse(BaseModel):
    scan_id: str
    scanned_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    original_url: str
    final_url: str
    redirect_hops: list[RedirectHop]
    final_response_headers_sample: dict[str, str] = Field(default_factory=dict)
    geo: GeoIpReport
    context_mismatch: ContextMismatchReport
    virustotal: VirusTotalReport
    playwright: PlaywrightReport
    llm: LLMExplanation
    technical_for_llm: TechnicalPayloadForLlm
    warnings: list[str] = Field(default_factory=list)
    errors: list[str] = Field(default_factory=list)
