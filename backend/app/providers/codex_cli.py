"""Codex CLI provider (ChatGPT 구독 계정).

1단계 구현: `codex exec --json`. 확인한 버전: codex-cli 0.169.0.
exec 모드는 글자 단위 델타를 주지 않고 메시지 단위(item.completed)로 준다.
"""
from __future__ import annotations

import asyncio
import json
import re
from typing import Any, AsyncIterator

from .. import config, procs
from . import base
from .base import AuthStatus, ChatEvent, ChatRequest


class CodexProvider:
    name = "codex"

    def __init__(self) -> None:
        self._login = base.LoginFlow()
        self._models: list[dict[str, Any]] | None = None

    @property
    def bin(self) -> str:
        return config.cli_bin("codex")

    async def status(self) -> AuthStatus:
        st = AuthStatus(provider=self.name, installed=base.installed("codex"))
        if not st.installed:
            return st
        st.login_in_progress = self._login.running
        st.login_url = self._login.url if self._login.running else ""
        st.login_output = self._login.output if self._login.running else ""
        try:
            _, out, err = await procs.run([self.bin, "login", "status"], timeout=20)
        except (OSError, TimeoutError):
            return st
        text = (out + err).strip()
        # 확인한 출력: "Logged in using ChatGPT". 종료 코드 대신 문구로 판단한다.
        st.logged_in = bool(re.search(r"^logged in", text, re.I | re.M))
        if st.logged_in and "chatgpt" not in text.lower():
            st.warning = f"구독이 아닌 방식으로 로그인되어 있습니다 ({text}). API 과금이 발생할 수 있습니다."
        if st.logged_in:
            account = await self._account()
            st.email = account.get("email") or ""
            st.plan = account.get("planType") or ""
        return st

    async def _account(self) -> dict[str, Any]:
        """`codex login status`에는 이메일이 없어서 app-server의 account/read로 조회한다."""
        requests = [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize",
             "params": {"clientInfo": {"name": config.APP_SLUG, "title": config.APP_NAME_EN, "version": "0.1.0"}}},
            {"jsonrpc": "2.0", "method": "initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "account/read", "params": {"refreshToken": False}},
        ]
        try:
            proc = await procs.spawn([self.bin, "app-server"], stdin=True)
        except OSError:
            return {}
        try:
            proc.stdin.write(("\n".join(json.dumps(r) for r in requests) + "\n").encode())
            await proc.stdin.drain()
            async with asyncio.timeout(10):
                async for raw in proc.stdout:
                    try:
                        msg = json.loads(raw)
                    except json.JSONDecodeError:
                        continue
                    if msg.get("id") == 2:
                        return (msg.get("result") or {}).get("account") or {}
        except (TimeoutError, OSError):
            pass
        finally:
            await procs.kill(proc)
        return {}

    async def login(self) -> None:
        # 인자 없는 `codex login`이 ChatGPT 계정 로그인이다. --with-api-key는 쓰지 않는다.
        await self._login.start([self.bin, "login"])

    async def logout(self) -> None:
        await self._login.cancel()
        await procs.run([self.bin, "logout"], timeout=30)

    async def list_models(self) -> list[dict[str, Any]]:
        if self._models is None:
            models = [{"id": "", "label": "기본 모델", "efforts": ["low", "medium", "high"]}]
            try:
                _, out, _ = await procs.run([self.bin, "debug", "models"], timeout=20)
                for m in json.loads(out).get("models", []):
                    if m.get("visibility") != "list":
                        continue
                    efforts = [lv.get("effort") for lv in m.get("supported_reasoning_levels", []) if lv.get("effort")]
                    models.append({"id": m["slug"], "label": m.get("display_name") or m["slug"], "efforts": efforts})
            except (OSError, TimeoutError, json.JSONDecodeError, KeyError):
                return models  # 실패는 캐시하지 않는다
            self._models = models
        return self._models

    def build_args(self, req: ChatRequest) -> list[str]:
        args = [self.bin, "exec"]
        if req.resume_id:
            args.append("resume")
        args += [
            "--json", "--skip-git-repo-check",
            "--ignore-user-config", "--ignore-rules",  # 사용자 설정의 MCP 서버, 규칙을 불러오지 않는다
            "-c", 'sandbox_mode="read-only"',  # 읽기 전용 샌드박스(네트워크도 차단)
            "-c", "project_doc_max_bytes=0",  # 상위 폴더의 AGENTS.md를 읽지 않는다
            "-c", f'web_search="{"live" if req.web_search else "disabled"}"',
        ]
        if req.model:
            args += ["-m", req.model]
        if req.effort:
            args += ["-c", f'model_reasoning_effort="{req.effort}"']
        for image in req.images:
            args += ["-i", str(image)]
        if req.resume_id:
            args.append(req.resume_id)
        args.append("-")  # 프롬프트는 stdin으로
        return args

    async def chat(self, req: ChatRequest) -> AsyncIterator[ChatEvent]:
        if not base.installed("codex"):
            yield ChatEvent("error", kind=base.ERR_CLI_MISSING, text="codex CLI를 찾을 수 없습니다.")
            return
        # codex exec에는 시스템 프롬프트 플래그가 없어 새 세션의 첫 메시지 앞에 붙인다.
        prompt = req.prompt if req.resume_id else f"{req.system}\n\n---\n\n{req.prompt}"
        proc = await procs.spawn(self.build_args(req), cwd=req.cwd, stdin=True)
        try:
            proc.stdin.write(prompt.encode())
            await proc.stdin.drain()
            proc.stdin.close()
            session_id = req.resume_id
            wrote_text = False
            finished = False
            stray: list[str] = []
            async for raw in proc.stdout:
                try:
                    ev = json.loads(raw)
                except json.JSONDecodeError:
                    stray.append(raw.decode(errors="replace").strip())
                    continue
                etype = ev.get("type")
                item = ev.get("item") or {}
                if etype == "thread.started":
                    session_id = ev.get("thread_id") or session_id
                elif etype == "item.started" and item.get("type") == "command_execution":
                    yield ChatEvent("tool_activity", tool="Shell", target=_command_target(item.get("command", "")))
                elif etype == "item.started" and item.get("type") == "web_search":
                    yield ChatEvent("tool_activity", tool="WebSearch", target=str(item.get("query", "")))
                elif etype == "item.completed" and item.get("type") == "agent_message":
                    text = item.get("text", "")
                    yield ChatEvent("text_delta", text=("\n\n" if wrote_text else "") + text)
                    wrote_text = True
                elif etype == "turn.completed":
                    finished = True
                    usage = ev.get("usage") or {}
                    yield ChatEvent("done", session_id=session_id, usage={
                        "input_tokens": usage.get("input_tokens", 0),
                        "output_tokens": usage.get("output_tokens", 0),
                    })
                elif etype in ("turn.failed", "error"):
                    finished = True
                    message = str((ev.get("error") or {}).get("message") or ev.get("message") or "알 수 없는 오류")
                    yield ChatEvent("error", kind=base.classify_error(message), text=message)
            stderr = await base.drain(proc.stderr)
            code = await proc.wait()
            if not finished:
                message = "\n".join(s for s in stray if s).strip() or stderr.strip() or f"codex가 응답 없이 종료했습니다 (종료 코드 {code})."
                yield ChatEvent("error", kind=base.classify_error(message), text=message[-1500:])
        finally:
            await procs.kill(proc)


def _command_target(command: str) -> str:
    """셸 명령에서 읽는 파일 경로를 뽑는다(활동 표시용)."""
    match = re.search(r"[\w./-]+\.(?:md|json|jpg|jpeg|png)", command)
    if match:
        return match.group(0)
    inner = re.search(r"-lc\s+'(.*)'$", command)
    return (inner.group(1) if inner else command)[:80]
