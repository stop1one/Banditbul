from __future__ import annotations

import re
from typing import Any, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from .. import db
from .papers import get_paper

router = APIRouter(prefix="/api", tags=["annotations"])

AnnotationType = Literal["highlight", "underline", "strikethrough", "note"]  # note: 표시 없이 메모만
COLOR = r"^#[0-9a-fA-F]{6}$"


class AnnotationIn(BaseModel):
    id: str | None = Field(None, pattern=r"^[0-9a-f]{32}$")  # 다시 실행(redo)에서 같은 id로 복원
    type: AnnotationType
    color: str = Field(pattern=COLOR)
    page_idx: int = Field(ge=0)
    quads: list[list[float]] = Field(min_length=1)
    text: str = ""
    note: str = ""
    block_ids: list[str] = []


class AnnotationPatch(BaseModel):
    type: AnnotationType | None = None
    color: str | None = Field(None, pattern=COLOR)
    note: str | None = None
    block_ids: list[str] | None = None


@router.get("/papers/{paper_id}/annotations")
def list_annotations(paper_id: str) -> list[dict[str, Any]]:
    get_paper(paper_id)
    return db.fetch_all("SELECT * FROM annotations WHERE paper_id = ? ORDER BY page_idx, created_at", (paper_id,))


@router.post("/papers/{paper_id}/annotations")
def create_annotation(paper_id: str, body: AnnotationIn) -> dict[str, Any]:
    get_paper(paper_id)
    if any(len(q) != 4 for q in body.quads):
        raise HTTPException(422, "quads는 [x0, y0, x1, y1] 목록이어야 합니다.")
    ann_id = body.id or db.new_id()
    if db.fetch_one("SELECT id FROM annotations WHERE id = ?", (ann_id,)):
        raise HTTPException(409, "이미 있는 주석입니다.")
    stamp = db.now()
    db.insert("annotations", {
        **body.model_dump(exclude={"id"}), "id": ann_id, "paper_id": paper_id,
        "created_at": stamp, "updated_at": stamp,
    })
    return _get(ann_id)


@router.patch("/annotations/{ann_id}")
def patch_annotation(ann_id: str, patch: AnnotationPatch) -> dict[str, Any]:
    _get(ann_id)
    db.update("annotations", ann_id, {**patch.model_dump(exclude_none=True), "updated_at": db.now()})
    return _get(ann_id)


@router.delete("/annotations/{ann_id}")
def delete_annotation(ann_id: str) -> dict[str, bool]:
    _get(ann_id)
    db.execute("DELETE FROM annotations WHERE id = ?", (ann_id,))
    return {"ok": True}


def _get(ann_id: str) -> dict[str, Any]:
    ann = db.fetch_one("SELECT * FROM annotations WHERE id = ?", (ann_id,)) if re.fullmatch(r"[0-9a-f]{32}", ann_id) else None
    if not ann:
        raise HTTPException(404, "주석을 찾을 수 없습니다.")
    return ann
