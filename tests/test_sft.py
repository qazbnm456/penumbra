"""Real planner trace through Penumbra's SFT selection. No model service or training data."""

import json
from collections import Counter

import pytest
from rlm_harness import RLMConfig, run_corrections, runtime
from rlm_harness.dataset import export_sft_turns
from rlm_harness.testing import ScriptedInterpreter, scripted_lm, submit
from rlm_harness.trace import TraceRecorder, group_by_run, load_events

from penumbra.quality import OUTPUT_CHECK, IncompleteOutput, traced_result
from penumbra.schema import FAQ, Answer, KeyInsight, PodcastScript, Summary, Timeline
from penumbra.sft import clean_sft_turns, main
from penumbra.task import AnswerQuestion


def coverage(facts):
    return [c["completed"] for c in facts["checks"] if c.get("artifact") == OUTPUT_CHECK]


def run_task(path, answer, *, extract=False, wrap=False, code="print(1)", first="1"):
    lm = scripted_lm([
        {"reasoning": "Read", "code": code},
        {"answer": answer} if extract else {"reasoning": "Submit", "code": "SUBMIT(answer=value)"},
    ])
    if wrap:
        fmt = lm._format_answer_fields
        lm._format_answer_fields = lambda fields: (
            '"plan": "Read", "code": "print(1)"' if fields.get("code") == "print(1)" else fmt(fields)
        )
    runtime.configure(
        RLMConfig(main_model="x", sub_model="x", max_iterations=1 if extract else 2, observe=False),
        main_lm=lm, sub_lm=lm,
    )
    task = AnswerQuestion(interpreter=ScriptedInterpreter([first, submit({"answer": answer})]))
    with TraceRecorder(str(path), run_id="test"):
        return task.run(sources="[[SRC:s1|whole]]\nRed.", question="Color?", output_language="English",
                        conversation_history="")


@pytest.mark.parametrize("extract", [False, True])
def test_clean_round_trip_and_private_export(tmp_path, extract):
    path = tmp_path / "trace.jsonl"
    run_task(path, {"text": "Red."}, extract=extract)
    runs = group_by_run(load_events(str(path)))
    expected = export_sft_turns(runs, render="adapter", custom_types={"Answer": Answer})
    assert len(expected) == 2
    counts = Counter()
    rows = list(clean_sft_turns(runs, counts=counts))
    assert rows == expected, (counts, [r["assistant"] for r in expected])
    assert not list(clean_sft_turns(runs, exclude_runs={"test"}))
    single = tmp_path / "reviewed.jsonl"
    main([str(path), "--exclude-turn", "test", "0", expected[-1]["kind"], "1", "--output", str(single)])
    assert json.loads(single.read_text()) == expected[0]
    output = tmp_path / "private.jsonl"
    with pytest.raises(SystemExit):
        main([str(path), "--exclude-turn", "test", "0", "action", "99", "--output", str(output)])
    assert not output.exists()
    main([str(path), "--output", str(output)])
    assert not output.stat().st_mode & 0o077
    assert [json.loads(line) for line in output.read_text().splitlines()] == expected
    with pytest.raises(FileExistsError):
        main([str(path), "--output", str(output)])
    other = tmp_path / "duplicate.jsonl"
    with pytest.raises(ValueError, match="Duplicate"):
        main([str(path), str(path), "--output", str(other)])
    assert not other.exists()


def test_followups_preserve_original_result_and_exclude_artifact(tmp_path):
    path = tmp_path / "trace.jsonl"
    result = run_task(path, {"text": "Red.", "follow_ups": ["Which?", "Which?"]})
    assert result.follow_ups == ["Which?"]
    events = load_events(str(path))
    assert next(e["payload"] for e in events if e["type"] == "result")["output"]["follow_ups"] == [
        "Which?", "Which?",
    ]
    assert not any(e["type"] == "penumbra_sft" for e in events)
    facts = run_corrections(events)
    assert facts["known"] and coverage(facts) == [False, True]
    assert facts["corrections"] == [{
        "actor": "application", "kind": "content_change", "reason": "follow_ups", "applied": True,
        "artifact": "answer.follow_ups", "scope": "artifact", "source": "recorded",
    }]
    assert not list(clean_sft_turns(group_by_run(events)))


