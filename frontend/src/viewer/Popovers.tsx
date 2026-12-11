import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AnnotationType, MarkType } from "../api";
import { ANNOTATION_TYPES, PALETTES } from "../config";
import { Icon } from "../icons";
import { useStore } from "../store";

/** 화면 밖으로 나가지 않게 위치를 잡는 떠 있는 상자. */
function Floating({ x, y, children, className }: { x: number; y: number; children: React.ReactNode; className: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const box = ref.current!.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - box.width - 8)),
      top: y + box.height + 8 > window.innerHeight ? Math.max(8, y - box.height - 28) : y,
    });
  }, [x, y]);
  // mousedown을 막아 팝오버를 눌러도 PDF 선택이 풀리지 않게 한다.
  return (
    <div ref={ref} className={`popover ${className}`} style={pos} onMouseDown={(e) => { if (!(e.target as HTMLElement).closest("input,textarea")) e.preventDefault(); }} onClick={(e) => e.stopPropagation()}>
      {children}
    </div>
  );
}

export function TypeGlyph({ type, color }: { type: AnnotationType; color: string }) {
  if (type === "note") return <span className="type-glyph" style={{ color }}><Icon name="note" size={15} /></span>;
  const style: React.CSSProperties =
    type === "highlight" ? { background: color + "99" }
      : type === "underline" ? { borderBottom: `2px solid ${color}` }
        : { textDecoration: `line-through ${color} 2px` };
  return <span className="type-glyph" style={style}>가</span>;
}

const isDark = (color: string) => parseInt(color.slice(1, 3), 16) + parseInt(color.slice(3, 5), 16) + parseInt(color.slice(5, 7), 16) < 200;

/** 종류별 기본 색 + 사용자가 추가한 색 + 색 추가 버튼. */
export function Swatches({ type, value, onPick }: { type: AnnotationType; value: string; onPick: (color: string) => void }) {
  const mark: MarkType = type === "note" ? "highlight" : type; // 메모의 포스트잇은 형광펜 색을 쓴다
  const custom = useStore((s) => s.customColors[mark]);
  const pickerRef = useRef<HTMLInputElement>(null);
  const pickRef = useRef(onPick);
  pickRef.current = onPick;
  // 색 고르는 창을 닫을 때(change) 한 번만 반영한다. React의 onChange는 고르는 동안 계속 불린다.
  useEffect(() => {
    const input = pickerRef.current!;
    const onChange = () => { const color = input.value.toUpperCase(); useStore.getState().addCustomColor(mark, color); pickRef.current(color); };
    input.addEventListener("change", onChange);
    return () => input.removeEventListener("change", onChange);
  }, [mark]);
  const on = (color: string) => (value.toUpperCase() === color.toUpperCase() ? " on" : "");
  return (
    <div className="swatches">
      {PALETTES[mark].map((p) => (
        <button key={p.color} title={p.name} className={`swatch${on(p.color)}${isDark(p.color) ? " dark" : ""}`} style={{ background: p.color }} onClick={() => onPick(p.color)} />
      ))}
      {custom.map((color) => (
        <button
          key={color} title={`${color} (추가한 색 · 우클릭하면 목록에서 제거)`} className={`swatch${on(color)}${isDark(color) ? " dark" : ""}`} style={{ background: color }}
          onClick={() => onPick(color)} onContextMenu={(e) => { e.preventDefault(); useStore.getState().removeCustomColor(mark, color); }}
        />
      ))}
      <label className="swatch picker" title="다른 색 추가">
        <input ref={pickerRef} type="color" defaultValue={/^#[0-9a-f]{6}$/i.test(value) ? value : "#FFE23D"} aria-label="다른 색 추가" />
      </label>
    </div>
  );
}

/** 텍스트를 선택하면 뜨는 팝오버: 빠른 질문, 채팅에 추가, 주석 3종과 색. */
export function SelectionPopover() {
  const selection = useStore((s) => s.selection);
  const colors = useStore((s) => s.colors);
  const lastType = useStore((s) => s.lastType);
  const parse = useStore((s) => s.parse.status);
  const { annotate, ask, pinSelection, selectionChip } = useStore.getState();
  if (!selection) return null;
  const canAsk = parse === "done" && selection.located !== "pending";
  const quick = (text: string) => { const chip = selectionChip(); if (chip) { window.getSelection()?.removeAllRanges(); useStore.getState().setSelection(null); ask(text, [chip]); } };
  return (
    <Floating x={selection.anchor.x} y={selection.anchor.y + 8} className="selection-popover">
      <div className="row">
        <button disabled={!canAsk} onClick={() => quick("설명해 줘")}>설명해 줘</button>
        <button disabled={!canAsk} onClick={() => quick("번역해 줘")}>번역해 줘</button>
        <button disabled={parse !== "done"} onClick={pinSelection} title="⌘L">채팅에 추가</button>
        <button onClick={() => void annotate("note")} title="표시 없이 메모만 붙이기"><Icon name="note" size={14} />메모</button>
      </div>
      {parse !== "done" && <div className="hint">파싱이 끝나면 채팅에 쓸 수 있습니다.</div>}
      <div className="row">
        {ANNOTATION_TYPES.map((t) => (
          <button key={t.type} className={`icon${lastType === t.type ? " on" : ""}`} title={t.label} onClick={() => void annotate(t.type)}>
            <TypeGlyph type={t.type} color={colors[t.type]} />
          </button>
        ))}
        <span className="sep" />
        {/* 색을 누르면 마지막에 쓴 종류로 그 색의 주석을 만든다. */}
        <Swatches type={lastType} value={colors[lastType]} onPick={(c) => void annotate(lastType, c)} />
      </div>
    </Floating>
  );
}

/** 기존 주석을 클릭하면 뜨는 편집 팝오버. 메모는 페이지 오른쪽의 포스트잇에서 쓴다. */
export function AnnotationPopover() {
  const active = useStore((s) => s.activeAnnotation);
  const ann = useStore((s) => s.annotations.find((a) => a.id === active?.id));
  const parse = useStore((s) => s.parse.status);
  if (!active || !ann) return null;
  const { updateAnnotation, removeAnnotation, pinAnnotation, set } = useStore.getState();
  return (
    <Floating x={active.x} y={active.y + 10} className="annotation-popover">
      <div className="row">
        {ANNOTATION_TYPES.map((t) => (
          <button key={t.type} className={`icon${ann.type === t.type ? " on" : ""}`} title={t.label} onClick={() => ann.type !== t.type && void updateAnnotation(ann.id, { type: t.type })}>
            <TypeGlyph type={t.type} color={ann.color} />
          </button>
        ))}
        <span className="sep" />
        <Swatches type={ann.type} value={ann.color} onPick={(color) => color !== ann.color && void updateAnnotation(ann.id, { color })} />
      </div>
      <div className="row">
        <button onClick={() => set({ openNote: ann.id, activeAnnotation: null })}><Icon name="note" size={14} />{ann.note ? "메모 보기" : "메모"}</button>
        <button disabled={parse !== "done"} onClick={() => void pinAnnotation(ann)}>채팅에 추가</button>
        <span className="grow" />
        <button className="danger" onClick={() => void removeAnnotation(ann.id)}>삭제</button>
      </div>
    </Floating>
  );
}
