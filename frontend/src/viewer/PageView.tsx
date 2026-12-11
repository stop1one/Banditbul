import { memo, useEffect, useRef, useState } from "react";
import type { Annotation, BlockSummary, Quad } from "../api";
import { useStore } from "../store";
import { NoteLayer } from "./Notes";
import { pdfjs, readLinks, resolveDest, type PageLink, type PageSize, type PdfDoc } from "./pdf";

interface Props {
  doc: PdfDoc;
  pageIdx: number;
  size: PageSize;
  scale: number;
  visible: boolean;
  annotations: Annotation[];
  blocks: BlockSummary[];
  flash: Quad[] | null;
  ghost: Quad[] | null; // 포커스가 채팅으로 옮겨 가도 선택 범위를 계속 보여 준다
  searchQuery: string;
}

/** 한 페이지: 캔버스 + 주석 오버레이 + 텍스트 레이어 + 링크 + 그림/표/수식 선택 버튼. 보일 때만 그린다. */
export const PageView = memo(function PageView({ doc, pageIdx, size, scale, visible, annotations, blocks, flash, ghost, searchQuery }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const pinChip = useStore((s) => s.pinChip);
  const openNote = useStore((s) => s.openNote);
  const [links, setLinks] = useState<PageLink[]>([]);

  // PDF의 링크 주석. 좌표가 PDF pt라서 확대 비율이 바뀌어도 다시 읽지 않는다.
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    doc.getPage(pageIdx + 1).then(readLinks).then((found) => { if (!cancelled) setLinks(found); }).catch(() => {});
    return () => { cancelled = true; };
  }, [doc, pageIdx, visible]);

  useEffect(() => {
    if (!visible) return;
    const canvas = canvasRef.current!;
    const textDiv = textRef.current!;
    let cancelled = false;
    let renderTask: pdfjs.RenderTask | null = null;
    let textLayer: pdfjs.TextLayer | null = null;
    (async () => {
      const page = await doc.getPage(pageIdx + 1);
      if (cancelled) return;
      const ratio = Math.min(3, Math.max(window.devicePixelRatio || 1, 1.5));
      const viewport = page.getViewport({ scale: scale * ratio });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      renderTask = page.render({ canvas, viewport });
      await renderTask.promise;
      if (cancelled) return;
      const textContent = await page.getTextContent();
      if (cancelled) return;
      textDiv.replaceChildren();
      // pdf.js는 글자 폭을 이 언어 설정의 캔버스로 잰다. 레이어의 lang이 다르면(문서는 ko) 같은 "serif"가
      // 다른 글꼴로 바뀌어 투명 글자가 실제 글자보다 넓어지고, 선택과 형광펜이 줄 끝을 넘어간다.
      textDiv.lang = textContent.lang ?? "";
      textLayer = new pdfjs.TextLayer({ textContentSource: textContent, container: textDiv, viewport: page.getViewport({ scale }) });
      await textLayer.render();
      if (!cancelled) markSearchHits(textDiv, searchQuery);
    })().catch((err) => {
      if (err?.name !== "RenderingCancelledException" && err?.name !== "AbortException") console.error(err);
    });
    return () => {
      // 확대 비율이 바뀌면 진행 중인 렌더링을 취소한다(같은 캔버스에 겹쳐 그리면 pdf.js가 오류를 낸다).
      cancelled = true;
      renderTask?.cancel();
      textLayer?.cancel();
    };
  }, [doc, pageIdx, scale, visible]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (visible && textRef.current) markSearchHits(textRef.current, searchQuery);
  }, [searchQuery, visible]);

  const width = size.width * scale;
  const height = size.height * scale;
  return (
    <div className="page" data-page-index={pageIdx} style={{ width, height, ["--total-scale-factor" as string]: scale, ["--scale-factor" as string]: scale }}>
      {visible && <canvas ref={canvasRef} style={{ width, height }} />}
      <svg className="ann-layer" viewBox={`0 0 ${size.width} ${size.height}`} width={width} height={height}>
        {annotations.map((a) => <AnnotationShape key={a.id} ann={a} open={a.id === openNote} />)}
        {ghost?.map((q, i) => <rect key={`g${i}`} className="ghost" x={q[0]} y={q[1]} width={q[2] - q[0]} height={q[3] - q[1]} />)}
        {flash?.map((q, i) => <rect key={i} className="flash" x={q[0]} y={q[1]} width={q[2] - q[0]} height={q[3] - q[1]} rx={2} />)}
      </svg>
      {visible && <div ref={textRef} className="textLayer" />}
      {visible && links.length > 0 && (
        <div className="link-layer">
          {links.map((l) => (
            <a
              key={l.id} draggable={false}
              href={l.url ?? "#"} target={l.url ? "_blank" : undefined} rel={l.url ? "noopener noreferrer" : undefined} title={l.url}
              style={{ left: l.rect[0] * scale, top: l.rect[1] * scale, width: (l.rect[2] - l.rect[0]) * scale, height: (l.rect[3] - l.rect[1]) * scale }}
              onClick={(e) => { e.stopPropagation(); if (!l.url) { e.preventDefault(); void followDest(doc, l.dest!); } }}
            />
          ))}
        </div>
      )}
      {visible && blocks.map((b) => (
        <div key={b.block_id} className={`block-hit ${b.kind}`} style={{ left: b.bbox[0] * scale, top: b.bbox[1] * scale, width: (b.bbox[2] - b.bbox[0]) * scale, height: (b.bbox[3] - b.bbox[1]) * scale }}>
          <button
            title={`이 ${KIND_LABEL[b.kind]}을(를) 채팅에 추가`}
            onClick={(e) => { e.stopPropagation(); pinChip({ page_idx: b.page_idx, text: b.preview, quads: [b.bbox], block_ids: [b.block_id], kinds: [b.kind] }); }}
          >＋ {KIND_LABEL[b.kind]}</button>
        </div>
      ))}
      <NoteLayer annotations={annotations} scale={scale} height={height} />
    </div>
  );
});

