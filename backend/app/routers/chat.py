"""채팅 세션과 메시지 전송(SSE)."""
from __future__ import annotations

import asyncio
import json
from typing import Any, AsyncIterator

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from .. import config, db
from ..context import assemble
from ..providers import PROVIDERS, ChatEvent, ChatRequest, base
from .papers import get_paper, load_index

router = APIRouter(prefix="/api", tags=["chat"])

_running: dict[str, asyncio.Task] = {}  # session_id → 생성 중인 작업


class SessionIn(BaseModel):
    title: str = assemble.DEFAULT_SESSION_TITLE


class SessionPatch(BaseModel):
    title: str


class Chip(BaseModel):
    page_idx: int
    text: str = ""
    quads: list[list[float]] = []
    block_ids: list[str] = []
    kinds: list[str] = []


class MessageIn(BaseModel):
    text: str = ""
    chips: list[Chip] = []
    provider: str = "claude"
    model: str = ""
    effort: str = ""
    regenerate: bool = False


def get_session(session_id: str) -> dict[str, Any]:
    session = db.fetch_one("SELECT * FROM sessions WHERE id = ?", (session_id,))
    if not session:
        raise HTTPException(404, "세션을 찾을 수 없습니다.")
    return session


def session_messages(session_id: str) -> list[dict[str, Any]]:
    return db.fetch_all("SELECT * FROM messages WHERE session_id = ? ORDER BY seq", (session_id,))


@router.get("/papers/{paper_id}/sessions")
def list_sessions(paper_id: str) -> list[dict[str, Any]]:
    get_paper(paper_id)
    return db.fetch_all("SELECT id, paper_id, title, created_at, updated_at FROM sessions WHERE paper_id = ? ORDER BY updated_at DESC", (paper_id,))


@router.post("/papers/{paper_id}/sessions")
def create_session(paper_id: str, body: SessionIn) -> dict[str, Any]:
    get_paper(paper_id)
    stamp = db.now()
    session_id = db.new_id()
    db.insert("sessions", {"id": session_id, "paper_id": paper_id, "title": body.title.strip() or assemble.DEFAULT_SESSION_TITLE,
                           "cli_state": {}, "created_at": stamp, "updated_at": stamp})
    return {**get_session(session_id), "messages": []}


@router.get("/sessions/{session_id}")
def session_detail(session_id: str) -> dict[str, Any]:
    return {**get_session(session_id), "messages": session_messages(session_id), "running": session_id in _running}


@router.patch("/sessions/{session_id}")
def rename_session(session_id: str, patch: SessionPatch) -> dict[str, Any]:
    get_session(session_id)
    db.update("sessions", session_id, {"title": patch.title.strip() or assemble.DEFAULT_SESSION_TITLE})
    return get_session(session_id)


@router.delete("/sessions/{session_id}")
async def delete_session(session_id: str) -> dict[str, bool]:
    get_session(session_id)
    await _stop(session_id)
    db.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
    return {"ok": True}


@router.post("/sessions/{session_id}/stop")
async def stop_generation(session_id: str) -> dict[str, bool]:
    get_session(session_id)
    return {"stopped": await _stop(session_id)}


async def _stop(session_id: str) -> bool:
    task = _running.get(session_id)
    if not task:
        return False
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    return True


async def stop_paper_sessions(paper_id: str) -> None:
    for session in db.fetch_all("SELECT id FROM sessions WHERE paper_id = ?", (paper_id,)):
        await _stop(session["id"])


async def stop_all() -> None:
    for session_id in list(_running):
        await _stop(session_id)


def _sse(payload: dict[str, Any]) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


@router.post("/sessions/{session_id}/messages")
async def send_message(session_id: str, body: MessageIn) -> StreamingResponse:
    session = get_session(session_id)
    if body.provider not in PROVIDERS:
        raise HTTPException(400, "알 수 없는 provider입니다.")
    if session_id in _running:
        raise HTTPException(409, "이 세션은 이미 답변을 생성하는 중입니다.")
    paper_id = session["paper_id"]
    index = load_index(paper_id)  # 파싱이 끝나지 않았으면 409

    cli_state: dict[str, Any] = session["cli_state"]
    if body.regenerate:
        messages = session_messages(session_id)
        while messages and messages[-1]["role"] == "assistant":
            db.execute("DELETE FROM messages WHERE id = ?", (messages.pop()["id"],))
        if not messages:
            raise HTTPException(400, "다시 생성할 메시지가 없습니다.")
        user_msg = messages[-1]
        cli_state = {}  # CLI 세션에는 지운 답변이 남아 있으므로 저장된 기록으로 새로 시작한다.
    else:
        if not body.text.strip() and not body.chips:
            raise HTTPException(400, "메시지가 비어 있습니다.")
        user_msg = _save_message(session_id, "user", body.text.strip(), chips=[c.model_dump() for c in body.chips])
        if session["title"] == assemble.DEFAULT_SESSION_TITLE:
            title = (body.text.strip() or (body.chips[0].text if body.chips else "")).splitlines()[0][:40]
            db.update("sessions", session_id, {"title": title or assemble.DEFAULT_SESSION_TITLE})
    db.update("sessions", session_id, {"cli_state": cli_state, "updated_at": db.now()})

    queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
    task = asyncio.create_task(_generate(session_id, paper_id, index, user_msg, body, cli_state, queue))
    _running[session_id] = task
    task.add_done_callback(lambda _t: (_running.pop(session_id, None), queue.put_nowait(None)))

    async def stream() -> AsyncIterator[str]:
        try:
            yield _sse({"type": "user_message", "message": user_msg, "session": get_session(session_id)})
            while (item := await queue.get()) is not None:
                yield _sse(item)
        finally:
            if not task.done():  # 브라우저가 연결을 끊음 = 생성 중지
                task.cancel()

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


