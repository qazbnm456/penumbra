"""Planner history stays local to a run. Exercise the kit's adapter and trace, not a prompt substring."""

import asyncio
import json

import pytest

from penumbra import history
from penumbra.config import PenumbraConfig
from penumbra.task import AnswerQuestion
from penumbra.trajectory import context_summary


@pytest.fixture
def configured(monkeypatch):
    monkeypatch.setenv("PN_MAIN_MODEL", "unknown-alias")
    monkeypatch.setattr(history, "catalog_window", lambda model: None)
    monkeypatch.setattr(history, "applied_lms", lambda: {"main": {"cap": {"cap": 2000}}})
    for key in ("PN_HISTORY_POLICY", "PN_HISTORY_BUDGET", "PN_HISTORY_TASKS", "PN_CONTEXT_WINDOW"):
        monkeypatch.delenv(key, raising=False)
    return monkeypatch


@pytest.mark.parametrize("key,value", [
    ("POLICY", "always"), ("POLICY", "budget"), ("TASKS", "align"), ("BUDGET", "-1"),
])
def test_bad_history_settings_fail_early(configured, key, value):
    configured.setenv("PN_HISTORY_" + key, value)
    with pytest.raises(SystemExit, match="PN_HISTORY"):
        PenumbraConfig.from_env()


def test_auto_reserves_applied_cap_and_requires_known_window(configured):
    from penumbra.audio import GeneratePodcastScript

    config = PenumbraConfig.from_env
    assert history.plan(config(), AnswerQuestion).options() == {}
    configured.setenv("PN_HISTORY_POLICY", "auto")
    assert history.plan(config(), AnswerQuestion).reason == "unknown_limit"
    configured.setattr(history, "catalog_window", lambda model: 12000)
    assert history.plan(config(), AnswerQuestion).target == 9000
    configured.setenv("PN_CONTEXT_WINDOW", "22000")
    assert history.plan(config(), AnswerQuestion).target == 18000
    assert history.plan(config(), GeneratePodcastScript).options() == {}
    configured.setenv("PN_HISTORY_TASKS", "ask, audio")
    assert history.plan(config(), GeneratePodcastScript).target == 18000
    configured.setenv("PN_CONTEXT_WINDOW", "2000")
    assert history.plan(config(), AnswerQuestion).reason == "no_room"
    configured.setattr(history, "applied_lms", dict)
    assert history.plan(config(), AnswerQuestion).options() == {}


def test_manual_options_are_scoped(configured):
    from rlm_harness.memory_tasks import AlignEntities, DistillLongItem

    configured.setenv("PN_HISTORY_POLICY", "latest")
    configured.setenv("PN_HISTORY_TASKS", "distill")
    cfg = PenumbraConfig.from_env()
    assert history.plan(cfg, AlignEntities).options() == {}
    assert history.plan(cfg, DistillLongItem).options()["history_policy"].params() == {"keep": 4, "block": 5}
    configured.setenv("PN_HISTORY_POLICY", "budget")
    configured.setenv("PN_HISTORY_BUDGET", "16000")
    assert history.plan(PenumbraConfig.from_env(), DistillLongItem).target == 16000
    configured.setenv("PN_CONTEXT_WINDOW", "12000")
    assert history.plan(PenumbraConfig.from_env(), DistillLongItem).target == 9000


def test_context_excludes_sub_calls_and_distinguishes_unknown_from_zero():
    assert context_summary([]) is None
    assert context_summary([{"type": "main_step", "payload": {"usage": "broken"}}]) is None
    usage = {"model": [{"prompt_tokens": 9000, "prompt_tokens_details": {"cached_tokens": 0}}]}
    events = [
        {"type": "run_start", "payload": {"meta": {"history": {"window": 20000, "mode": "auto"}}}},
        {"type": "sub_call", "payload": {"usage": {"sub": [{"prompt_tokens": 50000}]}}},
        {"type": "main_step", "payload": {"usage": usage, "view": []}},
        {"type": "tool_call", "payload": {"tool": "read_iteration", "ok": False}},
    ]
    assert context_summary(events[:2])["peak"] is None
    assert context_summary(events)["cached_tokens"] == 0
    events.extend([
        {"type": "extract", "payload": {"usage": {"model": [{"prompt_tokens": 8000}]}}},
        {"type": "main_step", "payload": {"usage": None}},
    ])
    ctx = context_summary(events)
    assert (ctx["peak"], ctx["input_tokens"], ctx["ratio"]) == (9000, 17000, 0.45)
    assert ctx["calls"] == 3 and ctx["unmeasured"] == 1 and ctx["changed"] == 1
    assert ctx["recalls"] == ctx["failed_recalls"] == ctx["extracts"] == 1
    assert ctx["cached_tokens"] is None


