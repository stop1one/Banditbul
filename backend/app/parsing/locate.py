"""PDF 선택 영역 → MinerU 블록.

좌표는 모두 PDF 페이지 좌표(pt, 원점 왼쪽 위)다.
1차로 겹치는 면적, 2차로 선택 문자열의 퍼지 매칭을 쓴다.
"""
from __future__ import annotations

import re
import unicodedata
from typing import Any

from rapidfuzz import fuzz

Rect = list[float]

MIN_SELECTION_SHARE = 0.10  # 선택 영역 중 이 블록에 걸친 비율
MIN_BLOCK_SHARE = 0.30  # 블록 중 선택 영역이 덮은 비율
STRONG_SHARE = 0.35
TEXT_MATCH = 80.0
TEXT_ONLY_MATCH = 90.0


def normalize_text(text: str) -> str:
    """공백, 줄바꿈 하이픈, 대소문자, 합자를 정규화한다."""
    text = unicodedata.normalize("NFKC", text)
    text = re.sub(r"(\w)-\s*\n\s*(\w)", r"\1\2", text)  # 줄 끝 하이픈
    text = re.sub(r"<[^>]+>", " ", text)  # 표 HTML, <sup> 등
    text = re.sub(r"\s+", " ", text)
    return text.strip().lower()


def area(r: Rect) -> float:
    return max(0.0, r[2] - r[0]) * max(0.0, r[3] - r[1])


def intersection(a: Rect, b: Rect) -> float:
    w = min(a[2], b[2]) - max(a[0], b[0])
    h = min(a[3], b[3]) - max(a[1], b[1])
    return w * h if w > 0 and h > 0 else 0.0


def _overlap(block: dict[str, Any], rects: list[Rect]) -> tuple[float, float]:
    """(선택 영역 중 블록이 차지한 비율, 블록 중 선택이 덮은 비율)."""
    boxes = [block["bbox"], *block.get("extra_bboxes", [])]
    sel_total = sum(area(r) for r in rects) or 1.0
    block_total = sum(area(b) for b in boxes) or 1.0
    ov = sum(intersection(b, r) for b in boxes for r in rects)
    return ov / sel_total, min(1.0, ov / block_total)


def _text_score(selected: str, block: dict[str, Any]) -> float:
    hay = normalize_text(f"{block['text']} {block.get('caption', '')}")
    if not selected or not hay:
        return 0.0
    # 짧은 쪽이 긴 쪽 안에 들어 있는지 본다(선택이 블록 일부이거나 블록이 선택 일부).
    return fuzz.partial_ratio(selected, hay)


def locate(blocks: list[dict[str, Any]], page_idx: int, rects: list[Rect], text: str = "") -> dict[str, Any]:
    """선택 영역에 해당하는 블록들을 읽기 순서로 돌려준다.

    반환: {"status": "ok" | "fallback", "block_ids": [...], "context_block_ids": [...]}
    fallback이면 block_ids는 비어 있고 context_block_ids에 해당 페이지 블록이 들어간다.
    """
    page_blocks = [b for b in blocks if b["page_idx"] == page_idx]
    selected = normalize_text(text)
    rects = [r for r in rects if area(r) > 0]

    scored = []
    for b in page_blocks:
        sel_share, block_share = _overlap(b, rects) if rects else (0.0, 0.0)
        scored.append((b, sel_share, block_share))

    chosen: list[str] = []
    candidates = [s for s in scored if s[1] >= MIN_SELECTION_SHARE or s[2] >= MIN_BLOCK_SHARE]
    text_candidates = [s for s in candidates if s[0]["kind"] == "text"]
    for b, sel_share, block_share in candidates:
        if b["kind"] != "text":
            chosen.append(b["block_id"])  # 수식, 그림, 표는 겹치면 통째로 포함
            continue
        strong = sel_share >= STRONG_SHARE or block_share >= STRONG_SHARE
        if strong or len(text_candidates) == 1 or not selected:
            chosen.append(b["block_id"])
        elif _text_score(selected, b) >= TEXT_MATCH:
            chosen.append(b["block_id"])  # 조금만 걸쳤지만 문자열이 실제로 들어 있다

    if not chosen and selected and len(selected) >= 12:
        # bbox가 어긋난 경우: 같은 페이지에서 문자열로만 찾는다.
        best = max(page_blocks, key=lambda b: _text_score(selected, b), default=None)
        if best is not None and _text_score(selected, best) >= TEXT_ONLY_MATCH:
            chosen.append(best["block_id"])

    if chosen:
        order = {b["block_id"]: i for i, b in enumerate(blocks)}
        return {"status": "ok", "block_ids": sorted(set(chosen), key=order.__getitem__), "context_block_ids": []}
    return {"status": "fallback", "block_ids": [], "context_block_ids": [b["block_id"] for b in page_blocks]}


def neighbors(blocks: list[dict[str, Any]], block_ids: list[str]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """선택 블록 묶음의 바로 앞 블록과 바로 뒤 블록(문맥용)."""
    pos = {b["block_id"]: i for i, b in enumerate(blocks)}
    idx = sorted(pos[i] for i in block_ids if i in pos)
    if not idx:
        return [], []
    before = [blocks[idx[0] - 1]] if idx[0] > 0 else []
    after = [blocks[idx[-1] + 1]] if idx[-1] + 1 < len(blocks) else []
    return before, after
