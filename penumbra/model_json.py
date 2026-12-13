"""Strict parsing at generation boundaries. Never infer the missing end of a reply."""

from __future__ import annotations

import json
import math
import re


def _object(pairs):
    fields = {}
    for key, value in pairs:
        if key in fields:
            raise ValueError("Repeated JSON member")
        fields[key] = value
    return fields


def _finite(value):
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("Non-finite JSON number")
    return number


def parse(raw: str):
    """Reject duplicate keys and unpaired UTF-16 escapes, including in nested values."""
    value = json.loads(raw, object_pairs_hook=_object, parse_constant=_finite, parse_float=_finite)
    if "\\u" in raw:
        json.dumps(value, ensure_ascii=False).encode("utf-8")
    else:
        raw.encode("utf-8")
    return value


def parse_extract(raw: str, field: str, *, chat: bool = False) -> dict:
    """Read a single complete output. Permit the kit's brace-less JSON member and wrappers."""
    body = raw.strip().lstrip("\ufeff").strip()
    if chat:
        parts = re.split(r"(?m)^\s*\[\[ ## (\w+) ## \]\]\s*", body)
        if parts[1::2] not in ([field], [field, "completed"]) or (len(parts) == 5 and parts[-1].strip()):
            raise ValueError("Expected one output section")
        body = parts[2].strip()
    fence = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", body, re.DOTALL | re.IGNORECASE)
    if fence:
        body = fence[1]
    if chat:
        payload = parse(body)
    else:
        if body.startswith(f'"{field}"'):
            body = "{" + body + "}"
        # Allow introductory prose, but never discard another candidate object or an array.
        start = body.index("{")
        if "[" in body[:start] or "```" in body[:start]:
            raise ValueError("Ambiguous output")
        payload = parse(body[start:])[field]
    if isinstance(payload, str):
        payload = parse(payload)
    if not isinstance(payload, dict):
        raise TypeError("Expected an output object")
    return payload
