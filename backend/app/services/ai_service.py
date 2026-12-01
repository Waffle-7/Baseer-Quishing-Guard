from __future__ import annotations

import json
from typing import Any

from langchain_core.messages import HumanMessage, SystemMessage
from langchain_openai import ChatOpenAI

from app.core.config import Settings
from app.models.schemas import LLMExplanation, TechnicalPayloadForLlm

GROQ_OPENAI_BASE = "https://api.groq.com/openai/v1"


def _looks_like_groq_rate_limit(msg: str) -> bool:
    m = msg.lower()
    return "429" in m or "rate limit" in m or "too many requests" in m


def _looks_like_gemini_quota_error(msg: str) -> bool:
    m = msg.lower()
    return (
        "resource_exhausted" in m
        or "429" in m
        or "quota" in m
        or "rate limit" in m
        or "exceeded your current quota" in m
    )


def _friendly_llm_error(provider: str, err: Exception) -> str:
    raw = str(err)
    m = raw.lower()
    if provider == "gemini" and _looks_like_gemini_quota_error(raw):
        return (
            "انتهت مؤقتًا حصّة Gemini المجانية أو تجاوزت حد الطلبات (429). "
            "انتظر دقيقة وحاول مجددًا، أو غيّر النموذج في GOOGLE_GEMINI_MODEL، أو فعّل الفوترة في Google AI / Cloud، "
            "أو أضف GROQ_API_KEY أو OPENAI_API_KEY للاستخدام كبديل."
        )
    if provider == "Groq" and _looks_like_groq_rate_limit(raw):
        return (
            "تجاوزت حد الطلبات لدى Groq (429). انتظر قليلًا وحاول مرة أخرى، أو جرّب نموذجًا أصغر في GROQ_MODEL."
        )
    if provider == "Groq" and ("401" in raw or "invalid_api_key" in m or "invalid api key" in m):
        return (
            "مفتاح Groq غير صالح (401). انسخ المفتاح الكامل بعد إنشائه من لوحة Groq (يظهر مرة واحدة فقط)، "
            "ضعه في GROQ_API_KEY في ملف .env عند جذر المشروع بدون مسافات أو علامات اقتباس خاطئة، ثم أعد تشغيل السيرفر."
        )
    short = raw if len(raw) <= 500 else raw[:500] + "…"
    return f"فشل استدعاء {provider}: {short}"


def _slim_technical_payload(technical: TechnicalPayloadForLlm) -> dict[str, Any]:
    data = technical.model_dump(mode="json")
    geo = data.get("geo")
    if isinstance(geo, dict):
        geo.pop("raw_provider_response", None)
    return data


def _system_and_human_messages(human_block: str) -> tuple[SystemMessage, HumanMessage]:
    system = SystemMessage(
        content=(
            "أنت محلل أمن معلومات يشرح نتائج فحص روابط (Quishing) لمستخدمين ناطقين بالعربية. "
            "اكتب شرحًا موجزًا وواضحًا باللغة العربية الفصحى الحديثة بدون مبالغة، وبدون إعطاء تعليمات لاستغلال أو إلحاق ضرر. "
            "يجب أن يتضمن: (1) ماذا يعني سلسلة التحويلات إن وُجدت، (2) مكان الاستضافة الجغرافي وماذا يعني عدم تطابق السياق إن وُجد، "
            "(3) نتيجة VirusTotal بأسلوب مفهوم لغير المتخصصين، (4) ماذا رأى المتصفح (العنوان وأهم وسم وصفي meta إن وُجد) إن كان متاحًا، "
            "(5) توصية حذرة (التحقق من المرسل، عدم إدخال بيانات حساسة، استخدام قنوات رسمية). "
            "إذا كانت بعض البيانات مفقودة فاذكر ذلك باختصار. لا تستخدم ماركداون."
        )
    )
    human = HumanMessage(
        content=f"البيانات التقنية للفحص (JSON):\n{human_block}\n\nأعد الشرح للمستخدم بالعربية فقط."
    )
    return system, human


