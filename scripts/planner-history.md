# Planner history in Penumbra

Keep the default `full` on the two Qwen deployments measured here. Their largest observed planner request used about 11% of the advertised 262,144 tokens. A shorter view also disrupts the reusable prompt prefix. Try `auto` for a smaller deployment or repeated long runs approaching its capacity. Recheck quality, latency and cache use before rolling it out more widely.

## Configure one process

For an initial trial, start the server with `PN_HISTORY_POLICY=auto uv run penumbra serve`. The same environment variables work in the CLI. Restart after changing them. Return to `full` to disable the policy. No orbit migration is needed.

| Variable | Meaning |
| --- | --- |
| `PN_HISTORY_POLICY` | `full` by default. `latest` uses the kit's KeepLatest with four recent iterations and blocks of five. `budget` and `auto` use TokenBudget with two protected recent iterations and one iteration per block. |
| `PN_HISTORY_TASKS` | Comma-separated, defaults to `ask` (orbit and Horizon). Add `guide`, `audio` or `distill` for guides, podcast scripts and long capture summaries. Short summaries and entity alignment stay unchanged. |
| `PN_CONTEXT_WINDOW` | Positive token count overriding the main model's local LiteLLM catalog entry. For an unknown alias in auto mode with a known generation cap, the host may request the configured service's `/models` with its API key. No redirect or conversation data. Set the window explicitly to avoid that request. |
| `PN_HISTORY_BUDGET` | Required positive input target in `budget` mode. Example value 24000. Ignored by `auto`. |

Auto targets floor(0.90 × (window − applied main generation cap)). The 10% allowance covers some variation in chat formatting and tokenization. The manual target is clamped to that amount when both limits are known. Auto falls back to full history if either limit is missing. Both modes fall back to full when the computed allowance is nonpositive. Resolve that configuration before relying on it.

The estimate uses the bundled o200k_base tokenizer with a small per-message allowance. Fixed prompt text, protected iterations, extraction and tokenizer differences can push actual input above target. Check the observed peak. Neither the output cap nor the wall-clock timeout changes. The policy changes the planner's view within one run. Earlier iterations remain available via `read_iteration` in policy-enabled runs. Sources, saved chat turns, citation coordinates and the separate conversation input are unchanged.

## Measure

Open Trajectory after a run. Compare the largest reported planner input with the window, look for changed steps and check whether the answer actually addresses the question. Usage can be partial. Keep original traces private, as they may include entire documents and conversations even with the shorter run header.

```sh
uv run python scripts/history_benchmark.py
uv run python scripts/history_benchmark.py traces/*.jsonl
```

The first command uses the real RLM adapter, scripted replies and interpreter, validation and trace replay. The second reads existing runs. Neither command calls a model. Only adapter-verified replays of every planner step receive estimates. The adjacent-prefix metric counts input outside the longest identical leading sequence of whole messages shared with the previous step. Cache billing depends on the service. The command includes all observed peaks, even on partial runs. Select completed tasks separately when comparing with the table below.

### Controlled offline comparison

Same 16 steps with 4,000 characters per scripted observation, including a final validation and submission in the 16 steps. The input target was 24,000 for budget mode. These token estimates were rerun after the answer-quality instructions changed. The live CSV retains the original results.

| Policy | Peak | Cumulative input | Outside adjacent prefix | Calls with changed history |
| --- | ---: | ---: | ---: | ---: |
| full | 70,549 | 634,270 | 70,594 | 0 |
| latest | 48,462 | 487,596 | 110,896 | 7 |
| budget | 23,965 | 329,130 | 204,172 | 11 |

At three steps with 500-character observations, the peak rose from 7,318 to 7,367 with either policy because the planner gained a recall tool. Compare the short and long cases before choosing a policy. Scripted outputs cannot measure whether a model will recover evidence it no longer sees.

## Public-source workload, 2026-12-13

[Per-run measurements](history-samples.csv) cover simulated use in isolated local workspaces with rlm-harness 2.1.1. This is a convenience sample with deliberate stress cases and repeated questions. No customer traffic or private library was sampled. From rlm-harness 2.4.0 the planner no longer repeats input descriptions for earlier steps, so these peaks overstate a current run. The model labels refer to `qwen38-flash-next` and `qwen38-27b-uncensored`. After an initial Flash request failed, most work ran on 27B. Later Flash requests were spaced at least 21 seconds apart.

