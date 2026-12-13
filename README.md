# Penumbra

Penumbra is a personal knowledge hub that runs on your own machine. You throw things at it (links, text, PDFs including scanned ones, Word documents, YouTube captions), it keeps them and reads them, and you ask questions grounded in them with citations you can check against the original text. The reading and answering is done by an RLM ([`rlm-harness`](https://github.com/qazbnm456/rlm-harness)).

**Everything crosses the Horizon first.** Throw anything in, a link, a thought or a dropped file, without deciding where it goes. Each capture lands at once as a *node*, whether or not it could be parsed, and waits there until you file it, unless you set it to be filed automatically or into one orbit. The Horizon opens as a star map: the Horizon is the black hole at the centre, each orbit is a planet and its captures are its moons. A separate, opt-in pass distils each node into a title, a summary, tags and mentions (the names it mentions), so you can find it again months later by describing it. Nodes that belong together live in an **Orbit**, which you file into by hand, into one chosen orbit, or automatically, where the model places each summarised capture and opens a new orbit once two captures share a subject. An orbit opens as a knowledge graph of how its captures connect, through the names they mention in common and the tags they are filed under, and is where the grounded chat, the Guide and the Audio Overview live.

The project was called rlm-notebook.

## What it does

- **Capture** into the Horizon by pasting, uploading, dropping a file anywhere on the window, dropping it on the island in the notch, or from the browser extension. Text, web pages, PDFs (with local OCR for scanned pages), Word documents and YouTube captions are read. A capture always lands, and a failed one keeps its reason.
- **See how it connects**: a star map of your orbits, a knowledge graph per orbit with tags as lenses, and, once you download the local model, lines between captures with similar content.
- **Ask** from the dock at the bottom edge, over everything, a tag, an orbit or a mention. The first press shows for free what the question would read; only the second one runs the model. Inside an orbit, the chat is persistent and multi-turn, and every citation is re-verified against the orbit's current sources.
- **Summaries, when you turn them on**: a title, summary, tags and mentions per capture, a long document read in sections, a name mentioned in two languages merged into one, and suggestions for which orbit a capture belongs in. Each summary is a model call on your key, so it is off by default.
- **Notes** that stay uncited until you promote one into a real, citable source, **an Orbit Guide** (summary, FAQ, timeline and key insight) and **an Audio Overview** (a two-host podcast with a subtitle-style transcript).
- **A way out**: Copy as Markdown, a whole-orbit Export, a print layout that appends the reference list, and Export everything: one zip with a Markdown vault for other note apps, a bookmark file and the complete data.

The desktop app's workspace is a web UI, and `penumbra serve` serves the same UI from a source install. The HTTP API behind it runs each `ask`, `guide` and `audio` request in its own cancellable subprocess. The command line works on orbits only. An orbit names itself, and the model writes in the reader's language rather than the documents'.

`AGENTS.md` indexes the invariants the project is built against, one line each, and `docs/invariants/<n>-<slug>.md` holds the argument and the traps behind each one. Those files are the authoritative record; this one is the tour.

## The desktop app

The desktop app is how Penumbra is meant to be used. At rest it has no window and no Dock icon: its only presence is the island, a black shape in the MacBook notch that swallows whatever you drop on it into the Horizon. Clicking it opens the workspace. It bundles its own Python and deno, so nothing else needs installing to run it.

There is no published installer yet, so you build it yourself on a Mac with macOS 13 or later. You need Rust, [uv](https://docs.astral.sh/uv/) and the Tauri CLI (`cargo install tauri-cli --version "^2" --locked`):

```bash
git clone https://github.com/qazbnm456/penumbra && cd penumbra
uv run python desktop/scripts/build_desktop.py   # the bundled Python (about 800 MB), then Penumbra.app and a .dmg in desktop/src-tauri/target/release/bundle/
```

The app carries an ad-hoc signature, not a developer identity, so it runs on the Mac that built it, and another Mac asks once in System Settings > Privacy & Security. The same code builds for Windows and Linux, but those builds have not been run yet. `desktop/README.md` covers where data lives, signing and developing the shell.

**To configure a model**, choose File > Open Configuration File… in the workspace, or right-click the island. It opens `penumbra.env` in the app's data folder, a template that lists every setting an error message can name. Set `PN_MAIN_MODEL` and `PN_API_KEY`, then choose File > Restart Server. To use your Claude Pro or Max subscription instead of a key, install Claude Code, run `claude` once in a terminal to log in, and set `PN_MAIN_MODEL=claude-agent-sdk/claude-sonnet-5`; the app recognises the prefix and needs nothing else. Capturing, the star map, search and local relations work without a model; asking, summaries, the Guide and the podcast need one. The Chatterbox voice needs an extra only a source install has.

**The browser extension** keeps what your browser shows: the whole page as you see it (a page behind a login, or one drawn by JavaScript, which the server cannot fetch itself), a selected passage together with the page it came from, or a link, into the Horizon or straight into an orbit. It works in Chrome, Arc, Brave and Edge. Settings > Browser extension shows the folder to load with the browser's Load unpacked (Developer mode on), then Connect browser opens a page in your browser that pairs it. It confirms each capture with a card on the page, where the capture can go into an orbit or be undone, and while Penumbra is closed its icon is greyed and captures wait in the browser until it opens. The extension holds a key that can only add captures and list the orbits' names, not the API token.

## Running from source

Penumbra is an application, not a library. Nothing here is meant to be imported into your own code, and installing it into a shared environment would bring numpy, an ONNX runtime and a PDF engine along. Give it its own environment:

```bash
uv tool install "penumbra[api] @ git+https://github.com/qazbnm456/penumbra"
```

Penumbra is not on PyPI, hence the repository URL; `pipx` and `pip` take the same URL. Drop `[api]` if you only want the CLI. It needs **Python 3.11 or newer**, including 3.13 and 3.14.

It also needs system binaries that no Python manifest can express, which is why there is a container:

```bash
brew install deno         # REQUIRED. Every live run executes in a Deno-hosted Pyodide sandbox
brew install node         # REQUIRED TO RUN THE TESTS. Two test files execute the web UI's own
                          # functions rather than asserting on its source text; see AGENTS.md
brew install tesseract    # optional. The OCR fallback for scanned PDFs. RapidOCR is primary and
                          # ships as a normal dependency, so this only widens coverage
```

From a source install, the model is configured in the environment, and nothing loads `.env` automatically. `.env.example` lists every setting:

```bash
export PN_MAIN_MODEL=...   # and PN_API_KEY, or use the subscription path below
penumbra serve             # the web UI and the HTTP API, on http://127.0.0.1:8000/
penumbra ask "what does it say about X?" --source ./paper.pdf   # the CLI, orbits only
```

### In a container

For a machine with no desktop, the image carries deno and tesseract, so it is the one source install that is complete on its own:

```bash
docker build -t penumbra .
docker run --rm -p 127.0.0.1:8000:8000 -v "$PWD/data:/data" --env-file .env penumbra
```

**Publish the port to loopback, as above.** A bare `-p 8000:8000` puts an API with no authorization behind its token on every interface of your machine. Keep the volume too: `orbits/`, `traces/` and `horizon/` are relative to the working directory, so without it, removing the container removes your orbits and your whole capture history. Generated episodes live in `orbits/audio/`.

### To develop it

```bash
git clone https://github.com/qazbnm456/penumbra && cd penumbra
uv sync --extra api           # includes the local OCR backends scanned PDFs need
cp .env.example .env          # then fill in PN_MAIN_MODEL / PN_API_KEY
set -a; . ./.env; set +a      # nothing loads .env automatically
brew install deno             # the sandbox a live run executes in
```

### On a Claude subscription

A role can run on your **Claude Pro/Max subscription** instead of an API key. Prefix its model with `claude-agent-sdk/`. The desktop app needs only Claude Code installed and logged in (above); a source install also needs the `subscription` extra:

```bash
uv sync --extra api --extra subscription   # plus the Claude Code CLI, installed and logged in
export PN_MAIN_MODEL=claude-agent-sdk/claude-sonnet-5
export PN_SUB_MODEL=claude-agent-sdk/claude-fable-5   # or leave unset to inherit the main model
```

A role on that path ignores `PN_API_KEY` and `PN_BASE_URL`, and mixing is fine: one role on the subscription, the other on a proxy. `ClaudeAgentLM` refuses to start when `ANTHROPIC_API_KEY` is set, because the Claude Code CLI silently prefers that key over subscription OAuth and would bill API credit instead (invariant 35).

The Trajectory drawer reports peak planner input and context use when available. History stays
complete by default. See [planner history](scripts/planner-history.md) for automatic limits,
manual budgets and an offline benchmark.

## Selecting training examples from traces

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

For eligible runs the filter first reconstructs the full requests with the kit's
`export_sft_turns(render="adapter")`. Targets require `verified=True`, a nonempty original
completion and no `parse_wrapped`. Leading and trailing code whitespace is allowed and
preserved in the target. Both `code_fence_strip` (outer fences) and `code_fence_extract`
(a block extracted from other content) exclude the turn. The filter also rejects nonstandard
JSON wrappers. Re-export 2.2.0 datasets from the original traces with the same manual exclusions
and a new output filename. A rejected target can still appear in the history
of a retained call. To remove all exposure to a run, exclude the entire run.
Direct kit exports and the history benchmark remain unfiltered.

## The command line

```bash
# ask a one-off question grounded in one or more sources; nothing is saved
uv run penumbra ask "what does the source say about X?" \
    --source ./paper.pdf \
    --source https://example.com/article \
    --source https://www.youtube.com/watch?v=... \
    --source ./notes.txt
```

```bash
# a continuing conversation: --orbit saves sources and history to orbits/<id>.json
uv run penumbra ask "what does the source say about X?" --source ./paper.pdf --orbit research
uv run penumbra ask "and what about Y?" --orbit research   # no --source needed to continue
uv run penumbra ask "add this too" --source ./more.txt --orbit research   # extends it
```

Each citation names a source and a block. `verified` tells you whether the coordinate still
resolves. The separate `quote_match` flag checks whether the quoted words appear there after
normalizing Unicode (NFC), whitespace, curly quotes and U+FFFE from PDF extraction. A missing
coordinate leaves that flag unknown. An answer may have no citations when the sources lack
the requested information.

A separate `claim_review` hint can flag a change in sign, units, direction, limits, negation,
certainty, causality or time period. For example, a passage about March alone cannot establish
whether a building is open today. Compare the wording in References even when no warning appears.
The [multilingual checks](scripts/multilingual-quality.md) describe the cases and limits.
Earlier turns provide context for follow-ups. Every saved citation is checked again on read.

If the model returns an incomplete answer, the app keeps the previous turn or episode. Use
**Edit question** to narrow the request or **Try again** for another model run. If the server's
reply arrives cut off, the app looks for a saved answer with the same run ID before offering a retry.
The history lookup does not call the model.

A source that matches a prompt-injection pattern (`injection_scan.py`) still answers normally. The flag belongs to the source, not the answer: the CLI prints it, the API returns it on each source, and the web UI shows an amber warning chip on the Sources row and a line in the source viewer.

A YouTube URL ingests that video's captions, official ones if they exist and auto-generated ones otherwise, and never the video or audio stream, so there is no `ffmpeg`, no transcription model and no API key. A video with no captions at all is a clear ingestion error, not an empty source. **Note**: YouTube's Terms of Service prohibit automated access outside its own interfaces. Fetching only captions is narrower than downloading media, but the risk is not zero, and using this feature means accepting it, the same position any `yt-dlp` user is already in (invariant 33).

```bash
# generate a whole-orbit artifact instead of asking a question
uv run penumbra guide summary --source ./paper.pdf
uv run penumbra guide faq --orbit research
uv run penumbra guide timeline --orbit research
uv run penumbra guide insight --orbit research   # the single most important takeaway, in one sentence
```

Guide artifacts are verified the same way answers are. They are not cached, so each `guide` call regenerates from the orbit's current sources.

```bash
# a two-host, podcast-style Audio Overview: a grounded script plus an MP3
uv run penumbra audio --source ./paper.pdf --out episode.mp3
uv run penumbra audio --orbit research
```

The transcript prints first, with citations, so a TTS failure never loses the script. Each provider owns its format and its cast: the default, `edge-tts`, needs no API key and writes MP3, while `PN_TTS_PROVIDER=chatterbox` (`uv sync --extra chatterbox`) runs fully local with no network, is multilingual, and writes WAV. Set `PN_TTS_VOICE_HOST_A` and `PN_TTS_VOICE_HOST_B` to override the cast (see `.env.example`).

Choose the local provider when your sources must not leave the machine. Otherwise keep the default, which is far faster and handles mixed scripts well. On the same fourteen-second line of Chinese prose carrying `NASA`, `CVE-2026-1234` and an English clause, edge-tts took **8.2s and 81KB** and Chatterbox took **273.4s and 749KB**. On Apple Silicon, a 3.4-minute episode took Chatterbox 16 minutes end to end, 15 of them synthesis. Chatterbox has only one built-in voice, so its two hosts come from two ten-second reference clips in `penumbra/voices/`. The clips were synthesised rather than recorded from a person, and `penumbra/voices/README.md` explains where they came from.

**Everything the model writes follows the reader's language, not the documents'.** Set `PN_OUTPUT_LANGUAGE` as a hard override for chat and artifacts alike, or leave it unset and the server picks a language per orbit from your interface language, your browser's `Accept-Language`, the sources and the questions already asked, with the questions weighted highest. Citation coordinates and quotes are never translated, because they are what makes a citation checkable. Podcast voices follow the chosen language too.

## HTTP API

**Every request needs a token, and there is no authorization behind it.** `penumbra serve` mints a token at startup and prints it. Send it as `Authorization: Bearer <token>`, or as a `?token=` query parameter where a header is impossible (the browser's `EventSource` and `<audio>` cannot set one). `PN_API_TOKEN` supplies your own token instead. Only the web assets are served without it, because the page that reads the token has to load first.

The token authenticates the application, not a person. Anyone holding it can create, read, question, cancel, rename or permanently delete any orbit, including its sources, notes and conversation, and can change global behaviour through `PUT /settings`. There is no concept of an owner. Run it only on `localhost` or a fully trusted network, and do not expose it to the internet or a shared network as it is.

The token exists because "reachable only from this machine" is not the same as "reachable only by this app": every browser you have open is also on this machine, and any page in it can POST to `127.0.0.1`. For the same reason (DNS rebinding), a `Host` header that is a DNS name is refused. `PN_ALLOWED_HOSTS` is the exception list if you reach the server by a name that is genuinely yours.

```bash
penumbra serve                      # binds 127.0.0.1:8000, loopback on purpose
penumbra serve --host 0.0.0.0       # allowed, with a warning, for the reasons above
```

`serve` binds loopback by default in code, not by convention: the token and the binding are the two layers of access control, and neither should depend on someone reading a paragraph. It starts without a model configured, on purpose: capture and browsing work without one, and a run that needs a model says which setting is missing and where it lives. From a source checkout, run `uv sync --extra api` and then `uv run penumbra serve`.

```bash
# Every call below needs the token. Export it once to keep the examples readable.
# This is a SHELL variable, deliberately not named PN_API_TOKEN: the server reads that one, and
# exporting it in the client's shell is one copy-paste away from pinning the server's token too.
export PENUMBRA_TOKEN="<the token penumbra serve printed>"
curl -H "Authorization: Bearer $PENUMBRA_TOKEN" localhost:8000/orbits

# TIER 0: the Horizon. Capture is cheap and makes NO model call (invariant 80). The summary pass is
# a separate verb that names its own limit. A capture always lands, parsed or not (79).
curl -X POST localhost:8000/horizon -H "Content-Type: application/json" \
    -d '{"urls": ["https://example.com/article"], "texts": ["a thought worth keeping"]}'
curl -F file=@notes.md localhost:8000/horizon/upload        # bytes only; a local PATH is still refused
curl -X GET  "localhost:8000/horizon?q=design&limit=25"     # search the distilled fields
curl -X GET  localhost:8000/horizon/status                  # what is parsing, what is summarising
curl -X POST localhost:8000/horizon/distil -H "Content-Type: application/json" \
    -d '{"limit": 20}'                                    # SPENDS: up to 20 summaries on your key
curl -X POST localhost:8000/horizon/cancel                  # stop both at once
curl -X GET  localhost:8000/horizon/nd-0123456789abcdef     # one node, plus the orbits it is filed in
curl -X POST localhost:8000/horizon/nd-0123456789abcdef/promote -H "Content-Type: application/json" \
    -d '{"orbit_id": "research"}'                          # Tier 0 -> Tier 1
curl -X DELETE localhost:8000/horizon/nd-0123456789abcdef

# TIER 1: orbits. "sources" takes URLs only here, never local paths (invariant 26); upload a
# local file instead (below). The Content-Type header is required: a POST body without it is rejected with
# a 422. The Authorization header is left out from here on for readability; add it to every call.
curl -X POST localhost:8000/orbits/research/sources -H "Content-Type: application/json" \
    -d '{"sources": ["https://example.com/article"]}'
curl -X POST localhost:8000/orbits/research/ask -H "Content-Type: application/json" \
    -d '{"question": "what does it say about X?"}'
curl -X POST localhost:8000/orbits/research/guide/summary
curl -X POST localhost:8000/orbits/research/audio         # podcast script plus base64-encoded audio
curl -X GET  localhost:8000/orbits/research/audio/file    # the persisted episode as a file
curl -X POST localhost:8000/orbits/research/overview      # the chat overview, persisted on the orbit
curl -X POST localhost:8000/orbits/research/title         # let the model name the orbit
curl -X GET  localhost:8000/settings                     # language, podcast voices, auto-summary
curl -X PUT  localhost:8000/settings -H "Content-Type: application/json" \
    -d '{"output_language": "Traditional Chinese"}'      # replaces ALL settings; env still wins
curl -X POST localhost:8000/orbits/research/cancel        # cancel that orbit's in-flight run

# Optional on ask/guide/audio: {"run_id": "my-token"} picks your OWN run id (sanitized, then
# prefixed with the orbit id), so you can open the trace stream below before or while firing
# the request that fills it. Leave it out and the server picks one.
curl -X POST localhost:8000/orbits/research/audio -H "Content-Type: application/json" \
    -d '{"run_id": "my-token"}'
curl -X GET  "localhost:8000/orbits/research/runs/research-my-token/stream"           # live or replayed SSE
curl -X GET  "localhost:8000/orbits/research/runs/research-my-token/citation-turn?source_id=s1&locator=whole"

# Pasted text (the "texts" field) and file upload (a separate multipart endpoint):
curl -X POST localhost:8000/orbits/research/sources -H "Content-Type: application/json" \
    -d '{"texts": ["some text pasted straight in, no URL or path needed"]}'
curl -X POST localhost:8000/orbits/research/sources/upload -F "file=@./paper.pdf"

# A source's full text, every block, as the web UI's source viewer shows it. This exposes far
# more than a citation's short quote (invariant 31).
curl -X GET localhost:8000/orbits/research/sources/s1

# Notes: free, uncited text. Write one directly or save a chat answer as one. A note is grounded
# only once promoted into a real source (invariant 32).
curl -X POST localhost:8000/orbits/research/notes -H "Content-Type: application/json" \
    -d '{"text": "a thought worth keeping around"}'
curl -X DELETE localhost:8000/orbits/research/notes/n1
curl -X POST localhost:8000/orbits/research/notes/n1/promote   # turns it into a real source
```

Every `ask` and `guide` request runs its `RLMTask` in its own isolated, killable subprocess, unlike the CLI, which runs in-process. One slow or stuck request therefore cannot block another, and any of them can be cancelled outright. `/audio` has two host-side steps: script generation runs in a subprocess the same way and is the half you can cancel, then TTS synthesis runs in-process. The episode is persisted as one file per orbit, replaced on regenerate and served by `GET .../audio/file`, so reopening an orbit plays it back without synthesising again. The POST response also carries the audio, base64-encoded.

Three endpoints return far more than metadata and deserve care: the trace stream, the citation-turn lookup and `GET .../sources/{source_id}` can all surface a source's full text. File upload (`.pdf`, `.txt`, `.md`, capped by `PN_MAX_UPLOAD_BYTES`, 50MB by default) accepts only bytes the caller already has and never a local path, so it keeps the path ban that `sources` enforces. See `api.py`'s module docstring, and invariants 20 to 47 and 70 to 72 in `AGENTS.md` for the API and web UI rules.

**Behind a fake-IP proxy or split-DNS VPN?** Clash, Mihomo and Surge resolve every public hostname into a reserved range (Clash defaults to `198.18.0.0/16`, Surge to `198.18.0.0/15`), so the SSRF guard refuses it and every web or YouTube ingestion fails with "resolves to a disallowed address". Set `PN_FETCH_ALLOW_CIDRS=198.18.0.0/15`, which covers both, or whatever range your resolver actually hands out. A value that would cover loopback, cloud metadata or RFC 1918 addresses is refused outright (invariant 76).

Every write to an orbit (a source, a note, a chat turn) re-reads the orbit from disk under a per-orbit lock and applies only its own change, so a source added while a question is being answered survives when that answer is saved. Slow work such as ingestion and the model run happens outside the lock. Trace files under `traces/` are pruned by policy (`PN_TRACE_RETENTION_DAYS`, `PN_MAX_TRACE_FILES`), and an in-flight run's trace and anything written in the last hour are never touched.

## Web UI

In the desktop app, the workspace window is the web UI, already signed in. From a source install, once `penumbra serve` is running, open the address uvicorn prints with `?token=<the token penumbra printed>` appended. The page stores the token and removes it from the address bar. `serve` prints the token rather than a full URL on purpose: an address announced before the port is bound could be one an occupied port then fails to serve, so uvicorn prints the address once it is true.

The first screen is the **Horizon**, shown as a star map: the Horizon at the centre with the captures filed nowhere circling it, each orbit a planet whose moons are its captures (copper once summarised, grey before), each planet placed once outward as its orbit is created and then wherever you drag it (the gear under Rest sets the rings' sizes, how many planets each ring holds and how often the sky's comets and meteors come, and a planet's Studio tab its kind, size, pace and rings), and a faint line between two orbits whose captures mention the same name, all of a planet's shown when you point at it. In the dark theme, on a computer whose graphics can afford it, the Horizon at the centre is drawn as a black hole whose light is bent, with its glowing disk and the stars behind pulled into arcs; the map's settings choose Auto, Fine or Power saving. A toggle in the header switches to a list: one reverse-chronological stream with a search box. Search reads the distilled titles, summaries, tags and mentions as well as the origin, since the URL is often the one word you remember. Several words must all match, and a query with no spaces (such as Chinese) is matched as one substring, which is the only correct behaviour for a script without word boundaries. Your orbits are in a rail on the left.

Opening an orbit shows its **knowledge graph**: its captures as dots, joined through the names two or more of them mention, grouped into regions by the tags they share, with its tags as lenses along the top and a legend underneath. The same toggle switches to three columns: sources (URL, pasted text or file upload), grounded chat, and a Studio with the overview, Guide tabs and the podcast player, plus notes and a live ticker showing what the model is doing. An empty orbit opens on the columns. The address bar follows you, so an orbit can be bookmarked and Back returns to the Horizon. There is no build step: FastAPI serves the files straight out of `penumbra/web/`.

**The ask dock** rests as a grip at the bottom edge of the star map, the list and the graph, and slides up when the pointer nears it. Its scope follows what is on screen: everything, a tag lens, a planet, or a mention or tag inside the open orbit. An orbit scope asks in that orbit's conversation; every other scope is a Horizon ask, kept in its own history.

Clicking a citation in an answer lights up its entry in the References panel, which shows the number, the source, a provenance chip, how often it is cited and the passage with the cited words marked. Clicking a row in Sources opens the full original text. This is a transparency mechanism and never claims more faithfulness than `citations.py` checks. Any answer can be saved as a note, and any note can later be promoted into a citable source, so an orbit deepens as you read, write notes and ask again. A generated podcast plays in the page and can be downloaded, with a subtitle-style transcript: each line has a timecode, clicking a line seeks to it, and the line being spoken is highlighted.

Work leaves the product four ways. The first three carry the same numbered references the panel shows, with an unverified citation labelled as such. **Copy** on any answer, the overview or a Guide tab puts Markdown on the clipboard. **Export** above the chat downloads the whole orbit (sources, overview, conversation and notes) as one `.md` file. Printing (Cmd/Ctrl+P) drops the application chrome and appends the reference list the printed numbers point to. **Export everything** in settings downloads one zip of everything kept: a Markdown vault that Obsidian opens and other note apps import, a bookmark file, the audio, and the complete data in JSON with a manifest.

The ⚙ settings page holds the interface language, local relations (downloading or deleting the embedding model), the output language, the two podcast voices, whether new captures are summarised automatically, and where new captures land. It holds no keys and no safety bounds, which is the line invariant 41 draws; in the desktop app those are in the configuration file. Summarising is off by default and every summary is a model call on your own key, so importing two hundred bookmarks costs nothing until you turn it on.

Every run shows that it is running, with elapsed time and a Stop, and the Trajectory drawer shows where its reasoning went: each planner turn in the model's own words, a tool timeline scaled to real time, the token budget, and what the validator rejected before accepting the answer. See `penumbra/web/DESIGN.md`, and invariants 29 to 58 and 70 to 72 in `AGENTS.md`.

## What this is not (yet)

- There is no in-app place to enter a model or a key. Model settings are the `PN_*` variables, in the desktop app's configuration file or your environment; `rlm-harness`'s own `RLM_*` variables are not read.
- There is no Video Overview, no ingestion of uploaded audio or video files, and no audio transcription. YouTube captions are supported, but only captions.
- The browser extension is for Chromium browsers only and installs unpacked; there is no Firefox or Safari build.
- There are no accounts and no authorization on the HTTP API. One shared token authenticates the app, and everyone who holds it has full access.
- There is no published installer, and the desktop app is not signed with a developer identity yet (see `desktop/README.md`).

## Licensing

Penumbra itself is MIT (`LICENSE`). PDF ingestion (`parsers/pdf.py`) uses `pypdfium2` (BSD-3-Clause or Apache-2.0). An earlier version used `pymupdf` and `pymupdf4llm`, which are licensed only under AGPL-3.0 or a paid Artifex commercial licence. That conflicts with this project's MIT licence and with an HTTP API meant to run as a network service, so the dependency was replaced rather than merely disclosed (invariant 7).

The default TTS provider, `edge-tts` (`tts.py`), is LGPLv3. LGPL generally allows an unmodified dependency from a permissively licensed program without putting that program under LGPL. This is common, low-risk practice, and it is named here rather than left undisclosed.
