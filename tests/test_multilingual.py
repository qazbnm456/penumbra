"""Synthetic reading checks. Each wrong answer cites the same real block as the right one."""

import json
import random
import unicodedata
from pathlib import Path

import pytest

from penumbra.citations import strip_markers, verify_citations
from penumbra.claims import review_claim, review_scope
from penumbra.corpus import Corpus
from penumbra.model_json import parse, parse_extract
from penumbra.quality import IncompleteOutput, check_result, evidence_issue, normalized, quote_checker
from penumbra.schema import Answer, Citation, Source, SourceBlock

CASES = json.loads((Path(__file__).parent / "fixtures/multilingual.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("language,quote,good,bad,reason", CASES, ids=[c[0] for c in CASES])
def test_paired_claims(language, quote, good, bad, reason):
    corpus = Corpus()
    corpus.add(Source(id="s1", origin=language, kind="text",
                      blocks=[SourceBlock(locator="whole", text=quote)]))
    match = quote_checker(corpus.blob())
    for span, expected in ((good, None), (bad, reason)):
        citation = Citation(source_id="s1", locator="whole", quote=quote, answer_span=span)
        checked, = verify_citations([citation], corpus)
        assert checked.verified and checked.quote_match and checked.claim_review == expected
        feedback = evidence_issue(Answer(text=span, citations=[citation]), match)
        assert (expected in feedback) if expected else feedback is None


@pytest.mark.parametrize("quote,span", [
    ("Le taux a augmenté de 2,5 %.", "比率上升 2.5%。並非上升 2.5 個百分點。"),
    ("North Hall did not reopen in March.", "北館於三月未重新開放。"),
    ("It is not only a museum.", "這也是一座博物館。"),
    ("The distance is 3.5 km.", "距離 3500 公尺。"),
    ("The distance is 1,200 m.", "距離 1200 公尺。"),
    ("The group found a correlation.", "研究發現相關性，不能推論因果。"),
    ("We may visit.", "我們可能來訪。"),
    ("Launch date: 2027", "尚未發射的探測計畫（預定2027年發射）"),
    ("The distance is 5 km.", None),
    ("El aforo es de 200 personas.", "上限為２００人。"),
])
def test_conversions_and_qualified_claims_do_not_prompt(quote, span):
    assert review_claim(quote, span) is None


def test_temporal_scope_and_clipped_qualifier_are_distinct_from_quote_presence():
    source = "North Hall did not reopen in March."
    assert review_scope(source, "三處皆未開放。北館三月沒有開放。") == "scope"
    assert review_scope(source, "三月三處皆未開放。") is None
    corpus = Corpus()
    corpus.add(Source(id="s1", origin="hall", kind="text",
                      blocks=[SourceBlock(locator="whole", text=source)]))
    c = Citation(source_id="s1", locator="whole", quote="reopen in March", answer_span="三月已重開")
    draft = Answer(text="三月已重開", citations=[c])
    assert "preceding negation" in evidence_issue(draft, quote_checker(corpus.blob()))
    result, = verify_citations([c], corpus)
    assert result.verified and result.quote_match and result.claim_review == "negation"


def test_fuzz_unicode_normalization_and_followups():
    rng = random.Random(431)
    for _ in range(400):
        quote = rng.choice(CASES)[1]
        restored = unicodedata.normalize("NFD", quote).replace(" ", rng.choice(["\n", " ", "\r\n", "\u00a0"]))
        assert normalized(restored) == normalized(quote)
        assert normalized(normalized(restored)) == normalized(quote)
    assert strip_markers("重開。[[C:s1]]") == "重開。"
    a = Answer(text="OK", follow_ups=[" ", "\u200b", "Café?", "Cafe\u0301?", '{"text":"', "何時？"])
    assert check_result(a).follow_ups == ["Café?", "何時？"]


@pytest.mark.parametrize("text", ["\u200b", "\ufeff", "\x00", "\u202e", "Voici le tableau :", '{"foo":"'])
def test_invisible_or_partial_output(text):
    with pytest.raises(IncompleteOutput):
        check_result(Answer(text=text))
    assert check_result(Answer(text="以下表格中的數字不可靠。"))


def test_fuzz_cut_every_field_at_every_character():
    # Every proper prefix loses at least one required closing delimiter. Exercise literal
    # Unicode and JSON escapes, including cuts in the middle of surrogate pairs.
    rng = random.Random(7721)
    total = 0
    for _, quote, span, _, _ in CASES:
        text = span + rng.choice(['🌙 "quoted"', '🛰️\n', '📚\\'])
        cite = {"source_id": "s1", "locator": "whole", "quote": quote, "answer_span": span}
        for field, result in [
            ("answer", {"text": text, "citations": [cite]}),
            ("summary", {"text": text}),
            ("faq", {"items": [{"question": "?", "answer": text}]}),
            ("timeline", {"events": [{"when": "昔", "description": text}]}),
            ("insight", {"text": text}),
            ("script", {"utterances": [{"speaker": "host_b", "text": text}]}),
        ]:
            for ascii_only in (False, True):
                raw = json.dumps({field: result}, ensure_ascii=ascii_only)
                assert parse_extract(raw, field) == result
                for cut in range(len(raw)):
                    with pytest.raises(ValueError):
                        parse_extract(raw[:cut], field)
                    total += 1
    assert total > 20000


@pytest.mark.parametrize("raw", [
    '{"answer":{"text":"ok"}} {"answer":{"text":"cut',
    '{"answer":{"text":"ok","text":"no"}}',
    '{"answer":{"text":"ok"},"answer":{}}',
    '{"answer":{"text":"\\ud83d"}}',
    '{"answer":{"text":"ok","n":NaN}}',
    '{"answer":{"text":"ok","n":1e999}}',
    '{"answer":"{\\"text\\":\\"cut"}',
])
def test_ambiguous_extract_is_never_a_valid_result(raw):
    with pytest.raises(ValueError):
        parse_extract(raw, "answer")


def test_complete_wrappers_and_chat_adapter():
    value = {"text": "A } brace and a 🌙"}
    raw = json.dumps({"answer": value})
    for variant in (raw, raw[1:-1], "Here it is.\n" + raw, "```json\n" + raw + "\n```"):
        assert parse_extract(variant, "answer") == value
    chat = "[[ ## answer ## ]]\n" + json.dumps(value) + "\n[[ ## completed ## ]]"
    assert parse_extract(chat, "answer", chat=True) == value
    with pytest.raises(ValueError):
        parse_extract('[[ ## answer ## ]]\n{"text":"broken', "answer", chat=True)
    assert parse('{"text":"\\ud83c\\udf19"}')["text"] == "🌙"


def test_lead_and_nested_examples():
    match = quote_checker("")
    assert "uncertainty" in evidence_issue(Answer(text="沒有。是否開放沒有被任何文件證實。"), match)
    assert not evidence_issue(Answer(text="無法確認是否開放。"), match)
    with pytest.raises(IncompleteOutput):
        check_result(Answer(text='{"data":[{"a":1}\n'))
    assert check_result(Answer(text='{"data":[{"a":1}]}\n這是一個範例。'))