async def _openai_summary(
    technical: TechnicalPayloadForLlm,
    settings: Settings,
) -> LLMExplanation:
    payload = _slim_technical_payload(technical)
    human_block = json.dumps(payload, ensure_ascii=False, indent=2)

    llm_kwargs: dict[str, object] = {
        "model": settings.openai_model,
        "api_key": settings.openai_api_key,
        "temperature": 0.2,
        "timeout": 90,
    }
    if settings.openai_base_url:
        llm_kwargs["base_url"] = settings.openai_base_url

    llm = ChatOpenAI(**llm_kwargs)
    system, human = _system_and_human_messages(human_block)

    try:
        out = await llm.ainvoke([system, human])
        text = (out.content or "").strip()
        if not text:
            return LLMExplanation(
                text_ar=None,
                model=settings.openai_model,
                error="أعاد النموذج نصًا فارغًا.",
            )
        return LLMExplanation(text_ar=text, model=settings.openai_model, error=None)
    except Exception as e:
        return LLMExplanation(
            text_ar=None,
            model=settings.openai_model,
            error=_friendly_llm_error("OpenAI", e),
        )


async def _groq_summary(
    technical: TechnicalPayloadForLlm,
    settings: Settings,
) -> LLMExplanation:
    """Groq exposes an OpenAI-compatible HTTP API."""
    payload = _slim_technical_payload(technical)
    human_block = json.dumps(payload, ensure_ascii=False, indent=2)

    llm = ChatOpenAI(
        model=settings.groq_model,
        api_key=settings.groq_api_key,
        base_url=GROQ_OPENAI_BASE,
        temperature=0.2,
        timeout=90,
    )
    system, human = _system_and_human_messages(human_block)

    try:
        out = await llm.ainvoke([system, human])
        text = (out.content or "").strip()
        if not text:
            return LLMExplanation(
                text_ar=None,
                model=settings.groq_model,
                error="أعاد النموذج نصًا فارغًا.",
            )
        return LLMExplanation(text_ar=text, model=f"groq:{settings.groq_model}", error=None)
    except Exception as e:
        return LLMExplanation(
            text_ar=None,
            model=settings.groq_model,
            error=_friendly_llm_error("Groq", e),
        )


async def _gemini_summary(
    technical: TechnicalPayloadForLlm,
    settings: Settings,
) -> LLMExplanation:
    from langchain_google_genai import ChatGoogleGenerativeAI

    payload = _slim_technical_payload(technical)
    human_block = json.dumps(payload, ensure_ascii=False, indent=2)
    system, human = _system_and_human_messages(human_block)

    llm = ChatGoogleGenerativeAI(
        model=settings.google_gemini_model,
        google_api_key=settings.google_api_key,
        temperature=0.2,
    )

    try:
        out = await llm.ainvoke([system, human])
        raw = out.content
        if isinstance(raw, list):
            text = " ".join(str(p) for p in raw).strip()
        else:
            text = (raw or "").strip()
        if not text:
            return LLMExplanation(
                text_ar=None,
                model=settings.google_gemini_model,
                error="أعاد النموذج نصًا فارغًا.",
            )
        return LLMExplanation(text_ar=text, model=settings.google_gemini_model, error=None)
    except Exception as e:
        return LLMExplanation(
            text_ar=None,
            model=settings.google_gemini_model,
            error=_friendly_llm_error("gemini", e),
        )


async def generate_arabic_summary(
    technical: TechnicalPayloadForLlm,
    settings: Settings,
) -> LLMExplanation:
    if settings.groq_api_key:
        return await _groq_summary(technical, settings)
    if settings.google_api_key:
        gem = await _gemini_summary(technical, settings)
        if (
            gem.error
            and _looks_like_gemini_quota_error(gem.error)
            and settings.openai_api_key
        ):
            return await _openai_summary(technical, settings)
        return gem
    if settings.openai_api_key:
        return await _openai_summary(technical, settings)
    return LLMExplanation(
        text_ar=None,
        model=None,
        error="لم يُضبط GROQ_API_KEY أو GOOGLE_API_KEY (Gemini) أو OPENAI_API_KEY؛ لم يُنشأ تفسير بالعربية.",
    )
