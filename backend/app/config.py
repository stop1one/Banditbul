"""앱 전역 설정. 프로젝트 이름은 여기 한 곳에서만 정의한다."""
from __future__ import annotations

import os
from pathlib import Path

APP_NAME = "반딧불"
APP_NAME_EN = "Banditbul"
APP_SLUG = "banditbul"
ENV_PREFIX = "BANDITBUL"

REPO_ROOT = Path(__file__).resolve().parents[2]

HOST = "127.0.0.1"  # 외부 접속을 열지 않는다.
PORT = int(os.environ.get(f"{ENV_PREFIX}_PORT", "8765"))

# 구독 대신 API 과금으로 넘어가게 만드는 변수들. 자식 프로세스 환경에서 제거한다.
API_KEY_ENV_VARS = (
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "OPENAI_API_KEY",
    "CODEX_API_KEY",
)

DEFAULT_SETTINGS = {
    "parse_tier": "standard",  # standard = VLM(정확), basic = 파이프라인(빠름)
    "page_limit": 100,
    "web_search": False,
    "provider": "claude",
    "models": {"claude": "", "codex": ""},
    "efforts": {"claude": "", "codex": ""},
}


def data_dir() -> Path:
    override = os.environ.get(f"{ENV_PREFIX}_DATA_DIR")
    return Path(override).expanduser().resolve() if override else REPO_ROOT / "data"


def papers_dir() -> Path:
    return data_dir() / "papers"


def paper_dir(paper_id: str) -> Path:
    return papers_dir() / paper_id


def db_path() -> Path:
    return data_dir() / "library.db"


def frontend_dist() -> Path:
    return REPO_ROOT / "frontend" / "dist"


def mineru_bin() -> Path:
    """항상 프로젝트 .venv의 실행 파일을 쓴다(시스템 PATH의 다른 버전 방지)."""
    override = os.environ.get(f"{ENV_PREFIX}_MINERU_BIN")
    return Path(override) if override else REPO_ROOT / ".venv" / "bin" / "mineru-kit"


def mineru_models_dir() -> Path:
    return Path.home() / ".mineru" / "models"


def cli_bin(name: str) -> str:
    """claude / codex 실행 파일. 테스트에서는 가짜 CLI로 바꿀 수 있다."""
    return os.environ.get(f"{ENV_PREFIX}_{name.upper()}_BIN", name)
