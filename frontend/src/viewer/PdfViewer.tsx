import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, type Annotation, type BlockSummary, type Quad } from "../api";
import { useStore, type SelectionPart } from "../store";
import { clientToPdf, hitTest, mergeLineRects } from "./geometry";
import { PageView } from "./PageView";
import { installSelectionGuard } from "./selectionGuard";
import { pageSizes, pdfjs, readOutline, type PageSize, type PdfDoc } from "./pdf";

const PAGE_GAP = 12;
export let currentDoc: PdfDoc | null = null; // 검색 패널이 본문 텍스트를 읽을 때 쓴다

export function PdfViewer() {
  const paper = useStore((s) => s.paper)!;
  const scale = useStore((s) => s.scale);
  const annotations = useStore((s) => s.annotations);
  const figureBlocks = useStore((s) => s.figureBlocks);
  const jump = useStore((s) => s.jump);
  const searchQuery = useStore((s) => s.searchQuery);
  const tool = useStore((s) => s.tool);
  const selection = useStore((s) => s.selection);

  const scrollRef = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PdfDoc | null>(null);
  const [sizes, setSizes] = useState<PageSize[]>([]);
  const [visible, setVisible] = useState<Set<number>>(new Set());
  const [error, setError] = useState("");
  const [flash, setFlash] = useState<{ page_idx: number; quads: Quad[] } | null>(null);
  const anchor = useRef<{ page: number; offset: number } | null>(null); // 확대 변경과 복원 때 유지할 위치
  const restored = useRef(false);

  // 문서 불러오기
  useEffect(() => {
    let cancelled = false;
    restored.current = false;
    setDoc(null); setSizes([]); setError("");
    const task = pdfjs.getDocument({ url: api.pdfUrl(paper.id) });
    task.promise.then(async (loaded) => {
      const loadedSizes = await pageSizes(loaded);
      if (cancelled) return;
      currentDoc = loaded;
      anchor.current = { page: paper.read_state.page ?? 0, offset: paper.read_state.offset ?? 0 };
      setDoc(loaded); setSizes(loadedSizes);
      useStore.getState().set({ numPages: loaded.numPages });
      readOutline(loaded).then((toc) => { if (!cancelled) useStore.getState().set({ pdfToc: toc }); });
    }).catch((err) => { if (!cancelled) setError(String(err?.message ?? err)); });
    return () => { cancelled = true; currentDoc = null; void task.destroy(); };
  }, [paper.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const pageTops = useMemo(() => {
    const tops: number[] = [];
    let y = PAGE_GAP;
    for (const s of sizes) { tops.push(y); y += s.height * scale + PAGE_GAP; }
    return tops;
  }, [sizes, scale]);

  const scrollToAnchor = useCallback((page: number, offset: number) => {
    const el = scrollRef.current;
    if (!el || !sizes[page]) return;
    el.scrollTop = pageTops[page] + offset * sizes[page].height * scale - 8;
  }, [pageTops, sizes, scale]);

  // 읽던 위치 복원 + 확대 비율이 바뀌어도 같은 곳을 보게 한다.
  useLayoutEffect(() => {
    if (!sizes.length || !anchor.current) return;
    scrollToAnchor(anchor.current.page, anchor.current.offset);
    restored.current = true;
  }, [sizes, scale]); // eslint-disable-line react-hooks/exhaustive-deps

  // 보이는 페이지만 그린다.
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !sizes.length) return;
    const seen = new Set<number>();
    const observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const idx = Number((e.target as HTMLElement).dataset.pageIndex);
        if (e.isIntersecting) seen.add(idx); else seen.delete(idx);
      }
      setVisible(new Set(seen));
    }, { root, rootMargin: "600px 0px" });
    root.querySelectorAll(".page").forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [sizes]);

  // 스크롤 위치 추적과 저장
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !sizes.length) return;
    let timer = 0;
    const onScroll = () => {
      if (!restored.current) return;
      const y = el.scrollTop + 10; // 페이지 위쪽 여백(8px)과 소수점 스크롤 오차를 감안
      let page = 0;
      while (page + 1 < pageTops.length && pageTops[page + 1] <= y) page++;
      const offset = Math.min(1, Math.max(0, (y - pageTops[page]) / (sizes[page].height * scale)));
      anchor.current = { page, offset };
      if (useStore.getState().currentPage !== page) useStore.getState().set({ currentPage: page });
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void api.patchPaper(paper.id, { read_state: { page, offset: Math.round(offset * 1000) / 1000, scale: useStore.getState().scale } }).catch(() => {});
      }, 600);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => { el.removeEventListener("scroll", onScroll); window.clearTimeout(timer); };
  }, [paper.id, pageTops, sizes, scale]);

  // 확대 비율만 바꾼 경우에도 저장한다.
  useEffect(() => {
    if (!restored.current || !anchor.current) return;
    const { page, offset } = anchor.current;
    const timer = window.setTimeout(() => void api.patchPaper(paper.id, { read_state: { page, offset, scale } }).catch(() => {}), 600);
    return () => window.clearTimeout(timer);
  }, [scale, paper.id]);

  // 페이지 이동 요청(목차, 주석 목록, 칩, [p.N] 링크)
  useEffect(() => {
    if (!jump || !sizes[jump.page_idx]) return;
    const top = jump.quads?.length ? Math.min(...jump.quads.map((q) => q[1])) : 0;
    const offset = Math.max(0, top - 60) / sizes[jump.page_idx].height;
    anchor.current = { page: jump.page_idx, offset };
    scrollToAnchor(jump.page_idx, offset);
    if (jump.quads?.length) {
      setFlash({ page_idx: jump.page_idx, quads: jump.quads });
      const timer = window.setTimeout(() => setFlash(null), 1600);
      return () => window.clearTimeout(timer);
    }
  }, [jump]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ctrl/Cmd + 휠로 확대
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const s = useStore.getState();
      s.setScale(s.scale * (e.deltaY < 0 ? 1.08 : 1 / 1.08));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // 텍스트 선택 → 선택 상태(칩, 팝오버) 또는 도구가 켜져 있으면 바로 주석
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    let seq = 0;
    const read = (final: boolean) => {
      const store = useStore.getState();
      const picked = readSelection(root, store.scale);
      if (!picked) {
        // 채팅 입력창을 클릭해 포커스가 옮겨 가면 브라우저 선택은 풀리지만, 칩은 남겨 둔다(VS Code와 같은 동작).
        // PDF 안을 클릭해서 선택을 푼 경우에만 칩을 지운다.
        const anchorNode = window.getSelection()?.anchorNode;
        if (store.selection && anchorNode && root.contains(anchorNode)) store.setSelection(null);
        return;
      }
      if (!final) return; // 드래그 중에는 기다렸다가 마우스를 놓을 때 한 번만 처리
      const selection = { ...picked, located: "pending" as const, block_ids: [], kinds: [] };
      store.setSelection(selection);
      if (store.tool) { void store.annotate(store.tool); return; }
      if (store.parse.status !== "done") { store.setSelection({ ...selection, located: "unparsed" }); return; }
      const mine = ++seq;
      const part = picked.parts[0];
      api.locate(paper.id, { page_idx: part.page_idx, rects: part.quads, text: picked.text }).then((res) => {
        const now = useStore.getState().selection;
        if (mine !== seq || !now || now.text !== picked.text) return;
        useStore.getState().setSelection({ ...now, located: res.status, block_ids: res.block_ids, kinds: res.kinds });
      }).catch(() => {
        const now = useStore.getState().selection;
        if (mine === seq && now) useStore.getState().setSelection({ ...now, located: "fallback" });
      });
    };
    const onMouseUp = () => window.setTimeout(() => read(true), 0);
    const onSelectionChange = () => read(false);
    const onKeyUp = (e: KeyboardEvent) => { if (e.shiftKey || e.key === "Shift") read(true); };
    root.addEventListener("mouseup", onMouseUp);
    root.addEventListener("keyup", onKeyUp);
    document.addEventListener("selectionchange", onSelectionChange);
    const removeGuard = installSelectionGuard(root);
    return () => {
      removeGuard();
      root.removeEventListener("mouseup", onMouseUp);
      root.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [paper.id]);

  // 기존 주석 클릭 → 편집 팝오버
  const onClick = (e: React.MouseEvent) => {
    const store = useStore.getState();
    if (!window.getSelection()?.isCollapsed) return;
    const pageEl = (e.target as HTMLElement).closest<HTMLElement>(".page");
    if (store.selection) store.setSelection(null);
    if (!pageEl) { store.set({ activeAnnotation: null }); return; }
    const rect = pageEl.getBoundingClientRect();
    const x = (e.clientX - rect.left) / store.scale;
    const y = (e.clientY - rect.top) / store.scale;
    const pageIdx = Number(pageEl.dataset.pageIndex);
    const hit = [...store.annotations].reverse().find((a) => a.type !== "note" && a.page_idx === pageIdx && hitTest(a.quads, x, y));
    store.set({ activeAnnotation: hit ? { id: hit.id, x: e.clientX, y: e.clientY } : null });
  };

  const byPage = useMemo(() => group(annotations, (a) => a.page_idx), [annotations]);
  const blocksByPage = useMemo(() => group(figureBlocks, (b) => b.page_idx), [figureBlocks]);

  if (error) return <div className="viewer-empty">PDF를 열 수 없습니다: {error}</div>;
  return (
    <div className={`viewer-scroll${tool ? " tool-on" : ""}`} ref={scrollRef} onClick={onClick}>
      {!doc && <div className="viewer-empty">PDF 불러오는 중…</div>}
      {doc && sizes.map((size, i) => (
        <PageView
          key={i} doc={doc} pageIdx={i} size={size} scale={scale} visible={visible.has(i)}
          annotations={byPage.get(i) ?? EMPTY_ANN} blocks={blocksByPage.get(i) ?? EMPTY_BLOCKS}
          flash={flash?.page_idx === i ? flash.quads : null} searchQuery={searchQuery}
          ghost={selection?.parts.find((part) => part.page_idx === i)?.quads ?? null}
        />
      ))}
    </div>
  );
}