export const KIND_LABEL: Record<string, string> = { image: "그림", table: "표", equation: "수식", text: "본문" };

/** 문서 안 링크(인용, 그림·수식 번호, 각주): 목적지로 스크롤한다. 크기 없는 사각형을 넘겨 위치만 맞춘다. */
async function followDest(doc: PdfDoc, dest: string | unknown[]): Promise<void> {
  const target = await resolveDest(doc, dest);
  if (!target) return;
  useStore.getState().jumpTo(target.page_idx, [[target.x, target.y, target.x, target.y]]);
}

function AnnotationShape({ ann, open }: { ann: Annotation; open: boolean }) {
  if (ann.type === "note") {
    // 표시 없는 메모: 어느 글에 붙었는지만 점선으로 알리고, 펼치면 범위를 칠한다.
    return (
      <g>
        {open && <g className="note-fill" fill={ann.color}>{ann.quads.map((q, i) => <rect key={i} x={q[0]} y={q[1]} width={q[2] - q[0]} height={q[3] - q[1]} rx={1.5} />)}</g>}
        {ann.quads.map((q, i) => <line key={i} className="note-mark" x1={q[0]} x2={q[2]} y1={q[3]} y2={q[3]} strokeWidth={0.9} />)}
      </g>
    );
  }
  if (ann.type === "highlight") {
    return <g className="hl" fill={ann.color}>{ann.quads.map((q, i) => <rect key={i} x={q[0]} y={q[1]} width={q[2] - q[0]} height={q[3] - q[1]} rx={1.5} />)}</g>;
  }
  return (
    <g stroke={ann.color} className="line">
      {ann.quads.map((q, i) => {
        const h = q[3] - q[1];
        // 밑줄은 글자 아래, 취소선은 소문자 높이의 가운데쯤
        const y = ann.type === "underline" ? q[3] - h * 0.06 : q[1] + h * 0.56;
        return <line key={i} x1={q[0]} x2={q[2]} y1={y} y2={y} strokeWidth={Math.max(0.8, h * 0.085)} />;
      })}
    </g>
  );
}

function markSearchHits(layer: HTMLElement, query: string): void {
  const needle = query.trim().toLowerCase();
  for (const span of layer.querySelectorAll<HTMLElement>("span")) {
    span.classList.toggle("search-hit", needle.length > 1 && (span.textContent ?? "").toLowerCase().includes(needle));
  }
}
