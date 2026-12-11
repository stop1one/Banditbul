import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Paper } from "../api";
import { APP_NAME } from "../config";
import { Icon } from "../icons";
import { Brand, Logo } from "../Logo";
import { useStore } from "../store";

export const PARSE_LABEL: Record<string, string> = {
  none: "파싱 안 함", needs_confirm: "파싱 확인 필요", queued: "대기 중", parsing: "파싱 중", done: "준비됨", failed: "파싱 실패",
};

export function Library({ onOpen }: { onOpen: (id: string) => void }) {
  const [papers, setPapers] = useState<Paper[] | null>(null);
  const [busy, setBusy] = useState("");
  const [url, setUrl] = useState("");
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const notify = useStore((s) => s.notify);
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null);

  const refresh = useCallback(() => api.papers().then(setPapers).catch(() => notify("서버에 연결할 수 없습니다.")), [notify]);
  useEffect(() => { void refresh(); }, [refresh]);
  // 파싱 중인 논문이 있으면 상태를 주기적으로 갱신한다.
  const active = papers?.some((p) => p.parse.status === "queued" || p.parse.status === "parsing");
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => void refresh(), 2000);
    return () => window.clearInterval(timer);
  }, [active, refresh]);

  const addFiles = async (files: File[]) => {
    const pdfs = files.filter((f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf"));
    if (!pdfs.length) { notify("PDF 파일만 추가할 수 있습니다."); return; }
    for (const [i, file] of pdfs.entries()) {
      setBusy(`올리는 중 (${i + 1}/${pdfs.length}): ${file.name}`);
      try {
        const paper = await api.uploadFile(file);
        if (paper.duplicate) notify(`이미 있는 논문입니다: ${paper.title}`);
      } catch (err) { notify(`${file.name}: ${(err as Error).message}`); }
    }
    setBusy("");
    void refresh();
  };
  const addUrl = async () => {
    if (!url.trim()) return;
    setBusy("URL에서 내려받는 중…");
    try {
      const paper = await api.uploadUrl(url.trim());
      if (paper.duplicate) notify(`이미 있는 논문입니다: ${paper.title}`);
      setUrl("");
    } catch (err) { notify((err as Error).message); }
    setBusy("");
    void refresh();
  };
  const remove = async (paper: Paper) => {
    if (!window.confirm(`"${paper.title}"을(를) 삭제할까요?\nPDF, 주석, 대화 기록, 파싱 결과가 모두 지워집니다.`)) return;
    await api.deletePaper(paper.id).catch((err) => notify((err as Error).message));
    void refresh();
  };

  const rename = async () => {
    const target = editing;
    setEditing(null);
    const title = target?.title.trim();
    if (!target || !title || title === papers?.find((p) => p.id === target.id)?.title) return;
    try {
      const updated = await api.patchPaper(target.id, { title });
      setPapers((prev) => prev?.map((p) => (p.id === updated.id ? { ...p, title: updated.title } : p)) ?? prev);
    } catch (err) { notify((err as Error).message); }
  };

  return (
    <div
      className={`library${dragging ? " dragging" : ""}`}
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => { e.preventDefault(); setDragging(false); void addFiles([...e.dataTransfer.files]); }}
    >
      <header className="topbar">
        <Brand />
        <span className="grow" />
        <button className="ghost" onClick={() => useStore.getState().set({ settingsOpen: true })}><Icon name="settings" />설정</button>
      </header>
      <section className="hero">
        <Logo size={64} />
        <h1>{APP_NAME}</h1>
      <div className="add-row">
        <button className="primary" onClick={() => fileRef.current?.click()} disabled={!!busy}>PDF 추가</button>
        <input ref={fileRef} type="file" accept="application/pdf,.pdf" multiple hidden onChange={(e) => { void addFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
        <input className="url" placeholder="또는 PDF URL / arXiv 주소 붙여넣기" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void addUrl()} disabled={!!busy} />
        <button onClick={() => void addUrl()} disabled={!!busy || !url.trim()}>가져오기</button>
      </div>
      {busy && <div className="muted busy"><span className="spinner" />{busy}</div>}
      </section>
      <div className="library-body">
      {papers && papers.length === 0 && !busy && (
        <div className="empty big">
          <p><b>아직 논문이 없습니다.</b></p>
          <p>PDF 파일을 이 창에 끌어다 놓거나 "PDF 추가"를 누르세요.</p>
        </div>
      )}
      {papers && papers.length > 0 && <h2 className="section-title">내 논문 <span className="muted">{papers.length}편</span></h2>}
      <ul className="papers">
        {papers?.map((p) => (
          <li key={p.id} onClick={() => onOpen(p.id)}>
            {editing?.id === p.id ? (
              <input
                className="title-edit" autoFocus value={editing.title} maxLength={300} aria-label="논문 이름"
                onFocus={(e) => e.target.select()} onClick={(e) => e.stopPropagation()}
                onChange={(e) => setEditing({ id: p.id, title: e.target.value })} onBlur={() => void rename()}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void rename(); else if (e.key === "Escape") setEditing(null); }}
              />
            ) : <div className="paper-title">{p.title}</div>}
            <div className="paper-meta">
              <span className="muted">{p.n_pages}쪽 · {new Date(p.added_at).toLocaleDateString("ko-KR")}</span>
              <span className={`badge ${p.parse.status}`}>
                {(p.parse.status === "parsing" || p.parse.status === "queued") && <span className="spinner" />}
                {PARSE_LABEL[p.parse.status]}{p.parse.status === "parsing" && p.parse.progress ? ` · ${p.parse.progress}` : ""}
              </span>
            </div>
            {editing?.id !== p.id && (
              <div className="paper-actions">
                <button className="icon" title="이름 바꾸기" aria-label="이름 바꾸기" onClick={(e) => { e.stopPropagation(); setEditing({ id: p.id, title: p.title }); }}><Icon name="pencil" /></button>
                <button className="icon danger" title="삭제" aria-label="삭제" onClick={(e) => { e.stopPropagation(); void remove(p); }}><Icon name="trash" /></button>
              </div>
            )}
          </li>
        ))}
      </ul>
      </div>
    </div>
  );
}
