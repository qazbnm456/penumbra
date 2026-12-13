# HTTP API

[Start the local server](configuration.md#start-the-local-server). Use a fresh
workspace for these examples. Keep automatic summaries and filing off so that
the first exercise needs no model. Use Bash in a second terminal.

## Authenticate

Paste the token printed by `penumbra serve` at the prompt. The client variable
is separate from `PN_API_TOKEN`, which fixes the server token at startup.

```bash
read -rsp "Server token: " PENUMBRA_TOKEN
echo
base=http://127.0.0.1:8000
pn_request() {
  curl -fsS -H "Authorization: Bearer $PENUMBRA_TOKEN" "$@"
}
pn_request "$base/settings"
```

The token grants full read, write and delete access. Penumbra has no user
accounts. Keep the server on loopback. Use `?token=` only for clients that
cannot set headers, such as EventSource. Avoid logging those URLs.
The server checks the Host header. Only add names you control to `PN_ALLOWED_HOSTS`.

## Capture and file a note

Paste an observation, read the returned ID and create an orbit. These commands
require Python 3. The `create` flag allows a new orbit. Omit it when filing into
an existing orbit.

```bash
capture=$(pn_request "$base/horizon" -H 'Content-Type: application/json' \
  -d '{"texts":["At low tide we counted 18 nests on the north pier."]}')
node=$(printf '%s' "$capture" | python3 -c 'import json,sys; print(json.load(sys.stdin)["nodes"][0]["id"])')
pn_request "$base/horizon/$node"
pn_request "$base/horizon/$node/promote" -H 'Content-Type: application/json' \
  -d '{"orbit_id":"shorebirds","create":true}'
orbit="$base/orbits/shorebirds"
pn_request "$orbit/sources/s1"
```

A note remains outside the sources until you promote it. In this fresh orbit
the first note is `n1`. For existing data, use the ID returned by the POST.

```bash
pn_request "$orbit/notes" -H 'Content-Type: application/json' \
  -d '{"text":"The second survey took place two days later."}'
pn_request -X POST "$orbit/notes/n1/promote"
```

## Request an answer

This step calls your model and can incur charges. Use a new `run_id` each
time or omit it to let the server choose. The server sanitizes the ID and
prefixes it with the orbit ID.

```bash
pn_request "$orbit/ask" -H 'Content-Type: application/json' \
  -d '{"question":"How many nests did we count at the pier?","run_id":"pier1"}'
pn_request -N "$orbit/runs/shorebirds-pier1/stream"
```

The stream replays a completed run. To watch live, open it from a second
authenticated shell while the request runs. Look up a citation with
`GET /orbits/{orbit_id}/runs/{run_id}/citation-turn?source_id=s1&locator=whole`,
substituting the actual coordinates from the response.

## Other requests

Paths beginning with `/orbits/{id}` use the orbit ID. Send JSON with
`Content-Type: application/json` and files as multipart form data.

| Request | Effect |
| --- | --- |
| `GET /horizon?q=pier&limit=25` | Search capture metadata. |
| `POST /horizon` | Submit `urls` or `texts` arrays. URLs can return before parsing finishes. |
| `GET /horizon/status` | Check parsing and summary progress. |
| `POST /horizon/distil` | Summarize up to the supplied `limit` using the model. |
| `POST /horizon/cancel` | Stop intake and summary work across the Horizon. |
| `POST /orbits/{id}/sources` | Supply HTTP or HTTPS URLs in `sources` or pasted strings in `texts`. |
| `POST /horizon/upload` or `POST /orbits/{id}/sources/upload` | Upload bytes in the `file` field. The API refuses server file paths. |
| `POST /orbits/{id}/guide/summary` | Generate a fresh guide. Other kinds are `faq`, `timeline` and `insight`. |
| `POST /orbits/{id}/overview` or `POST /orbits/{id}/title` | Generate and store an overview or title. |
| `POST /orbits/{id}/audio` | Generate a script and synthesize the episode. The response includes base64 audio. |
| `GET /orbits/{id}/audio/file` | Fetch the latest recording without another model call. |
| `POST /orbits/{id}/cancel` | Cancel the orbit's active worker. This cannot interrupt host speech synthesis. |
| `PUT /settings` | Replace the settings. Read them first and preserve values you need. |
| `GET /data/export` | Download the workspace archive. |

Source endpoints, traces, citation lookups and exports can disclose complete
documents. Treat responses as private. `DELETE /horizon/{node_id}` and
`DELETE /orbits/{id}/notes/{note_id}` remove data. Check the ID first.

[Architecture](architecture.md) · [All guides](README.md)
