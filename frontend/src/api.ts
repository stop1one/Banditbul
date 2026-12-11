export type MarkType = "highlight" | "underline" | "strikethrough";
/** note는 표시 없이 메모만 붙인 주석이다. */
export type AnnotationType = MarkType | "note";
export type Quad = [number, number, number, number]; // PDF pt, 원점 왼쪽 위

export interface ParseStatus {
  status: "none" | "needs_confirm" | "queued" | "parsing" | "done" | "failed";
  progress?: string;
  error?: string;
  log_tail?: string;
  tier?: string;
  mineru_version?: string;
}
export interface ReadState { page?: number; offset?: number; scale?: number }
export interface Paper {
  id: string; title: string; filename: string; n_pages: number; added_at: string;
  read_state: ReadState; parse: ParseStatus; duplicate?: boolean;
}
export interface Annotation {
  id: string; paper_id: string; type: AnnotationType; color: string; page_idx: number;
  quads: Quad[]; text: string; note: string; block_ids: string[]; created_at: string; updated_at: string;
}
export type NewAnnotation = Pick<Annotation, "type" | "color" | "page_idx" | "quads" | "text"> & Partial<Pick<Annotation, "id" | "note" | "block_ids">>;
export interface BlockSummary {
  block_id: string; kind: "text" | "equation" | "table" | "image"; type: string;
  page_idx: number; bbox: Quad; preview: string; img_path: string;
}
export interface Section { section_id: string; title: string; level: number; page_idx: number; file: string }
export interface Chip { page_idx: number; text: string; quads: Quad[]; block_ids: string[]; kinds: string[] }
export interface LocateResult { status: "ok" | "fallback"; block_ids: string[]; blocks: BlockSummary[]; kinds: string[] }
export interface ChatSession { id: string; paper_id: string; title: string; created_at: string; updated_at: string }
export interface ChatMessage {
  id: string; role: "user" | "assistant"; content: string; chips: Chip[];
  provider: string; model: string; status: string; created_at: string;
}
export interface ModelInfo { id: string; label: string; efforts: string[] }
export interface AuthStatus {
  provider: string; installed: boolean; logged_in: boolean; email: string; plan: string; warning: string;
  login_in_progress: boolean; login_url: string; login_output: string; models: ModelInfo[];
}
export interface Settings {
  parse_tier: "standard" | "basic"; page_limit: number; web_search: boolean; provider: string;
  models: Record<string, string>; efforts: Record<string, string>;
}
export interface SettingsInfo {
  api_key_env_vars: string[];
  mineru: { installed: boolean; version: string; models_dir: string; models_bytes: number };
  data: { dir: string; bytes: number };
}
export type ChatEvent =
  | { type: "user_message"; message: ChatMessage; session: ChatSession }
  | { type: "text_delta"; text: string }
  | { type: "tool_activity"; label: string }
  | { type: "done"; message: ChatMessage }
  | { type: "stopped"; message: ChatMessage | null }
  | { type: "error"; kind: "cli_missing" | "not_logged_in" | "usage_limit" | "session_lost" | "other"; message: string; provider: string };

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      detail = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
    } catch { /* 본문이 JSON이 아님 */ }
    throw new ApiError(res.status, detail);
  }
  return res.json() as Promise<T>;
}

const json = (method: string, body?: unknown): RequestInit => ({
  method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
});

