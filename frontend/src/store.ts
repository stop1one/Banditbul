import { create } from "zustand";
import { api, type Annotation, type AnnotationType, type BlockSummary, type MarkType, type Chip, type NewAnnotation, type Paper, type ParseStatus, type Quad, type Section } from "./api";
import { MAX_CUSTOM_COLORS, NOTE_COLOR, PALETTES } from "./config";

export interface SelectionPart { page_idx: number; quads: Quad[] }
export interface PdfSelection {
  parts: SelectionPart[];
  text: string;
  anchor: { x: number; y: number }; // 팝오버 위치(화면 좌표)
  located: "pending" | "ok" | "fallback" | "unparsed";
  block_ids: string[];
  kinds: string[];
}
export interface Jump { page_idx: number; quads?: Quad[]; nonce: number }
export interface ChatAction { text: string; chips: Chip[]; nonce: number }
export interface TocItem { title: string; level: number; page_idx: number }

// 실행 취소 단위. 여러 페이지에 걸친 주석은 한 묶음으로 취소된다.
type Op =
  | { kind: "create"; items: Annotation[] }
  | { kind: "delete"; items: Annotation[] }
  | { kind: "update"; before: Annotation; after: Annotation };

const COLOR_KEY = "banditbul.colors";
const TYPE_KEY = "banditbul.lastType";
const CUSTOM_KEY = "banditbul.customColors";
const MARKS: MarkType[] = ["highlight", "underline", "strikethrough"];
const defaultColors: Record<MarkType, string> = { highlight: PALETTES.highlight[0].color, underline: PALETTES.underline[0].color, strikethrough: PALETTES.strikethrough[0].color };
const isMark = (type: string | null): type is MarkType => MARKS.includes(type as MarkType);

function loadCustom(): Record<MarkType, string[]> {
  const empty = { highlight: [], underline: [], strikethrough: [] };
  try { return { ...empty, ...JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? "{}") }; } catch { return empty; }
}

function loadColors(): Record<MarkType, string> {
  try { return { ...defaultColors, ...JSON.parse(localStorage.getItem(COLOR_KEY) ?? "{}") }; } catch { return defaultColors; }
}

interface ReaderState {
  paper: Paper | null;
  parse: ParseStatus;
  sections: Section[];
  figureBlocks: BlockSummary[];
  pdfToc: TocItem[];
  numPages: number;
  currentPage: number;
  scale: number;
  annotations: Annotation[];
  undoStack: Op[];
  redoStack: Op[];
  tool: MarkType | null;
  colors: Record<MarkType, string>;
  customColors: Record<MarkType, string[]>; // 사용자가 추가한 색(종류별)
  lastType: MarkType;
  openNote: string | null; // 펼쳐 놓은 메모(주석 id)
  selection: PdfSelection | null;
  pinned: Chip[];
  jump: Jump | null;
  chatAction: ChatAction | null;
  searchQuery: string;
  activeAnnotation: { id: string; x: number; y: number } | null;
  chatCollapsed: boolean;
  settingsOpen: boolean;
  toast: string;

  openPaper: (paper: Paper) => Promise<void>;
  closePaper: () => void;
  setParse: (parse: ParseStatus) => Promise<void>;
  setScale: (scale: number) => void;
  setTool: (tool: MarkType | null) => void;
  setColor: (type: MarkType, color: string) => void;
  addCustomColor: (type: MarkType, color: string) => void;
  removeCustomColor: (type: MarkType, color: string) => void;
  setSelection: (sel: PdfSelection | null) => void;
  selectionChip: () => Chip | null;
  pinSelection: () => void;
  pinChip: (chip: Chip) => void;
  pinAnnotation: (ann: Annotation) => Promise<void>;
  unpin: (index: number) => void;
  clearChips: () => void;
  jumpTo: (page_idx: number, quads?: Quad[]) => void;
  ask: (text: string, chips: Chip[]) => void;
  annotate: (type: AnnotationType, color?: string) => Promise<void>;
  updateAnnotation: (id: string, patch: Partial<Pick<Annotation, "type" | "color" | "note">>) => Promise<void>;
  removeAnnotation: (id: string) => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  set: (patch: Partial<ReaderState>) => void;
  notify: (message: string) => void;
}

let nonce = 0;
let toastTimer = 0;

