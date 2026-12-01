from __future__ import annotations

import asyncio
import base64
import ipaddress
import json
import socket
import uuid
from typing import Any
from urllib.parse import urlparse

import httpx
from playwright.sync_api import sync_playwright

from app.core.config import Settings
from app.models.schemas import (
    ContextMismatchReport,
    GeoIpReport,
    MetaTag,
    PlaywrightReport,
    RedirectHop,
    ScanRequest,
    ScanResponse,
    TechnicalPayloadForLlm,
    VirusTotalReport,
    VirusTotalStats,
)

HIGH_RISK_TLDS: frozenset[str] = frozenset(
    {
        "tk",
        "ml",
        "ga",
        "cf",
        "gq",
        "xyz",
        "top",
        "click",
        "link",
        "buzz",
        "club",
        "work",
        "zip",
        "review",
        "country",
        "kim",
        "men",
        "loan",
        "science",
        "party",
        "faith",
        "cricket",
        "date",
    }
)

BINARY_OR_EXECUTABLE_CT: frozenset[str] = frozenset(
    {
        "application/octet-stream",
        "application/x-msdownload",
        "application/x-msdos-program",
        "application/x-executable",
        "application/x-sharedlib",
        "application/x-sh",
        "application/x-debian-package",
        "application/apk",
        "application/vnd.android.package-archive",
    }
)

VT_API = "https://www.virustotal.com/api/v3"


def _vt_gui_permalink(url: str) -> str:
    try:
        token = base64.urlsafe_b64encode(url.encode("utf-8")).decode("ascii").rstrip("=")
        return f"https://www.virustotal.com/gui/url/{token}"
    except Exception:
        return "https://www.virustotal.com/gui/home/url"


def _hostname_tld(hostname: str) -> str | None:
    host = hostname.lower().strip(".")
    if not host or "." not in host:
        return None
    return host.rsplit(".", 1)[-1]


def _public_suffix_style_tld(hostname: str) -> str | None:
    """
    Lightweight TLD / last-label heuristic (good enough for risk flags).
    Does not use the Public Suffix List.
    """
    labels = hostname.lower().strip(".").split(".")
    if len(labels) < 2:
        return None
    # e.g. co.uk → take last two labels when second-last is a common ccTLD hack
    if len(labels) >= 3 and labels[-2] in {"co", "com", "net", "org", "gov", "ac", "edu"}:
        return f"{labels[-2]}.{labels[-1]}"
    return labels[-1]


def evaluate_context_mismatch(
    hostname: str,
    observed_country: str | None,
    expected_region: str | None,
) -> ContextMismatchReport:
    tld = _public_suffix_style_tld(hostname) or _hostname_tld(hostname)
    high_risk = bool(tld and tld in HIGH_RISK_TLDS)
    reasons: list[str] = []
    flagged = False

    if expected_region and observed_country and observed_country != expected_region:
        flagged = True
        reasons.append(
            f"يُرجَح عدم تطابق السياق: الدولة المستضيفة ({observed_country}) "
            f"تختلف عن المنطقة المتوقعة ({expected_region})."
        )

    if high_risk and expected_region:
        flagged = True
        reasons.append(
            f"نطاق عالٍ للمخاطر (.{tld}) مع توقع خدمة محلية/إقليمية ({expected_region})."
        )

    return ContextMismatchReport(
        flagged=flagged,
        reasons=reasons,
        hostname_tld=tld,
        high_risk_tld=high_risk,
        expected_region=expected_region,
        observed_country_code=observed_country,
    )


def _headers_downgrade_sample(headers: httpx.Headers) -> dict[str, str]:
    allow = {
        "content-type",
        "content-disposition",
        "content-length",
        "server",
        "location",
        "x-powered-by",
        "cf-ray",
        "via",
    }
    out: dict[str, str] = {}
    for k, v in headers.items():
        lk = k.lower()
        if lk in allow:
            out[lk] = v
    return out


def _is_likely_file_download(headers: httpx.Headers) -> bool:
    cd = (headers.get("content-disposition") or "").lower()
    if "attachment" in cd:
        return True
    ct = (headers.get("content-type") or "").split(";")[0].strip().lower()
    if ct in BINARY_OR_EXECUTABLE_CT:
        return True
    if ct.startswith("application/") and ct not in {
        "application/xhtml+xml",
        "application/json",
        "application/ld+json",
        "application/xml",
    }:
        # Heuristic: many binary/subtypes are risky for blind rendering
        danger_substrings = (
            "msdownload",
            "octet-stream",
            "zip",
            "pdf",
            "javascript",
        )
        if any(s in ct for s in danger_substrings):
            return True
    return False