@pytest.mark.parametrize("model,fields,change", [
    (Answer, {"text": "Red. [[C:s1]]"}, "display_markers"),
    (Summary, {"text": "紅色,藍色"}, "display_polish"),
    (FAQ, {"items": [{"question": "Color?", "answer": " Red."}]}, "display_polish"),
    (Timeline, {"events": [{"when": "Now", "description": "Red. [[SRC:s1|whole]]"}]}, "display_markers"),
    (KeyInsight, {"text": "Red.", "citations": [
        {"source_id": "s1", "locator": "whole", "quote": "Red.", "answer_span": "Blue."},
    ]}, "display_span"),
    (PodcastScript, {"utterances": [{"speaker": "host_a", "text": "Red. [[C:s1]]"}]}, "display_markers"),
])
def test_display_projection_is_not_written_back_or_copied_into_flags(tmp_path, model, fields, change):
    path = str(tmp_path / "trace.jsonl")
    value = model.model_validate(fields)
    original = value.model_dump()
    with TraceRecorder(path, run_id="test"):
        assert traced_result(value, artifact="test").model_dump() == original
    assert run_corrections(load_events(path))["corrections"] == [{
        "actor": "application", "kind": "display_normalization", "reason": change, "applied": False,
        "artifact": "test", "scope": "artifact", "source": "recorded",
        "detail": {"stage": "display_projection", "would_change": True},
    }]


def test_rejected_extract_cannot_be_mistaken_for_success(tmp_path):
    path = str(tmp_path / "trace.jsonl")
    with TraceRecorder(path, run_id="test"), pytest.raises(IncompleteOutput):
        traced_result(Answer(text="Auto-closed"), artifact="answer", broken=True)
    events = load_events(path)
    facts = run_corrections(events)
    assert coverage(facts) == [False]
    assert [(c["detail"]["checker"], c["completed"]) for c in facts["checks"][1:]] == [
        ("incomplete", False), ("incomplete", True),
    ]
    assert facts["corrections"][0]["kind"] == "output_rejection"
    assert facts["corrections"][0]["applied"] is False
    assert not list(clean_sft_turns(group_by_run(events)))


@pytest.mark.parametrize("change,reason", [
    ({"parse_wrapped": True}, "parse_wrapped"),
    ({"completion": None}, "rendered"),
    ({"messages_sha256": None}, "unverified"),
    ({"messages_sha256": "wrong"}, "unverified"),
    ({"completion": '{"plan":"Read","code":"print( 1 )"}'}, "code_reformatted"),
    ({"completion": '{"code":"print(1)'}, "nonstandard_json"),
])
def test_turn_exclusion_keeps_sibling_with_its_original_history(tmp_path, change, reason):
    path = tmp_path / "trace.jsonl"
    run_task(path, {"text": "Red."})
    events = load_events(str(path))
    next(e["payload"] for e in events if e["type"] == "main_step").update(change)
    runs = group_by_run(events)
    raw = export_sft_turns(runs, render="adapter")
    counts = Counter()
    assert list(clean_sft_turns(runs, counts=counts)) == raw[1:]
    assert counts == {"turns/" + reason: 1, "turns/kept": 1}


def insert_before_end(events, *extra):
    return [dict(e, step_id=i, run_id="test") for i, e in enumerate([*events[:-1], *extra, events[-1]])]


def test_legacy_reader_requires_positive_coverage_and_skips_failed_validation(tmp_path):
    path = tmp_path / "trace.jsonl"
    run_task(path, {"text": "Red."})
    events = [e for e in load_events(str(path)) if e["type"] != "correction_check"]
    events[0]["payload"].pop("provenance")
    for event in events:
        event["payload"].pop("call_key", None)
    marker = {"type": "penumbra_sft", "payload": {"version": 1, "changes": []}}
    clean = insert_before_end(events, marker)
    rows = list(clean_sft_turns({"test": clean}))
    assert len(rows) == 2 and not rows[0]["provenance"]["known"]
    tool = {"type": "tool_call", "payload": {"tool": "validate_answer", "ok": False}}
    counts = Counter()
    assert not list(clean_sft_turns({"test": insert_before_end(clean, tool)}, counts=counts))
    assert counts == {"runs/validator_feedback": 1}
    for sample in (insert_before_end(events), clean[:-1], insert_before_end(clean, marker), clean + clean):
        assert not list(clean_sft_turns({"test": sample}))
    marker["payload"]["changes"] = ["display_span"]
    assert not list(clean_sft_turns({"test": clean}))


