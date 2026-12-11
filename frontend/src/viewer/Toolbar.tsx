import { useEffect, useState } from "react";
import { api } from "../api";
import { ANNOTATION_TYPES, APP_NAME } from "../config";
import { Icon } from "../icons";
import { useStore } from "../store";
import { Swatches, TypeGlyph } from "./Popovers";

export function Toolbar({ onBack, sidebarOpen, onToggleSidebar }: { onBack: () => void; sidebarOpen: boolean; onToggleSidebar: () => void }) {
  const paper = useStore((s) => s.paper)!;
  const scale = useStore((s) => s.scale);
  const tool = useStore((s) => s.tool);
  const colors = useStore((s) => s.colors);
  const currentPage = useStore((s) => s.currentPage);
  const numPages = useStore((s) => s.numPages);
  const canUndo = useStore((s) => s.undoStack.length > 0);
  const canRedo = useStore((s) => s.redoStack.length > 0);
  const chatCollapsed = useStore((s) => s.chatCollapsed);
  const hasAnnotations = useStore((s) => s.annotations.length > 0);
  const { setScale, setTool, setColor, jumpTo, undo, redo, set, notify } = useStore.getState();
  const [exporting, setExporting] = useState(false);
  const [titleDraft, setTitleDraft] = useState<string | null>(null); // null이 아니면 이름을 고치는 중
  const [pageInput, setPageInput] = useState("1");
  useEffect(() => setPageInput(String(currentPage + 1)), [currentPage]);

  const goPage = () => {
    const n = Math.min(numPages, Math.max(1, parseInt(pageInput, 10) || 1));
    setPageInput(String(n));
    jumpTo(n - 1);
  };

  const rename = async () => {
    const title = titleDraft?.trim();
    setTitleDraft(null);
    if (!title || title === paper.title) return;
    try {
      const updated = await api.patchPaper(paper.id, { title });
      // 그사이 다른 논문을 열었으면 건드리지 않는다.
      const current = useStore.getState().paper;
      if (current?.id === updated.id) {
        set({ paper: { ...current, title: updated.title } });
        document.title = `${updated.title} — ${APP_NAME}`;
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "이름을 바꾸지 못했습니다.");
    }
  };

  const exportPdf = async () => {
    setExporting(true);
    try {
      const { blob, filename } = await api.exportPdf(paper.id);
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = filename;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch (err) {
      notify(err instanceof Error ? err.message : "PDF를 내보내지 못했습니다.");
    } finally {
      setExporting(false);
    }
  };

  return (
    <header className="toolbar">
      <button className="icon" onClick={onBack} title="논문 목록으로" aria-label="논문 목록으로"><Icon name="chevronLeft" size={18} /></button>
      <button className={`icon${sidebarOpen ? " on" : ""}`} onClick={onToggleSidebar} title="목차, 주석, 검색" aria-label="목차, 주석, 검색"><Icon name="sidebar" /></button>
      {titleDraft === null ? (
        <>
          <div className="title" title={paper.title}>{paper.title}</div>
          <button className="icon" onClick={() => setTitleDraft(paper.title)} title="이름 바꾸기" aria-label="이름 바꾸기"><Icon name="pencil" /></button>
        </>
      ) : (
        <input
          className="title-input" autoFocus value={titleDraft} maxLength={300} aria-label="논문 이름"
          onFocus={(e) => e.target.select()} onChange={(e) => setTitleDraft(e.target.value)} onBlur={() => void rename()}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void rename(); else if (e.key === "Escape") { e.stopPropagation(); setTitleDraft(null); } }}
        />
      )}
      <div className="group">
        <button className="icon" onClick={() => jumpTo(Math.max(0, currentPage - 1))} title="이전 페이지" aria-label="이전 페이지"><Icon name="chevronLeft" /></button>
        <input className="page-input" value={pageInput} onChange={(e) => setPageInput(e.target.value)} onBlur={goPage} onKeyDown={(e) => e.key === "Enter" && goPage()} aria-label="페이지" />
        <span className="muted">/ {numPages}</span>
        <button className="icon" onClick={() => jumpTo(Math.min(numPages - 1, currentPage + 1))} title="다음 페이지" aria-label="다음 페이지"><Icon name="chevronRight" /></button>
      </div>
      <div className="group">
        <button className="icon" onClick={() => setScale(scale / 1.15)} title="축소" aria-label="축소"><Icon name="minus" /></button>
        <button className="zoom" onClick={() => setScale(1.25)} title="기본 크기로">{Math.round(scale * 100)}%</button>
        <button className="icon" onClick={() => setScale(scale * 1.15)} title="확대" aria-label="확대"><Icon name="plus" /></button>
      </div>
      <div className="group">
        {ANNOTATION_TYPES.map((t) => (
          <button key={t.type} className={`icon${tool === t.type ? " on" : ""}`} title={`${t.label} 도구 (켜 두면 선택할 때마다 주석)`} onClick={() => setTool(tool === t.type ? null : t.type)}>
            <TypeGlyph type={t.type} color={colors[t.type]} />
          </button>
        ))}
        {tool && <Swatches type={tool} value={colors[tool]} onPick={(c) => setColor(tool, c)} />}
      </div>
      <div className="group">
        <button className="icon" disabled={!canUndo} onClick={() => void undo()} title="실행 취소 (⌘Z)" aria-label="실행 취소"><Icon name="undo" /></button>
        <button className="icon" disabled={!canRedo} onClick={() => void redo()} title="다시 실행 (⇧⌘Z)" aria-label="다시 실행"><Icon name="redo" /></button>
      </div>
      <span className="grow" />
      <button className="icon" disabled={!hasAnnotations || exporting} onClick={() => void exportPdf()} title="주석 단 PDF 내보내기" aria-label="주석 단 PDF 내보내기"><Icon name="download" /></button>
      <button className="icon" onClick={() => set({ settingsOpen: true })} title="설정" aria-label="설정"><Icon name="settings" /></button>
      <button className={`icon${chatCollapsed ? "" : " on"}`} onClick={() => set({ chatCollapsed: !chatCollapsed })} title="채팅창 접기/펴기" aria-label="채팅창 접기/펴기"><Icon name="chat" /></button>
    </header>
  );
}
