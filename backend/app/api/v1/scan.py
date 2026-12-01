from fastapi import APIRouter, HTTPException

from app.core.config import get_settings
from app.models.schemas import ScanRequest, ScanResponse
from app.services.scanner_service import run_full_scan

router = APIRouter(tags=["Baseer — Quishing scan"])


@router.post("/scan", response_model=ScanResponse)
async def scan_url(payload: ScanRequest) -> ScanResponse:
    try:
        return await run_full_scan(payload, get_settings())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
