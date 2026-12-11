import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, streamMessage, type AuthStatus, type ChatEvent, type ChatMessage, type ChatSession, type Chip, type Settings } from "../api";
import { PROVIDER_LABELS } from "../config";
import { Icon } from "../icons";
import { Logo } from "../Logo";
import { useStore } from "../store";
import { KIND_LABEL } from "../viewer/PageView";
import { Markdown } from "./Markdown";

type ChatError = Extract<ChatEvent, { type: "error" }>;
const PROVIDERS = ["claude", "codex"];
const KIND_ICON: Record<string, string> = { equation: "sigma", image: "image", table: "table" };

export function ChatPanel() {
  const paper = useStore((s) => s.paper)!;
  const parse = useStore((s) => s.parse);
  const selection = useStore((s) => s.selection);
  const pinned = useStore((s) => s.pinned);
  const chatAction = useStore((s) => s.chatAction);
  const settingsOpen = useStore((s) => s.settingsOpen);

  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [sessionId, setSessionId] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [stream, setStream] = useState<{ text: string; activity: string } | null>(null);
  const [error, setError] = useState<ChatError | null>(null);
  const [auth, setAuth] = useState<Record<string, AuthStatus>>({});
  const [settings, setSettings] = useState<Settings | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  const sessionKey = `banditbul.session.${paper.id}`;

  // 세션 목록과 마지막으로 쓰던 세션
  useEffect(() => {
    let cancelled = false;
    setSessions([]); setSessionId(""); setMessages([]); setError(null);
    api.sessions(paper.id).then((list) => {
      if (cancelled) return;
      setSessions(list);
      const saved = localStorage.getItem(sessionKey);
      setSessionId(list.find((s) => s.id === saved)?.id ?? list[0]?.id ?? "");
    });
    return () => { cancelled = true; abortRef.current?.abort(); };
  }, [paper.id, sessionKey]);

  useEffect(() => {
    if (!sessionId) { setMessages([]); return; }
    localStorage.setItem(sessionKey, sessionId);
    let cancelled = false;
    api.session(sessionId).then((s) => { if (!cancelled) setMessages(s.messages); }).catch(() => {});
    return () => { cancelled = true; };
  }, [sessionId, sessionKey]);

  // 로그인 상태와 모델 목록(앱 시작 시, 설정 화면을 닫을 때 다시 확인)
  useEffect(() => {
    if (settingsOpen) return;
    api.settings().then((r) => setSettings(r.settings)).catch(() => {});
    for (const p of PROVIDERS) api.auth(p).then((a) => setAuth((prev) => ({ ...prev, [p]: a }))).catch(() => {});
  }, [settingsOpen]);

  useEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, stream]);

  const provider = settings?.provider ?? "claude";
  const model = settings?.models[provider] ?? "";
  const effort = settings?.efforts[provider] ?? "";
  const models = auth[provider]?.models ?? [{ id: "", label: "기본 모델", efforts: [] }];
  const efforts = models.find((m) => m.id === model)?.efforts ?? [];
  const change = (patch: Partial<Settings>) => {
    if (!settings) return;
    const next = { ...settings, ...patch };
    setSettings(next);
    void api.putSettings(patch).catch(() => {});
  };

  const busy = stream !== null;
  const parsed = parse.status === "done";

  const send = useCallback(async (text: string, chips: Chip[], opts: { regenerate?: boolean; provider?: string } = {}) => {
    if (abortRef.current || !settings) return;
    const useProvider = opts.provider ?? settings.provider;
    let id = sessionId;
    try {
      if (!id) {
        const created = await api.createSession(paper.id);
        id = created.id;
        setSessions((prev) => [created, ...prev]);
        setSessionId(id);
      }
    } catch (err) {
      setError({ type: "error", kind: "other", message: String((err as Error).message), provider: useProvider });
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setError(null);
    setStream({ text: "", activity: "" });
    stick.current = true;
    if (opts.regenerate) setMessages((prev) => { const copy = [...prev]; while (copy.at(-1)?.role === "assistant") copy.pop(); return copy; });
    try {
      await streamMessage(id, {
        text, chips, provider: useProvider, model: settings.models[useProvider] ?? "", effort: settings.efforts[useProvider] ?? "", regenerate: opts.regenerate,
      }, (ev) => {
        if (ev.type === "user_message") {
          if (!opts.regenerate) setMessages((prev) => [...prev, ev.message]);
          setSessions((prev) => prev.map((s) => (s.id === ev.session.id ? { ...s, title: ev.session.title } : s)));
        } else if (ev.type === "text_delta") setStream((s) => ({ text: (s?.text ?? "") + ev.text, activity: "" }));
        else if (ev.type === "tool_activity") setStream((s) => ({ text: s?.text ?? "", activity: ev.label }));
        else if (ev.type === "done") setMessages((prev) => [...prev, ev.message]);
        else if (ev.type === "stopped") { if (ev.message) setMessages((prev) => [...prev, ev.message!]); }
        else if (ev.type === "error") setError(ev);
      }, controller.signal);
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        const message = err instanceof ApiError ? err.message : `서버에 연결할 수 없습니다: ${(err as Error).message}`;
        setError({ type: "error", kind: "other", message, provider: useProvider });
      }
    } finally {
      abortRef.current = null;
      setStream(null);
    }
  }, [paper.id, sessionId, settings]);

  const stop = async () => {
    if (!sessionId) return;
    // 서버가 지금까지 받은 답변을 저장하고 "stopped" 이벤트로 스트림을 끝낸다.
    await api.stop(sessionId).catch(() => abortRef.current?.abort());
  };

  const submit = () => {
    const { selectionChip, clearChips } = useStore.getState();
    const transient = selectionChip();
    const chips = [...pinned, ...(transient ? [transient] : [])];
    const text = draft.trim();
    if ((!text && chips.length === 0) || busy || !parsed || selection?.located === "pending") return;
    setDraft("");
    clearChips();
    void send(text, chips);
  };

  // 선택 팝오버의 빠른 동작("설명해 줘", "번역해 줘")
  const handled = useRef(0);
  useEffect(() => {
    if (!chatAction || chatAction.nonce === handled.current || !settings) return;
    handled.current = chatAction.nonce;
    void send(chatAction.text, chatAction.chips);
  }, [chatAction, send, settings]);

  // ⌘L: 선택을 채팅에 고정하고 입력창으로 이동
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "l") {
        e.preventDefault();
        useStore.getState().pinSelection();
        useStore.getState().set({ chatCollapsed: false });
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const newSession = async () => {
    const created = await api.createSession(paper.id);
    setSessions((prev) => [created, ...prev]);
    setSessionId(created.id);
    setError(null);
  };
  const rename = async () => {
    const current = sessions.find((s) => s.id === sessionId);
    const title = current && window.prompt("세션 이름", current.title);
    if (!current || !title?.trim()) return;
    const updated = await api.renameSession(current.id, title.trim());
    setSessions((prev) => prev.map((s) => (s.id === updated.id ? { ...s, title: updated.title } : s)));
  };
  const remove = async () => {
    const current = sessions.find((s) => s.id === sessionId);
    if (!current || !window.confirm(`"${current.title}" 세션을 삭제할까요? 대화 기록이 지워집니다.`)) return;
    await api.deleteSession(current.id);
    const rest = sessions.filter((s) => s.id !== current.id);
    setSessions(rest);
    setSessionId(rest[0]?.id ?? "");
  };

  const transient = selection ? useStore.getState().selectionChip() : null;
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  const other = PROVIDERS.find((p) => p !== (error?.provider ?? provider))!;
  const lastUser = [...messages].reverse().find((m) => m.role === "user");

  return (
    <section className="chat">
      <div className="chat-head">
        <select value={sessionId} onChange={(e) => setSessionId(e.target.value)} disabled={busy} aria-label="채팅 세션">
          {sessions.length === 0 && <option value="">새 대화</option>}
          {sessions.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
        </select>
        <button className="icon" onClick={() => void newSession()} disabled={busy} title="새 세션" aria-label="새 세션"><Icon name="plus" /></button>
        <button className="icon" onClick={() => void rename()} disabled={busy || !sessionId} title="이름 변경" aria-label="이름 변경"><Icon name="pencil" /></button>
        <button className="icon danger" onClick={() => void remove()} disabled={busy || !sessionId} title="세션 삭제" aria-label="세션 삭제"><Icon name="trash" /></button>
      </div>

      <div className="chat-list" ref={listRef} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}>
        {messages.length === 0 && !busy && (
          <div className="empty">
            <Logo size={40} />
            <p><b>논문에 대해 물어보세요.</b></p>
            <p>PDF에서 텍스트를 선택하면 이 입력창 위에 칩으로 붙습니다. 수식, 그림, 표는 그 위에 마우스를 올리면 나타나는 <b>＋</b> 버튼으로 추가할 수 있습니다.</p>
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`msg ${m.role}`}>
            {m.role === "user" ? (
              <>
                {m.chips.length > 0 && <div className="chips">{m.chips.map((c, i) => <ChipView key={i} chip={c} />)}</div>}
                {m.content && <div className="bubble">{m.content}</div>}
              </>
            ) : (
              <>
                <Markdown text={m.content} />
                <div className="msg-foot">
                  <span className="muted">{PROVIDER_LABELS[m.provider] ?? m.provider}{m.model ? ` · ${m.model}` : ""}{m.status === "stopped" ? " · 중지됨" : ""}</span>
                  <CopyButton text={m.content} />
                  {m.id === lastAssistant?.id && !busy && <button className="icon" onClick={() => void send("", [], { regenerate: true })} title="다시 생성" aria-label="다시 생성"><Icon name="refresh" size={14} /></button>}
                </div>
              </>
            )}
          </div>
        ))}
        {stream && (
          <div className="msg assistant">
            {stream.text && <Markdown text={stream.text} />}
            <div className="activity"><span className="firefly" />{stream.activity || (stream.text ? "작성 중" : "생각하는 중")}</div>
          </div>
        )}
        {error && (
          <div className="chat-error">
            <b>{ERROR_TITLE[error.kind].replace("{p}", PROVIDER_LABELS[error.provider] ?? error.provider)}</b>
            <div className="detail">{error.message}</div>
            <div className="row">
              {(error.kind === "not_logged_in" || error.kind === "cli_missing") && <button onClick={() => useStore.getState().set({ settingsOpen: true })}>설정 열기</button>}
              {error.kind === "usage_limit" && lastUser && (
                <button onClick={() => { change({ provider: other }); void send("", [], { regenerate: true, provider: other }); }}>
                  {PROVIDER_LABELS[other]}로 전환해서 다시 묻기
                </button>
              )}
              {error.kind === "other" && lastUser && <button onClick={() => void send("", [], { regenerate: true })}>다시 시도</button>}
            </div>
          </div>
        )}
      </div>

      <ParseBanner />

      <div className="composer">
        {(pinned.length > 0 || transient) && (
          <div className="chips">
            {pinned.map((c, i) => <ChipView key={i} chip={c} onRemove={() => useStore.getState().unpin(i)} />)}
            {transient && <ChipView chip={transient} transient state={selection!.located} onPin={() => useStore.getState().pinSelection()} />}
          </div>
        )}
        <textarea
          ref={inputRef} value={draft} rows={2} disabled={!parsed}
          placeholder={parsed ? "질문을 입력하세요 (Enter 전송, Shift+Enter 줄바꿈)" : "파싱이 끝나면 채팅을 쓸 수 있습니다."}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }}
        />
        <div className="composer-foot">
          <select value={provider} onChange={(e) => change({ provider: e.target.value })} disabled={busy} aria-label="provider">
            {PROVIDERS.map((p) => <option key={p} value={p}>{PROVIDER_LABELS[p]}{auth[p] && !auth[p].logged_in ? " (로그인 필요)" : ""}</option>)}
          </select>
          <select value={model} onChange={(e) => settings && change({ models: { ...settings.models, [provider]: e.target.value }, efforts: { ...settings.efforts, [provider]: "" } })} disabled={busy} aria-label="모델">
            {models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
          <select value={effort} onChange={(e) => settings && change({ efforts: { ...settings.efforts, [provider]: e.target.value } })} disabled={busy} aria-label="추론 강도">
            <option value="">추론: 기본</option>
            {efforts.map((e) => <option key={e} value={e}>추론: {e}</option>)}
          </select>
          <span className="grow" />
          {busy
            ? <button className="primary send stop" onClick={() => void stop()} title="중지" aria-label="중지"><Icon name="stop" /></button>
            : <button className="primary send" onClick={submit} title="전송 (Enter)" aria-label="전송" disabled={!parsed || selection?.located === "pending" || (!draft.trim() && pinned.length === 0 && !transient)}><Icon name="arrowUp" /></button>}
        </div>
      </div>
    </section>
  );
}

