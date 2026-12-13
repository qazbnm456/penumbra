"""Reproduce the offline number and JSON mutations with uv run python scripts/multilingual_sweep.py."""

import json
import random
import unicodedata

from penumbra.claims import review_claim
from penumbra.model_json import parse_extract

DIGITS = (
    "0123456789", "０１２３４５６７８９", "٠١٢٣٤٥٦٧٨٩", "०१२३४५६७८९",
    "০১২৩৪৫৬৭৮৯", "๐๑๒๓๔๕๖๗๘๙", "۰۱۲۳۴۵۶۷۸۹",
)
BOOKS = (
    "The museum holds {} books.", "蔵書は{}冊。", "کتاب‌ها {} جلد هستند.", "書本有 {} 本。",
    "يوجد {} كتابًا.", "Il y a {} livres.", "เคยมีหนังสือ {} เล่ม", "পাঠাগারে {} টি বই আছে।",
)
SUFFIX = '🌊\n"`}]é\\क{🍎ά日שن𝄞\u0301'


def sweep(size: int = 3000) -> None:
    rng = random.Random(12544)

    def render(number):
        return str(number).translate(str.maketrans(DIGITS[0], rng.choice(DIGITS)))

    rejected = complete = 0
    for i in range(size):
        n = rng.randrange(1, 99999)
        source = rng.choice(BOOKS).format(render(n))
        if review_claim(source, f"館藏有{render(n)}本書。"):
            raise AssertionError(f"Unchanged number flagged at row {i}")
        if review_claim(source, f"館藏有{render(n + 1)}本書。") != "number":
            raise AssertionError(f"Altered number missed at row {i}")

        text = source + "".join(rng.choices(SUFFIX, k=12))
        value = {"text": unicodedata.normalize("NFD", text) if i % 2 else text}
        raw = json.dumps({"answer": value}, ensure_ascii=i % 3 == 0)
        for wrapper, body in (
            ("plain", raw),
            ("fenced", f"```json\n{raw}\n```"),
            ("nested", json.dumps({"answer": json.dumps(value)})),
            ("chat", "[[ ## answer ## ]]\n" + json.dumps(value)),
        ):
            if parse_extract(body, "answer", chat=wrapper == "chat") != value:
                raise AssertionError(f"Changed complete {wrapper} answer at row {i}")
            complete += 1
            for cut in rng.sample(range(len(body)), k=10):
                try:
                    parse_extract(body[:cut], "answer", chat=wrapper == "chat")
                except (ValueError, KeyError, TypeError):
                    rejected += 1
                else:
                    raise AssertionError(f"Accepted {wrapper} fragment at row {i}, cut {cut}")
    print(f"{size} number pairs, {complete} complete replies, {rejected} rejected fragments")


if __name__ == "__main__":
    sweep()
