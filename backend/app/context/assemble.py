"""모델에게 넘기는 프롬프트 조립. 모든 내용은 MinerU 결과물에서 나온다."""
from __future__ import annotations

from pathlib import Path
from typing import Any

from ..parsing import content_index, locate

SYSTEM_PROMPT = """You are a reading assistant for one academic paper. The user is reading the paper's PDF next to this chat.

Rules:
- Answer in the language the user writes in.
- Write math in LaTeX: inline as $...$ and display as $$...$$.
- When a statement is based on the paper, cite the page as [p.N] (1-based page number, e.g. [p.3]).
- Selections the user attached appear inside <selection> tags. Their <block> content was extracted from the PDF by a parser: body text is Markdown, equations are LaTeX, tables are HTML or Markdown.
- If the answer is not in the paper, say so instead of guessing.

Your working directory holds the parsed paper. You may read these files when the attached context is not enough; do not try to modify anything:
- outline.md — title, abstract, and the table of contents with section file names
- sections/NN-title.md — one file per section, with <!-- p.N --> page markers
- mineru/full.md — the whole paper as one Markdown file
- mineru/images/ — figures and table images extracted from the paper (open them when asked about a figure)
"""

DEFAULT_SESSION_TITLE = "새 대화"


def chip_block_ids(chip: dict[str, Any]) -> list[str]:
    return [i for i in chip.get("block_ids") or [] if isinstance(i, str)]


def render_chip(index: dict[str, Any], chip: dict[str, Any], n: int) -> tuple[str, list[str]]:
    """선택 칩 하나 → (프롬프트 조각, 이미지 상대 경로들)."""
    by_id = {b["block_id"]: b for b in index["blocks"]}
    page_idx = int(chip.get("page_idx", 0))
    selected = (chip.get("text") or "").strip()
    blocks = [by_id[i] for i in chip_block_ids(chip) if i in by_id]
    images: list[str] = []
    lines = [f'<selection n="{n}" page="{page_idx + 1}">']
    if selected:
        lines += ["<selected_text>", selected, "</selected_text>"]
    if blocks:
        before, after = locate.neighbors(index["blocks"], [b["block_id"] for b in blocks])
        lines += [_context("context_before", before)]
        for b in blocks:
            lines += [f'<block type="{b["kind"]}" page="{b["page_idx"] + 1}">', content_index.block_markdown(b), "</block>"]
            needs_image = b["kind"] in ("image", "table") or (b["kind"] == "equation" and not b["text"].strip())
            if needs_image and b["img_path"]:
                images.append(f"mineru/{b['img_path']}")
        lines += [_context("context_after", after)]
    else:
        # 블록을 찾지 못한 선택: 선택 문자열만 쓰고, 문맥은 해당 페이지의 블록들로 대신한다.
        page_blocks = [b for b in index["blocks"] if b["page_idx"] == page_idx]
        lines += [_context("page_context", page_blocks)]
    lines.append("</selection>")
    return "\n".join(line for line in lines if line), images


def _context(tag: str, blocks: list[dict[str, Any]]) -> str:
    body = "\n\n".join(md for b in blocks if (md := content_index.block_markdown(b)))
    return f"<{tag}>\n{body}\n</{tag}>" if body else ""


def render_user_turn(index: dict[str, Any], text: str, chips: list[dict[str, Any]]) -> tuple[str, list[str]]:
    parts: list[str] = []
    images: list[str] = []
    for n, chip in enumerate(chips, 1):
        chunk, imgs = render_chip(index, chip, n)
        parts.append(chunk)
        images += [i for i in imgs if i not in images]
    if images:
        listing = "\n".join(f"- {p}" for p in images)
        parts.append(f"Image files for the selections above (extracted from the paper; open them to see the figure):\n{listing}")
    parts.append(text.strip())
    return "\n\n".join(p for p in parts if p), images


def build_prompt(
    paper_dir: Path,
    index: dict[str, Any],
    text: str,
    chips: list[dict[str, Any]],
    *,
    include_outline: bool,
    history: list[dict[str, Any]],
) -> tuple[str, list[Path]]:
    """한 번의 질문에 대한 프롬프트와 첨부 이미지 경로.

    - include_outline: 이 CLI 세션의 첫 메시지일 때만 논문 개요를 넣는다.
    - history: 이 CLI 세션이 아직 보지 못한 이전 대화(다른 provider와 나눈 대화 등).
      요약하지 않고 그대로 넣는다.
    """
    parts: list[str] = []
    if include_outline:
        outline = paper_dir / content_index.OUTLINE_FILE
        if outline.exists():
            parts.append(f"<paper_outline>\n{outline.read_text(encoding='utf-8').strip()}\n</paper_outline>")
    if history:
        turns = []
        for msg in history:
            if msg["role"] == "user":
                body, _ = render_user_turn(index, msg["content"], msg.get("chips") or [])
                turns.append(f"[User]:\n{body}")
            else:
                who = f"Assistant ({msg['provider']})" if msg.get("provider") else "Assistant"
                turns.append(f"[{who}]:\n{msg['content']}")
        parts.append(
            "<previous_conversation>\nEarlier turns of this conversation that you have not seen yet, verbatim:\n\n"
            + "\n\n".join(turns)
            + "\n</previous_conversation>"
        )
    turn, images = render_user_turn(index, text, chips)
    parts.append(turn)
    return "\n\n".join(parts), [paper_dir / i for i in images if (paper_dir / i).is_file()]


def activity_label(index: dict[str, Any] | None, tool: str, target: str) -> str:
    """에이전트의 도구 사용을 사람이 읽을 활동 표시로 바꾼다."""
    name = target.replace("\\", "/")
    if index and "sections/" in name:
        for sec in index["sections"]:
            if name.endswith(sec["file"]):
                return f"「{sec['title']}」 섹션 읽는 중"
    if name.endswith("outline.md"):
        return "논문 개요 읽는 중"
    if name.endswith("full.md"):
        return "본문 전체에서 찾는 중"
    if "images/" in name:
        return "그림 살펴보는 중"
    if tool == "WebSearch":
        return f"웹 검색 중: {target}"[:80]
    if tool == "WebFetch":
        return "웹 페이지 읽는 중"
    if tool in ("Grep", "Glob"):
        return f"논문에서 검색 중: {target}"[:80]
    return f"파일 확인 중: {target}"[:80] if target else "논문 파일 확인 중"
