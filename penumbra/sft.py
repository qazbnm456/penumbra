"""Offline selection of unchanged model targets from Penumbra traces.

Run with python -m penumbra.sft. No trainer policy is applied to the raw traces or benchmarks.
"""

from __future__ import annotations

import argparse
import json
import os
from collections import Counter
from pathlib import Path
from tempfile import NamedTemporaryFile

from rlm_harness import export_sft_turns, run_corrections
from rlm_harness.prompt_record import RenderError
from rlm_harness.trace import group_by_run, load_events

from .model_json import parse
from .quality import OUTPUT_CHECK
from .schema import FAQ, Answer, KeyInsight, PodcastScript, Summary, Timeline

_MODELS = (Answer, FAQ, KeyInsight, PodcastScript, Summary, Timeline)


def _complete_checks(events, checks):
    """Require the coverage promised by this writer. Older 2.2 traces only marked the full pass."""
    start, end = checks
    if start.get("completed") is not False or end.get("completed") is not True:
        return False
    detail = start.get("detail", {})
    if detail != end.get("detail", {}):
        return False
    if not detail:
        return not any(
            e["type"] == "correction_check" and e["payload"].get("detail", {}).get("checker") == "incomplete"
            for e in events
        )
    output = detail.get("output")
    if detail.get("version") != 2 or not isinstance(output, str) or not output:
        return False

    required = [("incomplete", output)]
    if output == "answer":
        required.append(("follow_ups", "answer.follow_ups"))
    required.extend((name, output) for name in ("display_markers", "display_polish", "display_span"))
    expected = [(name, field, done) for name, field in required for done in (False, True)]
    stages = []
    pending = set()
    completed = Counter()
    inspections = detail.get("extract_checks")
    if type(inspections) is not int or inspections < 0:
        return False
    expected_calls = Counter(extract_guard=inspections)
    in_output = False
    for event in events:
        payload = event["payload"]
        if event["type"] == "tool_call" and str(payload.get("tool", "")).startswith("validate_"):
            expected_calls[payload["tool"]] += 1
        if event["type"] != "correction_check" or payload.get("actor") != "application":
            continue
        field = payload.get("artifact")
        done = payload.get("completed")
        if field == OUTPUT_CHECK:
            in_output = not done
            continue
        name = payload.get("detail", {}).get("checker")
        if not isinstance(name, str):
            continue
        if not isinstance(done, bool):
            return False
        if name.startswith("validate_") or name == "extract_guard":
            # A planner can invoke the same validator several times in one cell.
            key = (payload.get("attempt"), payload.get("call_key"), name)
            if payload.get("scope") != "turn" or None in key or done != (key in pending):
                return False
            if done:
                pending.remove(key)
                completed[name] += 1
            else:
                pending.add(key)
        elif in_output and payload.get("scope") == "artifact":
            stages.append((name, field, done))
    return not pending and completed == expected_calls and stages == expected


def _run_reason(events):
    types = [e["type"] for e in events]
    if (not events or types[0] != "run_start" or types[-1] != "run_end"
            or types.count("run_start") != 1 or types.count("run_end") != 1
            or events[-1]["payload"].get("ok") is not True):
        return "failed_or_incomplete"
    if any(e.get("step_id") != i for i, e in enumerate(events)):
        return "failed_or_incomplete"
    facts = run_corrections(events)
    failures = sum(
        e["type"] == "tool_call" and str(e["payload"].get("tool", "")).startswith("validate_")
        and e["payload"].get("ok") is not True for e in events
    )
    if not facts["known"]:
        # Only the pre-2.2 writer used this marker. Never let it bypass a missing new check.
        legacy = [e["payload"] for e in events if e["type"] == "penumbra_sft"]
        if len(legacy) != 1 or legacy[0].get("version") != 1:
            return "unknown"
        if legacy[0].get("changes") != []:
            return "artifact_changed"
        return "validator_feedback" if failures else None

    checks = [c for c in facts["checks"]
              if c.get("actor") == "application" and c.get("scope") == "artifact"
              and c.get("artifact") == OUTPUT_CHECK]
    if events[0]["payload"].get("provenance") != 1 or not checks:
        return "unknown"
    if len(checks) != 2 or not _complete_checks(events, checks):
        return "incomplete_check"
    # Native SUBMIT refusals share the actor and kind but cannot cover a missing validate_* verdict.
    if failures > sum(c["actor"] == "validator" and c["kind"] == "validation_feedback"
                      and not c["reason"].startswith("submit_")
                      for c in facts["corrections"]):
        return "validator_feedback"
    identities = {(e["payload"].get("attempt"), e["payload"].get("call_key"))
                  for e in events if e["type"] in ("main_step", "extract")}
    attempts = {attempt for attempt, _ in identities}
    # The kit brackets each attempt. A failed retry can leave its own pair open.
    submit_checks = [c for c in facts["checks"] if c.get("actor") == "validator"
                     and c.get("scope") == "attempt" and c.get("detail", {}).get("checker") == "submit"]
    if submit_checks:
        for attempt in attempts:
            pair = [c.get("completed") for c in submit_checks if c.get("attempt") == attempt]
            if pair != [False, True]:
                return "incomplete_check"
    for correction in facts["corrections"]:
        # The kit groups an unmatched turn under "attempt". Only a real sibling may
        # be ignored there. Earlier attempts need not have any exported calls.
        if (correction["scope"] == "turn" and correction.get("attempt") in attempts
                and (correction["attempt"], correction.get("call_key")) not in identities):
            return "ambiguous_calls"
        if correction["scope"] == "artifact":
            return "artifact_changed"
        if correction["scope"] == "run":
            return "run_correction"
    return None


