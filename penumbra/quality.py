"""Checks for newly generated material. Stored orbits retain their original schemas."""

from __future__ import annotations

import json
import re
import unicodedata
from collections.abc import Callable
from contextlib import contextmanager, nullcontext
from dataclasses import dataclass
from functools import lru_cache

from .claims import clipped_qualifier, review_claim, review_scope
from .corpus import _MARKER_LINE
from .model_json import parse
from .schema import FAQ, Answer, PodcastScript, Timeline

# PDF extraction can leave a noncharacter in the middle of a word. No fuzzy matching,
# case folding, punctuation deletion or number conversion, especially for quantities.
_PUNCT = str.maketrans({"\ufffe": "", "“": '"', "”": '"', "‘": "'", "’": "'"})


def normalized(text: str) -> str:
    return unicodedata.normalize("NFC", " ".join(text.translate(_PUNCT).split()))


@dataclass
class QuoteChecker:
    lookup: Callable

    def __call__(self, citation):
        passage = self.lookup(citation)
        if passage is None:
            return None
        quote = normalized(citation.quote)
        return bool(quote) and quote in passage

    def clipped(self, citation):
        passage = self.lookup(citation) or ""
        return clipped_qualifier(passage, normalized(citation.quote), citation.answer_span)


def quote_checker(blob: str):
    """Index offsets once. Hold only a few normalized blocks, local to this run."""
    ranges = {}
    previous = None
    start = 0
    for marker in _MARKER_LINE.finditer(blob):
        if previous:
            ranges[previous] = (start, marker.start())
        previous = marker.groups()
        start = marker.end()
    if previous:
        ranges[previous] = (start, len(blob))

    @lru_cache(maxsize=4)
    def block(key):
        left, right = ranges[key]
        return normalized(blob[left:right])

    def lookup(citation):
        key = (citation.source_id, citation.locator)
        return block(key) if key in ranges else None

    return QuoteChecker(lookup)


# A promise followed by no data. Keep ordinary short answers and explicit gaps legal.
_TABLE = re.compile(
    r"^(?:以下(?:的)?(?:表格|表(?:列|示|比較)|是.{0,80}表格)|下表|如下表|見下表|如表所示|"
    r"(?:the )?(?:following table|table below)|here(?:'s| is) (?:a |the )?table\b|"
    r"(?:see|as shown in) (?:the )?table below|voici le tableau|aquí (?:está|tienes) la tabla|"
    r"以下の表|다음 표|die folgende tabelle|вот таблица|الجدول التالي)", re.IGNORECASE,
)
_JSON = re.compile(r'^(?:```json\s*|\{\s*"[^"]*"\s*:|\[\s*\{\s*")', re.IGNORECASE)


def _visible(text: str) -> bool:
    return any(not ch.isspace() and unicodedata.category(ch) not in {"Cf", "Cc", "Cs", "Mn"} for ch in text)


def clean_follow_ups(items: list[str]) -> list[str]:
    from .citations import strip_markers

    cleaned = {}
    for item in items:
        body = strip_markers(item).strip()
        if _visible(body) and not _JSON.match(body):
            cleaned.setdefault(normalized(body).casefold(), body)
        if len(cleaned) == 3:
            break
    return list(cleaned.values())


def entries(value):
    for field, cls in (("items", FAQ), ("events", Timeline), ("utterances", PodcastScript)):
        if isinstance(value, cls):
            for i, item in enumerate(getattr(value, field)):
                yield f"{field}[{i}].", item
            return
    yield "", value


