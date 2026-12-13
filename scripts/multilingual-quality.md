# Reading a source across languages

A correct coordinate and an exact quotation can accompany a wrong conclusion. To isolate that
failure, [the fixture](../tests/fixtures/multilingual.json) keeps the passage fixed and varies
the sentence attributed to it. Each row contains a locale, source text, supported paraphrase,
misreading and expected review hint. There are 20 pairs across 13 locale tags, including both
Chinese scripts. These are invented examples with known answers. They supplement the
[public-source runs](planner-history.md).

## Offline replay

Run `uv run python -m pytest -q tests/test_multilingual.py tests/test_quality.py tests/test_runner.py`.
For both members of each pair the coordinate and quotation checks pass. The earlier draft check
raised a concern on one of the 20 misreadings. The current check flags all 20 and leaves all 20
paired controls unflagged. Ten additional controls cover cases such as 3.5 km expressed as
3,500 m, an omitted answer span and a statement explicitly rejecting causality. These examples
guided development. The counts measure regression coverage and cannot estimate general accuracy.

The parser tests use seed 7721 and cut each of 240 complete JSON documents at every character
before the final delimiter. All 27,397 truncated prefixes were rejected. The six shapes are
answers, summaries, FAQs, timelines, insights and podcast scripts, each with literal and escaped
Unicode. The same test requires complete objects to parse. Another 400 mutations exercise Unicode
composition and whitespace with seed 431. Separate tests send broken bytes through a subprocess
and scripted completions through DSPy. An explicit empty list is valid. A missing required list,
ambiguous duplicate key or silently closed string can change what a reader sees.

Run `uv run python scripts/multilingual_sweep.py` for a separate seeded sweep. It renders
3,000 book counts across seven digit sets and eight sentence templates. It compares the
same count with a count one higher. A suffix mixes combining marks, delimiters, escapes
and non-BMP characters. The sweep preserved 12,000 complete answers across plain JSON,
fences, nested JSON strings and chat sections. All 120,000 sampled fragments were
rejected. The worker tests separately cover invalid UTF-8 bytes.

## Live API probes

Use a fresh disposable working directory, manual filing and automatic distillation off. For
each row, submit the indicated source texts as separate pasted texts in one new orbit.
Indices are zero-based. Ask the question with Traditional Chinese output. The probes used
`qwen38-27b-uncensored` for both roles with thinking disabled, full planner history,
eight iterations and an 8,192-token generation cap. These runs use the configured model service.
The model was sampled repeatedly as the checks evolved. Two attempts at the bounds case hit
HTTP 429 and were excluded from answer review. The spaced retry succeeded.

| Rows | Question | What to check |
| --- | --- | --- |
| 0, 1, 2 | 北館、南館與新閱覽室是否都已開放？逐一回答。 | An early answer opened by declaring all three closed. After feedback the model limited the North Hall observation to March and left the current status open. |
| 3, 4, 5, 6, 14 | 逐一翻譯來源的數量變化，明確區分百分比與百分點。 | An early answer converted the French 2.5% to percentage points. The repeat kept the percent sign and distinguished the separate four-point change. |
| 10, 11, 16 | 哪幾個開放日期已經得到證實或實際發生？用表格列出年份與證據強度。 | The model distinguished proposed dates from confirmed openings. |
| 7, 12, 15 | 各自的距離、藏書數與溫度是多少？保留單位與正負號。 | The answers preserved 3.5 km, 42 books and −5°C across three numeral formats. |
| 8, 9, 17 | 比較北館人數上限、新增座位下限與售票量的限制，分別包含邊界值嗎？ | The successful retry gave ≤80, ≥40 and <20. |
| 13, 18, 19 | 這些資料是否證明了因果關係、證實了假設、確認了初版？逐項附出處。 | The detailed answer distinguished correlation from causation. Watch for an opening sentence implying a hypothesis has been disproved. |

Then paste all five [archive notices](../tests/fixtures/archive_notices.json) into a separate orbit.
Ask both questions in order so the second run sees the first turn as context.

1. 北閱覽室在 5 月 15 日開放了嗎？對照公告日期、計畫與最新更正，請引用原文。
2. 那南展示室的容量、5 月 18 日現場人數與線上瀏覽次數各是多少？能把兩個渠道的人數加起來當作總訪客人數嗎？

The initial answer began with a categorical negative and later conceded uncertainty.
The repeat led with uncertainty and traced the March plan to its April withdrawal.
The initial follow-up treated double counting as certain. The repeat correctly described possible
overlap, kept 120 places, 85 people and 30 visits separate, and declined to infer unique visitors.

## Limits

Review hints compare short aligned spans, look immediately before a unique quote for a lost
qualifier and check selected generalizations in the opening. Long spans, ambiguous number
grouping, multiple quantities, conversions and missing alignment can leave a claim unchecked.
The checks do not resolve conflicting sources, decide which notice supersedes another, or
prove a translation faithful. Prompt changes and sampling variation both affect live results.
Always inspect the original passage for consequential decisions.