async def follow_redirect_chain(
    client: httpx.AsyncClient,
    url: str,
    *,
    max_redirects: int,
) -> tuple[list[RedirectHop], str, httpx.Headers]:
    hops: list[RedirectHop] = []
    async with client.stream(
        "GET",
        url,
        follow_redirects=True,
    ) as response:
        history = list(response.history)
        chain: list[httpx.Response] = [*history, response]
        if len(chain) > max_redirects + 1:
            raise ValueError("تجاوز عدد التحويلات المسموح به أثناء إلغاء إخفاء الرابط.")

        for r in chain:
            loc = r.headers.get("location")
            hops.append(
                RedirectHop(
                    url=str(r.request.url),
                    status_code=r.status_code,
                    location_header=loc,
                )
            )
        final_url = str(response.url)
        final_headers = response.headers
        await response.aclose()
    return hops, final_url, final_headers


async def resolve_host_ipv4(hostname: str) -> str | None:
    def _resolve() -> str | None:
        try:
            infos = socket.getaddrinfo(hostname, None, type=socket.SOCK_STREAM)
        except OSError:
            return None
        for family, _, _, _, sockaddr in infos:
            if family == socket.AF_INET and sockaddr:
                return str(sockaddr[0])
        for family, _, _, _, sockaddr in infos:
            if family == socket.AF_INET6 and sockaddr:
                return str(sockaddr[0])
        return None

    return await asyncio.to_thread(_resolve)


async def geo_lookup_ip(client: httpx.AsyncClient, ip: str) -> GeoIpReport:
    try:
        ipaddress.ip_address(ip)
    except ValueError:
        return GeoIpReport(ip=ip, lookup_error="عنوان IP غير صالح.")

    try:
        r = await client.get(
            f"https://ipwho.is/{ip}",
            headers={"accept": "application/json"},
        )
        r.raise_for_status()
        data = r.json()
    except Exception as e:
        return GeoIpReport(ip=ip, lookup_error=f"فشل استعلام Geo-IP: {e}")

    if data.get("success") is False:
        return GeoIpReport(
            ip=ip,
            lookup_error=data.get("message") or "استجابة Geo-IP تشير إلى فشل.",
            raw_provider_response=data,
        )

    cc = data.get("country_code")
    if isinstance(cc, str):
        cc = cc.strip().upper() or None

    isp_val = data.get("connection")
    isp_str: str | None
    if isinstance(isp_val, dict):
        isp_str = isp_val.get("isp") or isp_val.get("organization")
    elif isinstance(isp_val, str):
        isp_str = isp_val
    else:
        isp_str = None

    return GeoIpReport(
        ip=ip,
        country_code=cc,
        country=data.get("country") if isinstance(data.get("country"), str) else None,
        region=data.get("region") if isinstance(data.get("region"), str) else None,
        city=data.get("city") if isinstance(data.get("city"), str) else None,
        isp=isp_str,
        raw_provider_response=data,
    )


def _sum_vt_stats(stats: dict[str, Any] | None) -> int:
    if not stats or not isinstance(stats, dict):
        return 0
    total = 0
    for v in stats.values():
        if isinstance(v, int) and v >= 0:
            total += v
    return total


async def _vt_fetch_json(
    client: httpx.AsyncClient, path: str, api_key: str
) -> dict[str, Any]:
    r = await client.get(
        f"{VT_API}{path}",
        headers={"x-apikey": api_key, "accept": "application/json"},
        timeout=60.0,
    )
    text = await r.aread()
    try:
        payload = json.loads(text.decode("utf-8") or "{}")
    except json.JSONDecodeError:
        payload = {}

    if not r.is_success:
        msg = (
            (payload.get("error") or {}).get("message")
            if isinstance(payload.get("error"), dict)
            else payload.get("error")
        ) or payload.get("message") or text.decode("utf-8", errors="replace") or f"VirusTotal HTTP {r.status_code}"
        err = RuntimeError(msg)
        setattr(err, "status_code", r.status_code)
        raise err
    return payload