def test_new_writer_requires_our_completed_check_even_with_a_legacy_marker(tmp_path):
    path = tmp_path / "trace.jsonl"
    run_task(path, {"text": "Red."})
    events = load_events(str(path))
    start, end = [e for e in events if e["payload"].get("artifact") == OUTPUT_CHECK]
    bare = [e for e in events if e["type"] != "correction_check"]
    marker = {"type": "penumbra_sft", "payload": {"version": 1, "changes": []}}
    unrelated = dict(end, payload=dict(end["payload"], artifact="other"))
    for additions in ([], [marker], [start], [start, unrelated], [start, end, start], [end, end]):
        assert not list(clean_sft_turns({"test": insert_before_end(bare, *additions)}))
    events[-1]["payload"]["ok"] = False
    assert not list(clean_sft_turns({"test": events}))


def test_attempt_and_call_identity_ignore_unrelated_attempts(tmp_path):
    path = tmp_path / "trace.jsonl"
    run_task(path, {"text": "Red."})
    events = load_events(str(path))
    payload = {"actor": "application", "kind": "content_change", "applied": True, "reason": "edited",
               "attempt": 4, "scope": "turn", "call_key": "action:0", "role": "action"}

    def selected(**overrides):
        correction = {"type": "correction", "payload": {**payload, **overrides}}
        return list(clean_sft_turns({"test": insert_before_end(events, correction)}))

    rows = selected()
    assert len(rows) == 2 and rows[0]["provenance"]["other_attempts"][0]["attempt"] == 4
    assert [r["turn"] for r in selected(attempt=0)] == [1]
    assert not selected(attempt=0, call_key="action:99")
    assert not selected(scope="attempt", attempt=0)
    assert not selected(scope="run")
    assert not selected(scope="artifact", applied=False, kind="display_normalization")


def test_kit_marks_a_real_braceless_reply_before_filtering(tmp_path):
    path = tmp_path / "wrapped.jsonl"
    run_task(path, {"text": "Red."}, wrap=True)
    events = load_events(str(path))
    steps = [e["payload"] for e in events if e["type"] == "main_step"]
    assert [p.get("parse_wrapped") for p in steps] == [True, None]
    counts = Counter()
    rows = list(clean_sft_turns(group_by_run(events), counts=counts))
    assert counts == {"turns/parse_wrapped": 1, "turns/kept": 1}
    assert [r["turn"] for r in rows] == [1]


@pytest.mark.parametrize("code,reason", [
    ("print(1)\n", None),
    (" \t\nprint(1)\r\n ", None),
    ("```python\nprint(1)\n```", "code_fence_strip"),
    ("Explanation\n```python\nprint(1)\n```", "code_fence_extract"),
    ("```python\nprint(1)\n```\n```python\nprint(2)\n```", "code_fence_extract"),
    ('example = """```python\nprint(1)\n```\n"""', "code_fence_extract"),
])
def test_sft_compares_executed_code_but_keeps_original_completion(tmp_path, code, reason):
    path = tmp_path / "trace.jsonl"
    run_task(path, {"text": "Red."}, code=code)
    events = load_events(str(path))
    action = next(e["payload"] for e in events if e["type"] == "main_step")
    assert action["code_raw"] == code and action["code"] == "print(1)"
    runs = group_by_run(events)
    raw = export_sft_turns(runs, render="adapter")
    assert json.loads(raw[0]["assistant"]["content"])["code"] == code
    assert all(r["verified"] for r in raw)
    counts = Counter()
    kept = list(clean_sft_turns(runs, counts=counts))
    if reason:
        assert raw[0]["provenance"]["turn"][0]["reason"] == reason
        assert kept == raw[1:]
        assert counts == {"turns/" + reason: 1, "turns/kept": 1}
    else:
        assert raw[0]["provenance"]["turn"] == []
        assert kept == raw
        assert counts == {"turns/kept": 2}


