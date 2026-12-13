# Architecture and development

The desktop shell starts a loopback server and opens the same interface that
`penumbra serve` exposes. FastAPI serves [the web assets](../penumbra/web/)
directly. There is no front-end build step. The [CLI](cli.md) shares the
ingestion and orbit code and runs tasks in its own process.

![Source ingestion, API worker execution, citation checks and storage for an orbit question.](diagrams/execution.svg)

## Follow a request

Paths in the diagram start in [penumbra](../penumbra/).

- **Capture.** [Intake](../penumbra/intake.py) parses queued uploads and URLs serially on the host. Pasted text takes a synchronous path. [Horizon](../penumbra/horizon.py) keeps a SQLite index and blocks on disk. [Distillation](../penumbra/distill.py) adds labels to the memory store. [Topology](../penumbra/topology.py) reads those labels to build the maps.
- **Select.** A Horizon question uses [search](../penumbra/search.py) to select captures. An orbit question uses the orbit's sources. The [corpus](../penumbra/corpus.py) labels blocks with stable coordinates and enforces a size limit. Conversation history supplies context only.
- **Execute.** The [API](../penumbra/api.py) announces a run before language resolution. The [runner](../penumbra/runner.py) launches a [worker](../penumbra/worker.py) in a new process group. Cancellation reaches its Deno children. [AnswerQuestion](../penumbra/task.py) uses Pyodide. Its tools cannot fetch URLs.
- **Save.** [Citation checks](../penumbra/citations.py) resolve locations and compare quotes. [Orbit writes](../penumbra/orbit.py) reload the file under a per-orbit lock and apply a delta. This preserves sources added while the model was working.
- **Listen.** [Script generation](../penumbra/audio.py) runs in a worker. After validation, [speech synthesis](../penumbra/tts.py) runs on the host. The latest recording lives in `orbits/audio/`.

Keep one server process. Active runs and queues use process-local state, with
one cancellable slot per orbit. The [API reference](api.md) describes the
token, upload rules and endpoints that can return full documents.

## Follow a podcast request

![The API validates voices, runs a script worker, then synthesizes and saves audio on the host.](diagrams/podcast.svg)

The API checks the provider and voices before spending a model call on the script.
An empty script clears the previous episode and skips synthesis. A rejected
or incomplete script leaves the previous episode in place. Stop can terminate
the script worker. Once host synthesis begins, the worker has already exited.

The CLI prints the transcript before it calls the provider. The API saves
one recording per orbit and serves it at `GET /orbits/{id}/audio/file`.
Playback uses the provider's timing data when available. See the
[podcast tests](../tests/test_audio.py) and [provider tests](../tests/test_tts.py).

## Run the tests

From a checkout with uv and Node.js 20 on the path, run these commands.

```bash
uv sync --locked --extra api
uv run playwright install webkit
uvx ruff@0.16.0 check .
uv run python -m pytest -q
```

The API extra enables tests that a bare sync can skip. Node executes JavaScript
from the application. Playwright uses real WebKit. On Linux, use
`uv run playwright install --with-deps webkit` to include system libraries.
The offline suite uses scripted models. Live runs require Deno and model access
and can cost money.

| If you change | Start with |
| --- | --- |
| Capture, filing or graph data | [Horizon API](../tests/test_api_horizon.py) and [topology](../tests/test_topology.py) |
| Prompts or subprocess handling | [Task](../tests/test_task.py) and [runner](../tests/test_runner.py) |
| Browser interactions | [WebKit](../tests/test_browser.py) and [JavaScript behavior](../tests/test_web_behaviour.py) |
| Podcast generation | [Script](../tests/test_audio.py) and [speech](../tests/test_tts.py) |
| Correction tracking | [Selection tests](../tests/test_sft.py) and [training data](training.md) |

## Inspect a run

Open **Trajectory** to see planner turns, tool activity, validator feedback
and peak planner input when available. History stays complete by default.
Use the [offline benchmark](../scripts/planner-history.md) before changing
context budgets. Trace retention uses `PN_TRACE_RETENTION_DAYS` and
`PN_MAX_TRACE_FILES`. Active traces and files from the last hour are protected.

For a packaged build, follow the [desktop guide](../desktop/README.md).
For design constraints and their test coverage, see the [rule index](../AGENTS.md).

[All guides](README.md)
