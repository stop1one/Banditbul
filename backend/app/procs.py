"""자식 프로세스 실행과 정리.

- 인자는 항상 리스트로 넘긴다(셸 문자열 조합 금지).
- 프로세스 그룹을 따로 만들어, 취소나 서버 종료 때 손자 프로세스까지 정리한다.
- API 키 환경변수는 자식 환경에서 제거한다.
"""
from __future__ import annotations

import asyncio
import os
import signal
from typing import Sequence

from . import config

_live: set[asyncio.subprocess.Process] = set()


def clean_env(extra: dict[str, str] | None = None) -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if k not in config.API_KEY_ENV_VARS}
    if extra:
        env.update(extra)
    return env


def api_key_vars_present() -> list[str]:
    return [k for k in config.API_KEY_ENV_VARS if os.environ.get(k)]


async def spawn(
    args: Sequence[str],
    *,
    cwd: str | os.PathLike | None = None,
    stdin: bool = False,
    merge_stderr: bool = False,
    env: dict[str, str] | None = None,
) -> asyncio.subprocess.Process:
    proc = await asyncio.create_subprocess_exec(
        *[str(a) for a in args],
        cwd=str(cwd) if cwd else None,
        env=clean_env(env),
        stdin=asyncio.subprocess.PIPE if stdin else asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT if merge_stderr else asyncio.subprocess.PIPE,
        start_new_session=True,
        limit=16 * 1024 * 1024,  # 한 줄짜리 큰 JSON 이벤트 대비
    )
    _live.add(proc)
    return proc


async def kill(proc: asyncio.subprocess.Process, grace: float = 2.0) -> None:
    """프로세스 그룹 전체를 종료한다. 이미 끝났으면 아무 일도 하지 않는다."""
    try:
        if proc.returncode is None:
            _signal_group(proc, signal.SIGTERM)
            try:
                await asyncio.wait_for(proc.wait(), grace)
            except asyncio.TimeoutError:
                _signal_group(proc, signal.SIGKILL)
                await proc.wait()
    finally:
        _live.discard(proc)


def forget(proc: asyncio.subprocess.Process) -> None:
    _live.discard(proc)


def _signal_group(proc: asyncio.subprocess.Process, sig: int) -> None:
    try:
        os.killpg(proc.pid, sig)
    except (ProcessLookupError, PermissionError):
        pass


async def kill_all() -> None:
    await asyncio.gather(*(kill(p) for p in list(_live)), return_exceptions=True)


async def run(
    args: Sequence[str],
    *,
    cwd: str | os.PathLike | None = None,
    timeout: float = 30.0,
    input_text: str | None = None,
) -> tuple[int, str, str]:
    """짧은 명령을 실행하고 (종료 코드, stdout, stderr)를 돌려준다."""
    proc = await spawn(args, cwd=cwd, stdin=input_text is not None)
    try:
        out, err = await asyncio.wait_for(
            proc.communicate(input_text.encode() if input_text is not None else None), timeout
        )
        return proc.returncode or 0, out.decode(errors="replace"), err.decode(errors="replace")
    finally:
        await kill(proc)