def _save_message(session_id: str, role: str, content: str, **extra: Any) -> dict[str, Any]:
    message = {"id": db.new_id(), "session_id": session_id, "role": role, "content": content, "created_at": db.now(), **extra}
    db.insert("messages", message)
    return db.fetch_one("SELECT * FROM messages WHERE id = ?", (message["id"],))


async def _generate(
    session_id: str, paper_id: str, index: dict[str, Any], user_msg: dict[str, Any],
    body: MessageIn, cli_state: dict[str, Any], queue: asyncio.Queue,
) -> None:
    provider = PROVIDERS[body.provider]
    paper_dir = config.paper_dir(paper_id)
    settings = db.get_settings()
    text = ""
    try:
        for attempt in range(2):
            state = cli_state.get(body.provider) or {}
            resume_id = state.get("session_id", "")
            earlier = [m for m in session_messages(session_id) if m["seq"] < user_msg["seq"]]
            # 이 provider의 CLI 세션이 아직 못 본 대화(다른 provider와의 대화 등)를 그대로 넘긴다.
            history = earlier[state.get("seen", 0):] if resume_id else earlier
            prompt, images = assemble.build_prompt(
                paper_dir, index, user_msg["content"], user_msg["chips"],
                include_outline=not resume_id, history=history,
            )
            req = ChatRequest(
                prompt=prompt, system=assemble.SYSTEM_PROMPT, cwd=paper_dir, model=body.model,
                effort=body.effort, resume_id=resume_id, images=images, web_search=bool(settings["web_search"]),
            )
            retry = False
            async for ev in provider.chat(req):
                if ev.type == "text_delta":
                    text += ev.text
                    queue.put_nowait({"type": "text_delta", "text": ev.text})
                elif ev.type == "tool_activity":
                    queue.put_nowait({"type": "tool_activity", "label": assemble.activity_label(index, ev.tool, ev.target)})
                elif ev.type == "done":
                    message = _save_message(session_id, "assistant", text, provider=body.provider, model=body.model, usage=ev.usage)
                    cli_state[body.provider] = {"session_id": ev.session_id, "seen": len(session_messages(session_id))}
                    db.update("sessions", session_id, {"cli_state": cli_state, "updated_at": db.now()})
                    queue.put_nowait({"type": "done", "message": message})
                    return
                elif ev.type == "error":
                    if ev.kind == base.ERR_SESSION_LOST and resume_id and attempt == 0 and not text:
                        # 이어가기 실패: 저장된 기록으로 새 세션을 시작한다.
                        cli_state.pop(body.provider, None)
                        retry = True
                        break
                    queue.put_nowait({"type": "error", "kind": ev.kind, "message": ev.text, "provider": body.provider})
                    return
            if not retry:
                queue.put_nowait({"type": "error", "kind": base.ERR_OTHER, "message": "응답이 끝나지 않고 종료되었습니다.", "provider": body.provider})
                return
    except asyncio.CancelledError:
        # 중지: 지금까지 받은 내용을 저장한다. CLI 세션에 이 턴이 남았는지 알 수 없으므로
        # 이 provider의 세션은 버리고 다음 질문 때 저장된 기록으로 새로 시작한다.
        cli_state.pop(body.provider, None)
        db.update("sessions", session_id, {"cli_state": cli_state})
        message = _save_message(session_id, "assistant", text, provider=body.provider, model=body.model, status="stopped") if text else None
        queue.put_nowait({"type": "stopped", "message": message})
        raise
    except Exception as exc:  # noqa: BLE001 - 스트림을 오류 이벤트로 끝내야 한다
        queue.put_nowait({"type": "error", "kind": base.ERR_OTHER, "message": f"{type(exc).__name__}: {exc}", "provider": body.provider})
