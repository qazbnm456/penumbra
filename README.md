# Penumbra

Keep articles, field notes and papers on your computer. Ask a question across them,
then open the passage behind each citation. Penumbra can also turn a collection
into a study guide or a conversation between two podcast hosts.

![The Horizon star map shows six collections of fictional field notes.](docs/images/horizon.png)

## Start with two sources

1. [Build the Mac app or start the web interface](docs/configuration.md). There is no published installer yet.
2. Drop two files into the **Horizon**, the inbox for everything you save. File both in an **orbit**, a collection you can return to.
3. [Connect a model](docs/configuration.md#connect-a-model). Open the orbit, choose **Study** and ask what the two sources disagree about.
4. Open **References**. Check the quoted passage before you rely on the answer.

Capturing, searching and browsing the map work without a model. Summaries are off
by default. Model calls can send source text to your provider and incur charges.
The default podcast voice service receives the script.

Keep the [local server](docs/api.md) on loopback. Anyone with its token can
read or delete every orbit. Before adding YouTube links, check that your use
allows automated access. Penumbra fetches captions only, which still carries
a risk of violating the platform's terms.

[Read the illustrated guide](docs/user-guide.md) · [Set up Penumbra](docs/configuration.md) · [Browse all documentation](docs/README.md)

## For developers

Penumbra uses [rlm-harness](https://github.com/qazbnm456/rlm-harness) to answer
questions and generate guides and podcast scripts. Start with the
[architecture and test guide](docs/architecture.md), or go straight to the
[CLI](docs/cli.md), [HTTP API](docs/api.md) or [training data guide](docs/training.md).
The project was previously called rlm-notebook.

## Licensing

Penumbra uses the [MIT license](LICENSE). PDF ingestion uses `pypdfium2`
(BSD-3-Clause or Apache-2.0). The default speech provider uses `edge-tts` (LGPLv3).
See [the PDF dependency decision](docs/invariants/07-ocr-ships-enabled-by-default.md) for background.
