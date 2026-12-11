from __future__ import annotations

import asyncio
import hashlib
import io
import re
import shutil
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel
from pypdf import PdfReader

from .. import config, db, pdf_export
from ..parsing import content_index, locate as locate_mod, mineru_runner

router = APIRouter(prefix="/api/papers", tags=["papers"])

MAX_PDF_BYTES = 200 * 1024 * 1024


def get_paper(paper_id: str) -> dict[str, Any]:
    if not re.fullmatch(r"[0-9a-f]{32}", paper_id):
        raise HTTPException(404, "논문을 찾을 수 없습니다.")
    paper = db.fetch_one("SELECT * FROM papers WHERE id = ?", (paper_id,))
    if not paper:
        raise HTTPException(404, "논문을 찾을 수 없습니다.")
    return paper


def with_parse(paper: dict[str, Any]) -> dict[str, Any]:
    return {**paper, "parse": mineru_runner.read_status(paper["id"])}


def load_index(paper_id: str) -> dict[str, Any]:
    index = content_index.load_index(config.paper_dir(paper_id))
    if index is None or mineru_runner.read_status(paper_id).get("status") != "done":
        raise HTTPException(409, "아직 파싱이 끝나지 않았습니다.")
    return index


@router.get("")
def list_papers() -> list[dict[str, Any]]:
    return [with_parse(p) for p in db.fetch_all("SELECT * FROM papers ORDER BY added_at DESC")]


@router.post("")
async def add_paper(file: UploadFile | None = File(None), url: str = Form("")) -> dict[str, Any]:
    if file is not None:
        data = await file.read(MAX_PDF_BYTES + 1)
        filename = Path(file.filename or "paper.pdf").name
    elif url.strip():
        data, filename = await _download(url.strip())
    else:
        raise HTTPException(400, "PDF 파일이나 URL이 필요합니다.")
    if len(data) > MAX_PDF_BYTES:
        raise HTTPException(413, "PDF가 너무 큽니다 (최대 200MB).")
    if not data.startswith(b"%PDF"):
        raise HTTPException(400, "PDF 파일이 아닙니다.")
    sha = hashlib.sha256(data).hexdigest()
    existing = db.fetch_one("SELECT * FROM papers WHERE sha256 = ?", (sha,))
    if existing:
        return {**with_parse(existing), "duplicate": True}
    try:
        reader = PdfReader(io.BytesIO(data))
        n_pages = len(reader.pages)
        meta_title = (reader.metadata.title or "").strip() if reader.metadata else ""
    except Exception as exc:  # noqa: BLE001 - 손상된 PDF의 예외 종류가 다양하다
        raise HTTPException(400, f"PDF를 읽을 수 없습니다: {exc}") from exc
    paper_id = db.new_id()
    directory = config.paper_dir(paper_id)
    directory.mkdir(parents=True)
    (directory / "original.pdf").write_bytes(data)
    stem = Path(filename).stem
    # 메타데이터 제목이 없거나 부실하면 파일 이름을 쓰고, 파싱 뒤 MinerU가 찾은 제목으로 바꾼다.
    title = meta_title if len(meta_title) > 8 and not meta_title.lower().endswith((".tex", ".dvi", ".pdf")) else stem
    db.insert("papers", {
        "id": paper_id, "title": title, "filename": filename,
        "n_pages": n_pages, "sha256": sha, "read_state": {}, "added_at": db.now(),
    })
    if n_pages > db.get_settings()["page_limit"]:
        mineru_runner.write_status(paper_id, status="needs_confirm", n_pages=n_pages)
    else:
        mineru_runner.enqueue(paper_id)
    return with_parse(get_paper(paper_id))


async def _download(url: str) -> tuple[bytes, str]:
    if not re.match(r"^https?://", url):
        raise HTTPException(400, "http(s) URL만 받을 수 있습니다.")
    arxiv = re.match(r"^https?://arxiv\.org/abs/([^?#]+)", url)
    if arxiv:
        url = f"https://arxiv.org/pdf/{arxiv.group(1)}"
    try:
        async with httpx.AsyncClient(follow_redirects=True, timeout=60, headers={"User-Agent": "paper-reader/0.1"}) as client:
            async with client.stream("GET", url) as resp:
                resp.raise_for_status()
                chunks, size = [], 0
                async for chunk in resp.aiter_bytes():
                    size += len(chunk)
                    if size > MAX_PDF_BYTES:
                        raise HTTPException(413, "PDF가 너무 큽니다 (최대 200MB).")
                    chunks.append(chunk)
    except httpx.HTTPError as exc:
        raise HTTPException(400, f"URL에서 내려받지 못했습니다: {exc}") from exc
    name = Path(httpx.URL(url).path).name or "paper"
    return b"".join(chunks), name if name.lower().endswith(".pdf") else f"{name}.pdf"


@router.get("/{paper_id}")
def paper_detail(paper_id: str) -> dict[str, Any]:
    return with_parse(get_paper(paper_id))


class PaperPatch(BaseModel):
    title: str | None = None
    read_state: dict[str, Any] | None = None


@router.patch("/{paper_id}")
def patch_paper(paper_id: str, patch: PaperPatch) -> dict[str, Any]:
    get_paper(paper_id)
    db.update("papers", paper_id, patch.model_dump(exclude_none=True))
    return with_parse(get_paper(paper_id))