export const useStore = create<ReaderState>((set, get) => ({
  paper: null, parse: { status: "none" }, sections: [], figureBlocks: [], pdfToc: [], numPages: 0, currentPage: 0,
  scale: 1.25, annotations: [], undoStack: [], redoStack: [], tool: null, colors: loadColors(),
  customColors: loadCustom(), openNote: null,
  lastType: isMark(localStorage.getItem(TYPE_KEY)) ? (localStorage.getItem(TYPE_KEY) as MarkType) : "highlight",
  selection: null, pinned: [], jump: null, chatAction: null, searchQuery: "", activeAnnotation: null,
  chatCollapsed: false, settingsOpen: false, toast: "",

  set: (patch) => set(patch),
  notify: (message) => {
    set({ toast: message });
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => set({ toast: "" }), 4000);
  },

  openPaper: async (paper) => {
    set({
      paper, parse: paper.parse, annotations: [], undoStack: [], redoStack: [], selection: null, pinned: [], sections: [],
      figureBlocks: [], pdfToc: [], jump: null, chatAction: null, searchQuery: "", activeAnnotation: null, tool: null, openNote: null,
      scale: paper.read_state.scale ?? 1.25, currentPage: paper.read_state.page ?? 0, numPages: paper.n_pages,
    });
    set({ annotations: await api.annotations(paper.id) });
    await get().setParse(paper.parse);
  },
  closePaper: () => set({ paper: null, selection: null, pinned: [], activeAnnotation: null, openNote: null }),

  setParse: async (parse) => {
    const { paper, parse: prev, sections } = get();
    set({ parse });
    if (paper && parse.status === "done" && (prev.status !== "done" || sections.length === 0)) {
      try {
        const { sections: secs, blocks } = await api.blocks(paper.id);
        if (get().paper?.id === paper.id) set({ sections: secs, figureBlocks: blocks });
      } catch { /* 인덱스가 아직 없으면 다음 폴링에서 다시 시도 */ }
    }
  },

  setScale: (scale) => set({ scale: Math.min(4, Math.max(0.5, Math.round(scale * 100) / 100)) }),
  setTool: (tool) => set({ tool, selection: null }),
  setColor: (type, color) => {
    const colors = { ...get().colors, [type]: color };
    localStorage.setItem(COLOR_KEY, JSON.stringify(colors));
    set({ colors });
  },
  addCustomColor: (type, color) => {
    const known = [...PALETTES[type].map((p) => p.color.toUpperCase()), ...get().customColors[type]];
    if (known.includes(color)) return;
    const customColors = { ...get().customColors, [type]: [...get().customColors[type], color].slice(-MAX_CUSTOM_COLORS) };
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(customColors));
    set({ customColors });
  },
  removeCustomColor: (type, color) => {
    const customColors = { ...get().customColors, [type]: get().customColors[type].filter((c) => c !== color) };
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(customColors));
    set({ customColors });
  },

  setSelection: (selection) => set({ selection }),
  selectionChip: () => {
    const sel = get().selection;
    if (!sel || sel.parts.length === 0) return null;
    return { page_idx: sel.parts[0].page_idx, text: sel.text, quads: sel.parts[0].quads, block_ids: sel.block_ids, kinds: sel.kinds };
  },
  pinSelection: () => {
    const chip = get().selectionChip();
    if (!chip) return;
    window.getSelection()?.removeAllRanges();
    set({ pinned: [...get().pinned, chip], selection: null, chatCollapsed: false });
  },
  pinChip: (chip) => set({ pinned: [...get().pinned, chip], chatCollapsed: false }),
  pinAnnotation: async (ann) => {
    const paper = get().paper;
    let chip: Chip = { page_idx: ann.page_idx, text: ann.text, quads: ann.quads, block_ids: ann.block_ids, kinds: [] };
    if (paper && get().parse.status === "done") {
      // 파싱 전에 만든 주석은 블록 정보가 없으므로 지금 찾는다.
      try {
        const res = await api.locate(paper.id, { page_idx: ann.page_idx, rects: ann.quads, text: ann.text });
        chip = { ...chip, block_ids: res.block_ids, kinds: res.kinds };
      } catch { /* 찾지 못하면 선택 문자열만 쓴다 */ }
    }
    set({ pinned: [...get().pinned, chip], activeAnnotation: null, chatCollapsed: false });
  },
  unpin: (index) => set({ pinned: get().pinned.filter((_, i) => i !== index) }),
  clearChips: () => { window.getSelection()?.removeAllRanges(); set({ pinned: [], selection: null }); },

  jumpTo: (page_idx, quads) => set({ jump: { page_idx, quads, nonce: ++nonce } }),
  ask: (text, chips) => set({ chatAction: { text, chips, nonce: ++nonce }, chatCollapsed: false }),

  annotate: async (type, color) => {
    const { paper, selection, colors } = get();
    if (!paper || !selection) return;
    const useColor = isMark(type) ? color ?? colors[type] : NOTE_COLOR;
    if (color && isMark(type)) get().setColor(type, color);
    if (isMark(type)) localStorage.setItem(TYPE_KEY, type);
    // 메모는 선택이 여러 페이지에 걸쳐도 포스트잇 하나만 만든다.
    const drafts: NewAnnotation[] = (isMark(type) ? selection.parts : selection.parts.slice(0, 1)).map((p) => ({
      type, color: useColor, page_idx: p.page_idx, quads: p.quads, text: selection.text, block_ids: selection.block_ids,
    }));
    window.getSelection()?.removeAllRanges();
    set(isMark(type) ? { selection: null, lastType: type } : { selection: null });
    const items = await Promise.all(drafts.map((d) => api.createAnnotation(paper.id, d)));
    if (!isMark(type)) set({ openNote: items[0]?.id ?? null });
    set({ annotations: sorted([...get().annotations, ...items]), undoStack: [...get().undoStack, { kind: "create", items }], redoStack: [] });
  },
  updateAnnotation: async (id, patch) => {
    const before = get().annotations.find((a) => a.id === id);
    if (!before) return;
    const after = await api.patchAnnotation(id, patch);
    if (patch.color && isMark(after.type)) get().setColor(after.type, patch.color);
    set({ annotations: get().annotations.map((a) => (a.id === id ? after : a)), undoStack: [...get().undoStack, { kind: "update", before, after }], redoStack: [] });
  },
  removeAnnotation: async (id) => {
    const item = get().annotations.find((a) => a.id === id);
    if (!item) return;
    await api.deleteAnnotation(id);
    set({ annotations: get().annotations.filter((a) => a.id !== id), activeAnnotation: null, openNote: get().openNote === id ? null : get().openNote, undoStack: [...get().undoStack, { kind: "delete", items: [item] }], redoStack: [] });
  },
  undo: async () => {
    const op = get().undoStack.at(-1);
    if (!op) return;
    set({ undoStack: get().undoStack.slice(0, -1), activeAnnotation: null });
    await apply(invert(op), set, get);
    set({ redoStack: [...get().redoStack, op] });
  },
  redo: async () => {
    const op = get().redoStack.at(-1);
    if (!op) return;
    set({ redoStack: get().redoStack.slice(0, -1), activeAnnotation: null });
    await apply(op, set, get);
    set({ undoStack: [...get().undoStack, op] });
  },
}));

