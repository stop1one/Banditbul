import { Icon } from "../icons";
import { useCallback, useEffect, useState } from "react";
import { api, type AuthStatus, type Settings as SettingsValues, type SettingsInfo } from "../api";
import { APP_NAME, PROVIDER_LABELS } from "../config";
import { useStore } from "../store";

const INSTALL_HINT: Record<string, string> = {
  claude: "터미널에서 Claude Code를 설치하세요: npm install -g @anthropic-ai/claude-code",
  codex: "터미널에서 Codex CLI를 설치하세요: npm install -g @openai/codex",
};
const ACCOUNT_KIND: Record<string, string> = { claude: "claude.ai 구독 계정", codex: "ChatGPT 구독 계정" };

const gb = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);

export function Settings() {
  const close = () => useStore.getState().set({ settingsOpen: false });
  const [values, setValues] = useState<SettingsValues | null>(null);
  const [info, setInfo] = useState<SettingsInfo | null>(null);

  useEffect(() => { api.settings().then((r) => { setValues(r.settings); setInfo(r.info); }).catch(() => {}); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const change = (patch: Partial<SettingsValues>) => {
    if (values) setValues({ ...values, ...patch });
    void api.putSettings(patch).then((r) => { setValues(r.settings); setInfo(r.info); });
  };

  return (
    <div className="modal-backdrop" onClick={close}>
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="설정">
        <header><h2>설정</h2><span className="grow" /><button className="icon" onClick={close} title="닫기" aria-label="닫기"><Icon name="x" size={18} /></button></header>

        <h3>AI 계정 (구독 로그인)</h3>
        <p className="muted">{APP_NAME}은 공식 CLI로 구독 계정을 사용합니다. API 키는 쓰지 않습니다.</p>
        {info && info.api_key_env_vars.length > 0 && (
          <div className="warn">
            셸에 <code>{info.api_key_env_vars.join(", ")}</code> 환경변수가 설정되어 있습니다. {APP_NAME}은 CLI를 실행할 때 이 변수를 제거해 구독으로만 동작하게 하지만,
            터미널에서 CLI를 직접 쓰면 API 과금으로 넘어갈 수 있습니다.
          </div>
        )}
        <div className="cards">
          <ProviderCard name="claude" />
          <ProviderCard name="codex" />
        </div>

        <h3>채팅</h3>
        <label className="check">
          <input type="checkbox" checked={values?.web_search ?? false} onChange={(e) => change({ web_search: e.target.checked })} />
          웹 검색 도구 허용 <span className="muted">(기본은 꺼짐. 켜면 에이전트가 논문 밖의 웹을 검색할 수 있습니다)</span>
        </label>

        <h3>PDF 파싱 (MinerU)</h3>
        <div className="field">
          <label>파싱 방식</label>
          <select value={values?.parse_tier ?? "standard"} onChange={(e) => change({ parse_tier: e.target.value as SettingsValues["parse_tier"] })}>
            <option value="standard">standard — VLM 사용, 수식이 정확함 (기본)</option>
            <option value="basic">basic — 작은 모델만, 더 빠르지만 수식 정확도가 낮음</option>
          </select>
        </div>
        <div className="field">
          <label>확인 없이 파싱할 최대 쪽수</label>
          <input type="number" min={1} value={values?.page_limit ?? 100} onChange={(e) => change({ page_limit: Number(e.target.value) || 100 })} />
        </div>
        <p className="muted">방식을 바꾼 뒤에는 논문의 "다시 파싱"을 눌러야 기존 논문에 적용됩니다.</p>
        {info && (
          <table className="info">
            <tbody>
              <tr><th>MinerU</th><td>{info.mineru.installed ? `버전 ${info.mineru.version}` : "설치되지 않음 (저장소에서 uv sync 실행)"}</td></tr>
              <tr><th>모델 가중치</th><td><code>{info.mineru.models_dir}</code> · {gb(info.mineru.models_bytes)}</td></tr>
              <tr><th>논문 데이터</th><td><code>{info.data.dir}</code> · {gb(info.data.bytes)}</td></tr>
            </tbody>
          </table>
        )}

        <h3>화면</h3>
        <ThemeToggle />
      </div>
    </div>
  );
}

function ProviderCard({ name }: { name: string }) {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refresh = useCallback(() => api.auth(name).then(setStatus).catch((err) => setError((err as Error).message)), [name]);
  useEffect(() => { void refresh(); }, [refresh]);
  // 로그인 진행 중에는 브라우저 승인이 끝났는지 주기적으로 확인한다.
  useEffect(() => {
    if (!status?.login_in_progress) return;
    const timer = window.setInterval(() => void refresh(), 2000);
    return () => window.clearInterval(timer);
  }, [status?.login_in_progress, refresh]);

  const act = async (fn: () => Promise<AuthStatus>) => {
    setBusy(true); setError("");
    try { setStatus({ ...(await fn()), models: status?.models ?? [] }); } catch (err) { setError((err as Error).message); }
    setBusy(false);
  };
  const label = PROVIDER_LABELS[name];
  return (
    <div className="card">
      <div className="card-head"><b>{label}</b>
        {status && <span className={`badge ${status.logged_in ? "done" : status.installed ? "queued" : "failed"}`}>{status.logged_in ? "로그인됨" : status.installed ? "로그인 필요" : "CLI 없음"}</span>}
      </div>
      {!status && <div className="muted">상태 확인 중…</div>}
      {status && !status.installed && <div className="muted">{INSTALL_HINT[name]}</div>}
      {status?.installed && status.logged_in && (
        <>
          <div className="email">{status.email || "로그인됨"}</div>
          <div className="muted">{ACCOUNT_KIND[name]}{status.plan ? ` · ${status.plan}` : ""}</div>
          {status.warning && <div className="warn">{status.warning}</div>}
          <button disabled={busy} onClick={() => window.confirm(`${label}에서 로그아웃할까요? 터미널의 ${name} CLI도 함께 로그아웃됩니다.`) && void act(() => api.logout(name))}>로그아웃</button>
        </>
      )}
      {status?.installed && !status.logged_in && (
        <>
          {status.login_in_progress ? (
            <div className="muted">
              <span className="spinner" />브라우저에서 로그인을 승인해 주세요.
              {status.login_url && <> 창이 열리지 않았다면 <a href={status.login_url} target="_blank" rel="noreferrer noopener">이 링크</a>를 여세요.</>}
            </div>
          ) : <div className="muted">{ACCOUNT_KIND[name]}으로 로그인합니다.</div>}
          <button className="primary" disabled={busy || status.login_in_progress} onClick={() => void act(() => api.login(name))}>로그인</button>
        </>
      )}
      {error && <div className="warn">{error}</div>}
    </div>
  );
}

export function applyTheme(): void {
  const saved = localStorage.getItem("banditbul.theme") ?? "dark";
  const dark = saved === "dark" || (saved === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

function ThemeToggle() {
  const [theme, setTheme] = useState(localStorage.getItem("banditbul.theme") ?? "dark");
  return (
    <div className="field">
      <label>테마</label>
      <select value={theme} onChange={(e) => { localStorage.setItem("banditbul.theme", e.target.value); setTheme(e.target.value); applyTheme(); }}>
        <option value="system">시스템 설정 따름</option>
        <option value="light">밝게</option>
        <option value="dark">어둡게</option>
      </select>
    </div>
  );
}