const ERROR_TITLE: Record<ChatError["kind"], string> = {
  cli_missing: "{p} CLI가 설치되어 있지 않습니다.",
  not_logged_in: "{p}에 로그인되어 있지 않습니다.",
  usage_limit: "{p} 구독 사용량 한도에 도달했습니다.",
  session_lost: "이전 대화 세션을 찾지 못했습니다.",
  other: "{p} 응답 중 오류가 발생했습니다.",
};

function ChipView({ chip, transient, state, onRemove, onPin }: { chip: Chip; transient?: boolean; state?: string; onRemove?: () => void; onPin?: () => void }) {
  const jumpTo = useStore((s) => s.jumpTo);
  const icons = chip.kinds.filter((k) => KIND_ICON[k]).map((k) => KIND_ICON[k]);
  const kinds = chip.kinds.filter((k) => k !== "text").map((k) => KIND_LABEL[k]).join(", ");
  const preview = chip.text.length > 42 ? `${chip.text.slice(0, 42)}…` : chip.text;
  const note = state === "pending" ? "블록 찾는 중" : state === "unparsed" ? "파싱 중" : state === "fallback" ? "문자열만" : "";
  return (
    <span className={`chip${transient ? " transient" : ""}`} title={`${chip.text}${kinds ? `\n\n포함: ${kinds}` : ""}${state === "fallback" ? "\n\n파싱 결과에서 해당 블록을 찾지 못해 선택한 문자열과 페이지 문맥을 보냅니다." : ""}`}>
      <span className="chip-body" onClick={() => jumpTo(chip.page_idx, chip.quads)}>
        {icons.map((name) => <Icon key={name} name={name} size={13} />)}
        <span className="pg">p.{chip.page_idx + 1}</span>
        {(preview || kinds) && <span className="label">{preview ? `“${preview}”` : kinds}</span>}
        {note && <em>({note})</em>}
      </span>
      {onPin && state !== "unparsed" && <button onClick={onPin} title="고정 (⌘L)" aria-label="고정"><Icon name="pin" size={13} /></button>}
      {onRemove && <button onClick={onRemove} title="제거" aria-label="제거"><Icon name="x" size={12} /></button>}
    </span>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button className="icon" title={done ? "복사됨" : "복사"} aria-label="복사" onClick={() => { void navigator.clipboard.writeText(text).then(() => { setDone(true); window.setTimeout(() => setDone(false), 1500); }); }}>
      <Icon name={done ? "check" : "copy"} size={14} />
    </button>
  );
}

