"""Offline planner measurements. No model, network, document content or trace paths in the report.

uv run python scripts/history_benchmark.py
uv run python scripts/history_benchmark.py path/to/traces/*.jsonl
"""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import os
import tempfile
from pathlib import Path

from penumbra.history import HistoryPlan, count_messages
from penumbra.trajectory import context_summary


def distribution(values: list[int]) -> dict:
    """Nearest rank over observed values only."""
    ordered = sorted(values)
    result = {"n": len(ordered)}
    if ordered:
        for pct in (50, 95, 100):
            result[f"p{pct}"] = ordered[math.ceil(pct * len(ordered) / 100) - 1]
    return result


def measure(events: list[dict]) -> dict:
    from rlm_harness.dataset import export_sft_turns
    from rlm_harness.memory_tasks import EntityMerges, LongLabels
    from rlm_harness.prompt_record import RenderError
    from rlm_harness.trace import group_by_run

    from penumbra.schema import FAQ, Answer, KeyInsight, PodcastScript, Summary, Timeline

    models = (Answer, FAQ, KeyInsight, PodcastScript, Summary, Timeline, EntityMerges, LongLabels)
    ctx = context_summary(events) or {}
    end = next((e for e in reversed(events) if e["type"] == "run_end"), None)
    verified = []
    if ctx.get("calls"):
        try:
            rows = export_sft_turns(
                group_by_run(events), render="adapter", custom_types={m.__name__: m for m in models},
            )
        except RenderError:
            rows = []
        verified = [r for r in rows if r.get("verified") is True]
    start = next((e for e in events if e["type"] == "run_start"), None)
    result = {
        **ctx,
        "ok": end["payload"].get("ok") if end else None,
        "seconds": round(end["ts"] - start["ts"], 2) if end and start else None,
        "verified_calls": len(verified),
    }
    if not verified or len(verified) != ctx["calls"]:
        return result
    sizes = []
    previous = []
    fresh = 0
    for row in verified:
        messages = row["messages"]
        size = count_messages(messages)
        sizes.append(size)
        # Compare complete messages only. A provider may reuse a different number of tokens.
        shared = 0
        for a, b in zip(previous, messages):
            if a != b:
                break
            shared += 1
        fresh += size - (count_messages(messages[:shared]) - 3)
        previous = messages
    return {
        **result, "estimated_input": sum(sizes), "estimated_peak": max(sizes),
        "estimated_outside_adjacent_prefix": fresh,
    }


def synthetic(n: int, size: int, mode: str) -> dict:
    """Same scripted answers, outputs and steps in all arms. Drive the real planner and validator."""
    from rlm_harness import RLMConfig, runtime
    from rlm_harness.testing import ScriptedInterpreter, call, scripted_lm, submit
    from rlm_harness.trace import TraceRecorder, load_events

    from penumbra.task import AnswerQuestion

    answer = {"text": "月球。", "citations": [{"source_id": "s1", "locator": "whole", "quote": "月球"}]}
    parts = [(f"第{i}段，研究人員比較月球不同區域的水冰分布。\n" * size)[:size] for i in range(n - 2)]
    actions = [
        {"reasoning": f"核對第{i}段", "code": f"print(sources[{i * size}:{(i + 1) * size}])"}
        for i in range(n - 2)
    ]
    lm = scripted_lm(actions + [
        {"reasoning": "驗證", "code": "validate_answer(...)"}, {"reasoning": "提交", "code": "SUBMIT(...)"},
    ])
    runtime.configure(
        RLMConfig(main_model="x", sub_model="x", max_iterations=25, max_output_chars=40000, observe=False),
        main_lm=lm, sub_lm=lm,
    )
    it = ScriptedInterpreter(parts + [
        call("validate_answer", data_json_str=json.dumps(answer)), submit({"answer": answer}),
    ])
    plan = HistoryPlan(mode, 131072, 32768, 24000 if mode == "budget" else None)
    task = AnswerQuestion(interpreter=it, **plan.options())
    with tempfile.TemporaryDirectory() as tmp:
        path = str(Path(tmp) / "test.jsonl")
        with TraceRecorder(path, run_id="offline", meta={"history": vars(plan)}):
            asyncio.run(task.arun(
                output_language="Traditional Chinese", sources="[[SRC:s1|whole]]\n" + "".join(parts),
                conversation_history="(none)", question="研究對象是哪一個天體？",
            ))
        result = measure(load_events(path))
        if result["verified_calls"] != n:
            raise RuntimeError("Adapter replay did not verify every scripted step")
        return {"steps": n, "output_chars": size, **result}


def main() -> None:
    os.environ["PYTHON_DOTENV_DISABLED"] = "1"
    os.environ["LITELLM_LOCAL_MODEL_COST_MAP"] = "True"
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("traces", type=Path, nargs="*")
    args = parser.parse_args()
    if args.traces:
        from rlm_harness.trace import group_by_run, load_events

        runs = [
            measure(events)
            for path in args.traces
            for events in group_by_run(load_events(str(path))).values()
        ]
    else:
        runs = [synthetic(n, size, mode) for n, size in [(3, 500), (9, 4000), (16, 500), (16, 4000)]
                for mode in ("full", "latest", "budget")]
    print(json.dumps({
        "runs": runs,
        "observed_peaks": distribution([r["peak"] for r in runs if r.get("peak")]),
        "incomplete": sum(r["ok"] is None for r in runs),
        "failures": sum(r["ok"] is False for r in runs),
    }, indent=2))


if __name__ == "__main__":
    main()
