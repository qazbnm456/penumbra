# Penumbra documentation

## Using Penumbra

| I want to | Start here |
| --- | --- |
| Install the app, choose a model or keep my data local | [Setup and privacy](configuration.md) |
| Save a page, organize sources or ask a follow-up | [User guide](user-guide.md) |
| Check a quote, make a podcast or export my work | [Study an orbit](user-guide.md#study-an-orbit) |

## Developing Penumbra

| I want to | Start here |
| --- | --- |
| Run the tests or follow a request through the code | [Architecture and development](architecture.md) |
| Work from a terminal | [Command line](cli.md) |
| Integrate a client with the local server | [HTTP API](api.md) |
| Build the desktop runtime and installers | [Desktop shell](../desktop/README.md) |
| Select planner targets from traces | [Training data](training.md) |
| Measure context use or check translated answers | [Planner history](../scripts/planner-history.md) and [multilingual quality](../scripts/multilingual-quality.md) |

## Maintaining the documentation

Keep the [project overview](../README.md) short. Put reader instructions in the
user guide and interface contracts in the CLI or API reference. When a behavior
changes, record the outcome in the [changelog](../CHANGELOG.md). The
[rule index](../AGENTS.md) links each invariant to its rationale.

The [interface design notes](../penumbra/web/DESIGN.md) and
[voice credits](../penumbra/voices/README.md) live with their assets.
The [corpus](../penumbra/skills/corpus-navigation.md) and
[podcast](../penumbra/skills/podcast-craft.md) instructions are model inputs.
Changes to their wording can change a run.

After a UI change, run `uv run python scripts/docs_screenshots.py` with the
[development environment](architecture.md#run-the-tests). It uses a temporary
workspace and fictional notes. Edit the diagrams in [diagrams](diagrams/)
and review them alongside the text they explain.