def _turn_reason(row, payload):
    provenance = row["provenance"]
    # Other turns in this attempt can supply context for a useful self-correction.
    # A fallback to attempt scope, however, cannot be attributed more precisely.
    if any(c["scope"] == "attempt" for c in provenance["attempt"]):
        return "attempt_correction"
    if provenance["turn"]:
        first = provenance["turn"][0]
        if first.get("derived_from") == "parse_wrapped":
            return "parse_wrapped"
        if first.get("reason") in ("code_fence_strip", "code_fence_extract"):
            return first["reason"]
        return "validator_feedback" if first["kind"] == "validation_feedback" else "turn_correction"
    if row.get("assistant_source") != "completion":
        return "rendered"
    if row.get("verified") is not True:
        return "unverified"
    raw = row["assistant"]["content"]
    if not raw.strip():
        return "empty"
    if row["adapter"] == "json":
        # A valid request hash says nothing about DSPy's tolerant parsing of the reply.
        try:
            body = parse(raw)
        except (ValueError, RecursionError):
            return "nonstandard_json"
        if not isinstance(body, dict):
            return "nonstandard_json"
        if row["kind"] == "action":
            # DSPy strips the edges even without fences. Compare without rewriting
            # the target, and still catch differences in traces missing code_raw.
            written, executed = body.get("code"), payload.get("code")
            if not isinstance(written, str) or not isinstance(executed, str):
                return "nonstandard_json"
            if written.strip() != executed.strip():
                return "code_reformatted"
        elif not any(isinstance(body.get(k), dict) for k in payload.get("outputs", {})):
            return "nonstandard_json"
    return None


def clean_sft_turns(runs, *, exclude_runs=(), exclude_turns=(), counts=None):
    """Yield original adapter records. Counts describe disjoint reasons within each scope."""
    if counts is None:
        counts = Counter()
    for run_id, events in runs.items():
        reason = "manual" if run_id in exclude_runs else _run_reason(events)
        if reason:
            counts["runs/" + reason] += 1
            continue
        native = events[0]["payload"].get("provenance") == 1
        calls = {}
        for event in events:
            if event["type"] not in ("main_step", "extract"):
                continue
            action = event["type"] == "main_step"
            p = event["payload"]
            if native:
                key = (p.get("attempt"), p.get("call_key"))
                if None in key:
                    calls[key] = None
                    continue
            else:
                key = (p.get("attempt"), "action" if action else "extract",
                       p.get("turn" if action else "history_len"))
            calls[key] = p if key not in calls else None
        try:
            rows = export_sft_turns(
                {run_id: events}, render="adapter", custom_types={m.__name__: m for m in _MODELS},
            )
        except RenderError:
            counts["runs/render_error"] += 1
            continue
        if not rows or len(rows) != len(calls) or None in calls.values():
            counts["runs/ambiguous_calls"] += 1
            continue
        for row in rows:
            key = (row.get("attempt"), row["kind"], row["turn"])
            if (run_id, *key) in exclude_turns:
                counts["turns/manual"] += 1
                continue
            payload = calls.get((row.get("attempt"), row.get("call_key")) if native else key)
            reason = _turn_reason(row, payload) if payload else "unknown"
            counts["turns/" + (reason or "kept")] += 1
            if not reason:
                yield row


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("traces", nargs="+", type=Path)
    parser.add_argument("--exclude-run", action="append", default=[], help="omit a run ID (repeatable)")
    parser.add_argument("--exclude-turn", action="append", default=[], nargs=4,
                        metavar=("RUN_ID", "ATTEMPT", "KIND", "TURN"), help="omit a specific training target")
    parser.add_argument("--output", type=Path, help="new private JSONL file (default: count only)")
    args = parser.parse_args(argv)
    excluded = set()
    for run_id, attempt, kind, turn in args.exclude_turn:
        if kind not in ("action", "extract") or not attempt.isdecimal() or not turn.isdecimal():
            parser.error("--exclude-turn expects RUN_ID ATTEMPT action|extract TURN")
        excluded.add((run_id, int(attempt), kind, int(turn)))
    counts = Counter()
    seen = set()

    def write_rows(out):
        for path in args.traces:
            runs = group_by_run(load_events(str(path)))
            if seen.intersection(runs):
                raise ValueError("Duplicate run ID across trace files. Export each run only once.")
            seen.update(runs)
            for row in clean_sft_turns(
                runs, exclude_runs=args.exclude_run, exclude_turns=excluded, counts=counts,
            ):
                if out is not None:
                    out.write(json.dumps(row, ensure_ascii=True, allow_nan=False) + "\n")

        if set(args.exclude_run) - seen or counts["turns/manual"] != len(excluded):
            parser.error("An exclusion did not match. Check run IDs and omit turns already excluded by run.")

    if args.output:
        # Private even with a permissive umask. Publish only after every input succeeds.
        with NamedTemporaryFile("w", dir=args.output.parent, encoding="utf-8", delete=False) as out:
            try:
                write_rows(out)
                out.close()
                os.link(out.name, args.output)
            finally:
                Path(out.name).unlink()
    else:
        write_rows(None)
    print(json.dumps(counts, sort_keys=True))


if __name__ == "__main__":
    main()