def test_auto_trace_rebuilds_changed_requests_and_recall(configured, tmp_path):
    from rlm_harness import RLMConfig, runtime
    from rlm_harness.dataset import export_sft_turns
    from rlm_harness.testing import ScriptedInterpreter, call, scripted_lm, submit
    from rlm_harness.trace import TraceRecorder, group_by_run, load_events

    configured.setenv("PN_HISTORY_POLICY", "auto")
    configured.setenv("PN_CONTEXT_WINDOW", "16000")
    plan = history.plan(PenumbraConfig.from_env(), AnswerQuestion)
    answer = {"text": "Red.", "citations": [{"source_id": "s1", "locator": "whole", "quote": "Red."}]}
    codes = ["print(sources)", "x=1", "y=2", "read_iteration(1)", "validate_answer(...)", "SUBMIT"]
    lm = scripted_lm([{"reasoning": "Check the source", "code": code} for code in codes])
    runtime.configure(RLMConfig(main_model="x", sub_model="x", max_output_chars=40000, observe=False),
                      main_lm=lm, sub_lm=lm)
    output = "Red. <|endoftext|> " + "月球上的水冰" * 3000
    interpreter = ScriptedInterpreter([
        output, "", "", call("read_iteration", n=1),
        call("validate_answer", data_json_str=json.dumps(answer)), submit({"answer": answer}),
    ])
    path = str(tmp_path / "run.jsonl")
    task = AnswerQuestion(interpreter=interpreter, **plan.options())
    with TraceRecorder(path, run_id="test", meta={"history": vars(plan)}):
        result = asyncio.run(task.arun(
            output_language="English", question="Colour?", sources="[[SRC:s1|whole]]\n" + output,
            conversation_history="Previous context",
        ))
    assert result.text == "Red."
    events = load_events(path)
    ctx = context_summary(events)
    assert ctx["changed"] and ctx["recalls"] == 1 and ctx["failed_recalls"] == 0
    assert next(e["payload"]["output"] for e in events if e["type"] == "main_step") == output
    rows = export_sft_turns(group_by_run(events), render="adapter")
    assert len(rows) == len(codes) and all(r["verified"] for r in rows)


def test_only_eligible_auto_alias_queries_model_metadata(configured):
    import httpx

    seen = []

    def models(url, **kwargs):
        seen.append((str(url), kwargs["follow_redirects"]))
        return httpx.Response(200, json={"data": [
            {"id": "other", "max_input_tokens": 500000}, {"id": "proxy", "max_input_tokens": 12000},
        ]})

    configured.setattr(httpx, "get", models)
    configured.setenv("PN_MAIN_MODEL", "openai/proxy")
    configured.setenv("PN_BASE_URL", "https://example.com/v1/")
    history.plan(PenumbraConfig.from_env(), AnswerQuestion)
    assert not seen
    configured.setenv("PN_HISTORY_POLICY", "auto")
    assert history.plan(PenumbraConfig.from_env(), AnswerQuestion).target == 9000
    assert seen == [("https://example.com/v1/models", False)]
    configured.setenv("PN_CONTEXT_WINDOW", "22000")
    assert history.plan(PenumbraConfig.from_env(), AnswerQuestion).target == 18000
    assert len(seen) == 1


def test_missing_proxy_metadata_preserves_full_history(configured):
    import httpx

    configured.setenv("PN_HISTORY_POLICY", "auto")
    configured.setenv("PN_BASE_URL", "https://example.com/v1")
    cfg = PenumbraConfig.from_env()
    for response in (httpx.Response(302), httpx.Response(200, json={"data": [None]}),
                     httpx.Response(200, text="invalid")):
        configured.setattr(httpx, "get", lambda *a, response=response, **kw: response)
        assert history.plan(cfg, AnswerQuestion).reason == "unknown_limit"

    def unavailable(*args, **kwargs):
        raise httpx.ConnectTimeout("unavailable")

    configured.setattr(httpx, "get", unavailable)
    assert history.plan(cfg, AnswerQuestion).options() == {}


def test_benchmark_reports_missing_runs_and_nearest_rank():
    from scripts.history_benchmark import distribution, measure

    assert distribution([]) == {"n": 0}
    assert distribution(list(range(20, 0, -1))) == {"n": 20, "p50": 10, "p95": 19, "p100": 20}
    run = measure([{"type": "run_start", "payload": {}, "ts": 0}])
    assert run["ok"] is None and run["verified_calls"] == 0 and "estimated_input" not in run
