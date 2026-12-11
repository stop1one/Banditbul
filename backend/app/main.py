from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from . import config, db, procs
from .parsing import mineru_runner
from .routers import annotations, auth, chat, papers, settings


@asynccontextmanager
async def lifespan(_app: FastAPI):
    config.papers_dir().mkdir(parents=True, exist_ok=True)
    db.init()
    mineru_runner.start()
    try:
        yield
    finally:
        # 서버 종료 시 자식 프로세스(파싱, 채팅, 로그인)를 모두 정리한다.
        await chat.stop_all()
        await mineru_runner.stop()
        await procs.kill_all()


app = FastAPI(title=config.APP_NAME_EN, lifespan=lifespan)
for module in (settings, papers, annotations, chat, auth):
    app.include_router(module.router)

# 프로덕션: 빌드된 프런트를 같은 포트에서 서빙한다.
_dist = config.frontend_dist()
if (_dist / "index.html").is_file():
    app.mount("/assets", StaticFiles(directory=_dist / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str) -> FileResponse:
        if path == "api" or path.startswith("api/"):
            raise HTTPException(404, "Not Found")  # 없는 API 경로에 index.html을 주지 않는다
        candidate = (_dist / path).resolve()
        if path and candidate.is_file() and candidate.is_relative_to(_dist.resolve()):
            return FileResponse(candidate)
        return FileResponse(_dist / "index.html")