const sorted = (list: Annotation[]) => [...list].sort((a, b) => a.page_idx - b.page_idx || (a.quads[0]?.[1] ?? 0) - (b.quads[0]?.[1] ?? 0));

function invert(op: Op): Op {
  if (op.kind === "create") return { kind: "delete", items: op.items };
  if (op.kind === "delete") return { kind: "create", items: op.items };
  return { kind: "update", before: op.after, after: op.before };
}

async function apply(op: Op, set: (p: Partial<ReaderState>) => void, get: () => ReaderState): Promise<void> {
  const paper = get().paper;
  if (!paper) return;
  if (op.kind === "create") {
    // 같은 id로 되살려서 이후의 취소/다시 실행이 같은 주석을 가리키게 한다.
    await Promise.all(op.items.map((a) => api.createAnnotation(paper.id, { id: a.id, type: a.type, color: a.color, page_idx: a.page_idx, quads: a.quads, text: a.text, note: a.note, block_ids: a.block_ids })));
    set({ annotations: sorted([...get().annotations, ...op.items]) });
  } else if (op.kind === "delete") {
    await Promise.all(op.items.map((a) => api.deleteAnnotation(a.id)));
    const ids = new Set(op.items.map((a) => a.id));
    set({ annotations: get().annotations.filter((a) => !ids.has(a.id)) });
  } else {
    const { type, color, note } = op.after;
    await api.patchAnnotation(op.after.id, { type, color, note });
    set({ annotations: get().annotations.map((a) => (a.id === op.after.id ? op.after : a)) });
  }
}
