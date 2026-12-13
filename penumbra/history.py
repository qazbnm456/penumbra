"""Planner history only. Source text and the reader's conversation are separate RLM inputs."""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache

from .config import SUBSCRIPTION_PREFIX, PenumbraConfig, applied_lms


@dataclass(frozen=True)
class HistoryPlan:
    mode: str
    window: int | None
    reserve: int | None
    target: int | None = None
    reason: str | None = None

    def options(self) -> dict:
        """Only change the task's tool set when a policy will actually run."""
        if self.mode == "full":
            return {}
        from rlm_harness import KeepLatest, TokenBudget

        if self.mode == "latest":
            return {"history_policy": KeepLatest(keep=4, block=5)}
        assert self.target
        # Reformatting a candidate repeats most messages. Cache counts only for this task.
        count = lru_cache(maxsize=128)(_content_tokens)

        def counter(messages: list[dict]) -> int:
            return count_messages(messages, count)

        return {
            "history_policy": TokenBudget(
                self.target, keep=2, block=1, counter=counter, counter_name="o200k_base_estimate",
            )
        }


@lru_cache(maxsize=64)
def catalog_window(model: str) -> int | None:
    """An exact entry in the same local LiteLLM catalog used for completion caps."""
    if not model:
        return None
    import litellm

    info = litellm.model_cost.get(model) or {}
    limit = info.get("max_input_tokens")
    return limit if type(limit) is int and limit > 0 else None


def proxy_window(config: PenumbraConfig) -> int | None:
    """Ask the configured OpenAI-compatible service about an alias, only in automatic mode."""
    if not config.base_url or config.main_model.startswith(SUBSCRIPTION_PREFIX):
        return None
    import httpx

    try:
        url = httpx.URL(config.base_url)
        if url.scheme not in ("https", "http") or url.query or url.fragment:
            return None
        headers = {"Authorization": f"Bearer {config.api_key}"} if config.api_key else {}
        response = httpx.get(
            url.copy_with(path=url.path.rstrip("/") + "/models"),
            headers=headers, timeout=3, follow_redirects=False,
        )
        if response.status_code != 200:
            return None
        data = response.json()
    except (httpx.HTTPError, httpx.InvalidURL, ValueError):
        return None
    models = data.get("data") if isinstance(data, dict) else None
    name = config.main_model.removeprefix("openai/")
    for model in models if isinstance(models, list) else ():
        if not isinstance(model, dict) or model.get("id") != name:
            continue
        for key in ("context_length", "max_model_len", "max_input_tokens"):
            value = model.get(key)
            if type(value) is int and value > 0:
                return value
    return None


def plan(config: PenumbraConfig, task: type) -> HistoryPlan:
    policy = config.history_policy
    window = config.context_window or catalog_window(config.main_model)
    main = applied_lms().get("main") or {}
    reserve = (main.get("cap") or {}).get("cap")
    if type(reserve) is not int or reserve <= 0:
        reserve = None
    group = {
        "penumbra.task": "ask",
        "penumbra.guide": "guide",
        "penumbra.audio": "audio",
    }.get(task.__module__)
    if task.__module__ == "rlm_harness.memory_tasks" and task.__name__ == "DistillLongItem":
        group = "distill"
    if policy == "full" or group not in config.history_tasks:
        return HistoryPlan("full", window, reserve)
    if policy == "latest":
        return HistoryPlan(policy, window, reserve)
    if policy == "auto" and not window and reserve:
        window = proxy_window(config)
    target = config.history_budget if policy == "budget" else None
    if window and reserve:
        # Leave room for the completion and model-specific tokenization / chat formatting.
        available = (window - reserve) * 9 // 10
        if available <= 0:
            return HistoryPlan("full", window, reserve, reason="no_room")
        target = min(target, available) if target else available
    if not target:
        return HistoryPlan("full", window, reserve, reason="unknown_limit")
    return HistoryPlan(policy, window, reserve, target)


def _content_tokens(text: str) -> int:
    import litellm
    import tiktoken

    # LiteLLM initializes its bundled tokenizer cache lazily on first access to encoding.
    _ = litellm.encoding
    enc = tiktoken.get_encoding("o200k_base")
    return len(enc.encode_ordinary(text))


def count_messages(messages: list[dict], count=_content_tokens) -> int:
    """Local estimate including chat framing. LiteLLM ships the tokenizer in the runtime."""
    return 3 + sum(4 + count(str(m.get("content", ""))) for m in messages)
