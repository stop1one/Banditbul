"""Claude Code CLI provider (구독 계정).

`claude -p --output-format stream-json` 을 직접 실행한다. 확인한 버전: 2.1.345.
플래그의 근거는 docs/cli-notes.md 에 있다.
"""
from __future__ import annotations

import json
import os
from typing import Any, AsyncIterator

from .. import config, procs
from . import base
from .base import AuthStatus, ChatEvent, ChatRequest

READ_TOOLS = ["Read", "Grep", "Glob"]
WEB_TOOLS = ["WebSearch", "WebFetch"]
MODELS = [("", "기본 모델"), ("fable", "Fable"), ("opus", "Opus"), ("sonnet", "Sonnet"), ("haiku", "Haiku")]
EFFORTS = ["low", "medium", "high", "xhigh", "max"]


class ClaudeProvider:
    name = "claude"

    def __init__(self) -> None:
        self._login = base.LoginFlow()

    @property
    def bin(self) -> str:
        return config.cli_bin("claude")

    async def status(self) -> AuthStatus:
        st = AuthStatus(provider=self.name, installed=base.installed("claude"))
        if not st.installed:
            return st
        st.login_in_progress = self._login.running
        st.login_url = self._login.url if self._login.running else ""
        st.login_output = self._login.output if self._login.running else ""
        try:
            # 미로그인일 때 종료 코드가 0이 아닐 수 있으므로 코드가 아니라 JSON 내용으로 판단한다.
            _, out, _ = await procs.run([self.bin, "auth", "status", "--json"], timeout=20)
            info = json.loads(out)
        except (OSError, TimeoutError, json.JSONDecodeError):
            return st
        st.logged_in = bool(info.get("loggedIn"))
        st.email = info.get("email") or ""
        st.plan = info.get("subscriptionType") or ""
        if st.logged_in and info.get("authMethod") != "claude.ai":
            st.warning = f"구독이 아닌 방식({info.get('authMethod')})으로 로그인되어 있습니다. API 과금이 발생할 수 있습니다."
        return st

    async def login(self) -> None:
        # --claudeai: 구독 계정 로그인. Console(API 과금) 방식은 쓰지 않는다.
        await self._login.start([self.bin, "auth", "login", "--claudeai"])

    async def logout(self) -> None:
        await self._login.cancel()
        await procs.run([self.bin, "auth", "logout"], timeout=30)

    async def list_models(self) -> list[dict[str, Any]]:
        return [{"id": mid, "label": label, "efforts": EFFORTS} for mid, label in MODELS]

    def build_args(self, req: ChatRequest) -> list[str]:
        tools = ",".join(READ_TOOLS + (WEB_TOOLS if req.web_search else []))
        args = [
            self.bin, "-p",
            "--output-format", "stream-json", "--verbose", "--include-partial-messages",
            # 읽기 전용: 파일 읽기와 검색만. 셸, 편집 도구는 아예 제공하지 않는다.
            "--tools", tools, "--allowedTools", tools,
            # 파일 도구를 작업 디렉터리 안으로 가두고 user/project/local 설정을 무시한다.
            "--restricted",
            "--setting-sources", "",  # 저장소의 CLAUDE.md, .claude/ 설정이 섞이지 않게 한다.
            "--strict-mcp-config",  # MCP 서버 없음
            "--disable-slash-commands",
            "--permission-prompts", "none",  # 물어볼 사람이 없으므로 허용 목록 밖은 자동 거부
            "--system-prompt", req.system,
        ]
        if req.model:
            args += ["--model", req.model]
        if req.effort:
            args += ["--effort", req.effort]
        if req.resume_id:
            args += ["--resume", req.resume_id]
        return args

    async def chat(self, req: ChatRequest) -> AsyncIterator[ChatEvent]:
        if not base.installed("claude"):
            yield ChatEvent("error", kind=base.ERR_CLI_MISSING, text="claude CLI를 찾을 수 없습니다.")
            return
        proc = await procs.spawn(self.build_args(req), cwd=req.cwd, stdin=True)
        try:
            proc.stdin.write(req.prompt.encode())
            await proc.stdin.drain()
            proc.stdin.close()
            session_id = ""
            wrote_text = False
            saw_delta = False
            limit_hit = False
            finished = False
            async for raw in proc.stdout:
                try:
                    ev = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                etype = ev.get("type")
                session_id = ev.get("session_id") or session_id
                if etype == "stream_event":
                    inner = ev.get("event", {})
                    if inner.get("type") == "content_block_start" and inner.get("content_block", {}).get("type") == "text":
                        if wrote_text:
                            yield ChatEvent("text_delta", text="\n\n")
                    elif inner.get("type") == "content_block_delta" and inner.get("delta", {}).get("type") == "text_delta":
                        saw_delta = wrote_text = True
                        yield ChatEvent("text_delta", text=inner["delta"].get("text", ""))
                elif etype == "assistant":
                    for block in ev.get("message", {}).get("content", []):
                        if block.get("type") == "tool_use":
                            yield ChatEvent("tool_activity", tool=block.get("name", ""), target=_tool_target(block.get("input", {}), req))
                        elif block.get("type") == "text" and not saw_delta:
                            # 부분 메시지가 오지 않은 경우에만 사용(중복 방지)
                            wrote_text = True
                            yield ChatEvent("text_delta", text=block.get("text", ""))
                elif etype == "rate_limit_event":
                    limit_hit = ev.get("rate_limit_info", {}).get("status") == "rejected"
                elif etype == "result":
                    finished = True
                    if ev.get("is_error") or ev.get("subtype") not in (None, "success"):
                        message = str(ev.get("result") or ev.get("subtype") or "알 수 없는 오류")
                        kind = base.ERR_USAGE_LIMIT if limit_hit else base.classify_error(message)
                        yield ChatEvent("error", kind=kind, text=message)
                    else:
                        yield ChatEvent("done", session_id=session_id, usage=_usage(ev))
            stderr = await base.drain(proc.stderr)
            code = await proc.wait()
            if not finished:
                message = stderr.strip() or f"claude가 응답 없이 종료했습니다 (종료 코드 {code})."
                yield ChatEvent("error", kind=base.classify_error(message), text=message[-1500:])
        finally:
            await procs.kill(proc)


def _tool_target(tool_input: dict[str, Any], req: ChatRequest) -> str:
    path = tool_input.get("file_path") or tool_input.get("path") or ""
    if path:
        try:
            return os.path.relpath(os.path.realpath(path), os.path.realpath(req.cwd))
        except ValueError:
            return path
    return str(tool_input.get("pattern") or tool_input.get("query") or tool_input.get("url") or "")


def _usage(ev: dict[str, Any]) -> dict[str, Any]:
    usage = ev.get("usage") or {}
    return {
        "input_tokens": usage.get("input_tokens", 0)
        + usage.get("cache_read_input_tokens", 0)
        + usage.get("cache_creation_input_tokens", 0),
        "output_tokens": usage.get("output_tokens", 0),
    }
