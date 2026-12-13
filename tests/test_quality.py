"""Regressions from the public-source planner comparison, plus broken model replies."""

import asyncio
import json

import pytest
from rlm_harness import RLMConfig, runtime
from rlm_harness.testing import ScriptedInterpreter, call, scripted_lm, submit
from rlm_harness.trace import TraceRecorder, load_events

from penumbra.instructions import make_grounded_validator
from penumbra.quality import IncompleteOutput, check_result, evidence_issue, quote_checker
from penumbra.schema import FAQ, Answer, Citation, PodcastScript, Timeline
from penumbra.task import AnswerQuestion

BLOB = "[[SRC:s1|page:1]]\nIce may exist.\n\n[[SRC:s1|page:2]]\nThe “ma\ufffeneuver”\r\n  ended."


def test_evidence_checks_stay_in_the_named_block_and_preserve_numbers():
    match = quote_checker(BLOB)
    cite = Citation(source_id="s1", locator="page:2", quote='The "maneuver" ended.')
    assert match(cite)
    assert not match(cite.model_copy(update={"quote": "Ice may exist."}))
    assert not match(cite.model_copy(update={"quote": " "}))
    assert match(cite.model_copy(update={"locator": "page:3"})) is None
    assert not quote_checker("[[SRC:s1|page:2]]\n20–30%")(cite.model_copy(update={"quote": "2030%"}))


@pytest.mark.parametrize("model,field", [(PodcastScript, "utterances"), (FAQ, "items"), (Timeline, "events")])
def test_empty_requires_an_explicit_collection_only_on_generation(model, field):
    legacy = model.model_validate({})
    assert getattr(legacy, field) == []
    with pytest.raises(IncompleteOutput):
        check_result(legacy)
    assert check_result(model.model_validate({field: []})) == legacy


def test_malformed_draft_does_not_echo_the_fragment_and_can_be_fixed():
    validate = make_grounded_validator(Answer)
    verdict = validate('{"text":"private fragment')
    assert verdict.startswith("Validation failed") and "json.dumps" in verdict
    assert "private" not in verdict
    assert validate(None).startswith("Validation failed")
    assert validate('{"text":"No evidence."}').startswith("Validation successful")


@pytest.mark.parametrize("text", [
    "以下表格以出處資料比較四個天體上水的型態、證據、年份及仍不確定之處。",
    "Here is a table comparing the targets:", "| A | B |\n| --- | --- |", " ", '{"text":"unfinished',
])
def test_incomplete_answer_is_rejected_even_if_model_skipped_validation(text):
    with pytest.raises(IncompleteOutput):
        check_result(Answer(text=text))


def test_gap_uncertainty_and_misplaced_span():
    match = quote_checker(BLOB)
    assert evidence_issue(Answer(text="The ice is there."), match)
    assert not evidence_issue(Answer(text="資料未提供票價。"), match)
    cite = Citation(source_id="s1", locator="page:1", quote="Ice may exist.",
                    answer_span="Ice definitely exists.")
    draft = Answer(text=cite.answer_span, citations=[cite])
    assert "certainty" in evidence_issue(draft, match)
    draft.citations[0].answer_span = "wrong"
    assert "answer_span" in evidence_issue(draft, match)
    assert check_result(Answer(text="以下表格比較：\n|a|b|\n|-|-|\n|1|2|"))


def test_real_planner_corrects_bad_quote_and_malformed_json(tmp_path):
    cite = {"source_id": "s1", "locator": "page:1", "quote": "Ice may exist."}
    answer = {"text": "Ice may exist.", "citations": [cite]}
    bad = {**answer, "citations": [{**cite, "quote": "Ice exists."}]}
    drafts = ['{"text":"broken', json.dumps(bad), json.dumps(answer)]
    lm = scripted_lm([{"reasoning": "Check", "code": "step()"} for _ in range(4)])
    runtime.configure(RLMConfig(main_model="x", sub_model="x", observe=False), main_lm=lm, sub_lm=lm)
    interpreter = ScriptedInterpreter([
        *(call("validate_answer", data_json_str=draft) for draft in drafts), submit({"answer": answer}),
    ])
    path = str(tmp_path / "quality.jsonl")
    with TraceRecorder(path, run_id="quality"):
        result = asyncio.run(AnswerQuestion(interpreter=interpreter).arun(
            sources=BLOB, question="Ice?", output_language="English", conversation_history="",
        ))
    assert result.citations[0].quote == cite["quote"]
    from rlm_harness import export_sft_turns, group_by_run

    from penumbra.sft import clean_sft_turns

    events = load_events(path)
    assert [e["payload"]["ok"] for e in events if e["type"] == "tool_call"] == [False, False, True]
    checks = [e["payload"] for e in events if e["type"] == "correction_check"
              and e["payload"]["scope"] == "turn"]
    assert [(c["call_key"], c["completed"]) for c in checks] == [
        (f"action:{i}", done) for i in range(3) for done in (False, True)
    ]
    assert all(c["actor"] == "application" and c["detail"] == {"checker": "validate_answer"}
               for c in checks)
    runs = group_by_run(events)
    rows = export_sft_turns(runs, render="adapter")
    assert [[c["reason"] for c in r["provenance"]["turn"]] for r in rows] == [
        ["invalid_json"], ["evidence"], [], [],
    ]
    assert [r["call_key"] for r in rows] == [f"action:{i}" for i in range(4)]
    assert list(clean_sft_turns(runs)) == rows[2:]
    assert all(r["verified"] is True for r in rows)


@pytest.mark.parametrize("raw,broken", [
    ('{"answer":{"text":"The article concludes that', True),
    ('{"answer":{"text":"ok"}} {"answer":{"text":"unfinished', True),
    ('{"answer":{"text":"first","text":"second"}}', True),
    ('{"answer":{"text":"Ready","citations":[', True),
    ('{"answer":{"text":"Ready","citations":"["}}', True),
    ('{"answer":{"text":"Ready"}}', False),
    ('```json\n{"answer":{"text":"Ready"}}\n```', False),
])
def test_real_extract_distinguishes_repaired_fragment_from_complete_reply(raw, broken):
    lm = scripted_lm([{"plan": "Read", "code": "print(1)"}, {"answer": {}}])
    fmt = lm._format_answer_fields
    lm._format_answer_fields = lambda fields: raw if "answer" in fields else fmt(fields)
    runtime.configure(
        RLMConfig(main_model="x", sub_model="x", max_iterations=1, max_retries=1, observe=False),
        main_lm=lm, sub_lm=lm,
    )
    task = AnswerQuestion(interpreter=ScriptedInterpreter(["ok"]))
    inputs = {"sources": BLOB, "question": "Ice?", "output_language": "English", "conversation_history": ""}
    if broken:
        with pytest.raises(IncompleteOutput):
            task.run(**inputs)
    else:
        assert task.run(**inputs).text == "Ready"


def test_evidence_feedback_batches_mistakes_and_flags_an_unrelated_list():
    match = quote_checker(BLOB)
    draft = Answer(text="Ice?", citations=[
        Citation(source_id="s1", locator="page:1", quote="unrelated", answer_span="bad"),
        Citation(source_id="s1", locator="page:1", quote="Ice may exist.", answer_span="other"),
    ])
    feedback = evidence_issue(draft, match)
    assert "citations[0].quote" in feedback and "citations[1].answer_span" in feedback
    assert "unrelated" in evidence_issue(Answer(text="沒有票價。文章內容分別是月球、火星。"), match)
