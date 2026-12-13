"""Local review prompts for short paired claims. No inference of factual support."""

from __future__ import annotations

import re
import unicodedata
from decimal import Decimal

# Keep these separate from the coordinate and literal-quote checks. For example, matching
# all the digits of a quote says nothing about whether the speaker reported an upper bound.
_NEGATIVE = re.compile(
    r"\b(?:not|never|no|nicht|kein\w*|pas|jamais|não|non|не|нет|لم|ليس|لا|नहीं)\b|n['’]t\b|"
    r"並未|沒有|没有|尚未|未曾|未能|未(?:重新|在|確認|開館|被|證實|證明|证实|完成|開放|开放|發生|发生|發現)|"
    r"不(?:是|曾|代表|意味|存在|能|會|会)|していない|なかった|ません|않았|않았다|없다"
)
_TENTATIVE = re.compile(
    r"可能|或許|有望|推測|推测|預計|預定|計畫|计划|预计|予定|かもしれ|예정|"
    r"\b(?:may(?!\s+\d)|might|could|suggests?|planned|proposed|expected|potentially|"
    r"podría|pourrait|prévue?|potrebbe|könnte|poderia|запланировано|возможно|قد|शायद)\b"
)
_ASSERTION = re.compile(
    r"確實|確定|確認|證實|已經|已经|已於|已于|已開放|必然|一定會|仍在|证实|"
    r"\b(?:proves?|definitely|certainly|confirmed|completed|did|has opened|opened|reopened)\b"
)
_ASSOCIATION = re.compile(r"相關性|相关性|相関|\b(?:correlat\w+|associat\w+|corr[ée]lation|correlación)\b")
_CAUSE = re.compile(r"導致|导致|造成|引起|因果關係|\b(?:causes?|caused|causal|led to|resulted in)\b")
_INCREASE = re.compile(
    r"上升|增加|增長|增长|上昇|증가|ارتفع|\b(?:rose|grew|increas\w+|augment\w+|aument\w+|stieg)\b"
)
_DECREASE = re.compile(
    r"下降|減少|减少|低下|감소|انخفض|\b(?:fell|decreas\w+|declin\w+|baiss\w+|disminuy\w+|sank)\b"
)
_BOUNDS = {
    "<=": r"最多|至多|不超過|不超过|以下|≤|<=|\b(?:at most|up to|no more than|au plus|höchstens)\b",
    ">=": r"至少|最少|不少[於于]|以上|≥|>=|\b(?:at least|no fewer than|au moins|mindestens)\b",
    "<": r"少[於于]|低[於于]|未滿|未満|<|\b(?:fewer than|less than|under|moins de|menos de)\b",
    ">": r"多[於于]|超過|超过|高[於于]|>|\b(?:more than|over|plus de|más de)\b",
}
_BOUND = tuple((label, re.compile(pattern)) for label, pattern in _BOUNDS.items())
_NUMBER = re.compile(r"[+−-]?\d+(?:[.,٫]\d+)?")
_UNITS = {
    "pp": r"(?:個|个)?百分[點点]|percentage points?\b|points? de pourcentage\b|puntos porcentuales\b",
    "percent": r"[%٪]|percent\b|por ciento\b|pour cent\b",
    "km": r"公里|千米|キロメートル|km\b|kilom[eè]t\w*",
    "m": r"公尺|米|メートル|m\b|met(?:er|re)s?\b",
    "kg": r"公斤|千克|kg\b|kilograms?\b",
    "g": r"公克|克|g\b|grams?\b",
    "C": r"°\s*c\b|攝氏|摄氏",
    "F": r"°\s*f\b|華氏|华氏",
}
_UNIT = tuple((key, re.compile(pattern)) for key, pattern in _UNITS.items())


def _quantity(text: str):
    # Restrict to one quantity per side. Lists, range endpoints and grouping separators
    # need alignment before comparing. Never compare the first number of a multi-row table.
    hits = _NUMBER.findall(text)
    if len(hits) != 1 or len(hits[0]) > 32:
        return None
    raw = hits[0]
    if re.search(r"[,\.]\d{3}$", raw):
        return None
    value = Decimal(raw.replace("−", "-").replace(",", ".").replace("٫", "."))
    if "零下" in text or "負" in text or "负" in text:
        value = -abs(value)
    tail = text.partition(raw)[2].lstrip()
    unit = next((k for k, pattern in _UNIT if pattern.match(tail)), None)
    if not unit and ("百分之" in text or "%" in text or "٪" in text):
        unit = "percent"
    bound = next((k for k, pattern in _BOUND if pattern.search(text)), None)
    return value, unit, bound


