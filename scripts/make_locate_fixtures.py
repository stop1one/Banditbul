"""locate 테스트용 고정 자료를 실제 논문에서 만든다.

사용법: uv run python scripts/make_locate_fixtures.py <이름> <original.pdf> <structured_content.json>

실제 PDF의 글자 위치(pdfium)에서 선택 사각형을 얻고, 기대 블록은 위치와 무관하게
"그 문구를 본문에 포함한 블록"으로 정한다. 따라서 locate의 위치 계산을 독립적으로 검증한다.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import pypdfium2 as pdfium

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend.app.parsing import content_index  # noqa: E402
from backend.app.parsing.locate import normalize_text  # noqa: E402

MAX_PAGES = 4
OUT = Path(__file__).resolve().parents[1] / "backend" / "tests" / "fixtures"


def main(name: str, pdf_path: str, structured_path: str) -> None:
    structured = json.loads(Path(structured_path).read_text(encoding="utf-8"))
    structured["pages"] = [p for p in structured["pages"] if p["page_idx"] < MAX_PAGES]
    index = content_index.build_index(structured)
    pdf = pdfium.PdfDocument(pdf_path)
    cases = []
    for block in index["blocks"]:
        text = block["text"]
        if block["kind"] != "text" or len(text) < 200 or re.search(r"[$*<\[\\_]", text):
            continue
        words = text.split()
        phrase = " ".join(words[6:16])
        # 기대 블록이 유일해야 한다.
        owners = [b["block_id"] for b in index["blocks"] if normalize_text(phrase) in normalize_text(b["text"])]
        if owners != [block["block_id"]]:
            continue
        page = pdf[block["page_idx"]]
        height = page.get_height()
        textpage = page.get_textpage()
        found = textpage.search(phrase, match_case=True).get_next()
        if not found:
            continue
        start, count = found
        rects = []
        for i in range(textpage.count_rects(start, count)):
            left, bottom, right, top = textpage.get_rect(i)
            rects.append([round(left, 2), round(height - top, 2), round(right, 2), round(height - bottom, 2)])
        cases.append({"page_idx": block["page_idx"], "text": phrase, "rects": rects, "expected": [block["block_id"]]})
    OUT.mkdir(parents=True, exist_ok=True)
    out = OUT / f"{name}.json"
    out.write_text(json.dumps({"structured": structured, "cases": cases}, ensure_ascii=False), encoding="utf-8")
    print(f"{out}: {len(cases)} cases, {len(index['blocks'])} blocks")


if __name__ == "__main__":
    main(*sys.argv[1:4])
