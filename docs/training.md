# Selecting training examples from traces

Use the Penumbra filter when you want unmodified planner targets. Run it locally on the JSONL
traces from the CLI or desktop worker. The output contains model inputs and may include source
text. Keep it private. A count-only run writes no examples.

```sh
uv run python -m penumbra.sft traces/*.jsonl
uv run python -m penumbra.sft traces/*.jsonl --output training.jsonl
```

For manual exclusions, add `--exclude-run RUN_ID` or `--exclude-turn RUN_ID 0 action 3`.
The latter skips the target for attempt 0, action turn 3. Use the actual attempt, kind
(`action` or `extract`) and turn from the adapter record. Repeat the flags as needed.
An unmatched exclusion, duplicate run ID across files or existing output file stops publication.
External edits cannot be detected automatically. Retain your exclusions for later exports.

## How the filter uses corrections

![Run coverage, correction scope and per-turn selection for current traces.](diagrams/selection.svg)

The six grounded tasks use the correction provenance of `rlm-harness` 2.3.1 and later. A pair of
`correction_check` events marks the start and completion of the application check on
`penumbra.grounded_output`. A kit version alone cannot establish coverage. A `correction`
records a stable reason without copying the text. Follow-up cleanup changes the returned
answer. Display projections report what would change without editing the original result.

Validation feedback is attributed by attempt and `call_key`. The filter drops the target
that triggered feedback, preserving later eligible self-corrections. A correction scoped to
an attempt excludes that attempt. Failed attempts do not disqualify a different attempt.
Run or artifact corrections (including display projections) still exclude the entire run
because SUBMIT can reuse earlier variables. The filter rejects failed, incomplete, unmarked
and ambiguous runs. For pre-2.2 traces with a version 1 `penumbra_sft` marker, the old
rule still excludes the whole run on validation failure. The filter does not certify facts.

## Read native traces

The CLI writes a trace when you pass `--trace PATH`. The
[question task](../penumbra/task.py) calls its prior-turn input
`conversation_history`. A `history` key in run metadata describes the
planner budget and does not name a task input.

The [shared validator](../penumbra/instructions.py) handles `validate_answer`,
`validate_summary`, `validate_faq`, `validate_timeline`, `validate_keyinsight`
and `validate_podcastscript`. A rejected draft emits `actor=validator`,
`kind=validation_feedback` and `applied=False` on the calling turn.
A successful validation emits a tool result without a correction.

| Validator reason | Why the draft failed |
| --- | --- |
| `invalid_json` | The input was not a JSON string or failed strict parsing. |
| `schema` | The object did not match the output schema. |
| `incomplete` | A required collection was missing or the prose was incomplete. |
| `citation_marker` | A source marker leaked into an output field. |
| `citation_coordinate` | The source and location pair was absent from the corpus. |
| `evidence` | The evidence, quote, claim or highlighted span needs review. |
| `script` | The Chinese characters conflict with the requested writing system. |

DSPy also checks the value passed to `SUBMIT`. The harness records each
rejection on the calling turn with the same actor and kind as draft feedback.
Penumbra leaves these events to the harness. A rejected submission cannot
account for a missing `validate_*` tool rejection.

| SUBMIT reason | Why DSPy refused the value |
| --- | --- |
| `submit_not_dict` | The submission was not a dictionary. |
| `submit_missing_fields` | A required output field was absent. |
| `submit_type_error` | A value failed to parse as its declared type. |

The [final output check](../penumbra/quality.py) uses `actor=application`
and artifact scope. Interpret a reason together with its actor and kind.

| Kind | Reason | Effect |
| --- | --- | --- |
| `output_rejection` | `incomplete` | Reject the final result without editing it. |
| `content_change` | `follow_ups` | Clean, deduplicate and limit the returned suggestions to three. |
| `display_normalization` | `display_markers` | The display would remove source markers. |
| `display_normalization` | `display_polish` | The display would tidy the prose. |
| `display_normalization` | `display_span` | The display would adjust citation spans. |