export const api = {
  papers: () => request<Paper[]>("/api/papers"),
  paper: (id: string) => request<Paper>(`/api/papers/${id}`),
  uploadFile: (file: File) => { const f = new FormData(); f.append("file", file); return request<Paper>("/api/papers", { method: "POST", body: f }); },
  uploadUrl: (url: string) => { const f = new FormData(); f.append("url", url); return request<Paper>("/api/papers", { method: "POST", body: f }); },
  patchPaper: (id: string, body: { title?: string; read_state?: ReadState }) => request<Paper>(`/api/papers/${id}`, json("PATCH", body)),
  deletePaper: (id: string) => request<{ ok: boolean }>(`/api/papers/${id}`, { method: "DELETE" }),
  pdfUrl: (id: string) => `/api/papers/${id}/pdf`,
  /** 주석을 써넣은 PDF 사본. 파일 이름은 서버가 정한 것을 쓴다. */
  exportPdf: async (id: string) => {
    const res = await fetch(`/api/papers/${id}/export`);
    if (!res.ok) {
      let detail = res.statusText;
      try { detail = String((await res.json()).detail ?? detail); } catch { /* 본문이 JSON이 아님 */ }
      throw new ApiError(res.status, detail);
    }
    const encoded = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get("Content-Disposition") ?? "")?.[1];
    return { blob: await res.blob(), filename: encoded ? decodeURIComponent(encoded) : "annotated.pdf" };
  },
  imageUrl: (id: string, imgPath: string) => `/api/papers/${id}/images/${encodeURIComponent(imgPath.split("/").pop() ?? "")}`,
  parseStatus: (id: string) => request<ParseStatus>(`/api/papers/${id}/parse`),
  reparse: (id: string) => request<ParseStatus>(`/api/papers/${id}/parse`, { method: "POST" }),
  cancelParse: (id: string) => request<ParseStatus>(`/api/papers/${id}/parse`, { method: "DELETE" }),
  locate: (id: string, body: { page_idx: number; rects: Quad[]; text: string }) => request<LocateResult>(`/api/papers/${id}/locate`, json("POST", body)),
  blocks: (id: string) => request<{ sections: Section[]; blocks: BlockSummary[] }>(`/api/papers/${id}/blocks`),
  annotations: (id: string) => request<Annotation[]>(`/api/papers/${id}/annotations`),
  createAnnotation: (id: string, body: NewAnnotation) => request<Annotation>(`/api/papers/${id}/annotations`, json("POST", body)),
  patchAnnotation: (id: string, body: Partial<Pick<Annotation, "type" | "color" | "note">>) => request<Annotation>(`/api/annotations/${id}`, json("PATCH", body)),
  deleteAnnotation: (id: string) => request<{ ok: boolean }>(`/api/annotations/${id}`, { method: "DELETE" }),
  sessions: (id: string) => request<ChatSession[]>(`/api/papers/${id}/sessions`),
  createSession: (id: string) => request<ChatSession & { messages: ChatMessage[] }>(`/api/papers/${id}/sessions`, json("POST", {})),
  session: (id: string) => request<ChatSession & { messages: ChatMessage[]; running: boolean }>(`/api/sessions/${id}`),
  renameSession: (id: string, title: string) => request<ChatSession>(`/api/sessions/${id}`, json("PATCH", { title })),
  deleteSession: (id: string) => request<{ ok: boolean }>(`/api/sessions/${id}`, { method: "DELETE" }),
  stop: (id: string) => request<{ stopped: boolean }>(`/api/sessions/${id}/stop`, { method: "POST" }),
  auth: (provider: string) => request<AuthStatus>(`/api/auth/${provider}`),
  login: (provider: string) => request<AuthStatus>(`/api/auth/${provider}/login`, { method: "POST" }),
  logout: (provider: string) => request<AuthStatus>(`/api/auth/${provider}/logout`, { method: "POST" }),
  settings: () => request<{ settings: Settings; info: SettingsInfo }>("/api/settings"),
  putSettings: (body: Partial<Settings>) => request<{ settings: Settings; info: SettingsInfo }>("/api/settings", json("PUT", body)),
};

export interface SendBody { text: string; chips: Chip[]; provider: string; model: string; effort: string; regenerate?: boolean }

/** 메시지를 보내고 SSE 스트림을 이벤트 단위로 넘겨준다. */
export async function streamMessage(sessionId: string, body: SendBody, onEvent: (ev: ChatEvent) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch(`/api/sessions/${sessionId}/messages`, { ...json("POST", body), signal });
  if (!res.ok || !res.body) {
    let detail = res.statusText;
    try { detail = (await res.json()).detail ?? detail; } catch { /* noop */ }
    throw new ApiError(res.status, String(detail));
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut: number;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      for (const line of frame.split("\n")) {
        if (line.startsWith("data: ")) onEvent(JSON.parse(line.slice(6)) as ChatEvent);
      }
    }
  }
}
