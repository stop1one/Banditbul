from .base import AuthStatus, ChatEvent, ChatRequest, Provider
from .claude_cli import ClaudeProvider
from .codex_cli import CodexProvider

PROVIDERS: dict[str, Provider] = {"claude": ClaudeProvider(), "codex": CodexProvider()}

__all__ = ["AuthStatus", "ChatEvent", "ChatRequest", "Provider", "PROVIDERS"]