def review_claim(quote: str, span: str | None) -> str | None:
    """Suggest a dimension to inspect. Abstain on missing alignment or long passages."""
    if not span or not quote or max(len(span), len(quote)) > 450:
        return None
    source, claim = (unicodedata.normalize("NFKC", s).casefold().strip() for s in (quote, span))
    if claim == source or (len(source) > 20 and source.rstrip(".。") in claim):
        return None
    # A translation is sometimes followed by a discussion of other units. Compare the
    # first statement on its own when both it and the source carry one explicit value.
    first = re.split(r"[。！？]|(?<=[.!?])\s", claim, maxsplit=1)[0]
    if claim != first and _quantity(first) and _quantity(source):
        claim = first
    if any(re.search(r"[。！？;；]|[.!?]\s", s.rstrip("。！？.!?")) for s in (source, claim)):
        return None
    a, b = _quantity(source), _quantity(claim)
    if a and b:
        x, unit, limit = a
        y, other, bound = b
        if limit and bound and limit != bound:
            return "bound"
        if unit and other and unit != other:
            # A change of units with a change of value may be a valid conversion.
            if (x == y and x != 0) or {unit, other} == {"pp", "percent"}:
                return "unit"
        elif x != y:
            return "number"
    # A reader may explicitly rule out a stronger interpretation.
    if (_ASSOCIATION.search(source) and _ASSOCIATION.search(claim)
            and re.search(r"不等於|無法|不能|未證明|不代表|does not imply", claim)):
        return None
    if _TENTATIVE.search(source) and _TENTATIVE.search(claim):
        return None
    if any(re.search(r"，|,(?!\d)|\b(?:but|whereas|however)\b|旨在|以便|排除|能否|是否", s)
           for s in (source, claim)):
        return None
    if (_TENTATIVE.search(claim) and not _NEGATIVE.search(source)) or (
        _TENTATIVE.search(source) and re.search(r"未確認|未證實|未證明|not confirmed", claim)
    ):
        return None
    negated, denied = bool(_NEGATIVE.search(source)), bool(_NEGATIVE.search(claim))
    if negated != denied and not any(
        re.search(r"\b(?:not only|no (?:more|fewer|less) than)\b|不僅|不仅", s) for s in (source, claim)
    ):
        return "negation"
    if not (negated or denied):
        if _TENTATIVE.search(source) and not _TENTATIVE.search(claim) and _ASSERTION.search(claim):
            return "certainty"
        if _ASSOCIATION.search(source) and _CAUSE.search(claim) and not _CAUSE.search(source):
            return "causality"
        if ((_INCREASE.search(source) and _DECREASE.search(claim)) or
                (_DECREASE.search(source) and _INCREASE.search(claim))):
            return "direction"
    return None


_PERIOD = re.compile(
    r"\b(?:in|during|through|until|as of) (?:january|february|march|april|may|june|july|august|"
    r"september|october|november|december|\d{4})\b|[〇一二三四五六七八九十\d]+(?:年|月)",
    re.IGNORECASE,
)
_SWEEP = re.compile(
    r"(?:皆|都|全部|全都|一律|均)(?:已|尚未|未|沒|仍|不|有)|"
    r"\b(?:all|none|every)\b.{0,50}\b(?:are|is|have|has|were|remain|open|closed)\b", re.IGNORECASE,
)


def review_scope(quote: str, prose: str) -> str | None:
    """A date in a supporting sentence can disappear in the answer's blanket opening."""
    lead = re.split(r"[。！？\n]|[.!?](?=\s|$)", prose[:180], maxsplit=1)[0]
    if (_PERIOD.search(quote) and _SWEEP.search(lead) and not _PERIOD.search(lead)
            and not re.search(
                r"未知|不清楚|無法|不能|無從|不確定|unknown|cannot|unclear", lead, re.IGNORECASE)):
        return "scope"
    return None


def clipped_qualifier(passage: str, quote: str, span: str | None) -> str | None:
    """Look just before a unique literal match for a qualifier lost by slicing the quote."""
    if not span or not quote or len(quote) > 450:
        return None
    start = passage.find(quote)
    if start <= 0 or passage.find(quote, start + 1) != -1:
        return None
    before = passage[max(0, start - 30):start].casefold().rstrip()
    claim = span.casefold()
    if (not _NEGATIVE.search(claim) and not _NEGATIVE.search(quote.casefold())
            and re.search(
                r"(?:\b(?:not|never|nicht|pas|no|não|non|не|لم)|n['’]t|尚未|沒有|没有|未曾)$", before)):
        return "negation"
    if (not _TENTATIVE.search(claim) and not _TENTATIVE.search(quote.casefold())
            and re.search(r"(?:\b(?:may|might|could|potrebbe|pourrait)|可能|或許)$", before)):
        return "certainty"
    return None
