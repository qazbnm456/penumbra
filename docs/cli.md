# Command line

Use the CLI for individual questions and saved orbits. The [HTTP API](api.md)
also supports the Horizon. These examples assume a [source checkout](architecture.md#run-the-tests)
with Deno and a [configured model](configuration.md#connect-a-model). If you used
`uv tool install`, replace `uv run penumbra` with `penumbra`.

## Ask and follow up

Run the examples from a folder containing your own `survey.pdf` and `notes.txt`.
Each command calls your model. Omit `--orbit` for a question without a saved
conversation. Run traces can still contain the question and source text.

```bash
uv run penumbra ask "Where did the team count nests?" --source ./survey.pdf --orbit shorebirds
uv run penumbra ask "Which visits were at low tide?" --orbit shorebirds
uv run penumbra ask "What does the second visit add?" --source ./notes.txt --orbit shorebirds
```

Repeat `--source` for several paths or quoted URLs. YouTube links supply
captions only. Check that your use permits automated access. Penumbra saves
the orbit under `orbits/shorebirds.json` and rechecks citation locations on read.

`verified` checks that a source and block exist. `quote_match` compares the
quote after text normalization. A missing location leaves that check unknown.
`claim_review` can flag differences in units, dates, direction and certainty.
See [multilingual checks](../scripts/multilingual-quality.md) for limits.

## Generate a guide or recording

```bash
uv run penumbra guide summary --orbit shorebirds
uv run penumbra guide faq --orbit shorebirds
uv run penumbra guide timeline --orbit shorebirds
uv run penumbra guide insight --orbit shorebirds
uv run penumbra audio --orbit shorebirds --out episode.mp3
```

Each guide uses the current sources. The audio command prints the cited
transcript before synthesis, so you can still read it if the voice service
fails. Use `.mp3` with the default provider or `.wav` with Chatterbox.
Set `PN_TTS_VOICE_HOST_A` and `PN_TTS_VOICE_HOST_B` to override the voices.
See [voices and language](configuration.md#voices-and-language).

[All guides](README.md)
