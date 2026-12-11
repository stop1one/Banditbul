"""MinerU 실행, 결과 정규화, 백그라운드 대기열.

MinerU 4.3의 일괄 파싱 CLI는 `mineru-kit parse <pdf> -o <dir> -f zip --tier <tier>` 다.
(`mineru` 명령은 로컬 서버/문서 라이브러리 방식이라 쓰지 않는다. docs/cli-notes.md 참고)
"""
from __future__ import annotations

import asyncio
import json
import re
import shutil
import zipfile
from pathlib import Path
from typing import Any

from .. import config, db, procs
from . import content_index

STATUS_FILE = "parse_status.json"
TIERS = ("standard", "basic")
RENAMES = {"markdown.md": "full.md", "middle_json.json": "middle.json"}
LOG_TAIL_LINES = 40

_queue: asyncio.Queue[str] | None = None
_worker: asyncio.Task | None = None
_current: dict[str, Any] = {"paper_id": None, "proc": None}
_version: str | None = None


def read_status(paper_id: str) -> dict[str, Any]:
    path = config.paper_dir(paper_id) / STATUS_FILE
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            pass
    return {"status": "none"}


def write_status(paper_id: str, **values: Any) -> dict[str, Any]:
    directory = config.paper_dir(paper_id)
    if not directory.exists():
        return {"status": "none"}
    status = {**read_status(paper_id), **values}
    tmp = directory / (STATUS_FILE + ".tmp")
    tmp.write_text(json.dumps(status, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(directory / STATUS_FILE)
    return status


async def mineru_version() -> str:
    global _version
    if _version is None:
        try:
            _, out, err = await procs.run([config.mineru_bin(), "--version"], timeout=60)
            match = re.search(r"MinerU version:\s*(\S+)", out + err)
            _version = match.group(1) if match else (out + err).strip().splitlines()[0]
        except (OSError, IndexError, asyncio.TimeoutError):
            return ""
    return _version


def start() -> None:
    """서버 시작 시 호출. 끝나지 못한 작업은 다시 대기열에 넣는다."""
    global _queue, _worker
    _queue = asyncio.Queue()
    for paper in db.fetch_all("SELECT id FROM papers ORDER BY added_at"):
        if read_status(paper["id"]).get("status") in ("queued", "parsing"):
            write_status(paper["id"], status="queued", progress="")
            _queue.put_nowait(paper["id"])
    _worker = asyncio.create_task(_run_worker())


async def stop() -> None:
    if _worker:
        _worker.cancel()
        await asyncio.gather(_worker, return_exceptions=True)


def enqueue(paper_id: str) -> dict[str, Any]:
    current = read_status(paper_id).get("status")
    if current in ("queued", "parsing"):
        return read_status(paper_id)
    status = write_status(paper_id, status="queued", error="", log_tail="", progress="", queued_at=db.now())
    if _queue is not None:
        _queue.put_nowait(paper_id)
    return status


async def cancel(paper_id: str) -> None:
    """대기 중이면 대기열에서 빼고, 실행 중이면 프로세스를 끝낸다."""
    if _current["paper_id"] == paper_id and _current["proc"] is not None:
        _current["cancelled"] = True
        await procs.kill(_current["proc"])
    elif read_status(paper_id).get("status") == "queued":
        write_status(paper_id, status="none")


async def _run_worker() -> None:
    assert _queue is not None
    while True:  # 동시에 한 편만 파싱한다(메모리 16GB).
        paper_id = await _queue.get()
        if read_status(paper_id).get("status") != "queued":
            continue  # 삭제되었거나 취소됨
        try:
            await _parse(paper_id)
        except asyncio.CancelledError:
            write_status(paper_id, status="queued")  # 서버 종료: 다음 시작 때 재개
            raise
        except Exception as exc:  # noqa: BLE001 - 한 편의 실패가 대기열을 멈추면 안 된다
            write_status(paper_id, status="failed", error=f"{type(exc).__name__}: {exc}", finished_at=db.now())
        finally:
            _current.update(paper_id=None, proc=None)


async def _parse(paper_id: str) -> None:
    directory = config.paper_dir(paper_id)
    tier = db.get_settings()["parse_tier"]
    tier = tier if tier in TIERS else "standard"
    raw = directory / "mineru_raw"
    shutil.rmtree(raw, ignore_errors=True)
    write_status(
        paper_id, status="parsing", tier=tier, mineru_version=await mineru_version(),
        started_at=db.now(), finished_at="", error="", progress="모델 불러오는 중",
    )
    args = [config.mineru_bin(), "parse", directory / "original.pdf", "-o", raw, "-f", "zip", "--tier", tier]
    # 원격 서비스(--remote)는 쓰지 않는다. 논문은 이 기기 밖으로 나가지 않는다.
    proc = await procs.spawn(args, merge_stderr=True, env={"MINERU_TELEMETRY_DISABLED": "1"})
    _current.update(paper_id=paper_id, proc=proc, cancelled=False)
    tail: list[str] = []
    try:
        async for line in _lines(proc.stdout):
            progress = _progress(line)
            if progress:
                write_status(paper_id, progress=progress)
            else:
                tail.append(line)
                del tail[:-LOG_TAIL_LINES]
        code = await proc.wait()
    finally:
        await procs.kill(proc)
    if _current.get("cancelled"):
        shutil.rmtree(raw, ignore_errors=True)
        write_status(paper_id, status="failed", error="사용자가 파싱을 취소했습니다.", finished_at=db.now(), progress="")
        return
    zips = sorted(raw.glob("*.zip"))
    if code != 0 or not zips:
        shutil.rmtree(raw, ignore_errors=True)
        write_status(
            paper_id, status="failed", error=f"MinerU가 실패했습니다 (종료 코드 {code}).",
            log_tail="\n".join(tail), finished_at=db.now(), progress="",
        )
        return
    write_status(paper_id, progress="결과 정리 중")
    index = await asyncio.to_thread(normalize, directory, zips[0])
    shutil.rmtree(raw, ignore_errors=True)
    if index["title"]:
        paper = db.fetch_one("SELECT title, filename FROM papers WHERE id = ?", (paper_id,))
        if paper and paper["title"] == Path(paper["filename"]).stem:
            db.update("papers", paper_id, {"title": index["title"]})
    write_status(
        paper_id, status="done", finished_at=db.now(), progress="", log_tail="",
        n_blocks=len(index["blocks"]), n_sections=len(index["sections"]),
    )


async def _lines(stream: asyncio.StreamReader):
    """tqdm 진행 표시는 \\r 로 갱신되므로 \\r 과 \\n 모두에서 끊는다."""
    buf = b""
    while chunk := await stream.read(4096):
        buf += chunk
        *parts, buf = re.split(rb"[\r\n]", buf)
        for part in parts:
            if part.strip():
                yield part.decode(errors="replace").strip()
    if buf.strip():
        yield buf.decode(errors="replace").strip()


def _progress(line: str) -> str:
    match = re.match(r"^([A-Za-z][\w\- ]{1,30}):\s+(\d+)%\|", line)
    return f"{match.group(1)} {match.group(2)}%" if match else ""


def normalize(directory: Path, zip_path: Path) -> dict[str, Any]:
    """MinerU zip을 mineru/ 구조로 풀고 인덱스와 섹션 파일을 만든다."""
    target = directory / "mineru"
    shutil.rmtree(target, ignore_errors=True)
    target.mkdir(parents=True)
    root = target.resolve()
    with zipfile.ZipFile(zip_path) as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            dest = (target / RENAMES.get(info.filename, info.filename)).resolve()
            if not dest.is_relative_to(root):  # zip 경로 탈출 방지
                continue
            dest.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info) as src, open(dest, "wb") as out:
                shutil.copyfileobj(src, out)
    structured = json.loads((target / "structured_content.json").read_text(encoding="utf-8"))
    index = content_index.build_index(structured)
    content_index.write_outputs(directory, index)
    return index
