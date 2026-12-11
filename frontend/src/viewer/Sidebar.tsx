import { useEffect, useState } from "react";
import { useStore } from "../store";
import { TypeGlyph } from "./Popovers";
import { pageText } from "./pdf";
import { currentDoc } from "./PdfViewer";

type Tab = "toc" | "annotations" | "search";
interface Hit { page_idx: number; snippet: string }

export function Sidebar() {
  const [tab, setTab] = useState<Tab>("toc");
  return (
    <aside className="sidebar">
      <div className="tabs">
        <button className={tab === "toc" ? "on" : ""} onClick={() => setTab("toc")}>목차</button>
        <button className={tab === "annotations" ? "on" : ""} onClick={() => setTab("annotations")}>주석</button>
        <button className={tab === "search" ? "on" : ""} onClick={() => setTab("search")}>검색</button>
      </div>
      <div className="sidebar-body">
        {tab === "toc" && <Toc />}
        {tab === "annotations" && <AnnotationList />}
        {tab === "search" && <Search />}
      </div>
    </aside>
  );
}

function Toc() {
  const pdfToc = useStore((s) => s.pdfToc);
  const sections = useStore((s) => s.sections);
  const parse = useStore((s) => s.parse.status);
  const jumpTo = useStore((s) => s.jumpTo);
  // PDF에 목차가 있으면 그것을, 없으면 MinerU가 찾은 섹션 목록을 쓴다.
  const items = pdfToc.length ? pdfToc : sections.filter((s) => s.section_id !== "s_00").map((s) => ({ title: s.title, level: s.level, page_idx: s.page_idx }));
  if (!items.length) {
    return <div className="empty">{parse === "done" ? "목차가 없습니다." : "이 PDF에는 목차가 없습니다. 파싱이 끝나면 섹션 목록이 표시됩니다."}</div>;
  }
  const minLevel = Math.min(...items.map((i) => i.level));
  return (
    <ul className="toc">
      {items.map((item, i) => (
        <li key={i} style={{ paddingLeft: 8 + (item.level - minLevel) * 12 }} onClick={() => jumpTo(item.page_idx)}>
          <span className="t">{item.title}</span><span className="muted">{item.page_idx + 1}</span>
        </li>
      ))}
    </ul>
  );
}

function AnnotationList() {
  const annotations = useStore((s) => s.annotations);
  const jumpTo = useStore((s) => s.jumpTo);
  if (!annotations.length) return <div className="empty">아직 주석이 없습니다. PDF에서 텍스트를 선택해 형광펜, 밑줄, 취소선을 달아 보세요.</div>;
  return (
    <ul className="ann-list">
      {annotations.map((a) => (
        <li key={a.id} onClick={() => { jumpTo(a.page_idx, a.quads); if (a.note || a.type === "note") useStore.getState().set({ openNote: a.id }); }}>
          <div className="meta"><TypeGlyph type={a.type} color={a.color} /><span className="muted">p.{a.page_idx + 1}</span></div>
          <div className="text">{a.text || "(텍스트 없음)"}</div>
          {a.note && <div className="note">{a.note}</div>}
        </li>
      ))}
    </ul>
  );
}

function Search() {
  const query = useStore((s) => s.searchQuery);
  const numPages = useStore((s) => s.numPages);
  const { jumpTo, set } = useStore.getState();
  const [result, setResult] = useState<{ query: string; hits: Hit[] }>({ query: "", hits: [] });

  useEffect(() => {
    const needle = query.trim().toLowerCase();
    if (needle.length < 2 || !currentDoc) return;
    let cancelled = false;
    const doc = currentDoc;
    const timer = window.setTimeout(async () => {
      const found: Hit[] = [];
      for (let i = 0; i < doc.numPages && !cancelled && found.length < 200; i++) {
        const text = await pageText(doc, i);
        const lower = text.toLowerCase();
        for (let at = lower.indexOf(needle); at >= 0 && found.length < 200; at = lower.indexOf(needle, at + needle.length)) {
          found.push({ page_idx: i, snippet: `…${text.slice(Math.max(0, at - 30), at + needle.length + 40)}…` });
        }
      }
      if (!cancelled) setResult({ query: needle, hits: found });
    }, 250);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [query, numPages]);

  const needle = query.trim().toLowerCase();
  const busy = needle.length >= 2 && result.query !== needle;
  const hits = needle.length >= 2 && !busy ? result.hits : [];
  return (
    <div className="search">
      <input autoFocus placeholder="문서 내 검색" value={query} onChange={(e) => set({ searchQuery: e.target.value })} />
      <div className="muted count">{query.trim().length < 2 ? "두 글자 이상 입력하세요." : busy ? "찾는 중…" : `${hits.length}${hits.length >= 200 ? "+" : ""}건`}</div>
      <ul className="ann-list">
        {hits.map((h, i) => (
          <li key={i} onClick={() => jumpTo(h.page_idx)}>
            <div className="meta"><span className="muted">p.{h.page_idx + 1}</span></div>
            <div className="text">{h.snippet}</div>
          </li>
        ))}
      </ul>
    </div>
  );
}