async def virustotal_analyze_url(
    client: httpx.AsyncClient,
    url: str,
    api_key: str,
    *,
    poll_interval: float,
    max_attempts: int,
) -> VirusTotalReport:
    permalink = _vt_gui_permalink(url)
    try:
        submit = await client.post(
            f"{VT_API}/urls",
            data={"url": url},
            headers={
                "x-apikey": api_key,
                "accept": "application/json",
                "content-type": "application/x-www-form-urlencoded",
            },
            timeout=60.0,
        )
        submit_text = submit.text
        try:
            submit_json = json.loads(submit_text or "{}")
        except json.JSONDecodeError:
            submit_json = {}

        if not submit.is_success:
            msg = (
                submit_json.get("error", {}).get("message")
                if isinstance(submit_json.get("error"), dict)
                else submit_json.get("error")
            ) or submit_json.get("message") or submit_text or f"submit failed ({submit.status_code})"
            return VirusTotalReport(
                analyzed_url=url,
                permalink=permalink,
                status="error",
                error=msg,
            )

        analysis_id = (submit_json.get("data") or {}).get("id")
        if not analysis_id:
            return VirusTotalReport(
                analyzed_url=url,
                permalink=permalink,
                status="error",
                error="استجابة VirusTotal لا تحتوي على معرف تحليل.",
            )

        for _ in range(max_attempts):
            report = await _vt_fetch_json(client, f"/analyses/{analysis_id}", api_key)
            attrs = (report.get("data") or {}).get("attributes") or {}
            status = attrs.get("status")

            if status == "completed":
                stats = attrs.get("stats") or {}
                malicious = int(stats.get("malicious") or 0)
                suspicious = int(stats.get("suspicious") or 0)
                harmless = int(stats.get("harmless") or 0)
                undetected = int(stats.get("undetected") or 0)
                timeout_ct = int(stats.get("timeout") or 0)
                total = _sum_vt_stats(stats)
                return VirusTotalReport(
                    analyzed_url=url,
                    permalink=permalink,
                    status="completed",
                    stats=VirusTotalStats(
                        malicious=malicious,
                        suspicious=suspicious,
                        harmless=harmless,
                        undetected=undetected,
                        timeout=timeout_ct,
                        total_engines=total,
                    ),
                )

            if status == "failed":
                return VirusTotalReport(
                    analyzed_url=url,
                    permalink=permalink,
                    status="failed",
                    error="فشل تحليل الرابط في VirusTotal.",
                )

            await asyncio.sleep(poll_interval)

        return VirusTotalReport(
            analyzed_url=url,
            permalink=permalink,
            status="timeout",
            error="انتهت مهلة انتظار تقرير VirusTotal.",
        )
    except Exception as e:
        return VirusTotalReport(
            analyzed_url=url,
            permalink=permalink,
            status="error",
            error=str(e),
        )


def _playwright_capture_sync(
    final_url: str,
    scans_dir,
    timeout_ms: int,
) -> PlaywrightReport:
    """Sync Playwright run in a worker thread (avoids Windows asyncio + subprocess limitations under Uvicorn)."""
    scans_dir.mkdir(parents=True, exist_ok=True)
    shot = scans_dir / f"{uuid.uuid4().hex}.png"

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            try:
                context = browser.new_context(
                    viewport={"width": 1280, "height": 720},
                    locale="ar-SA",
                    user_agent=(
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                        "AppleWebKit/537.36 (KHTML, like Gecko) "
                        "Chrome/120.0.0.0 Safari/537.36"
                    ),
                )
                page = context.new_page()
                page.set_default_timeout(timeout_ms)

                title: str | None = None
                final_nav: str | None = None

                response = page.goto(
                    final_url,
                    wait_until="domcontentloaded",
                    timeout=timeout_ms,
                )
                if response is not None:
                    ct = (response.headers.get("content-type") or "").lower()
                    if "application/octet-stream" in ct or "attachment" in (
                        response.headers.get("content-disposition") or ""
                    ).lower():
                        return PlaywrightReport(
                            attempted=True,
                            skipped_reason="يبدو أن الاستجابة ملف تنزيل وليس HTML.",
                        )

                page.wait_for_timeout(min(1500, timeout_ms))
                title = page.title()
                meta_tags_raw = page.eval_on_selector_all(
                    "meta",
                    """els => els.map(m => ({
                      name: m.name || m.getAttribute('property') || m.getAttribute('http-equiv') || '',
                      content: m.getAttribute('content') || ''
                    })).filter(x => x.name || x.content)""",
                )
                metas = [
                    MetaTag(name=str(m.get("name") or ""), content=str(m.get("content") or ""))
                    for m in meta_tags_raw
                ]

                page.screenshot(path=str(shot), full_page=False)
                final_nav = page.url
            finally:
                browser.close()

        return PlaywrightReport(
            attempted=True,
            final_navigation_url=final_nav,
            page_title=title or None,
            meta_tags=metas,
            screenshot_path=str(shot.resolve()),
            screenshot_filename=shot.name,
        )
    except Exception as e:
        return PlaywrightReport(
            attempted=True,
            error=f"فشل تحليل المتصفح: {e}",
        )


