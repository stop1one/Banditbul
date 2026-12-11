"""Provider 공통 타입과 로그인 흐름."""
from __future__ import annotations

import asyncio
import re
import shutil
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, AsyncIterator, Protocol

from .. import config, procs

# 오류 종류: UI가 구분해서 안내한다.
ERR_CLI_MISSING = "cli_missing"
ERR_NOT_LOGGED_IN = "not_logged_in"
ERR_USAGE_LIMIT = "usage_limit"
ERR_SESSION_LOST = "session_lost"
ERR_OTHER = "other"


@dataclass
class AuthStatus:
    provider: str
    installed: bool = False
    logged_in: bool = False
    email: str = ""
    plan: str = ""
    warning: str = ""  # 구독이 아닌 방식(API 키 등)으로 로그인된 경우
    login_in_progress: bool = False
    login_url: str = ""
    login_output: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class ChatRequest:
    prompt: str
    system: str
    cwd: Path
    model: str = ""
    effort: str = ""
    resume_id: str = ""
    images: list[Path] = field(default_factory=list)
    web_search: bool = False


@dataclass
class ChatEvent:
    type: str  # text_delta | tool_activity | done | error
    text: str = ""
    tool: str = ""
    target: str = ""
    session_id: str = ""
    usage: dict[str, Any] = field(default_factory=dict)
    kind: str = ""  # error일 때 ERR_*


class Provider(Protocol):
    name: str

    async def status(self) -> AuthStatus: ...
    async def login(self) -> None: ...
    async def logout(self) -> None: ...
    async def list_models(self) -> list[dict[str, Any]]: ...
    def chat(self, req: ChatRequest) -> AsyncIterator[ChatEvent]: ...


def installed(name: str) -> bool:
    binary = config.cli_bin(name)
    return bool(shutil.which(binary)) or Path(binary).is_file()


_LIMIT = re.compile(r"usage limit|rate limit|limit reached|hit your limit|quota|too many requests|out of (extra )?usage", re.I)
_LOGIN = re.compile(r"not logged in|please run /login|log ?in again|invalid api key|unauthorized|401|authentication|not signed in|token (has )?expired", re.I)
_SESSION = re.compile(r"no conversation found|session not found|no rollout found|thread not found|could not find session|unknown session|invalid session", re.I)


def classify_error(message: str) -> str:
    if _SESSION.search(message):
        return ERR_SESSION_LOST
    if _LIMIT.search(message):
        return ERR_USAGE_LIMIT
    if _LOGIN.search(message):
        return ERR_NOT_LOGGED_IN
    return ERR_OTHER


class LoginFlow:
    """CLI의 로그인 명령을 백그라운드로 실행한다. OAuth는 CLI가 처리한다.

    CLI가 브라우저를 열고, 사용자가 승인하면 프로세스가 끝난다.
    출력에 URL이 있으면 브라우저가 안 열렸을 때 쓸 수 있도록 보관한다.
    """

    TIMEOUT = 600

    def __init__(self) -> None:
        self.proc: asyncio.subprocess.Process | None = None
        self.output = ""
        self._task: asyncio.Task | None = None

    @property
    def running(self) -> bool:
        return self.proc is not None and self.proc.returncode is None

    @property
    def url(self) -> str:
        match = re.search(r"https://\S+", self.output)
        return match.group(0).rstrip(".,)") if match else ""

    async def start(self, args: list[str]) -> None:
        if self.running:
            return
        self.output = ""
        self.proc = await procs.spawn(args, merge_stderr=True)
        self._task = asyncio.create_task(self._pump(self.proc))

    async def _pump(self, proc: asyncio.subprocess.Process) -> None:
        try:
            async with asyncio.timeout(self.TIMEOUT):
                while chunk := await proc.stdout.read(1024):
                    self.output = (self.output + chunk.decode(errors="replace"))[-4000:]
                await proc.wait()
        except TimeoutError:
            pass
        finally:
            await procs.kill(proc)

    async def cancel(self) -> None:
        if self.proc is not None:
            await procs.kill(self.proc)


async def drain(stream: asyncio.StreamReader | None, limit: int = 8000) -> str:
    """stderr를 끝까지 읽어 파이프가 막히지 않게 한다."""
    if stream is None:
        return ""
    data = await stream.read()
    return data.decode(errors="replace")[-limit:]