@router.delete("/{paper_id}")
async def delete_paper(paper_id: str) -> dict[str, bool]:
    get_paper(paper_id)
    from .chat import stop_paper_sessions

    await stop_paper_sessions(paper_id)
    await mineru_runner.cancel(paper_id)
    db.execute("DELETE FROM papers WHERE id = ?", (paper_id,))
    await asyncio.to_thread(shutil.rmtree, config.paper_dir(paper_id), True)
    return {"ok": True}


@router.get("/{paper_id}/pdf")
def paper_pdf(paper_id: str) -> FileResponse:
    get_paper(paper_id)
    return FileResponse(config.paper_dir(paper_id) / "original.pdf", media_type="application/pdf")


@router.get("/{paper_id}/export")
def export_pdf(paper_id: str) -> Response:
    """주석을 써넣은 PDF 사본을 내려준다. 원본 파일은 그대로 둔다."""
    paper = get_paper(paper_id)
    annotations = db.fetch_all("SELECT * FROM annotations WHERE paper_id = ? ORDER BY page_idx, created_at", (paper_id,))
    try:
        data = pdf_export.annotated_pdf(config.paper_dir(paper_id) / "original.pdf", annotations)
    except Exception as exc:  # noqa: BLE001 - 손상되거나 암호가 걸린 PDF의 예외 종류가 다양하다
        raise HTTPException(422, f"주석을 넣은 PDF를 만들지 못했습니다: {exc}") from exc
    name = f"{_file_stem(paper['title']) or Path(paper['filename']).stem}.pdf"
    return Response(data, media_type="application/pdf",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"})


def _file_stem(title: str) -> str:
    """논문 이름을 파일 이름으로. 파일 시스템이 받지 않는 글자만 바꾼다."""
    stem = re.sub(r'[\x00-\x1f/\\:*?"<>|]+', " ", title)
    stem = re.sub(r"\s+", " ", stem).strip(" .")
    if stem.lower().endswith(".pdf"):
        stem = stem[:-4].rstrip(" .")
    return stem[:150].rstrip(" .")


@router.get("/{paper_id}/parse")
def parse_status(paper_id: str) -> dict[str, Any]:
    get_paper(paper_id)
    return mineru_runner.read_status(paper_id)


@router.post("/{paper_id}/parse")
async def reparse(paper_id: str) -> dict[str, Any]:
    """다시 파싱(또는 쪽수 상한 초과 논문의 파싱 확인)."""
    get_paper(paper_id)
    return mineru_runner.enqueue(paper_id)


@router.delete("/{paper_id}/parse")
async def cancel_parse(paper_id: str) -> dict[str, Any]:
    get_paper(paper_id)
    await mineru_runner.cancel(paper_id)
    return mineru_runner.read_status(paper_id)


class LocateRequest(BaseModel):
    page_idx: int
    rects: list[list[float]] = []
    text: str = ""


def block_summary(block: dict[str, Any]) -> dict[str, Any]:
    preview = block["caption"] or block["text"]
    return {
        "block_id": block["block_id"], "kind": block["kind"], "type": block["type"],
        "page_idx": block["page_idx"], "bbox": block["bbox"], "preview": preview[:160],
        "img_path": block["img_path"],
    }


@router.post("/{paper_id}/locate")
def locate(paper_id: str, req: LocateRequest) -> dict[str, Any]:
    get_paper(paper_id)
    index = load_index(paper_id)
    rects = [r for r in req.rects if len(r) == 4]
    result = locate_mod.locate(index["blocks"], req.page_idx, rects, req.text)
    by_id = {b["block_id"]: b for b in index["blocks"]}
    blocks = [block_summary(by_id[i]) for i in result["block_ids"]]
    return {"status": result["status"], "block_ids": result["block_ids"], "blocks": blocks,
            "kinds": sorted({b["kind"] for b in blocks})}


@router.get("/{paper_id}/blocks")
def list_blocks(paper_id: str) -> dict[str, Any]:
    """목차(섹션)와 그림/표/수식 블록 위치. 뷰어의 목차와 블록 선택 버튼에 쓴다."""
    get_paper(paper_id)
    index = load_index(paper_id)
    return {
        "sections": index["sections"],
        "blocks": [block_summary(b) for b in index["blocks"] if b["kind"] != "text"],
    }


@router.get("/{paper_id}/blocks/{block_id}")
def block_detail(paper_id: str, block_id: str) -> dict[str, Any]:
    get_paper(paper_id)
    for block in load_index(paper_id)["blocks"]:
        if block["block_id"] == block_id:
            return block
    raise HTTPException(404, "블록을 찾을 수 없습니다.")


@router.get("/{paper_id}/images/{name}")
def paper_image(paper_id: str, name: str) -> FileResponse:
    get_paper(paper_id)
    if not re.fullmatch(r"[\w.\-]+", name) or name.startswith("."):
        raise HTTPException(404, "이미지를 찾을 수 없습니다.")
    path = config.paper_dir(paper_id) / "mineru" / "images" / name
    if not path.is_file():
        raise HTTPException(404, "이미지를 찾을 수 없습니다.")
    return FileResponse(path)
