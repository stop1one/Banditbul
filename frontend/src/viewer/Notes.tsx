import { useEffect, useRef, useState } from "react";
import type { Annotation } from "../api";
import { Icon } from "../icons";
import { useStore } from "../store";

const TAB = 26; // 접힌 포스트잇끼리 겹치지 않게 띄우는 간격(px)

/** 페이지 오른쪽 가장자리에 붙는 포스트잇. 누르면 펼쳐서 메모를 읽고 쓴다. */
export function NoteLayer({ annotations, scale, height }: { annotations: Annotation[]; scale: number; height: number }) {
  const openNote = useStore((s) => s.openNote);
  const items = annotations
    .filter((a) => a.type === "note" || a.note || a.id === openNote)
    .sort((a, b) => a.quads[0][1] - b.quads[0][1]);
  if (!items.length) return null;
  let last = -TAB;
  return (
    <div className="note-layer">
      {items.map((a) => {
        const top = Math.max(a.quads[0][1] * scale - 4, last + TAB);
        last = top;
        return a.id === openNote
          ? <NoteCard key={a.id} ann={a} top={Math.max(0, Math.min(top, height - 180))} />
          : (
            <button
              key={a.id} className="note-tab" style={{ top, background: a.color }} title={a.note || "메모"} aria-label="메모 펼치기"
              onClick={(e) => { e.stopPropagation(); useStore.getState().set({ openNote: a.id, activeAnnotation: null }); }}
            ><Icon name="note" size={13} /></button>
          );
      })}
    </div>
  );
}

function NoteCard({ ann, top }: { ann: Annotation; top: number }) {
  const [text, setText] = useState(ann.note);
  const textRef = useRef(text);
  textRef.current = text;
  const id = ann.id;
  const save = () => { if (textRef.current !== ann.note) void useStore.getState().updateAnnotation(id, { note: textRef.current }); };
  // 접을 때 저장한다. 표시 없는 메모가 비어 있으면 남길 것이 없으므로 지운다.
  // (개발 모드의 이중 실행에서는 아직 펼쳐진 상태이므로 건너뛴다.)
  useEffect(() => () => {
    window.setTimeout(() => {
      const store = useStore.getState();
      const current = store.annotations.find((a) => a.id === id);
      if (store.openNote === id || !current) return;
      if (current.type === "note" && !textRef.current.trim()) void store.removeAnnotation(id);
      else if (current.note !== textRef.current) void store.updateAnnotation(id, { note: textRef.current });
    }, 0);
  }, [id]);
  const close = () => useStore.getState().set({ openNote: null });
  const remove = () => {
    const store = useStore.getState();
    // 표시 없는 메모는 통째로 지우고, 형광펜 등에 붙은 메모는 메모만 비운다.
    if (ann.type === "note") void store.removeAnnotation(id);
    else { textRef.current = ""; if (ann.note) void store.updateAnnotation(id, { note: "" }); store.set({ openNote: null }); }
  };
  return (
    <div className="note-card" style={{ top, ["--note-color" as string]: ann.color }} onClick={(e) => e.stopPropagation()}>
      <header>
        <span className="grow">메모 · p.{ann.page_idx + 1}</span>
        <button className="icon" onClick={remove} title="메모 삭제" aria-label="메모 삭제"><Icon name="trash" size={13} /></button>
        <button className="icon" onClick={close} title="접기" aria-label="메모 접기"><Icon name="minus" size={14} /></button>
      </header>
      {ann.text && <div className="quote" title={ann.text}>{ann.text}</div>}
      <textarea
        autoFocus={!ann.note} value={text} placeholder="메모를 적으세요" rows={4}
        onChange={(e) => setText(e.target.value)} onBlur={save}
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } }}
      />
    </div>
  );
}