def test_repeated_validator_calls_share_a_turn_but_have_separate_checks(tmp_path):
    def validate_twice(tools, variables):
        tools["validate_answer"]("bad")
        return tools["validate_answer"]('{"text":"No information."}')

    path = tmp_path / "trace.jsonl"
    run_task(path, {"text": "No information."}, first=validate_twice)
    events = load_events(str(path))
    facts = run_corrections(events)
    checks = [c for c in facts["checks"] if c["scope"] == "turn"]
    assert [c["completed"] for c in checks] == [False, True, False, True]
    assert all(c["actor"] == "application" and c["detail"] == {"checker": "validate_answer"}
               and c["call_key"] == "action:0" and c["attempt"] == 0 for c in checks)
    assert [(c["actor"], c["call_key"], c["reason"]) for c in facts["corrections"]] == [
        ("validator", "action:0", "invalid_json"),
    ]
    assert [row["call_key"] for row in clean_sft_turns(group_by_run(events))] == ["action:1"]
    # Even if a writer lost a whole pair, its tool event still witnesses the missing check.
    positions = [i for i, e in enumerate(events)
                 if e["type"] == "correction_check" and e["payload"]["scope"] == "turn"]
    for lost in (positions[:1], positions[:2]):
        damaged = [e for i, e in enumerate(events) if i not in lost]
        counts = Counter()
        renumbered = [dict(e, step_id=i) for i, e in enumerate(damaged)]
        assert not list(clean_sft_turns({"test": renumbered}, counts=counts))
        assert counts == {"runs/incomplete_check": 1}


def test_output_check_stages_and_older_aggregate_only_trace(tmp_path):
    path = tmp_path / "trace.jsonl"
    run_task(path, {"text": "Red."}, extract=True)
    events = load_events(str(path))
    checks = run_corrections(events)["checks"]
    stages = [c for c in checks if c["scope"] == "artifact" and c["artifact"] != OUTPUT_CHECK]
    assert [(c["detail"]["checker"], c["completed"]) for c in stages] == [
        (name, done) for name in ("incomplete", "follow_ups", "display_markers", "display_polish",
                                  "display_span") for done in (False, True)
    ]
    guards = [c for c in checks if c["scope"] == "turn"]
    assert guards and all(c["call_key"] == "extract:0" and c["detail"]["checker"] == "extract_guard"
                          for c in guards)
    assert checks[-1]["detail"]["extract_checks"] == len(guards) // 2
    missing = [e for e in events if e["type"] != "correction_check" or e["payload"]["scope"] != "turn"]
    assert not list(clean_sft_turns({"test": [dict(e, step_id=i) for i, e in enumerate(missing)]}))
    bare = [e for e in events
            if e["type"] != "correction_check" or e["payload"].get("artifact") == OUTPUT_CHECK]
    bare = [dict(e, step_id=i) for i, e in enumerate(bare)]
    assert not list(clean_sft_turns({"test": bare}))
    for e in bare:
        if e["type"] == "correction_check":
            e["payload"].pop("detail")
    assert len(list(clean_sft_turns({"test": bare}))) == 2


def test_interrupted_projection_is_not_a_clean_pass(tmp_path, monkeypatch):
    def interrupt(*args):
        raise RuntimeError("interrupted")

    monkeypatch.setattr("penumbra.citations.display_citations", interrupt)
    path = str(tmp_path / "trace.jsonl")
    with TraceRecorder(path, run_id="test"), pytest.raises(RuntimeError, match="interrupted"):
        traced_result(Answer(text="Red."), artifact="answer")
    facts = run_corrections(load_events(path))
    assert coverage(facts) == [False]
    assert facts["checks"][-1]["detail"] == {"checker": "display_span"}
    assert facts["checks"][-1]["completed"] is False
    assert not facts["corrections"]


