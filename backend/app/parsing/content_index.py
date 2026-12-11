"""MinerU 결과(structured_content.json)를 블록 테이블, 섹션 파일, 개요로 정리한다.

MinerU 4.3 기준 실제 출력 (docs/cli-notes.md 참고):
- pages[].blocks[] 가 읽기 순서대로 나열된다.
- bbox 는 페이지 크기에 대해 0~1로 정규화된 [x0, y0, x1, y1] (원점은 왼쪽 위).
- 페이지 크기(pt)는 extensions.docvortex_layout.pages[] 에 있다.
"""
from __future__ import annotations

import json
import re
import shutil
from pathlib import Path
from typing import Any

NOISE_TYPES = {"page_number", "aside_text", "page_header", "page_footer", "header", "footer"}
TITLE_TYPES = {"doc_title", "paragraph_title", "title"}
IMAGE_TYPES = {"image", "chart", "figure"}
KIND_BY_TYPE = {"equation": "equation", "table": "table", **{t: "image" for t in IMAGE_TYPES}}

INDEX_FILE = "index.json"
OUTLINE_FILE = "outline.md"
SECTIONS_DIR = "sections"


def bbox_to_points(bbox: list[float], width: float, height: float) -> list[float]:
    """MinerU bbox → PDF 페이지 좌표(pt, 원점 왼쪽 위).

    4.x는 0~1 정규화 값이지만 과거 버전은 0~1000 범위를 썼으므로 둘 다 받는다.
    """
    x0, y0, x1, y1 = (float(v) for v in bbox)
    scale = 1.0 if max(x0, y0, x1, y1) <= 1.5 else 1000.0
    x0, x1 = sorted((x0 / scale * width, x1 / scale * width))
    y0, y1 = sorted((y0 / scale * height, y1 / scale * height))
    return [round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)]


def page_sizes(structured: dict[str, Any]) -> dict[int, tuple[float, float]]:
    layout = structured.get("extensions", {}).get("docvortex_layout", {}).get("pages", [])
    return {p["page_idx"]: (float(p["width_pt"]), float(p["height_pt"])) for p in layout}


def build_index(structured: dict[str, Any], fallback_sizes: dict[int, tuple[float, float]] | None = None) -> dict[str, Any]:
    sizes = page_sizes(structured) or (fallback_sizes or {})
    blocks: list[dict[str, Any]] = []
    sections: list[dict[str, Any]] = [
        {"section_id": "s_00", "title": "Front matter", "level": 1, "page_idx": 0, "file": ""}
    ]
    title = ""
    for page in structured.get("pages", []):
        page_idx = int(page.get("page_idx", 0))
        width, height = sizes.get(page_idx, (612.0, 792.0))
        for raw in page.get("blocks", []):
            btype = raw.get("type", "text")
            if btype in NOISE_TYPES:
                continue
            content = raw.get("content") or ""
            if not isinstance(content, str):
                content = json.dumps(content, ensure_ascii=False)
            captions = [c.get("content", "") for c in raw.get("captions", []) if c.get("content")]
            footnotes = [c.get("content", "") for c in raw.get("footnotes", []) if c.get("content")]
            extra = [
                bbox_to_points(c["bbox"], width, height)
                for c in raw.get("captions", []) + raw.get("footnotes", [])
                if c.get("bbox")
            ]
            if btype in TITLE_TYPES and btype != "doc_title" and content.strip():
                sections.append(
                    {
                        "section_id": f"s_{len(sections):02d}",
                        "title": content.strip(),
                        "level": int(raw.get("level") or 2),
                        "page_idx": page_idx,
                        "file": "",
                    }
                )
            if btype == "doc_title" and not title:
                title = content.strip()
            if not raw.get("bbox"):
                continue
            blocks.append(
                {
                    "block_id": f"b_{len(blocks):04d}",
                    "type": btype,
                    "kind": KIND_BY_TYPE.get(btype, "text"),
                    "page_idx": page_idx,
                    "bbox": bbox_to_points(raw["bbox"], width, height),
                    "extra_bboxes": extra,
                    "text": content,
                    "level": raw.get("level"),
                    "img_path": raw.get("image_source") or "",
                    "caption": " ".join(captions + footnotes).strip(),
                    "section_id": sections[-1]["section_id"],
                }
            )
    used = {b["section_id"] for b in blocks}
    sections = [s for s in sections if s["section_id"] in used]
    for n, sec in enumerate(sections):
        sec["file"] = f"{SECTIONS_DIR}/{n:02d}-{_slug(sec['title'])}.md"
    return {
        "title": title,
        "abstract": _abstract(blocks, sections),
        "pages": [{"page_idx": i, "width": w, "height": h} for i, (w, h) in sorted(sizes.items())],
        "sections": sections,
        "blocks": blocks,
    }


