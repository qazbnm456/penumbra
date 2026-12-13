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

The six grounded tasks use `rlm-harness` 2.2.1 correction provenance. A pair of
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

The [final output check](../penumbra/quality.py) uses `actor=application`
and artifact scope. Interpret a reason together with its actor and kind.

| Kind | Reason | Effect |
| --- | --- | --- |
| `output_rejection` | `incomplete` | Reject the final result without editing it. |
| `content_change` | `follow_ups` | Clean, deduplicate and limit the returned suggestions to three. |
| `display_normalization` | `display_markers` | The display would remove source markers. |
| `display_normalization` | `display_polish` | The display would tidy the prose. |
| `display_normalization` | `display_span` | The display would adjust citation spans. |

Only `follow_ups` has `applied=True` in this table. The application records
one pair of check events for the whole successful output pass. A rejected
final result leaves the check open. Individual validator calls and cleanup
steps have no separate check pairs. Consumers that require proof of each
check cannot infer it from a clean artifact or a kit version.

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
