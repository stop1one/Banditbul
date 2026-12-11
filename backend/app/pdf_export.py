"""주석을 표준 PDF 주석으로 써넣은 사본을 만든다. 원본 파일은 읽기만 한다."""
from __future__ import annotations

import io
from datetime import datetime
from pathlib import Path
from typing import Any

from pypdf import PdfReader, PdfWriter
from pypdf.generic import (
    ArrayObject, DecodedStreamObject, DictionaryObject, FloatObject, NameObject, NumberObject, TextStringObject,
)

from . import config

Point = tuple[float, float]

SUBTYPES = {"highlight": "/Highlight", "underline": "/Underline", "strikethrough": "/StrikeOut"}
HIGHLIGHT_OPACITY = 0.5  # 화면(styles.css의 .ann-layer .hl)과 같게
NOTE_ICON = 18.0  # 표시 없는 메모의 아이콘 크기(pt)


def annotated_pdf(source: Path, annotations: list[dict[str, Any]]) -> bytes:
    reader = PdfReader(source)
    if reader.is_encrypted:
        reader.decrypt("")
    writer = PdfWriter(clone_from=reader)
    for ann in annotations:
        if 0 <= ann["page_idx"] < len(writer.pages) and ann["quads"]:
            page = writer.pages[ann["page_idx"]]
            writer.add_annotation(ann["page_idx"], _annotation(writer, ann, _to_pdf_space(page)))
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def _to_pdf_space(page: Any):
    """저장 좌표(pdf.js 뷰포트: pt, 원점 왼쪽 위, 페이지 회전 적용)를 PDF 사용자 공간으로 되돌리는 함수."""
    box = page.cropbox
    x0, y0, x1, y1 = (float(v) for v in (box.left, box.bottom, box.right, box.top))
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    unit = float(page.get("/UserUnit", 1)) or 1.0
    # pdf.js PageViewport와 같은 회전 행렬. 정방 행렬이라 역변환은 전치다.
    a, b, c, d = {0: (1, 0, 0, -1), 90: (0, 1, 1, 0), 180: (-1, 0, 0, 1), 270: (0, -1, -1, 0)}[page.rotation % 360]
    off_x, off_y = (cy - y0, cx - x0) if a == 0 else (cx - x0, cy - y0)

    def convert(vx: float, vy: float) -> Point:
        u, v = vx / unit - off_x, vy / unit - off_y
        return (round(cx + a * u + b * v, 2), round(cy + c * u + d * v, 2))

    return convert


def _annotation(writer: PdfWriter, ann: dict[str, Any], convert) -> DictionaryObject:
    color = [int(ann["color"][i:i + 2], 16) / 255 for i in (1, 3, 5)]
    out = DictionaryObject({
        NameObject("/Type"): NameObject("/Annot"),
        NameObject("/F"): NumberObject(4),  # 인쇄할 때도 보이게
        NameObject("/C"): _numbers(color),
        NameObject("/NM"): TextStringObject(ann["id"]),
        NameObject("/T"): TextStringObject(config.APP_NAME),
        NameObject("/M"): TextStringObject(_pdf_date(ann["updated_at"])),
    })
    if ann["note"]:
        out[NameObject("/Contents")] = TextStringObject(ann["note"])

    if ann["type"] not in SUBTYPES:
        # 표시 없는 메모: 붙인 글의 첫 줄 오른쪽 위에 메모 아이콘을 둔다.
        q = ann["quads"][0]
        corners = [convert(q[2], q[1] - NOTE_ICON), convert(q[2] + NOTE_ICON, q[1])]
        out.update({
            NameObject("/Subtype"): NameObject("/Text"),
            NameObject("/Name"): NameObject("/Note"),
            NameObject("/Rect"): _numbers(_bounds(corners)),
        })
        return out

    # 사각형마다 왼쪽 위, 오른쪽 위, 왼쪽 아래, 오른쪽 아래 (뷰어들이 실제로 쓰는 순서)
    quads = [[convert(q[0], q[1]), convert(q[2], q[1]), convert(q[0], q[3]), convert(q[2], q[3])] for q in ann["quads"]]
    ops: list[str] = []
    drawn: list[Point] = []
    if ann["type"] == "highlight":
        ops += ["/GS gs", "%g %g %g rg" % tuple(color)]
        for tl, tr, bl, br in quads:
            ops.append("%g %g m %g %g l %g %g l %g %g l h f" % (*tl, *tr, *br, *bl))
            drawn += [tl, tr, bl, br]
        pad = 0.0
    else:
        # 선의 위치와 굵기는 화면(PageView.tsx의 AnnotationShape)과 같다.
        ops += ["%g %g %g RG" % tuple(color), "1 J"]
        pad = 0.0
        for q in ann["quads"]:
            height = q[3] - q[1]
            y = q[3] - height * 0.06 if ann["type"] == "underline" else q[1] + height * 0.56
            width = max(0.8, height * 0.085)
            start, end = convert(q[0], y), convert(q[2], y)
            ops.append("%g w %g %g m %g %g l S" % (width, *start, *end))
            drawn += [start, end]
            pad = max(pad, width)
    rect = _bounds([p for quad in quads for p in quad] + drawn, pad)

    stream = DecodedStreamObject()
    stream.set_data("\n".join(ops).encode("ascii"))
    stream.update({
        NameObject("/Type"): NameObject("/XObject"),
        NameObject("/Subtype"): NameObject("/Form"),
        NameObject("/BBox"): _numbers(rect),
    })
    if ann["type"] == "highlight":
        state = DictionaryObject({
            NameObject("/Type"): NameObject("/ExtGState"),
            NameObject("/BM"): NameObject("/Multiply"),
            NameObject("/ca"): FloatObject(HIGHLIGHT_OPACITY),
        })
        stream[NameObject("/Resources")] = DictionaryObject({NameObject("/ExtGState"): DictionaryObject({NameObject("/GS"): state})})
        stream[NameObject("/Group")] = DictionaryObject({NameObject("/S"): NameObject("/Transparency")})
    out.update({
        NameObject("/Subtype"): NameObject(SUBTYPES[ann["type"]]),
        NameObject("/Rect"): _numbers(rect),
        NameObject("/QuadPoints"): _numbers([v for quad in quads for p in quad for v in p]),
        NameObject("/AP"): DictionaryObject({NameObject("/N"): writer._add_object(stream)}),
    })
    return out


def _bounds(points: list[Point], pad: float = 0.0) -> list[float]:
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    return [round(v, 2) for v in (min(xs) - pad, min(ys) - pad, max(xs) + pad, max(ys) + pad)]


def _numbers(values: list[float]) -> ArrayObject:
    return ArrayObject(FloatObject(v) for v in values)


def _pdf_date(iso: str) -> str:
    try:
        return datetime.fromisoformat(iso).strftime("D:%Y%m%d%H%M%S") + "Z"
    except ValueError:
        return ""
