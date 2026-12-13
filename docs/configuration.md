# Setup and privacy

Choose the Mac app for drag and drop from the desktop. To use a browser
without building the app, [start the local server](#start-the-local-server).

## Build the Mac app

On macOS 13 or newer, install Rust, Git and [uv](https://docs.astral.sh/uv/).
Then run the following commands in Terminal.

```bash
cargo install tauri-cli --version "^2" --locked
git clone https://github.com/qazbnm456/penumbra
cd penumbra
uv run python desktop/scripts/build_desktop.py
```

Open `desktop/src-tauri/target/release/bundle/macos/Penumbra.app`.
Click the island at the top of the screen to open the workspace. The app
includes Python and Deno. It uses an ad hoc signature. There is no published
installer yet. See the [desktop guide](../desktop/README.md) for signing,
other platforms and build details. Only macOS has been tested locally.

## Start the local server

Use Python 3.11 or newer and uv. Install Deno for live model runs. On macOS
you can use `brew install deno`. RapidOCR handles scans locally. Installing
Tesseract adds a fallback.

```bash
uv tool install "penumbra[api] @ git+https://github.com/qazbnm456/penumbra"
mkdir -p ~/PenumbraData
cd ~/PenumbraData
penumbra serve
```

Wait for the server to report that it is listening. Open
`http://127.0.0.1:8000/#token=<token>` with the token printed in the terminal.
The browser stores the token and clears it from the address bar. Anyone with
the server token has full access to the workspace. Keep the server on loopback.

Run the server from the same folder each time. It stores captures in `horizon/`,
orbits and audio in `orbits/` and run records in `traces/`. The Mac app uses
`~/Library/Application Support/Penumbra/` instead.

## Connect a model

On the Mac, choose **File > Open Configuration File…**. Set `PN_MAIN_MODEL`
to your provider's model identifier and `PN_API_KEY` to your key in
`penumbra.env`. Set `PN_BASE_URL` for a compatible custom endpoint.
Save and choose **File > Restart Server**.

For a source install, export the same variables in the shell before starting
the server. Penumbra does not load `.env` automatically. See
[the configuration template](../.env.example) for examples. `PN_SUB_MODEL`
defaults to the main model. Environment values take precedence over Settings.

To use a Claude subscription, install Claude Code and run `claude` to sign in.
Use a model identifier such as `claude-agent-sdk/claude-sonnet-5`.
For a source checkout, run `uv sync --extra api --extra subscription` and
`uv run penumbra serve`. The desktop app includes the SDK. A subscription
role ignores `PN_API_KEY` and `PN_BASE_URL`. Unset `ANTHROPIC_API_KEY` first.
Penumbra refuses to start that role if Claude Code could bill the API key.

## Voices and language

Settings lets you choose the interface language separately from the language
of answers and podcasts. Set `PN_OUTPUT_LANGUAGE` to force an output language.
Quotes stay in their original language.

![Local files, optional network transfers and exports from the workspace.](diagrams/privacy.svg)

The default `edge-tts` service receives the script and returns MP3 audio.
It needs no separate key. For local speech synthesis in a source checkout,
run `uv sync --extra api --extra chatterbox` and set `PN_TTS_PROVIDER=chatterbox`.
It produces WAV audio and can take several minutes. See the
[voice samples](../penumbra/voices/README.md). Local speech synthesis still
leaves script generation to your configured model. Check both providers
before using private material.

## Run in Docker

From the repository root, prepare a private `.env` file from the template.
The image includes Deno and Tesseract. Keep the volume mounted to retain
data after removing the container.

```bash
docker build -t penumbra .
docker run --rm -p 127.0.0.1:8000:8000 -v "$PWD/data:/data" --env-file .env penumbra
```

## When a link fails

If a URL “resolves to a disallowed address”, check whether a VPN or proxy maps
public names to synthetic addresses. Only configure `PN_FETCH_ALLOW_CIDRS`
for the actual synthetic range your resolver uses. Penumbra rejects ranges
that cover loopback, cloud metadata or private networks. See the
[network rules](../AGENTS.md) before changing this setting.

[Start collecting sources](user-guide.md) · [All guides](README.md)
