from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException

from ..providers import PROVIDERS, Provider

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _provider(name: str) -> Provider:
    if name not in PROVIDERS:
        raise HTTPException(404, "알 수 없는 provider입니다.")
    return PROVIDERS[name]


@router.get("/{name}")
async def auth_status(name: str) -> dict[str, Any]:
    provider = _provider(name)
    return {**(await provider.status()).to_dict(), "models": await _models(provider)}


async def _models(provider: Provider) -> list[dict[str, Any]]:
    try:
        return await provider.list_models()
    except Exception:  # noqa: BLE001 - 모델 목록 실패가 상태 조회를 막으면 안 된다
        return [{"id": "", "label": "기본 모델", "efforts": []}]


@router.post("/{name}/login")
async def login(name: str) -> dict[str, Any]:
    provider = _provider(name)
    status = await provider.status()
    if not status.installed:
        raise HTTPException(409, f"{name} CLI가 설치되어 있지 않습니다.")
    await provider.login()
    return (await provider.status()).to_dict()


@router.post("/{name}/logout")
async def logout(name: str) -> dict[str, Any]:
    provider = _provider(name)
    await provider.logout()
    return (await provider.status()).to_dict()