def incomplete(value) -> str | None:
    """Only reject clear structural failures. A deliberately empty collection is valid."""
    for field, cls in (("items", FAQ), ("events", Timeline), ("utterances", PodcastScript)):
        if isinstance(value, cls) and field not in value.model_fields_set:
            return f"Include the {field} list explicitly, even when empty."
    from .citations import strip_markers

    for path, item in entries(value):
        for name in ("text", "question", "answer", "when", "description"):
            text = getattr(item, name, None)
            if not isinstance(text, str):
                continue
            body = strip_markers(text).strip()
            if _JSON.match(body):
                # Do not reject a complete example followed by prose.
                example = re.sub(r"^`{3}json", "", body, flags=re.IGNORECASE).split("```", 1)[0].strip()
                try:
                    _, end = json.JSONDecoder().raw_decode(example)
                    parse(example[:end])
                    if example[end:].lstrip().startswith(("{", "[", ",", "}", "]")):
                        raise ValueError
                except (ValueError, RecursionError):
                    return f"Finish the incomplete JSON in {path}{name} before submitting."
            if not _visible(body) or "\x00" in body:
                return f"Write complete prose in {path}{name}. Do not put the output object inside it."
            if isinstance(value, Answer):
                lines = body.splitlines()
                promise = body.endswith((":", "：")) or re.search(
                    r"比較|列出|對照|彙整|compare|summarize|shows? |below|如下", body, re.IGNORECASE,
                )
                if promise and len(lines) == 1 and _TABLE.match(body) and "|" not in body and not re.search(
                    r"[。！？!?](?=\S)|\.\s+\w", body
                ):
                    return "Include the promised table rows or explain which evidence is missing."
                if (len(lines) >= 2 and "|" in lines[-2] and "|" in lines[-1]
                        and re.fullmatch(r"[ |:\-]+", lines[-1])):
                    return "The table has only a header. Add evidence rows or explain the gap."
    return None


_GAP = re.compile(
    r"沒有|未(?:提供|提及|列出|說明|記載)|無法|不足|不清楚|不確定|找不到|缺乏|"
    r"記載がない|記載されていない|不明|わかりません|ありません|없습니다|알 수 없|"
    r"لا توجد|لا يذكر|لم يذكر|नहीं|\b(?:aucun\w*|pas|nicht|keine?\w*|sin datos|não|нет|не указано|non)\b|"
    r"没有|无法|未提及|缺少|\b(?:no|not|cannot|unknown|insufficient|unavailable)\b|n['’]t\b",
    re.IGNORECASE,
)


def evidence_issue(value, matches) -> str | None:
    if isinstance(value, Answer) and not value.citations and not _GAP.search(value.text):
        return (
            "No evidence attached. Cite supported claims. If the sources cannot answer, "
            "state the specific gap and keep citations empty. Never invent a quote."
        )
    if isinstance(value, Answer) and not value.citations and re.search(
        r"分別(?:介紹|討論|講述|提到|講的是|是)|分别介绍|respectively (?:discuss|cover)",
        value.text, re.IGNORECASE,
    ):
        return "For a missing answer state the gap directly. Omit unrelated topic lists."
    if isinstance(value, Answer) and re.search(
        r"^(?:沒有|是的|不是|有|yes|no)[。！.!，,]", value.text.strip(), re.IGNORECASE,
    ) and re.search(
        r"是否.{0,45}(?:未獲證實|沒有被.{0,15}證實|無法確認|無從得知)|cannot determine whether",
        value.text, re.IGNORECASE,
    ):
        return "If the question asks what happened and the outcome is unknown, lead with uncertainty."
    issues = []
    for path, item in entries(value):
        prose = (getattr(item, "text", None) or getattr(item, "answer", None)
                 or getattr(item, "description", ""))
        for i, citation in enumerate(getattr(item, "citations", ())):
            key = f"{path}citations[{i}]"
            if len(issues) >= 5:
                break
            if matches(citation) is False:
                issues.append(f"{key}.quote not found. Copy a contiguous slice from its block.")
            elif isinstance(matches, QuoteChecker) and (reason := matches.clipped(citation)):
                issues.append(f"{key}: include the preceding {reason} qualifier and recheck the claim.")
            elif review_scope(citation.quote, prose):
                issues.append(f"{key}: the opening generalizes a dated observation. Limit it to that period.")
            elif reason := review_claim(citation.quote, citation.answer_span):
                issues.append(f"{key}: recheck {reason} against the source, preserving qualifiers and units.")
            if citation.answer_span and citation.answer_span not in prose:
                issues.append(f"{key}.answer_span missing from prose. Copy the exact clause or omit it.")
    return " ".join(issues[:5]) or None