1. Capture eight NASA Science articles about the [Moon](https://science.nasa.gov/moon/facts/), [formation](https://science.nasa.gov/moon/formation/), [Mars](https://science.nasa.gov/mars/facts/), [Europa](https://science.nasa.gov/jupiter/jupiter-moons/europa/europa-facts/), [Venus](https://science.nasa.gov/venus/venus-facts/), [Earth](https://science.nasa.gov/earth/facts/), [ocean worlds](https://science.nasa.gov/solar-system/ocean-worlds/) and [Enceladus](https://science.nasa.gov/missions/cassini/nasa-space-assets-detect-ocean-inside-saturn-moon/). Direct capture encountered a resolver restriction. The text path used extracted text with each URL prepended and retained the URL guard. Promote to one orbit. Ask where lunar ice occurs, follow up on preservation, then compare evidence for water on four worlds across the Horizon.
2. In a fresh Horizon, add Taipei Astronomical Museum articles on [comet ice](https://tam.gov.taipei/News_Content.aspx?n=EF86D8AF23B9A85B&s=2B5628A053D964B1&sms=F32C4FF0AC5C2801), [ShadowCam](https://tam.gov.taipei/News_Content.aspx?n=EF86D8AF23B9A85B&s=C5A0F5F08B812D6C&sms=F32C4FF0AC5C2801) and [electrons](https://tam.gov.taipei/News_Content.aspx?n=EF86D8AF23B9A85B&s=F635B8687B13822E&sms=F32C4FF0AC5C2801), plus [ESA Prospect](https://www.esa.int/articles/about-us/directorates/human-and-robotic-exploration/prospect-searching-for-water-at-the-lunar-poles). Upload the [Curiosity landing press kit](https://science.nasa.gov/wp-content/uploads/2024/03/44747_MSL-Landing.pdf) as a PDF. Ask about landing stages and compare lunar and comet ice across the Horizon.
3. File the three lunar sources together. Run summaries and alignment. Ask about an absent Taipei–Moon ticket price. For the policy comparison below clone the same initial orbit for each run. On Flash, follow the evidence question with a request to distinguish ESA plans from completed results. Generate a short two-host episode and an FAQ.

### One 27B run per setting

Use Traditional Chinese, five planner iterations, 6,144 completion tokens, thinking disabled, same model for both roles. Ask “根據這些資料，ShadowCam 的觀測是否足以否定月球有水冰？用兩句話說明，列出濃度門檻和出處。” Check that the answer distinguishes the 20–30% threshold from possible mixtures below 10%. All five answers mentioned both thresholds. Step counts varied, so cumulative differences cannot be attributed solely to the policy.

| Policy | Observed peak | Input total | Changed / calls | Seconds | Citations |
| --- | ---: | ---: | ---: | ---: | ---: |
| full | 10,429 | 24,119 | 0 / 3 | 49 | 2 |
| latest | 14,230 | 48,193 | 0 / 5 | 37 | 3 |
| budget 9,000 | 10,136 | 48,665 | 3 / 6 | 86 | 2 |
| auto, discovered 262,144 | 13,443 | 48,774 | 0 / 5 | 67 | 2 |
| auto, simulated 16,144 | 8,958 | 38,039 | 2 / 5 | 51 | 2 |

### Coverage and failure cases

- Of 25 recorded runs, 15 user-facing planner runs completed, one alignment completed, one failed and eight had no end event (timeouts or cancellation). The CSV leaves missing measurements blank. A zero call count on a partial trace means no completed planner event was recorded. The earlier NASA attempts differed in generation caps and service load. Treat them as stress cases.
- Across those 15 completed user tasks, the median observed peak was 15,068 and the nearest-rank P95 was the maximum, 28,724. All 102 recorded planner calls including extraction could be reconstructed. Sixteen used a changed view. No live recall occurred. Cache usage was unavailable. Seconds measure trace duration and exclude later synthesis.
- A 16,000 target produced peaks of 16,964 and 16,683. The latter four-world answer contained only a table introduction with zero citations. The ticket answer declined to give a price but described irrelevant topics. A Flash response overstated the certainty of low-concentration ice. Successful completion alone misses these issues.
- For 14 returned API results, all 71 citation coordinates existed. Case-sensitive quote containment after collapsing whitespace matched 60 at their specified blocks. Ten misses were PDF quotes. Removing U+FFFE artifacts and normalizing curly apostrophes recovered seven PDF matches. Normalizing double quotation marks recovered the other three. The remaining podcast quote transposed two words (「仍可能」 became 「可能仍」). These diagnostic steps leave source text and the strict CSV counts intact. Neither check establishes factual support.
- The first episode's script completed but Edge TTS 7.2.8 returned HTTP 403. Replaying its 15 utterances with 7.4.2 produced 152.35 seconds. A fresh API run produced 17 utterances, four coordinates, increasing start times and a 100.46-second MP3. The saved file, playback response and decoded generation response matched byte for byte. A 27B FAQ timed out after 300 seconds. The paced Flash retry returned eight items.

Revisit the default when representative runs repeatedly approach the generation reserve. Repeat each comparison across models and seeds, grade completeness and uncertainty, and measure provider cache hits before making cost claims.

## Answer-quality follow-up

Rechecking the 71 original citations with the shipped normalization recovered the ten PDF quotes. One transposed phrase still produced a mismatch, as intended. This is a string-containment check. Even a perfect match can accompany an unsupported conclusion.

The follow-up used a fresh copy of the lunar orbit, 27B, full history, eight iterations, a completion cap of 8,192 and Traditional Chinese. These runs are outside the historical CSV. To repeat the checks, use the lunar sources above and ask in order.

1. “以表格比較 ShadowCam 和 Prospect 的方法、結果，區分觀測和未完成的計畫，每列附來源。” Check for actual rows, distinct methods, a completed observation and a plan with no scientific result claimed. Open each cited passage. The final run produced a table with eight matches at eight locatable answer spans. A source label alone cannot establish a row's accuracy.
2. “文章有沒有列出台北往返月球的機票售價？” Check that the response names the gap, invents no price and skips a catalogue of unrelated articles. The validator flagged an unrelated list and the next draft passed. The resulting answer was “沒有。這些文章均未列出台北往返月球的機票售價。” Both final runs submitted without fallback extraction.

An earlier run of the ShadowCam threshold question corrected a misplaced span after validation. In a longer comparison draft, reporting one misplaced span at a time consumed successive steps. The validator now groups up to five issues and limits evidence feedback to two passes. These are single examples, and a model can still ignore feedback.

For offline regression checks run `uv run python -m pytest -q tests/test_quality.py`. The suite passes a truncated string through DSPy's real extraction path. A schema check alone would accept the repaired fragment. The browser tests cover history recovery with no second generation, a retry that preserves the user's draft and a PDF highlight across typographic differences.
