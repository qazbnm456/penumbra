# Build and maintain the desktop app

Penumbra bundles Python, the application and Deno in a Tauri 2 shell.
People running the packaged app need none of the build tools below.
For everyday use, see [setup and privacy](../docs/configuration.md) and the
[illustrated guide](../docs/user-guide.md).

## Building

Build on the target platform because the Python wheels depend on it.
Only the macOS build has been tested locally. There is no published installer yet.

| Target | Webview | Installer |
| --- | --- | --- |
| macOS 13 or later, Apple silicon or Intel | WKWebView | `.dmg` |
| Windows 10 or 11, x64 | WebView2 | `.msi` and `.exe` |
| Linux, x64 with glibc | WebKitGTK 4.1 | `.AppImage` and `.deb` |

The stylesheet uses `color-mix()`, which requires a recent WKWebView.
Install Rust and [uv](https://docs.astral.sh/uv/). On Linux, install the
WebKitGTK development packages listed in the [Desktop workflow](../.github/workflows/desktop.yml).
Run these commands from the repository root.

```bash
cargo install tauri-cli --version "^2" --locked
uv run python desktop/scripts/build_desktop.py
```

1. [build_runtime.py](scripts/build_runtime.py) assembles the runtime in `desktop/src-tauri/runtime/`. Allow about 800 MB for the runtime alone.
2. [build_desktop.py](scripts/build_desktop.py) runs `cargo tauri build -vv` and saves logs in `desktop/src-tauri/target/build-logs/`.
3. Look in `desktop/src-tauri/target/release/bundle/` for the installers. On macOS, open `macos/Penumbra.app` inside that folder. The build checks that the packaged Python can import `litellm`, `dspy` and `penumbra.api` in isolation.

For shell-only changes, reuse the existing runtime with
`uv run python desktop/scripts/build_desktop.py --skip-runtime`.
Rebuild the runtime after changing Python code, bundled web assets or dependencies.

In GitHub Actions, choose **Desktop > Run workflow** to check the shell
and build the installers. The workflow passes `--target` to the runtime
builder and runs the packaging step separately. It uploads artifacts
without publishing a release.

## If the disk image fails on macOS

Check the build log for `bundle_dmg.sh`. The app may already be in
`bundle/macos/` even if the disk image failed. The image builder asks
Finder to arrange the window. Watch for the Automation prompt the first
time you build from a terminal app.

| Log entry | What to check |
| --- | --- |
| `AppleEvent timed out (-1712)` | Finder did not respond within 120 seconds. Look for an unanswered permission prompt. |
| `-1743` | Check the terminal app's permission to control Finder in **System Settings > Privacy & Security > Automation**. |

After a disk image failure the wrapper reports the error, detaches leftover
build images, removes temporary `rw.*.dmg` files and retries packaging once
with `cargo tauri bundle --bundles app,dmg -vv`. Requesting both formats
keeps the app bundle. The retry copies the runtime and signs the app again
without recompiling it.

## Develop against the checkout

Set up the [development environment](../docs/architecture.md#run-the-tests)
and install Deno for live model calls. From the repository root on macOS
or Linux, point the shell at the checkout's Python.

```bash
cd desktop/src-tauri
PENUMBRA_PYTHON="$PWD/../../.venv/bin/python" cargo tauri dev
```

The shell starts `python -m penumbra.cli serve` on loopback and creates a new
token for each launch. It remembers the port so that the webview can reuse
its theme, language and panel widths. The workspace uses HTTP without a
Tauri IPC bridge. Tauri's drop handler stays off so the web page can receive
files dropped anywhere in the window.

On macOS the island sits at the top center of the screen. Windows and Linux
place it on the left edge. Click it to open the workspace or right-click for
configuration, restart and quit options. Opening the app again also shows
the workspace. Quitting stops the server and active runs. If the shell dies,
the server detects the closed stdin pipe and exits.

Downloads go to the Downloads folder and open in the file manager. External
links open in the system browser. **File > Print** uses the web print stylesheet.

## Configuration and data

**File > Open Configuration File…** opens `penumbra.env` or creates it from
a template. Keep one `KEY=VALUE` per line. Compare older files with
[the current template](../.env.example) before adding settings. Back up the
file before moving it aside to generate a fresh copy. Apply changes with
**File > Restart Server**. Keep keys out of the web settings page.

**File > Show Data Folder** opens the folder containing the Horizon, orbits,
traces and configuration. Use **File > Show Server Log** to diagnose startup.

| Platform | Data folder |
| --- | --- |
| macOS | `~/Library/Application Support/Penumbra/` |
| Windows | `%APPDATA%\Penumbra\` |
| Linux | `~/.local/share/penumbra/` |

The runtime includes RapidOCR and the Python Claude Agent SDK. Install
Claude Code separately and sign in for subscription models. The shell adds
usual Claude Code locations to the server's search path. Tesseract is an
optional OCR fallback. Chatterbox requires a source install.

## Signing

macOS bundles and runtime binaries carry ad hoc signatures. Another Mac
may block a downloaded copy. Windows installers and Linux packages are
unsigned. Verify the origin of any build before opening it.

For distribution with a Developer ID, update `bundle.macOS.signingIdentity`
and the identity used by `adhoc_sign` in the runtime builder. Review Python's
hardened runtime entitlements for unsigned executable memory and library
validation. Add notarization to the workflow using the Tauri CLI secrets
`APPLE_ID`, `APPLE_PASSWORD` and `APPLE_TEAM_ID`. Windows distribution
requires a separate code signing certificate.

## Maintain the launch screen and icon

The launch screen can appear before the server is ready. Keep the Penny
scenes in [splash](splash/) byte-identical to the `penny-scenes.*` files in
[the web UI](../penumbra/web/). A visible launch shows a scene for at least
3.2 seconds. The island appears immediately. Hidden launches and server
restarts skip the delay.

[make_icon.py](scripts/make_icon.py) draws the moon in `desktop/icon.png`.
After changing it, run `cargo tauri icon ../icon.png` from `desktop/src-tauri`.
Remove the generated Android and iOS folders from the output. Check the
[favicon](../penumbra/web/favicon.svg) at tab size too.