class IncompleteOutput(ValueError):
    """Stable, content-free message shared by CLI and worker responses."""

    def __init__(self):
        super().__init__("Incomplete model output. Retry with a shorter request or fewer sources.")


# Identifies our complete artifact pass among other application checks in a shared trace.
OUTPUT_CHECK = "penumbra.grounded_output"


@contextmanager
def correction_check(checker: str, *, artifact: str | None = None):
    """Only a normal return closes a check. A negative verdict is still a completed check."""
    from rlm_harness import record_correction_check

    location = {"scope": "turn"} if artifact is None else {"scope": "artifact", "artifact": artifact}
    detail = {"checker": checker}
    record_correction_check(actor="application", completed=False, detail=detail, **location)
    yield
    record_correction_check(actor="application", completed=True, detail=detail, **location)


def check_result(value, *, artifact: str | None = None, broken=False):
    """Only the final task pass supplies an artifact. API reads and extract probes stay pure."""
    if artifact:
        from rlm_harness import record_correction

    with correction_check("incomplete", artifact=artifact) if artifact else nullcontext():
        rejected = broken or bool(incomplete(value))
        if rejected and artifact:
            record_correction(actor="application", kind="output_rejection", reason="incomplete",
                              applied=False, scope="artifact", artifact=artifact)
    if rejected:
        # The rejection completed, but the full pass never reached the remaining checks.
        raise IncompleteOutput()

    if not isinstance(value, Answer):
        return value
    field = f"{artifact}.follow_ups" if artifact else None
    with correction_check("follow_ups", artifact=field) if field else nullcontext():
        cleaned = clean_follow_ups(value.follow_ups)
        checked = value.model_copy(update={"follow_ups": cleaned})
        if field and cleaned != value.follow_ups:
            record_correction(actor="application", kind="content_change", reason="follow_ups",
                              applied=True, scope="artifact", artifact=field)
    return checked


def traced_result(value, *, artifact: str, broken=False, inspections=0):
    """Check after the kit recorded its original result. SUBMIT may reuse any earlier turn."""
    from rlm_harness import record_correction_check
    from rlm_harness.trace import current_recorder

    if current_recorder() is None:
        return check_result(value, broken=broken)

    coverage = {
        "actor": "application", "scope": "artifact", "artifact": OUTPUT_CHECK,
        "detail": {"version": 2, "output": artifact, "extract_checks": inspections},
    }
    record_correction_check(completed=False, **coverage)
    checked = check_result(value, artifact=artifact, broken=broken)
    _check_display(checked, artifact)
    record_correction_check(completed=True, **coverage)
    return checked


def _check_display(value, artifact):
    """Batch each projection across the artifact, even for a long podcast."""
    from rlm_harness import record_correction

    from .citations import display_citations, strip_markers
    from .prose import polish

    def report(reason):
        record_correction(
            actor="application", kind="display_normalization", reason=reason, applied=False,
            scope="artifact", artifact=artifact, detail={"stage": "display_projection", "would_change": True},
        )

    items = [item for _, item in entries(value)]
    raw = [next(getattr(item, field) for field in ("text", "answer", "description")
                if hasattr(item, field)) for item in items]
    with correction_check("display_markers", artifact=artifact):
        stripped = [strip_markers(text) for text in raw]
        if stripped != raw:
            report("display_markers")
    with correction_check("display_polish", artifact=artifact):
        displayed = [polish(text) for text in stripped]
        if displayed != stripped:
            report("display_polish")
    with correction_check("display_span", artifact=artifact):
        changed = False
        for item, text in zip(items, displayed):
            if display_citations(item.citations, text) != item.citations:
                changed = True
        if changed:
            report("display_span")


def model_format_error(exc: Exception) -> bool:
    """Recognize structured-output errors through kit wrappers without reading model text."""
    from pydantic import ValidationError

    seen = set()
    while exc is not None and id(exc) not in seen:
        seen.add(id(exc))
        if isinstance(exc, (ValidationError, json.JSONDecodeError)) or type(exc).__name__ in {
            "AdapterParseError",
        }:
            return True
        exc = exc.__cause__ or (None if exc.__suppress_context__ else exc.__context__)
    return False