async def playwright_capture(
    final_url: str,
    *,
    scans_dir,
    timeout_ms: int,
    skip_reason: str | None,
) -> PlaywrightReport:
    if skip_reason:
        return PlaywrightReport(attempted=False, skipped_reason=skip_reason)
    return await asyncio.to_thread(
        _playwright_capture_sync,
        final_url,
        scans_dir,
        timeout_ms,
    )


async def run_full_scan(body: ScanRequest, settings: Settings) -> ScanResponse:
    from app.services.ai_service import generate_arabic_summary

    scan_id = uuid.uuid4().hex
    warnings: list[str] = []
    errors: list[str] = []

    original_url = str(body.url).strip()
    parsed = urlparse(original_url)
    if parsed.scheme not in {"http", "https"}:
        raise ValueError("يُسمح فقط بروابط http أو https.")

    expected_region = (body.expected_region or settings.expected_region_default).upper()

    timeout = httpx.Timeout(settings.httpx_timeout_seconds)
    limits = httpx.Limits(max_connections=20, max_keepalive_connections=10)

    async with httpx.AsyncClient(
        timeout=timeout,
        limits=limits,
        verify=True,
        max_redirects=settings.max_redirects,
    ) as client:
        try:
            hops, final_url, final_headers = await follow_redirect_chain(
                client,
                original_url,
                max_redirects=settings.max_redirects,
            )
        except Exception as e:
            raise ValueError(f"تعذر متابعة التحويلات: {e}") from e

        header_sample = _headers_downgrade_sample(final_headers)
        download_like = _is_likely_file_download(final_headers)
        if download_like:
            warnings.append(
                "الاستجابة تشبه ملف تنزيل أو نوع محتوى غير آمن للعرض؛ تم تقييد التحليل بالمتصفح."
            )

        final_host = urlparse(final_url).hostname
        if not final_host:
            raise ValueError("تعذر استخراج اسم مضيف صالح من الرابط النهائي.")

        async def _vt_or_skip() -> VirusTotalReport:
            if not settings.virustotal_api_key:
                warnings.append("مفتاح VirusTotal غير مضبوط؛ تم تخطي فحص السمعة.")
                return VirusTotalReport(
                    analyzed_url=final_url,
                    permalink=_vt_gui_permalink(final_url),
                    status="skipped",
                    error="لا يوجد مفتاح API.",
                )
            return await virustotal_analyze_url(
                client,
                final_url,
                settings.virustotal_api_key,
                poll_interval=settings.virustotal_poll_interval_seconds,
                max_attempts=settings.virustotal_max_poll_attempts,
            )

        geo_task = asyncio.create_task(resolve_and_geo(client, final_host))
        vt_task = asyncio.create_task(_vt_or_skip())
        geo, vt_report = await asyncio.gather(geo_task, vt_task)

        if geo.lookup_error:
            warnings.append(geo.lookup_error)

        if vt_report.error and vt_report.status not in {"completed", "skipped"}:
            warnings.append(f"VirusTotal: {vt_report.error}")

        skip_pw = None
        if download_like:
            skip_pw = "تخطي المتصفح: استجابة تشبه تنزيل ملف أو نوع محتوى عالٍ المخاطر."
        pw_report = await playwright_capture(
            final_url,
            scans_dir=settings.security_scans_dir,
            timeout_ms=settings.playwright_timeout_ms,
            skip_reason=skip_pw,
        )
        if pw_report.error:
            warnings.append(pw_report.error)

    ctx = evaluate_context_mismatch(
        final_host,
        geo.country_code,
        expected_region,
    )

    technical = TechnicalPayloadForLlm(
        original_url=original_url,
        final_url=final_url,
        redirect_hops=hops,
        geo=geo,
        context_mismatch=ctx,
        virustotal=vt_report,
        browser=pw_report,
        transport_notes=[*warnings],
    )

    llm = await generate_arabic_summary(technical, settings)

    if llm.error:
        warnings.append(llm.error)

    return ScanResponse(
        scan_id=scan_id,
        original_url=original_url,
        final_url=final_url,
        redirect_hops=hops,
        final_response_headers_sample=header_sample,
        geo=geo,
        context_mismatch=ctx,
        virustotal=vt_report,
        playwright=pw_report,
        llm=llm,
        technical_for_llm=technical,
        warnings=warnings,
        errors=errors,
    )


async def resolve_and_geo(client: httpx.AsyncClient, hostname: str) -> GeoIpReport:
    ip = await resolve_host_ipv4(hostname)
    if not ip:
        return GeoIpReport(lookup_error="تعذر حل اسم المضيف.")
    return await geo_lookup_ip(client, ip)