Only `follow_ups` has `applied=True` in this table.

## Check coverage before selecting targets

Read `correction_check` events separately from `correction` events. A check
starts with `completed=False` and ends with `completed=True`. Penumbra uses
`actor=application` for its checks. The harness uses `actor=validator`
for the attempt's SUBMIT check, even when every submission passes. Look
for a `correction` event to identify a rejected turn.

| Scope | Identity | What to expect |
| --- | --- | --- |
| Attempt | `actor=validator` and `detail.checker=submit` | One pair covers the attempt. A failed attempt can leave its check open without affecting a successful retry. |
| Turn | `attempt`, `call_key` and `detail.checker` | A pair for each call to a `validate_*` tool, including successful calls. |
| Turn | Same fields with `detail.checker=extract_guard` | A pair each time the guard inspects raw extract output. Nested adapter callbacks can inspect it more than once. |
| Artifact | `artifact=penumbra.grounded_output` | The outer pair has `detail.version=2` and `detail.output` names the task output, such as `answer`. |
| Artifact | `artifact` and `detail.checker` | The inner pairs cover `incomplete`, `follow_ups` for answers only, then `display_markers`, `display_polish` and `display_span`. |

The version belongs to Penumbra's output check. The harness trace format
stays the same. Compare `detail.extract_checks` on the outer pair with the
number of completed guard inspections. A missing pair makes coverage
incomplete even when all remaining checks have both events.

Each display check covers the entire artifact, even for
a long podcast. Follow-up checks use `artifact=answer.follow_ups`.

For example, a planner may validate a draft twice in `action:0`. Expect
two pairs with the same call identity. If the first draft fails, discard
`action:0` as a target even if the second draft passes. A later `action:1`
can still qualify. Never assign feedback to the next step by position.

An interrupted check lacks its closing event. A final rejection closes
the `incomplete` check and leaves the outer pass open. The Penumbra filter
rejects incomplete coverage, including a validator tool call with no check
pair. It still accepts older complete aggregate checks under their original
rules. For datasets requiring individual checks, require version 2 of the
outer check and verify the inner pairs. Older traces cannot prove this
coverage.

## Keep the 2.3 and 2.4 request layouts apart

From `rlm-harness` 2.4.0, the planner sends an input's name, type, length and preview only on
the current call. Earlier steps are replayed without them and keep their iteration label. Traces
recorded this way carry `rlm_setup.history_inputs: ["iteration"]`. Older traces lack the key and
still render as sent. Export a 2.4 trace with `rlm-harness` 2.4.0 or later. An older reader
ignores the key and rebuilds the old layout, so most calls come out unverified. Keep the two
layouts in separate datasets, because the same task sends differently shaped requests under each.
The filter does not split them for you: run it once per layout, each with its own output.

`rlm-harness` 2.5.0 keeps the 2.4 layout and sends the same requests byte for byte. Its reader
verifies 2.4 traces on every call, so 2.4 and 2.5 traces belong in the same dataset; export both
with 2.5.0. A 2.5 trace adds one `turn_output` event after each finished planner step. The kit's
exports ignore it, and `step_id` still counts every event in the run, so a run passes the
filter's contiguity check as before.

## Which turns qualify

For eligible runs the filter first reconstructs the full requests with the kit's
`export_sft_turns(render="adapter")`. Targets require `verified=True`, a nonempty original
completion and no `parse_wrapped`. Leading and trailing code whitespace is allowed and
preserved in the target. Both `code_fence_strip` (outer fences) and `code_fence_extract`
(a block extracted from other content) exclude the turn. The filter also rejects nonstandard
JSON wrappers. Re-export 2.2.0 datasets from the original traces with the same manual exclusions
and a new output filename. A rejected target can still appear in the history
of a retained call. To remove all exposure to a run, exclude the entire run.
Direct kit exports and the history benchmark remain unfiltered.

[Selection code](../penumbra/sft.py) · [All guides](README.md)
