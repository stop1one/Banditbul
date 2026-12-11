from __future__ import annotations

import asyncio
import os
from pathlib import Path
from typing import Any

from fastapi import APIRouter

from .. import config, db, procs
from ..parsing import mineru_runner

router = APIRouter(prefix="/api", tags=["settings"])


@router.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True, "app": config.APP_NAME, "app_en": config.APP_NAME_EN}


def _dir_size(path: Path) -> int:
    total = 0
    for root, _dirs, files in os.walk(path):
        for name in files:
            try:
                total += os.lstat(os.path.join(root, name)).st_size
            except OSError:
                pass
    return total


async def _info() -> dict[str, Any]:
    models, data = config.mineru_models_dir(), config.data_dir()
    models_size, data_size = await asyncio.gather(asyncio.to_thread(_dir_size, models), asyncio.to_thread(_dir_size, data))
    return {
        "app": config.APP_NAME,
        # 셸에 이 변수들이 있으면 경고한다(값은 읽지도 돌려주지도 않는다).
        "api_key_env_vars": procs.api_key_vars_present(),
        "mineru": {
            "installed": config.mineru_bin().is_file(),
            "version": await mineru_runner.mineru_version() if config.mineru_bin().is_file() else "",
            "models_dir": str(models), "models_bytes": models_size,
        },
        "data": {"dir": str(data), "bytes": data_size},
    }


@router.get("/settings")
async def get_settings() -> dict[str, Any]:
    return {"settings": db.get_settings(), "info": await _info()}


@router.put("/settings")
async def put_settings(values: dict[str, Any]) -> dict[str, Any]:
    if "parse_tier" in values and values["parse_tier"] not in mineru_runner.TIERS:
        values.pop("parse_tier")
    if "page_limit" in values:
        values["page_limit"] = max(1, int(values["page_limit"]))
    return {"settings": db.put_settings(values), "info": await _info()}