def _slug(text: str) -> str:
    slug = re.sub(r"[^0-9A-Za-z가-힣]+", "-", text).strip("-").lower()
    return slug[:48].rstrip("-") or "section"


def _abstract(blocks: list[dict[str, Any]], sections: list[dict[str, Any]]) -> str:
    for sec in sections:
        if sec["title"].strip().lower().rstrip(".:") == "abstract":
            parts = [
                b["text"] for b in blocks
                if b["section_id"] == sec["section_id"] and b["type"] == "text"
            ]
            if parts:
                return "\n\n".join(parts)
    # "Abstract" 제목이 없으면 앞부분의 첫 긴 문단을 초록으로 본다.
    for b in blocks[:40]:
        if b["type"] == "text" and len(b["text"]) > 400:
            return b["text"]
    return ""


def block_markdown(block: dict[str, Any], image_prefix: str = "mineru/") -> str:
    """블록 하나를 모델에게 넘길 마크다운으로 만든다(본문=마크다운, 수식=LaTeX, 표=HTML)."""
    text = block["text"].strip()
    kind = block["kind"]
    if block["type"] in TITLE_TYPES:
        return f"{'#' * min(int(block.get('level') or 2), 6)} {text}"
    if kind == "equation":
        if text:
            return f"$$\n{text}\n$$"
        return f"[수식 이미지: {image_prefix}{block['img_path']}]" if block["img_path"] else ""
    if kind == "table":
        parts = [block["caption"], text]
        if block["img_path"]:
            parts.append(f"[표 이미지: {image_prefix}{block['img_path']}]")
        return "\n\n".join(p for p in parts if p)
    if kind == "image":
        parts = [f"![{block['type']}]({image_prefix}{block['img_path']})" if block["img_path"] else "", block["caption"], text]
        return "\n\n".join(p for p in parts if p)
    return text


def write_outputs(paper_dir: Path, index: dict[str, Any]) -> None:
    """index.json, sections/*.md, outline.md 를 논문 폴더에 쓴다."""
    sections_dir = paper_dir / SECTIONS_DIR
    if sections_dir.exists():
        shutil.rmtree(sections_dir)
    sections_dir.mkdir(parents=True)
    for sec in index["sections"]:
        lines: list[str] = []
        page = None
        for b in index["blocks"]:
            if b["section_id"] != sec["section_id"]:
                continue
            if b["page_idx"] != page:
                page = b["page_idx"]
                lines.append(f"<!-- p.{page + 1} -->")
            md = block_markdown(b, image_prefix="../mineru/")
            if md:
                lines.append(md)
        (paper_dir / sec["file"]).write_text("\n\n".join(lines) + "\n", encoding="utf-8")
    (paper_dir / OUTLINE_FILE).write_text(outline_markdown(index), encoding="utf-8")
    (paper_dir / INDEX_FILE).write_text(json.dumps(index, ensure_ascii=False), encoding="utf-8")


def outline_markdown(index: dict[str, Any]) -> str:
    lines = [f"# {index['title'] or '(제목 없음)'}", ""]
    if index["abstract"]:
        lines += ["## Abstract", "", index["abstract"], ""]
    lines += ["## 목차 (섹션 파일)", ""]
    for sec in index["sections"]:
        indent = "  " * max(0, min(sec["level"], 4) - 2)
        lines.append(f"{indent}- {sec['title']} — p.{sec['page_idx'] + 1} — `{sec['file']}`")
    return "\n".join(lines) + "\n"


def load_index(paper_dir: Path) -> dict[str, Any] | None:
    path = paper_dir / INDEX_FILE
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))