const EMPTY_ANN: Annotation[] = [];
const EMPTY_BLOCKS: BlockSummary[] = [];

function group<T>(items: T[], key: (item: T) => number): Map<number, T[]> {
  const map = new Map<number, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = map.get(k);
    if (list) list.push(item); else map.set(k, [item]);
  }
  return map;
}

/** 현재 브라우저 선택을 페이지별 줄 사각형(PDF pt)으로 바꾼다. 텍스트 레이어 밖의 선택은 무시한다. */
function readSelection(root: HTMLElement, scale: number): { parts: SelectionPart[]; text: string; anchor: { x: number; y: number } } | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  const text = sel.toString().replace(/\s+/g, " ").trim();
  if (!text) return null;

  const perPage = new Map<number, Quad[]>();
  const pageRects = new Map<number, DOMRect>();
  let last: DOMRect | null = null;
  // 텍스트 노드 단위로 사각형을 얻는다(컨테이너 요소의 큰 사각형이 섞이지 않게).
  const walker = document.createTreeWalker(range.commonAncestorContainer.nodeType === Node.TEXT_NODE ? range.commonAncestorContainer.parentNode! : range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  for (let node = walker.currentNode.nodeType === Node.TEXT_NODE ? walker.currentNode : walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) continue;
    const parent = node.parentElement;
    const pageEl = parent?.closest<HTMLElement>(".page");
    if (!pageEl || !parent?.closest(".textLayer") || !(node.textContent ?? "").trim()) continue;
    const sub = document.createRange();
    sub.setStart(node, node === range.startContainer ? range.startOffset : 0);
    sub.setEnd(node, node === range.endContainer ? range.endOffset : (node.textContent ?? "").length);
    if (sub.collapsed) continue;
    const pageIdx = Number(pageEl.dataset.pageIndex);
    let pageRect = pageRects.get(pageIdx);
    if (!pageRect) pageRects.set(pageIdx, (pageRect = pageEl.getBoundingClientRect()));
    for (const r of sub.getClientRects()) {
      if (r.width < 0.5 || r.height < 1) continue;
      const list = perPage.get(pageIdx) ?? [];
      list.push(clientToPdf(r, pageRect, scale));
      perPage.set(pageIdx, list);
      last = r;
    }
  }
  if (!last || perPage.size === 0) return null;
  const parts = [...perPage.entries()].sort((a, b) => a[0] - b[0]).map(([page_idx, rects]) => ({ page_idx, quads: mergeLineRects(rects) }));
  return { parts, text, anchor: { x: last.left, y: last.bottom } };
}
