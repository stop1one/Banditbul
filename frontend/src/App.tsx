import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { ChatPanel } from "./chat/ChatPanel";
import { APP_NAME } from "./config";
import { Library } from "./library/Library";
import { Settings } from "./settings/Settings";
import { useStore } from "./store";
import { PdfViewer } from "./viewer/PdfViewer";
import { AnnotationPopover, SelectionPopover } from "./viewer/Popovers";
import { Sidebar } from "./viewer/Sidebar";
import { Toolbar } from "./viewer/Toolbar";

const paperIdFromHash = () => window.location.hash.match(/^#\/paper\/([0-9a-f]{32})$/)?.[1] ?? "";

export function App() {
  const [paperId, setPaperId] = useState(paperIdFromHash);
  const paper = useStore((s) => s.paper);
  const settingsOpen = useStore((s) => s.settingsOpen);
  const toast = useStore((s) => s.toast);

  useEffect(() => {
    const onHash = () => setPaperId(paperIdFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    const { openPaper, closePaper, notify } = useStore.getState();
    if (!paperId) { closePaper(); document.title = APP_NAME; return; }
    let cancelled = false;
    api.paper(paperId).then((p) => { if (!cancelled) { document.title = `${p.title} — ${APP_NAME}`; return openPaper(p); } })
      .catch(() => { notify("논문을 열 수 없습니다."); window.location.hash = ""; });
    return () => { cancelled = true; };
  }, [paperId]);

  return (
    <>
      {paperId && paper?.id === paperId ? <Reader /> : paperId ? <div className="viewer-empty">불러오는 중…</div> : <Library onOpen={(id) => { window.location.hash = `#/paper/${id}`; }} />}
      {settingsOpen && <Settings />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}

function Reader() {
  const paper = useStore((s) => s.paper)!;
  const parseStatus = useStore((s) => s.parse.status);
  const chatCollapsed = useStore((s) => s.chatCollapsed);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [chatWidth, setChatWidth] = useState(() => Number(localStorage.getItem("banditbul.chatWidth")) || 440);
  const dragging = useRef(false);

  // 파싱이 끝날 때까지 상태를 확인한다.
  useEffect(() => {
    if (parseStatus !== "queued" && parseStatus !== "parsing") return;
    const timer = window.setInterval(() => {
      void api.parseStatus(paper.id).then((st) => { if (useStore.getState().paper?.id === paper.id) void useStore.getState().setParse(st); }).catch(() => {});
    }, 1500);
    return () => window.clearInterval(timer);
  }, [paper.id, parseStatus]);

  // 단축키: 실행 취소/다시 실행, Esc
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest("input, textarea, select");
      const store = useStore.getState();
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !typing) {
        e.preventDefault();
        void (e.shiftKey ? store.redo() : store.undo());
      } else if (e.key === "Escape" && !store.settingsOpen) {
        window.getSelection()?.removeAllRanges();
        store.set({ selection: null, activeAnnotation: null, tool: null, openNote: null });
      } else if ((e.metaKey || e.ctrlKey) && (e.key === "=" || e.key === "+" || e.key === "-") && !typing) {
        e.preventDefault();
        store.setScale(store.scale * (e.key === "-" ? 1 / 1.15 : 1.15));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 뷰어와 채팅창 사이 경계 드래그
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragging.current) return;
      setChatWidth(Math.min(window.innerWidth - 360, Math.max(300, window.innerWidth - e.clientX)));
    };
    const onUp = () => {
      if (!dragging.current) return;
      dragging.current = false;
      document.body.classList.remove("resizing");
      setChatWidth((w) => { localStorage.setItem("banditbul.chatWidth", String(w)); return w; });
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
  }, []);

  return (
    <div className="reader">
      <Toolbar onBack={() => { window.location.hash = ""; }} sidebarOpen={sidebarOpen} onToggleSidebar={() => setSidebarOpen(!sidebarOpen)} />
      <div className="reader-body">
        {sidebarOpen && <Sidebar />}
        <main className="viewer"><PdfViewer /></main>
        {!chatCollapsed && (
          <>
            <div className="splitter" onMouseDown={(e) => { e.preventDefault(); dragging.current = true; document.body.classList.add("resizing"); }} title="드래그해서 폭 조절" />
            <div className="chat-wrap" style={{ width: chatWidth }}><ChatPanel /></div>
          </>
        )}
      </div>
      <SelectionPopover />
      <AnnotationPopover />
    </div>
  );
}