def test_validator_reason_codes_and_success_are_stable(tmp_path):
    from penumbra.instructions import make_grounded_validator
    from penumbra.quality import quote_checker

    checker = quote_checker("[[SRC:s1|whole]]\nRed.")
    validate = make_grounded_validator(
        Answer, coordinates=lambda: {"s1|whole"}, script=lambda: "hant", matches=lambda: checker,
    )
    citation = {"source_id": "s1", "locator": "whole", "quote": "Red."}
    path = str(tmp_path / "trace.jsonl")
    with TraceRecorder(path, run_id="test"):
        validate("{")
        for draft in [
            {}, {"text": " "}, {"text": "Red. [[SRC:s1|whole]]"},
            {"text": "Red.", "citations": [dict(citation, locator="missing")]},
            {"text": "Red.", "citations": [dict(citation, quote="Blue.")]},
            {"text": "这个问题", "citations": [citation]},
            {"text": "Red.", "citations": [citation]},
        ]:
            validate(json.dumps(draft))
    facts = run_corrections(load_events(path))
    assert [c["reason"] for c in facts["corrections"]] == [
        "invalid_json", "schema", "incomplete", "citation_marker",
        "citation_coordinate", "evidence", "script",
    ]
    assert all(c["actor"] == "validator" and c["applied"] is False for c in facts["corrections"])
    assert [c["completed"] for c in facts["checks"]] == [False, True] * 8
    assert all(c["scope"] == "run" and c["requested_scope"] == "turn" for c in facts["checks"])


def test_validator_exception_leaves_check_open(tmp_path):
    from penumbra.instructions import make_grounded_validator

    def interrupt():
        raise RuntimeError("interrupted")

    path = str(tmp_path / "trace.jsonl")
    validate = make_grounded_validator(Answer, coordinates=interrupt)
    with TraceRecorder(path, run_id="test"), pytest.raises(RuntimeError, match="interrupted"):
        validate('{"text":"Red."}')
    facts = run_corrections(load_events(path))
    assert [c["completed"] for c in facts["checks"]] == [False]
    assert not facts["corrections"]


@pytest.mark.parametrize("raw,reason", [
    ("not an object", "submit_not_dict"),
    ({"other": "missing"}, "submit_missing_fields"),
    ({"answer": {"text": ["invalid"]}}, "submit_type_error"),
])
def test_native_submit_rejection_excludes_only_the_rejected_call(tmp_path, raw, reason):
    from dspy.primitives.code_interpreter import FinalOutput

    path = tmp_path / "trace.jsonl"
    run_task(path, {"text": "Red."}, code="SUBMIT(value)", first=FinalOutput(raw))
    events = load_events(str(path))
    facts = run_corrections(events)
    (rejection,) = facts["corrections"]
    assert rejection["actor"] == "validator" and rejection["kind"] == "validation_feedback"
    assert rejection["reason"] == reason and rejection["applied"] is False
    assert rejection["scope"] == "turn" and rejection["call_key"] == "action:0"
    checks = [c for c in facts["checks"] if c["actor"] == "validator"]
    assert [c["completed"] for c in checks] == [False, True]
    assert all(c["scope"] == "attempt" and c["attempt"] == rejection["attempt"]
               and c["detail"]["checker"] == "submit" for c in checks)
    (kept,) = clean_sft_turns(group_by_run(events))
    assert kept["call_key"] == "action:1" and kept["verified"] is True
    assert not kept["provenance"]["turn"]


def test_submit_feedback_cannot_cover_a_missing_draft_rejection(tmp_path):
    def reject_both(tools, variables):
        tools["validate_answer"]("{")
        return {"other": "missing"}

    path = tmp_path / "trace.jsonl"
    run_task(path, {"text": "Red."}, first=reject_both)
    events = load_events(str(path))
    assert [c["reason"] for c in run_corrections(events)["corrections"]] == [
        "invalid_json", "submit_missing_fields",
    ]
    assert [r["call_key"] for r in clean_sft_turns(group_by_run(events))] == ["action:1"]
    damaged = [e for e in events if e["payload"].get("reason") != "invalid_json"]
    counts = Counter()
    assert not list(clean_sft_turns({"test": insert_before_end(damaged)}, counts=counts))
    assert counts == {"runs/validator_feedback": 1}


def test_submit_check_is_scoped_to_the_exported_attempt(tmp_path):
    path = tmp_path / "trace.jsonl"
    run_task(path, {"text": "Red."})
    events = load_events(str(path))
    start, end = [e for e in events if e["type"] == "correction_check"
                  and e["payload"]["actor"] == "validator"]
    previous = dict(start, payload=dict(start["payload"], attempt=4))
    assert len(list(clean_sft_turns({"test": insert_before_end(events, previous)}))) == 2
    events.remove(end)
    counts = Counter()
    assert not list(clean_sft_turns({"test": insert_before_end(events)}, counts=counts))
    assert counts == {"runs/incomplete_check": 1}