/** 파싱 상태 안내. 파싱이 끝나기 전에는 채팅을 막고, 뷰어와 주석은 그대로 쓸 수 있다. */
function ParseBanner() {
  const paper = useStore((s) => s.paper)!;
  const parse = useStore((s) => s.parse);
  const [showLog, setShowLog] = useState(false);
  const setParse = useStore((s) => s.setParse);
  if (parse.status === "done") return null;
  const start = () => void api.reparse(paper.id).then(setParse);
  return (
    <div className={`parse-banner ${parse.status}`}>
      {parse.status === "queued" && <><span className="spinner" />파싱 대기 중 (다른 논문을 먼저 처리하고 있습니다)</>}
      {parse.status === "parsing" && <><span className="spinner" />MinerU로 파싱 중{parse.progress ? ` · ${parse.progress}` : ""}<span className="grow" /><button onClick={() => void api.cancelParse(paper.id)}>취소</button></>}
      {parse.status === "needs_confirm" && <>쪽수가 많은 PDF입니다({paper.n_pages}쪽). 파싱에 시간이 오래 걸릴 수 있습니다.<span className="grow" /><button onClick={start}>파싱 시작</button></>}
      {parse.status === "none" && <>아직 파싱하지 않았습니다.<span className="grow" /><button onClick={start}>파싱 시작</button></>}
      {parse.status === "failed" && (
        <>
          <div className="line">파싱에 실패했습니다. {parse.error}<span className="grow" />
            {parse.log_tail && <button onClick={() => setShowLog(!showLog)}>{showLog ? "로그 닫기" : "오류 로그"}</button>}
            <button onClick={start}>다시 파싱</button>
          </div>
          {showLog && <pre>{parse.log_tail}</pre>}
        </>
      )}
    </div>
  );
}
