// penumbra web UI — zero-build vanilla JS, no framework, no build step (see DESIGN.md).
//
// State: a small hand-rolled evented store, not a state-management library. Event vocabulary is
// PINNED (blueprint §3.1) so later phases don't invent an incompatible convention:
//   orbit:switched  { orbitId }
//   sources:changed    { sources }
//   chat:turnAdded     { turn }
//   chat:pending       { pending }
//   notes:changed      { notes }
//   orbit:titled    { title, orbitId }
// Each pane subscribes only to what it renders from; no pane writes another pane's state directly.

function createStore() {
  const listeners = new Map();
  return {
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(handler);
    },
    emit(event, payload) {
      (listeners.get(event) || new Set()).forEach((handler) => handler(payload));
    },
  };
}

const store = createStore();

const state = {
  orbitId: null,
  // The server-side `orbit.slug(id)`, which is what `_derive_run_id` actually prefixes a run id
  // with. Building run ids from the raw id left every trace link dead for `"my orbit"` or any
  // non-Latin id (invariant 10) — found by an independent audit.
  orbitSlug: null,
  title: null,
  overview: null,
  podcast: null,
  //: The Studio guide artifacts, keyed by kind, as `{result, runId}`. On `state` rather than in a
  //: closure inside `initStudioPanel` because the References view has to collect citations from
  //: them: an independent review found every citation in a summary/FAQ/timeline/insight — and in
  //: the podcast transcript — was clickable and led to a References list that structurally could
  //: not contain it. It only LOOKED like it worked when the same `source_id|locator` happened to
  //: be cited in chat too, which for text/web sources (all locator `"whole"`) is most of the time.
  guides: {},
  sources: [],
  turns: [],
  notes: [],
};

// --- Theme ------------------------------------------------------------------------------------

function initTheme() {
  const toggle = document.getElementById("theme-toggle");
  const stored = localStorage.getItem("penumbra-theme");
  if (stored) {
    document.documentElement.setAttribute("data-theme", stored);
  }
  updateToggleGlyph();

  toggle.addEventListener("click", () => {
    const current =
      document.documentElement.getAttribute("data-theme") ||
      (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    const next = current === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("penumbra-theme", next);
    updateToggleGlyph();
  });
}

function updateToggleGlyph() {
  const toggle = document.getElementById("theme-toggle");
  const current =
    document.documentElement.getAttribute("data-theme") ||
    (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  // U+FE0E forces TEXT presentation. Without it macOS draws these from the colour-emoji font,
  // which ignores `color` entirely (so the hover tint did nothing) and renders at its own
  // scale (so the glyph looked small however large `font-size` was). That is the whole
  // explanation for "the icon is still too small and the hover has no effect".
  // GEOMETRIC glyphs (U+25D0/U+25D1), not `☀`/`☾`. Those live in the Miscellaneous Symbols block
  // and macOS draws them from the colour-emoji font, which ignores `color` outright and sizes them
  // itself — the reason two rounds of "the icon is small and the hover does nothing" were about the
  // font, not the CSS. U+FE0E asks for text presentation, but a glyph that was never emoji in the
  // first place is one less thing depending on the platform honouring it. Same family
  // one sibling studio uses (`◐`).
  toggle.textContent = current === "dark" ? "\u25d1" : "\u25d0";
  //: **The glyph is the only thing that said which theme is on.** `aria-label="Toggle theme"` names
  //: the ACTION and never the STATE, so a screen-reader user could not tell Paper from Study — and
  //: the whole product had no `aria-pressed` anywhere. A toggle button is exactly what that
  //: attribute is for; the label stays the action, which is the convention.
  toggle.setAttribute("aria-pressed", current === "dark" ? "true" : "false");
}

// --- API token ----------------------------------------------------------------------------------
//
// Every request this page makes carries the token the server minted (invariant 77; `auth.py` has
// the reasoning — "reachable only from this machine" stopped being the same property as "reachable
// only by this app" once a second client existed). The token arrives exactly once, as `?token=` in
// the URL the server told the user to open, and lives in localStorage from then on.

const API_TOKEN_KEY = "penumbra-api-token";

//: The token for THIS page session. Kept beside localStorage rather than only in it, because a
//: private window or blocked site data makes every storage call throw or return null, and the page
//: still has to work for the session it was opened with.
let apiTokenMemo = "";

function apiToken() {
  if (apiTokenMemo) return apiTokenMemo;
  try {
    return localStorage.getItem(API_TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

//: **The way back IN.** A 401 used to leave the whole application on screen and dead, with the
//: remedy being a sentence telling the reader to hand-edit a URL — and no field anywhere in the
//: product to paste a token into, although `captureApiToken` has always persisted one. The gate
//: replaces the surface and inerts everything behind it, the same treatment the drawer gets.
let tokenGateOpen = false;

function showTokenGate(message) {
  const gate = document.getElementById("token-gate");
  if (!gate || tokenGateOpen) return;
  tokenGateOpen = true;
  gate.hidden = false;
  // The desktop app hands the window its token and prints it nowhere, so "paste the token the
  // server printed" asks for something its reader has never seen. Restarting from the menu mints
  // a new one and reloads the window with it.
  const desktop = isDesktopShell();
  gate.classList.toggle("is-desktop", desktop);
  if (desktop) {
    const menu = menuItems();
    message = t("token.desktop", `This window lost its connection to the server. Choose ${menu.restart} to reconnect.`, menu);
  }
  const error = document.getElementById("token-gate-error");
  if (error) {
    error.hidden = !message;
    error.textContent = message || "";
  }
  inertEverythingExcept(gate, []);
  const field = document.getElementById("token-gate-input");
  if (field) field.focus();
}

function installTokenGate() {
  const form = document.getElementById("token-gate-form");
  if (!form) return;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const field = document.getElementById("token-gate-input");
    const value = (field.value || "").trim();
    if (!value) return;
    apiTokenMemo = value;
    try {
      localStorage.setItem(API_TOKEN_KEY, value);
    } catch {
      // blocked storage — `apiTokenMemo` carries this page session, which is what matters
    }
    //: A RELOAD rather than re-running the failed request: a page that has been sitting on a dead
    //: token has stale everything — the orbit list, the Horizon, the settings — and re-fetching
    //: each of them in the right order from here is a second boot sequence to keep in step with
    //: the first. There is exactly one boot sequence and this is how to run it.
    window.location.reload();
  });
}

function forgetApiToken() {
  apiTokenMemo = "";
  try {
    localStorage.removeItem(API_TOKEN_KEY);
  } catch {
    // blocked storage — the in-memory copy above is already cleared, which is what matters
  }
}

function captureApiToken() {
  // The WHOLE body is guarded. This runs at top level, so anything it throws takes every
  // `init*()` below it down with it and the page renders blank — and not every context that loads
  // this file is a browser: a Node `vm` context has no `URL` global at all (it is a WHATWG
  // addition, not an ECMAScript intrinsic). Failing soft costs the reader one re-opened URL;
  // failing hard costs them the application.
  try {
    const url = new URL(window.location.href);
    // The desktop shell passes both in the FRAGMENT (`#token=…&shell=desktop`), which the browser
    // never sends, so the token stays out of the server's access log. Folded into the query view
    // here and the fragment cleared, so everything below reads one place.
    let rewritten = false;
    if (/^#(token|shell)=/.test(url.hash)) {
      new URLSearchParams(url.hash.slice(1)).forEach((value, key) => url.searchParams.set(key, value));
      url.hash = "";
      rewritten = true;
    }
    // The desktop shell opens the page with `shell=desktop`. Remembered for the session, so a
    // Reload (which no longer has the parameter) still knows, and stripped with the token.
    if (url.searchParams.get("shell") === "desktop") {
      try {
        sessionStorage.setItem("penumbra-shell", "desktop");
      } catch {
        // blocked storage: only the wording of a few error messages depends on this
      }
      url.searchParams.delete("shell");
      rewritten = true;
    }
    const menuLang = url.searchParams.get("menu");
    if (menuLang) {
      if (menuLang === "zh" || menuLang === "en") {
        try {
          sessionStorage.setItem("penumbra-menu", menuLang);
        } catch {
          // blocked storage: menu names then follow the interface language
        }
      }
      url.searchParams.delete("menu");
      rewritten = true;
    }
    const fromUrl = url.searchParams.get("token");
    if (!fromUrl) {
      // Only when something was actually removed: a bare `replaceState` would also wipe the
      // history entry's state, which the orbit router reads on Back.
      if (rewritten) window.history.replaceState(null, "", url.pathname + url.search + url.hash);
      return;
    }
    apiTokenMemo = fromUrl;
    try {
      localStorage.setItem(API_TOKEN_KEY, fromUrl);
    } catch {
      // blocked storage — this page session still works, a reload needs the URL again
    }
    // STRIPPED from the address bar the moment it has been read. A token left in the URL gets
    // bookmarked, pasted into a chat window, and sent as a `Referer` to everything the page links
    // out to. `replaceState`, not `pushState`, so Back cannot walk back onto it either.
    url.searchParams.delete("token");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  } catch {
    // no URL/history/location here — the token simply was not captured, and `api()` will say so
  }
}

captureApiToken();

function withToken(path) {
  // For the URLs the BROWSER fetches on its own rather than through `api()`: `EventSource` and
  // `<audio src>` cannot set request headers at all, so those two carry the token in the query
  // string instead. `auth.py`'s docstring records why that is forced rather than lazy.
  const token = apiToken();
  if (!token) return path;
  const joiner = path.includes("?") ? "&" : "?";
  return `${path}${joiner}token=${encodeURIComponent(token)}`;
}

// --- API helpers --------------------------------------------------------------------------------

//: The Horizon's epoch this page loaded with (`horizon.epoch`): every clear replaces it. A capture's
//: id is its memory item id, never reused within one store, but a clear starts a new store numbered
//: from `m1`, so a page holding ids from before a clear must not send them. Taken from the first
//: response that carries one, and sent with every request that names a capture (`namesCapture`);
//: the server refuses a stale one with 412.
let horizonEpoch = null;

//: A capture id in the path, or a `node_id`/`node_ids` field in the body: the requests an id from
//: before a clear could misdirect. Only these carry the epoch, so a capture, a question in an orbit
//: or a note typed into a page that has not noticed a clear is still sent, never refused for it.
const CAPTURE_IN_PATH = /^\/horizon\/(?:nd-[0-9a-f]{16}|m[1-9][0-9]*)(?:[/?]|$)/;

function namesCapture(path, body) {
  return CAPTURE_IN_PATH.test(String(path)) || (typeof body === "string" && /"node_ids?"\s*:/.test(body));
}

//: A page whose ids predate a clear: reload, so it holds nothing from before. The promise never
//: settles, so no caller shows an error, a toast or a status line in the moment before the reload
//: (invariant 60). What the reader was typing into a capture, a Horizon question or a chat
//: question is kept for the reloaded page (`restoreTypedText`): a reload can land while a field
//: is being filled (a poll, a question's preview) or as a question is sent.
const TYPED_FIELDS = ["capture-input", "ask-h-input", "ask-input"];
const TYPED_KEY = "penumbra.typedBeforeReload";

function reloadForNewEpoch() {
  try {
    const typed = {};
    for (const id of TYPED_FIELDS) {
      const field = document.getElementById(id);
      if (field && field.value) typed[id] = field.value;
    }
    if (Object.keys(typed).length) sessionStorage.setItem(TYPED_KEY, JSON.stringify(typed));
  } catch {
    // no storage here: the reload still has to happen
  }
  window.location.reload();
  return new Promise(() => {});
}

//: Once, on load: put back what `reloadForNewEpoch` kept, then forget it.
function restoreTypedText() {
  let typed = null;
  try {
    typed = JSON.parse(sessionStorage.getItem(TYPED_KEY) || "null");
    sessionStorage.removeItem(TYPED_KEY);
  } catch {
    return;
  }
  for (const [id, value] of Object.entries(typed || {})) {
    const field = TYPED_FIELDS.includes(id) ? document.getElementById(id) : null;
    if (field && typeof value === "string" && !field.value) {
      field.value = value;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
}

//: A capture's id changes once, when its text becomes a memory item (`m<n>`); the old one comes
//: back as `former_id` on every object that names it. Every response is walked for those before
//: any caller looks anything up by id, and each held id is swapped for the new one: the open
//: cards, the list, the map's and the graph's focus, the held card details, the orbit picker, the
//: rows' `data-node-id`.
function rekeyHeld(data) {
  const moved = new Map();
  const walk = (value, depth) => {
    if (!value || typeof value !== "object" || depth > 6) return;
    if (Array.isArray(value)) {
      for (const entry of value) walk(entry, depth + 1);
      return;
    }
    const now = typeof value.id === "string" ? value.id : value.node_id;
    if (typeof value.former_id === "string" && typeof now === "string" && value.former_id !== now) {
      moved.set(value.former_id, now);
    }
    for (const key of Object.keys(value)) {
      if (value[key] && typeof value[key] === "object") walk(value[key], depth + 1);
    }
  };
  walk(data, 0);
  if (!moved.size) return;
  const swap = (id) => (moved.has(id) ? moved.get(id) : id);
  for (const old of [...horizonState.open]) {
    if (moved.has(old)) {
      horizonState.open.delete(old);
      horizonState.open.add(moved.get(old));
    }
  }
  horizonState.nodes = horizonState.nodes.map((n) => (moved.has(n.id) ? { ...n, id: moved.get(n.id), former_id: n.id } : n));
  for (const el of document.querySelectorAll("[data-node-id]")) {
    if (moved.has(el.dataset.nodeId)) el.dataset.nodeId = moved.get(el.dataset.nodeId);
  }
  const focus = starMap.focus;
  if (focus && focus.kind === "node" && focus.node && moved.has(focus.node.id)) {
    starMap.focus = { ...focus, node: { ...focus.node, id: swap(focus.node.id) } };
  } else if (focus && focus.kind === "capture" && moved.has(focus.id)) {
    starMap.focus = { ...focus, id: swap(focus.id) };
  }
  for (const [old, now] of moved) {
    if (capturesHeld.byId.has(old)) {
      capturesHeld.byId.set(now, capturesHeld.byId.get(old));
      capturesHeld.byId.delete(old);
    }
  }
  if (orbitPickOpen.nodeId) orbitPickOpen.nodeId = swap(orbitPickOpen.nodeId);
  if (graphState.capture) graphState.capture = swap(graphState.capture);
}

async function api(path, options) {
  // Every request carries the interface language the reader PICKED. One choke point rather than a
  // field in five request bodies — `_resolve_language` is reached from every run-taking endpoint,
  // and a header covers them all without a schema change each. See `i18n.js`'s header for why this
  // does not merge the two language settings.
  const opts = { ...(options || {}) };
  //: `asBlob` asks for the body as a file (the export's zip) rather than JSON; it is not fetch's.
  const asBlob = Boolean(opts.asBlob);
  delete opts.asBlob;
  opts.headers = { ...(opts.headers || {}), "X-Penumbra-Interface-Language": uiLangName() };
  const token = apiToken();
  if (token) opts.headers.Authorization = `Bearer ${token}`;
  if (horizonEpoch && namesCapture(path, opts.body)) opts.headers["X-Horizon-Epoch"] = horizonEpoch;
  const resp = await fetch(path, opts);
  if (resp.status === 412) return reloadForNewEpoch();
  if (resp.status === 401) {
    // The server mints a fresh token each launch, so a stale one in localStorage is the ordinary
    // case here, not an attack. Drop it — otherwise every later request fails the same way and a
    // reload with a fresh `?token=` would be fighting the stored copy.
    forgetApiToken();
    //: The gate, not just a sentence: every affordance on the page is dead at this point and
    //: leaving them looking live is the lie invariant 60 is about, one layer out from a status line.
    showTokenGate(t("token.bad", "That token was not accepted. Check it is the one this server printed."));
    throw new Error(
      //: It points at the TOKEN, not at a URL: `penumbra serve` prints a token and uvicorn
      //: prints an address, deliberately (an address announced before the bind is one an occupied
      //: port then fails to serve). This used to send the reader to "the URL `penumbra serve`
      //: printed", which is not a thing that exists — at exactly the moment they are locked out.
      t(
        "err.tokenInvalid",
        "API token missing or expired. Open this page again with `?token=` and the token the server printed."
      )
    );
  }
  if (!resp.ok) {
    let detail = resp.statusText;
    try {
      const body = await resp.json();
      // FastAPI's own validation answers with a list of objects, which as text read "[object
      // Object]": each one's message is what to say.
      if (Array.isArray(body.detail)) {
        detail = body.detail.map((item) => (item && item.msg) || JSON.stringify(item)).join("; ");
      } else if (body.detail && typeof body.detail === "object") {
        detail = body.detail.msg || JSON.stringify(body.detail);
      } else {
        detail = body.detail || JSON.stringify(body);
      }
    } catch {
      // response wasn't JSON — keep statusText
    }
    //: **The STATUS travels with the error, not just inside its text.** Callers were branching on
    //: "did this throw", which cannot tell a 404 (this orbit does not exist yet) from a 409 (its
    //: file is corrupted and the server just said how to fix it) or from `fetch` rejecting because
    //: the server is gone. `openOrbit` answered all three by inventing an empty orbit.
    const err = new Error(`${resp.status}: ${detail}`);
    err.status = resp.status;
    throw err;
  }
  if (asBlob) return resp.blob();
  if (resp.status === 204) return null;
  let data;
  try {
    data = await resp.json();
    if (opts.method === "POST" && (path === "/horizon/ask" || /^\/orbits\/[^/]+\/ask$/.test(path))) {
      if (typeof data?.text !== "string" || !data.text.trim() ||
          (path === "/horizon/ask" && !Array.isArray(data.sources))) {
        throw new Error("Missing answer fields");
      }
    }
  } catch {
    // The POST may already have committed. Never replay a paid operation automatically.
    const err = new Error(t("err.brokenResponse",
      "The server reply was incomplete. Check your history before trying again."));
    err.incompleteResponse = true;
    throw err;
  }
  if (data && typeof data.epoch === "string") {
    if (horizonEpoch === null) horizonEpoch = data.epoch;
    else if (data.epoch !== horizonEpoch) return reloadForNewEpoch();   // a poll noticed a clear
  }
  rekeyHeld(data);
  return data;
}

// --- Reasoning-trace ticker (Phase 3) --------------------------------------------------------
//
// `ask`, each Guide-tab fetch, and the podcast generate call all pick their OWN run id
// client-side (never trust a server-generated one — it would never reach us until the request
// was already over) and open a live SSE ticker against it before/alongside firing the actual
// request. Reasoning-trace fusion is deliberately a SECONDARY, opt-in layer: the request's own
// response remains the sole source of the final answer/result (unchanged from Phase 1/2) — the
// ticker only replaces static "Thinking…"/"Generating…" copy with live-updating copy, and adds a
// small "view reasoning" affordance afterward. Losing the ticker (a network hiccup, the SSE
// connection dropping) never blocks or breaks the actual request.

//: **`tickerLogs` is GONE, and its comment was the reason to look.** It claimed `openTicker`
//: "RESOLVES with it, which is what the awaiting caller reads" — and no caller reads that
//: resolution: the five call sites are `void`, three bare, and one `.then(() => {})`. So it was a
//: `Map` accumulating every event of every run for the life of the tab, read by nobody, described
//: by a comment that named a consumer which had stopped existing when the "⌁ N steps" pill moved
//: from expanding inline to opening the Trajectory drawer (which fetches its own decomposition
//: from the server). The events themselves are still passed to `onEvent` as they arrive, which is
//: what actually drives the ticker.
//: Kinds that end a stream. Written down once so the ticker, the tests and any later consumer
//: share one answer — adding a terminal kind and missing a call site leaves a stream open forever.
const TERMINAL_KINDS = new Set(["done", "failed", "not_found"]);

//: **Every LIVE stream, so a caller that did not start one can still end it.** `openTicker`
//: returned only a promise and kept `source` in its closure, so there was no way to close a stream
//: early — fine for the four callers that await a request and get a terminal event, and a real leak
//: for `reattachInFlightRuns`, which opens one per RECOVERED run on every orbit open. Measured:
//: six opens and the page could no longer talk to its own server at all (`fetch` stalled past 8s,
//: six established sockets, Chrome's per-origin HTTP/1.1 cap), while `curl` answered in 2ms. A run
//: that outlives a few navigations is not exotic — that is the case the recovery exists for.
const tickerSources = new Map();

//: Idempotent, and safe for a run that was never opened or has already ended: `close()` on a
//: closed `EventSource` is a no-op, and the map entry is what stops a second call finding a
//: stale handle.
function closeTicker(runId, expected) {
  const source = tickerSources.get(runId);
  //: **A TEARDOWN MAY ONLY CLOSE THE STREAM IT OPENED.** `reattachInFlightRuns` mounts afresh on
  //: every orbit open, and its 2.5s poll outlives the mount that started it — so on the second
  //: Horizon↔orbit round trip during a run, the PREVIOUS mount's teardown looked the
  //: run id up, found the NEW mount's stream under it, and closed that: born at t+13324ms, killed
  //: at t+13908ms, 584ms later, with no EventSource ever created again. The row then froze at
  //: "Starting · 1 steps" while the clock and Stop kept running and the run was still alive
  //: server-side. Exactly the inverse of the collision `openTicker` was taught to avoid, through
  //: the same lookup, in the other direction.
  //:
  //: `expected` omitted still means "close whatever is here", which is what `openTicker`'s own
  //: replace and the terminal-event path want.
  if (expected && source !== expected) return;
  tickerSources.delete(runId);
  if (!source) return;
  try {
    source.close();
  } catch {
    /* a torn-down stream is already what we wanted */
  }
}

function openTicker(orbitId, runId, onEvent, onSource) {
  const events = [];
  return new Promise((resolve) => {
    let source;
    try {
      source = new EventSource(
        withToken(
          `/orbits/${encodeURIComponent(orbitId)}/runs/${encodeURIComponent(runId)}/stream`
        )
      );
    } catch {
      resolve(events);
      return;
    }
    // A second ticker for the SAME run id REPLACES the first, and the first is closed rather than
    // dropped. Overwriting the map entry orphaned an `EventSource` whose own `onerror` could no
    // longer find itself in the map (`closeTicker` looks the run up, finds the newer one or
    // nothing, and returns), so it reconnected every few seconds for the life of the tab — the
    // very leak this map was added to stop, re-entering per RUN instead of per orbit open.
    // Reachable by asking in orbit A, navigating away and coming back while it still runs.
    closeTicker(runId);
    tickerSources.set(runId, source);
    // Handed to the caller so a later teardown can prove the stream is still ITS one.
    if (onSource) onSource(source);
    source.onmessage = (message) => {
      let event;
      try {
        event = JSON.parse(message.data);
      } catch {
        return;
      }
      events.push(event);
      onEvent(event);
      // EVERY terminal kind, not just the happy one. `failed` was added when the trace mapping
      // grew a failure headline, and a check that only knew `done` would have left the stream open
      // forever on exactly the runs a user most wants to see end. Caught by a test asserting the
      // old vocabulary, which is the whole reason to pin an event vocabulary in the first place.
      if (TERMINAL_KINDS.has(event.kind)) {
        closeTicker(runId);
        resolve(events);
      }
    };
    source.onerror = () => {
      // A dropped connection ends the TICKER, never the request itself — the POST this ticker is
      // attached to keeps running and its own response is still authoritative.
      closeTicker(runId);
      resolve(events);
    };
  });
}

// A shared "something is running" surface: a pulsing dot, the live action, a ticking elapsed
// counter, and a Stop button. Same shape a sibling project's own live-status strip uses, and it exists
// because of a real report: a generation takes a minute or more, the only feedback was one line of
// text that ended on "finished" and then sat there, so the natural move is to press the button
// again — which strands the first generation behind a staleness guard and looks like nothing
// happened at all.
//
// `runIds` is a LIST because `/overview` fires two runs; cancelling per run id rather than per
// orbit is what makes Stop actually stop everything (see `cancel_run`'s docstring).
// The server's `summary` is an English convenience; `kind` is the stable thing and `detail` is the
// one specific that differs every run. Translating the KIND and keeping the detail verbatim is what
// makes the status line readable in the interface language without inventing a translation for a
// tool name or a model id.
//: The event headlines, in the interface language. The server sends `primary` in English and
//: `detail`/`meta` as the run's own specifics — a headline is a fixed vocabulary worth translating,
//: a piece of the model's reasoning or a tool's name is not.
const TRACE_HEADLINES = {
  Starting: () => t("trace.start", "Starting"),
  Step: () => t("trace.stepBare", "Step"),
  Tool: () => t("trace.tool", "Tool"),
  "Sub-model": () => t("trace.escalation", "Sub-model"),
  Finalising: () => t("trace.final", "Finalising"),
  Result: () => t("trace.result", "Result"),
  Finished: () => t("trace.done", "Finished"),
  Failed: () => t("trace.failed", "Failed"),
};

function traceHeadline(event) {
  const primary = event.primary || "";
  // `Step 3` -> the `Step` headline plus its number, so the count survives translation.
  // Interpolated, not concatenated: a translation that puts the number in the middle ("第 3 步")
  // cannot be produced by gluing a number onto a translated prefix, and the zh-Hant table had
  // duly rendered "第 3" with the counter missing.
  const numbered = primary.match(/^Step (\d+)$/);
  if (numbered) return t("trace.step", `Step ${numbered[1]}`, { n: numbered[1] });
  const known = TRACE_HEADLINES[primary];
  return known ? known() : primary;
}

// One line, the shape `cve-reverser`/`diff-sentry`'s feeds use: a translated headline, the run's own
// specific, and a compact fact. It used to be a fixed sentence per event type with the payload
// thrown away, which is why ours said so much less than theirs.
function traceLabel(event) {
  if (!event) return "";
  if (event.kind === "not_found") return t("trace.notFound", "No live progress for this run");
  // A kind with no headline at all (an event type this build has no name for): keep whatever is on
  // screen rather than overwriting a meaningful line with an internal event name — which is how
  // `run_start` once reached a user's screen as the literal string `run_start`.
  if (event.kind === "other" && !event.primary) return "";
  const parts = [traceHeadline(event)];
  //: A FAILED event's detail is the server's exception, not the model's words. Every other kind's
  //: detail is the model speaking and goes through verbatim (invariant 52) - but this one arrived
  //: as `LMInvalidRequestError('[openai/gpt-4o-mini] litellm.BadRequestError: …')`, so the live
  //: ticker printed a Python class the chat bubble beside it had already been taught not to. Same
  //: sentence, two surfaces, one of them cleaned.
  const detail = event.kind === "failed" ? readableError(event.detail) : event.detail;
  if (detail) parts.push(detail);
  return parts.filter(Boolean).join(" \u00b7 ");
}

//: orbit id -> how many runs this TAB currently has in flight against it. Answers "which
//: orbit is generating" in the picker, which is otherwise unknowable once you switch away.
//:
//: Client-side on purpose, and honest about its limit: it counts runs THIS tab started. A run
//: started in another tab (or before a reload) is invisible here. The server's own registries are
//: single-process, in-memory maps (invariant 23) with no endpoint to read them, and adding one is
//: a bigger change than the question needs.
const activeRuns = new Map();

function noteRunStarted(orbitId) {
  activeRuns.set(orbitId, (activeRuns.get(orbitId) || 0) + 1);
  store.emit("runs:changed", { activeRuns });
  syncRunGuards();
}

//: **A guard that survives a RELOAD, because the per-action ones do not.**
//:
//: Every artifact-generating control disables itself while its own run is in flight — and that
//: flag lives in this tab's memory. After F5 the worker is still going (invariant 21: it is a
//: subprocess and outlives the page), `reattachInFlightRuns` correctly puts the indicator and its
//: Stop back, and every start control comes back LIVE. One press of Generate podcast then bought a
//: SECOND worker: measured as two run ids, two `penumbra.worker` processes and two status rows
//: counting in parallel, with nothing said. On a BYOK tool that is the reader's money, twice, for
//: one press — and it is verbatim the failure `reattachInFlightRuns`' own comment says it exists to
//: prevent ("asking again simply started a SECOND run on the same orbit").
//:
//: Driven off `activeRuns`, which `runStatus` already maintains for the header dot, so a recovered
//: run counts exactly like one this tab started. It covers the other direction too: invariant 23
//: gives `_ACTIVE_RUNS` ONE SLOT PER ORBIT, so a second run started on top of a first already
//: loses the first's cancel handle server-side.
//:
//: NOT the composer — IN THIS TAB. Asking while an artifact generates is a reasonable thing to
//: want, the pending turn is its own guard, and taking the product's primary verb away over a
//: background podcast would be a worse lie than the one this fixes.
//:
//: **AFTER A RELOAD that exemption's reason is exactly what is missing.** A new tab has no pending
//: turn, so `#ask-submit` went live the instant you typed and the last turn's `↻ Regenerate` was
//: live too, each issuing a real `POST /ask` with a fresh run id — a second billed worker on the
//: same orbit. And `_run_isolated` overwrites the one slot `_ACTIVE_RUNS` keeps per orbit
//: (invariant 23), so Stop then reaches only the second and the first cannot be stopped at all.
//: Scoped to RECOVERED runs, so the argued exemption survives for the case it was argued about.
//: The controls that START an expensive artifact, and only those. `.chat-starter button` covers
//: both the chat overview's opener and the Studio's guide offer, which share that wrapper.
//: Deliberately NOT `.studio-view button.btn`, which also matches Add note — a control with its own
//: empty-field rule, and one this guard has no business touching.
const RUN_GUARDED = "#podcast-generate, #guide-regenerate, .chat-starter button";
const RUN_GUARDED_ON_RECOVERY = "#ask-submit, .turn-regenerate button";

//: Orbits with a run this tab did not start. `reattachInFlightRuns` adds; its single
//: `stopWatching` teardown removes — Stop, the poll and an orbit switch all go through that one
//: path, because a second teardown is how the first one's bookkeeping gets missed.
const recoveredRuns = new Map(); // orbit id -> the mount that owns the flag

//: **May a new question start right now?** ONE answer, asked by every path that can send: the
//: send button's own state (`autoGrow`) and the submit handler (which Enter goes through). Each used
//: to decide on its own, so a repaint (`sources:changed` runs `autoGrow`) re-enabled Send while a
//: chat or overview run held the composer, and Enter submitted past the recovery guard — both
//: starting a second paid question, one of which then had no Stop anywhere.
let composerHeld = false; // a chat question or the overview owns the composer (`chat:pending`)
//: The recovered run's status row while one is on screen; `rebuildHistory` re-attaches it.
let recoveredRow = null;
function composerLocked() {
  return composerHeld || recoveredRuns.has(state.orbitId);
}

function syncRunGuards() {
  const busy = activeRuns.has(state.orbitId);
  const recovered = recoveredRuns.has(state.orbitId);
  //: Marking reads the narrow set; RELEASING always sweeps both, or a composer guarded during a
  //: recovered run would stay disabled once the recovery flag is gone.
  const selector =
    busy && !recovered ? RUN_GUARDED : `${RUN_GUARDED}, ${RUN_GUARDED_ON_RECOVERY}`;
  //: The SELECTOR decides which controls are in scope; the branch below only decides mark-or-
  //: release. An earlier version also re-tested `control.matches(RUN_GUARDED_ON_RECOVERY)` here,
  //: which could never change an outcome — the narrow selector is used exactly when `recovered` is
  //: false — and redundant logic that looks load-bearing is a liability in a guard this small.
  document.querySelectorAll(selector).forEach((control) => {
    if (busy) {
      // **Only mark what THIS guard disables.** Marking a control another flow had already
      // disabled - Add note over an empty field, a button mid-submit - meant releasing the guard
      // re-enabled it, handing back a button that should still have been off.
      if (control.disabled) return;
      control.disabled = true;
      control.dataset.runGuarded = "1";
      control.dataset.tip = t("run.alreadyRunning", "Something is already running in this orbit.");
    } else if (control.dataset.runGuarded) {
      delete control.dataset.runGuarded;
      // **RESTORED, not deleted.** Two of these carry an author `data-tip` that `applyStaticI18n`
      // already translated at boot, and that function runs only at boot and on a language change -
      // so deleting the key left the control with NO tooltip for the rest of the session, after a
      // run it had nothing to do with. `i18nTipSource` is where the original is kept.
      const original = control.dataset.i18nTip
        ? t(control.dataset.i18nTip, control.dataset.i18nTipSource || "")
        : control.dataset.i18nTipSource;
      if (original) control.dataset.tip = original;
      else delete control.dataset.tip;
      control.disabled = false;
    }
  });
}

function noteRunFinished(orbitId) {
  const left = (activeRuns.get(orbitId) || 1) - 1;
  if (left > 0) activeRuns.set(orbitId, left);
  else activeRuns.delete(orbitId);
  store.emit("runs:changed", { activeRuns });
  syncRunGuards();
}

//: How long a single step may go without news before the wait itself becomes the message. Long
//: enough that an ordinary step never trips it, short enough to answer "is it stuck" before someone
//: has to ask. A model's FIRST response on the Claude-subscription path was measured at four
//: minutes, which is the case this exists for.
const WAITING_AFTER_SECONDS = 20;
//: When "waiting for the model's first response" has itself stopped being news. A user watched that
//: phrase for seven minutes on a subscription model and reported it as looking like a crash.
const LONG_WAIT_AFTER_SECONDS = 90;

//: The next sensible control in the panel a run was stopped in: the composer in Chat; in the Studio
//: the starter or ↻ Regenerate that the stop just brought back, else the selected tab.
function focusAfterStop(home) {
  const current = document.activeElement;
  if (current && current !== document.body && current.isConnected) return; // already placed
  const usable = (el) => el && !el.disabled && !el.hidden && el.getClientRects().length;
  const candidates = home && home.id === "col-chat"
    ? [document.getElementById("ask-input"), home.querySelector(".chat-starter button")]
    : [
        home && home.querySelector("#guide-body .chat-starter button, #podcast-generate"),
        document.getElementById("guide-regenerate"),
        home && home.querySelector('[role="tab"][aria-selected="true"]'),
      ];
  const target = candidates.find(usable);
  if (target) target.focus();
}

function runStatus({ orbitId, runIds, label, onCancel }) {
  noteRunStarted(orbitId);
  const node = document.createElement("div");
  node.className = "run-status";

  const dot = document.createElement("span");
  dot.className = "run-dot";
  node.appendChild(dot);

  const text = document.createElement("span");
  text.className = "run-text";
  text.textContent = label;
  node.appendChild(text);

  const elapsed = document.createElement("span");
  elapsed.className = "run-elapsed";
  elapsed.textContent = "0:00";
  node.appendChild(elapsed);

  const stop = document.createElement("button");
  stop.type = "button";
  stop.className = "btn run-stop";
  i18nText(stop, "run.stop", "\u23f9 Stop");
  node.appendChild(stop);

  // The step list still exists — it is what counts the steps for the pill and what tracks which
  // one is current — but it is NEVER shown inside the chat any more. It is built detached and the
  // pill opens the Trajectory drawer instead. Keeping the element (rather than only a counter) is
  // what lets the live "current step" logic below stay exactly as it was.
  const log = document.createElement("div");
  log.className = "run-log";
  log.hidden = true;

  const logToggle = document.createElement("button");
  logToggle.type = "button";
  logToggle.className = "run-log-toggle";
  logToggle.hidden = true;
  // Opens the Trajectory drawer for THIS run rather than unfolding the log in place. The inline
  // version put the planner's own reasoning prose inside the chat bubble, which a user reported as
  // unreadable and space-consuming; the drawer is the same information somewhere a reader opts
  // into, with the tool calls and the real per-turn timing the inline log never had.
  logToggle.addEventListener("click", () => openTrajectory(runIds));

  //: When the previous step landed, so each row can show how long IT took rather than only when it
  //: started. "Where is it stuck" is a question about durations, and a column of absolute stamps
  //: makes the reader subtract.
  let lastStepAt = null;

  function appendLog(event) {
    const headline = traceHeadline(event);
    if (!headline) return;
    const now = Date.now();
    const line = document.createElement("div");
    line.className = `run-log-line kind-${event.kind || "other"}`;

    // Only the newest step is "current": it carries the pulsing node on the rail and shows its
    // detail in full, while everything above it collapses to a clamped line. The shape Cursor and
    // Devin both use for an agent's step list, and the reason is the same — a finished step is a
    // record, the running one is the thing you are watching.
    const previous = log.lastElementChild;
    if (previous) {
      previous.classList.remove("is-current");
      previous.classList.add("is-past");
    }
    line.classList.add("is-current");

    const at = document.createElement("span");
    at.className = "run-log-at";
    at.textContent = formatTimecode((now - started) / 1000);
    line.appendChild(at);

    // VISIBLE, not a tooltip. It was `data-tip` on this element, which lives inside `.run-log`'s
    // own scroller — an independent review measured the tip clipped by that box, the ancestor case
    // `test_no_tooltip_host_clips_its_own_tooltip` states it cannot see. Text needs no hover, works
    // on touch, and can be copied.
    //
    // Measured from `started` for the FIRST row rather than skipped: that gap is the wait for the
    // model's first response, which is the slow one the status line already singles out.
    const gap = (now - (lastStepAt === null ? started : lastStepAt)) / 1000;
    const took = document.createElement("span");
    took.className = "run-log-took";
    // One decimal below ten seconds: most steps in a fast run are sub-second, and `+0s` on every
    // row says nothing at all.
    took.textContent = `+${gap < 10 ? gap.toFixed(1) : Math.round(gap)}s`;
    line.appendChild(took);
    lastStepAt = now;

    const what = document.createElement("span");
    what.className = "run-log-what";
    const primary = document.createElement("b");
    primary.textContent = headline;
    what.appendChild(primary);
    if (event.meta) {
      // Inside `what`, immediately after the label. It used to be a third grid column pinned to the
      // right edge, which on a wide panel left a hand's width of empty box between "啟動" and
      // "GenerateSummary" and read as a broken layout rather than as one log line.
      const meta = document.createElement("span");
      meta.className = "run-log-meta";
      meta.textContent = event.meta;
      what.appendChild(meta);
    }
    if (event.detail) {
      // The model's own words. This is the part that makes the log worth opening — and the part
      // the previous version discarded entirely.
      //
      // Named `reasoningText`, not `detail`: the hidden-toggle tripwire matches variable names
      // across the whole file, and a `detail` here collides with the reference panel's own
      // `detail.hidden = …`. It fails loudly, which is the safe direction — so the fix is the name.
      const reasoningText = document.createElement("span");
      reasoningText.className = "run-log-detail";
      // Same split as `traceLabel`: a failed event's detail is the server's exception, everything
      // else is the model's own words and goes through untouched (invariant 52).
      reasoningText.textContent =
        event.kind === "failed" ? readableError(event.detail) : event.detail;
      what.appendChild(reasoningText);
    }
    line.appendChild(what);
    // A past step opens on click. The detail is clamped rather than dropped, so the log stays
    // readable while a long run accumulates steps and nothing is actually lost.
    if (event.detail) {
      line.classList.add("is-expandable");
      line.addEventListener("click", () => line.classList.toggle("is-expanded"));
    }
    log.appendChild(line);
    log.scrollTop = log.scrollHeight;
    logToggle.hidden = false;
    const steps = log.children.length;
    logToggle.textContent = t("run.logToggle", `${steps} ${steps === 1 ? "step" : "steps"}`, { n: steps });
  }

  // A typed COUNT per kind of work, not a scrolling log. A sibling project settled on this shape
  // and its own comment says why the framing matters: a raw count climbing forever reads as
  // runaway, while a small set of named counters reads as progress. Three kinds is all our trace
  // has (`_translate_trace_event`), and three is about the ceiling before a status line becomes
  // noise — the thing the user asked to avoid.
  const counts = { tool: 0, escalation: 0 };
  const meter = document.createElement("span");
  meter.className = "run-meter";
  meter.hidden = true;
  node.appendChild(meter);

  // No `thinking` cell: the log toggle right below already says "N steps", and two counters one
  // line apart saying the same number reads as a bug. These are the kinds a step count does NOT
  // cover.
  const COUNT_LABELS = {
    tool: () => t("run.count.tool", "tools"),
    escalation: () => t("run.count.escalation", "sub-model"),
  };

  function renderMeter() {
    meter.textContent = "";
    let any = false;
    Object.entries(counts).forEach(([kind, n]) => {
      if (!n) return;  // a kind that has not happened is not information, it is clutter
      any = true;
      const cell = document.createElement("span");
      cell.className = "run-count";
      const num = document.createElement("b");
      num.textContent = String(n);
      cell.appendChild(num);
      cell.appendChild(document.createTextNode(" " + COUNT_LABELS[kind]()));
      meter.appendChild(cell);
    });
    meter.hidden = !any;
  }

  const started = Date.now();
  node.appendChild(logToggle);
  // NOT appended. `log` stays detached — it is the step bookkeeping, not a panel. Appending it is
  // what put the model's reasoning prose in the chat bubble; the pill above opens the drawer.

  // "Is it stuck?" — a user had to ask, and the honest answer was no: the run finished fine, but
  // the model's FIRST response took four minutes and the trace has nothing to emit until a step
  // completes, so the panel looked identical to a hang for four minutes.
  //
  // The interface has to answer that question itself, and the only fact it has is how long the
  // current step has been running. Below the threshold this says nothing (a step taking six
  // seconds is not news); above it, the wait becomes the message.
  let lastEventAt = started;
  let currentPhrase = label;
  let stepsSeen = 0;
  //: Whether we are still waiting on the model's FIRST reply. Separate from `stepsSeen` because
  //: `setPhase` moves the run to a stage the trace cannot see, where "waiting for the model's first
  //: response" is simply false — and `paint`'s pre-first-step branch REPLACES the phrase rather
  //: than appending to it, so a phase set at second 0 was silently gone by second 20. An
  //: independent review measured it: 26s in, a podcast mid-SYNTHESIS said it was waiting for a
  //: model, and at 2:02 the long-wait tier told the reader Stop was available while Stop was
  //: greyed out — reintroducing, in the same diff, the exact complaint that tier was added for.
  let awaitingFirstReply = true;

  function paint() {
    elapsed.textContent = formatTimecode((Date.now() - started) / 1000);
    const waiting = (Date.now() - lastEventAt) / 1000;
    if (waiting < WAITING_AFTER_SECONDS) {
      text.textContent = currentPhrase;
      node.classList.remove("is-waiting");
      return;
    }
    node.classList.add("is-waiting");
    // BEFORE the first step, "waiting" says nothing a reader did not already know — that stage IS
    // waiting. What they cannot see is WHAT it is waiting for, and that the first model response
    // is the slow one. After a step has landed, the elapsed time is the information: it is the
    // difference between a slow step and a stuck one.
    if (!awaitingFirstReply) {
      text.textContent = `${currentPhrase} \u00b7 ${t("run.waiting", `waiting ${formatTimecode(waiting)}`, { time: formatTimecode(waiting) })}`;
    } else if (waiting < LONG_WAIT_AFTER_SECONDS) {
      text.textContent = t("run.awaitingModel", `waiting for the model's first response \u00b7 ${formatTimecode(waiting)}`, { time: formatTimecode(waiting) });
    } else {
      // A SECOND tier, because the first stopped being informative: a user watched "waiting for the
      // model's first response" for seven minutes and read it as a crash. Nothing more CAN be
      // observed — no trace event exists until the model replies — so the honest move is to say
      // that, and point at Stop, rather than repeat a phrase that has already failed to reassure.
      text.textContent = t(
        "run.awaitingModelLong",
        `still waiting for the model's first response \u00b7 ${formatTimecode(waiting)} \u00b7 nothing is reported until it replies; Stop is available`,
        { time: formatTimecode(waiting) },
      );
    }
  }

  const timer = setInterval(paint, 1000);

  let stopped = false;
  function finish() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    node.classList.add("is-done");
    // Nothing is "current" once the run is over. Without this the last step kept its pulsing rail
    // node and its 12-line detail while the header already said Finished — a status line and a log
    // disagreeing about whether anything is still happening.
    const current = log.querySelector(".run-log-line.is-current");
    if (current) {
      current.classList.remove("is-current");
      current.classList.add("is-past");
    }
    noteRunFinished(orbitId);
  }

  stop.addEventListener("click", async () => {
    //: **Where focus goes after Stop.** Disabling the focused button drops focus to `<body>`, and
    //: the row that held it is then removed — so a keyboard reader lost their place on every Stop.
    //: Remembered BEFORE either happens; handed on once the panel has re-rendered.
    const hadFocus = document.activeElement === stop;
    const home = node.closest(".col");
    stop.disabled = true;
    text.textContent = t("run.stopping", "Stopping\u2026");
    // Cancel every run this action started, not "whatever this orbit is doing" — an orbit-
    // scoped cancel would leave `/overview`'s second run burning a model call to completion.
    // The REPLIES are read, not discarded. `finish()` used to be called unconditionally, so the
    // page declared the run over whatever the server said - including the case where the server
    // could not reach it. A status line may not claim something the page is not doing (invariant
    // 60), and "stopped" is the loudest claim this component makes.
    const replies = await Promise.all(
      runIds.map((runId) =>
        api(
          `/orbits/${encodeURIComponent(orbitId)}/runs/${encodeURIComponent(runId)}/cancel`,
          { method: "POST" }
        ).catch((err) => ({ error: err.message }))
      )
    );
    const missed = replies.filter((reply) => reply && (reply.error || reply.cancelled === null));
    if (missed.length) {
      // It is still RUNNING as far as anyone here knows. Re-enable the control rather than
      // pretending, and say so once.
      stop.disabled = false;
      text.textContent = currentPhrase;
      if (hadFocus) stop.focus();
      notify(t("run.stopFailed", "Could not stop that run. It may still be going."));
      return;
    }
    finish();
    if (onCancel) onCancel();
    if (hadFocus) queueMicrotask(() => focusAfterStop(home));
  });

  return {
    node,
    //: Rename the phase mid-run, for an action whose later stages the trace cannot see — the
    //: podcast's synthesis half is the only one today. `stoppable: false` DISABLES Stop rather than
    //: hiding it, so the control does not vanish out from under a pointer.
    setPhase(phrase, { stoppable = true } = {}) {
      if (stopped) return;
      currentPhrase = phrase;
      lastEventAt = Date.now();
      // NOT waiting on a first reply any more: this names a stage the trace cannot see.
      awaitingFirstReply = false;
      stop.disabled = !stoppable;
      // Cleared as well as set — otherwise a later stoppable phase re-enables the button while
      // leaving "this stage cannot be interrupted" hanging on it.
      if (stoppable) delete stop.dataset.tip;
      else stop.dataset.tip = t("run.notStoppable", "This stage cannot be interrupted.");
      paint();
    },
    // The whole event, not just its text: the KIND is what the counters are made of, and the
    // summary alone threw it away.
    onEvent(event) {
      if (stopped || !event) return;
      awaitingFirstReply = false;
      if (counts[event.kind] !== undefined) {
        counts[event.kind] += 1;
        renderMeter();
      }
      if (event.kind === "thinking") stepsSeen += 1;
      const phrase = traceLabel(event);
      if (phrase) {
        currentPhrase = phrase;
        lastEventAt = Date.now();
        paint();
        appendLog(event);
      }
    },
    setSummary(summary) {
      if (stopped || !summary) return;
      currentPhrase = summary;
      lastEventAt = Date.now();
      paint();
    },
    finish,
  };
}

function renderTickerAffordance(runId) {
  // The PERSISTED "⌁ N steps" pill under a finished artifact — a chat answer, the overview, a Guide
  // result, the podcast. Distinct from `runStatus`'s LIVE log, which is why moving that one into the
  // Trajectory drawer left this one still expanding the model's reasoning prose inline: a user hard-
  // reloaded, pressed it, and reported the drawer as still missing. It was a different component,
  // and the first diagnosis (a stale cached `app.js`) was wrong.
  //
  // Both open the drawer now. `runId` is all `openTrajectory` needs, and the drawer shows strictly
  // more than this ever did: the code each turn ran, the tool calls, real per-turn timing, search
  // and replay — against the same trace file this used to page through as flat rows.
  const wrapper = document.createElement("div");
  wrapper.className = "ticker-affordance";

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "ticker-toggle trace-face";
  i18nText(toggle, "err.stepsLoad", "Steps");
  i18nTip(toggle, "traj.open", "Open the run's trajectory");
  // **An affordance whose only possible outcome is an apology is not an affordance.** This pill was
  // rendered unconditionally, so a run that FAILED before producing a trace still offered it - and
  // pressing it raised a native `alert()` carrying a raw run UUID. Two independent reviews found
  // the same thing, and the fix is not a better dialog: a control that cannot do its job should
  // stop claiming it can. `openTrajectory` reports whether a trajectory was there, and on a miss
  // the pill RETIRES in place - dimmed, disabled, saying so - instead of interrupting the reader.
  // It corrects itself on the first press rather than on every press.
  toggle.addEventListener("click", async () => {
    // Already retired: there is nothing to open, and `aria-disabled` does not stop a click.
    if (toggle.classList.contains("is-absent")) return;
    toggle.disabled = true;
    const opened = await openTrajectory([runId]);
    if (opened) {
      toggle.disabled = false;
      return;
    }
    //: **`aria-disabled`, not `disabled`, and the difference is where the reader is standing.**
    //: A real `disabled` blurs the focused element, so pressing this with the keyboard dropped
    //: focus to `<body>` and the next Tab restarted at the skip link — the same mechanism round ten
    //: fixed for the drawer, which the test shim models for `hidden` and not for `disabled`. The
    //: button stays focusable and inert: the click handler above already returns early because
    //: `is-absent` means there is nothing to open.
    toggle.disabled = false;
    toggle.setAttribute("aria-disabled", "true");
    toggle.classList.add("is-absent");
    //: A `role="status"` so the sentence is ANNOUNCED. The pill changing its own label is a visual
    //: event; without a live region a screen-reader user presses a button and is told nothing.
    toggle.setAttribute("role", "status");
    i18nText(toggle, "traj.none", "This run left no trace.");
    // All three, or the next language switch would put the tip back on a pill with nothing to open.
    delete toggle.dataset.tip;
    delete toggle.dataset.i18nTip;
    delete toggle.dataset.i18nTipSource;
  });

  wrapper.appendChild(toggle);
  return wrapper;
}

// above. Opened from a citation's list row (always) or a Sources-panel list item (no highlight
// target). Each open aborts any still-in-flight fetch from a PREVIOUS open, so a slower first
// response can never overwrite a faster second one's render — the same class of defect an audit
// once found in the (since-removed) citation-turn panel, guarded against here from the start with
// an AbortController instead, this fetch being worth cancelling at the network level.
let sourceViewerAbort = null;

function closeSourceViewer() {
  const overlay = document.getElementById("source-viewer-overlay");
  // `closeModal` rather than a bare `hidden = true`: it is also what lifts `inert` off the page
  // behind the scrim and returns focus to whatever opened this. See `openModal`.
  if (!overlay.hidden) closeModal(overlay);
  if (sourceViewerAbort) {
    sourceViewerAbort.abort();
    sourceViewerAbort = null;
  }
}

// Highlights AT MOST one quote inside one block's text — deliberately simpler than
// renderAnswerWithCitations's multi-citation overlap handling, since a source block only ever
// needs one highlight per viewer open.
//: A PDF's text layer breaks every printed line, and shown as it is that wraps twice: at the
//: viewer's width and again at the page's, so a sentence ends with one word on a line of its own.
//: A break inside a sentence is joined back; a blank line, a list item or a line after a sentence
//: ends stays. Each break becomes exactly one character (a space, or a zero-width space between two
//: CJK characters, which join without one), so offsets in the reflowed text are the offsets in the
//: original and a quote found in one highlights the same words in the other.
function reflowPdfLines(text) {
  const cjk = /[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/;
  const listStart = /^\s*(?:[•·▪◦‣\-*–]|\d+[.)]|[a-z][.)]\s)/;
  const blank = /[\u0020\u0009\u00a0]/; // space, tab, no-break space
  const out = text.split("");
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== "\n") continue;
    // A Windows line end is `\r\n`; the `\r` shows as nothing either way.
    const end = text[i - 1] === "\r" ? i - 1 : i;
    if (end !== i) out[end] = "\u200b";
    const after = text[i + 1] === "\r" ? i + 2 : i + 1;
    if (text[end - 1] === "\n" || text[after] === "\n" || end === 0 || i === text.length - 1) {
      if (end !== i) out[end] = "\r";
      continue;
    }
    const before = text.slice(0, end).trimEnd();
    const prev = before.slice(-1);
    const rest = text.slice(i + 1);
    if (listStart.test(rest)) {
      if (end !== i) out[end] = "\r";
      continue;
    }
    const next = rest.trimStart().charAt(0);
    if (/[.!?:;\u3002\uff01\uff1f\uff1a\uff1b]/.test(prev) && (/[A-Z]/.test(next) || cjk.test(next))) {
      if (end !== i) out[end] = "\r";
      continue;
    }
    // A line that already ends (or the next begins) with a space needs no second one.
    const spaced = blank.test(text[end - 1] || "") || blank.test(text[i + 1] || "");
    out[i] = spaced || (cjk.test(prev) && cjk.test(next)) ? "\u200b" : " ";
  }
  return out.join("");
}

//: Text as stored, tidied for reading: a scraped page keeps the markup's blank lines and indentation,
//: so a heading sat under a screen of empty space and a paragraph started a third of the way in.
//: Every run of blank lines becomes one, and each line loses its leading and trailing blanks
//: (including the ideographic space). `map[i]` is where the original's character `i` lands in the
//: tidied text, so a quote found in the original highlights the same words here.
function tidyForDisplay(text) {
  const blank = /[\u0020\u0009\u00a0\u3000\r\u200b]/;
  const map = new Array(text.length + 1);
  let out = "";
  let breaks = 0;
  let start = 0;
  while (start <= text.length) {
    let end = text.indexOf("\n", start);
    if (end === -1) end = text.length;
    let a = start;
    while (a < end && blank.test(text[a])) a += 1;
    let b = end - 1;
    while (b >= a && blank.test(text[b])) b -= 1;
    if (a > b) {
      for (let i = start; i <= end && i <= text.length; i += 1) map[i] = out.length;
      if (end < text.length) breaks += 1;
    } else {
      if (out && breaks) out += breaks > 1 ? "\n\n" : "\n";
      for (let i = start; i < a; i += 1) map[i] = out.length;
      for (let i = a; i <= b; i += 1) {
        map[i] = out.length;
        out += text[i];
      }
      for (let i = b + 1; i <= end && i <= text.length; i += 1) map[i] = out.length;
      breaks = end < text.length ? 1 : 0;
    }
    start = end + 1;
  }
  map[text.length] = out.length;
  return { shown: out, map };
}

// Mirror quality.normalized only when a verbatim search misses. Index UTF-16 offsets
// in the original block so the highlight survives PDF line joins and typography.
function quoteRange(text, quote) {
  const found = text.indexOf(quote);
  if (found !== -1 && quote.trim()) return [found, found + quote.length];
  const punctuation = { "“": '"', "”": '"', "‘": "'", "’": "'", "\ufffe": "" };
  const fold = value => value.replace(/[“”‘’\ufffe]/g, c => punctuation[c]).replace(/\s+/g, " ").trim();
  const needle = fold(quote).normalize("NFC");
  if (!needle) return null;
  const plain = fold(text);
  const canonical = plain.normalize("NFC");
  let at = canonical.indexOf(needle);
  if (at === -1) return null;
  let end = at + needle.length;
  if (plain !== canonical) {
    // A single displayed letter can take several code units in the original block.
    if (!Intl.Segmenter) return null;
    let pos = 0, left = -1, right = -1;
    for (const {segment, index} of new Intl.Segmenter().segment(plain)) {
      if (pos === at) left = index;
      pos += segment.normalize("NFC").length;
      if (pos === end) { right = index + segment.length; break; }
    }
    if (left < 0 || right < 0) return null;
    at = left;
    end = right;
  }
  let out = 0, gap = false, start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\ufffe") continue;
    if (/\s/.test(text[i])) { gap = out > 0; continue; }
    if (gap) { out++; gap = false; }
    if (out === at) start = i;
    if (++out === end) return [start, i + 1];
  }
  return null;
}

function renderTextWithOptionalHighlight(text, quote, locator = "") {
  const container = document.createElement("div");
  container.className = "source-block-text";
  container.dir = "auto";
  // A PDF's printed line breaks are joined first (same length), then everything is tidied.
  const joined = String(locator).startsWith("page:") ? reflowPdfLines(text) : text;
  const { shown, map } = tidyForDisplay(joined);
  if (!quote) {
    container.textContent = shown;
    return container;
  }
  const range = quoteRange(text, quote);
  if (!range) {
    container.textContent = shown;
    return container;
  }
  const at = map[range[0]];
  const until = map[range[1]];
  container.appendChild(document.createTextNode(shown.slice(0, at)));
  //: `source-quote`, NOT `citation`: a stroke in an answer rests UNMARKED (just its number) and
  //: washes on hover, and this span borrowed that class — so the one thing the reader opened the
  //: source to find, the cited words, was invisible unless the pointer happened to rest on them.
  //: The product's verification loop is "open the citation, see the passage highlighted".
  const mark = document.createElement("mark");
  mark.className = "source-quote";
  mark.textContent = shown.slice(at, until);
  container.appendChild(mark);
  container.appendChild(document.createTextNode(shown.slice(until)));
  return container;
}

// A source's ORIGIN is a machine string: a URL, or `pasted:<first words>#<hash>` for pasted text.
// Showing it raw as the modal's title produced the thing a user called too rough — a header reading
// `text · pasted:Voyager 1 launched on September 5, 1977. Voyager 2 launched #b2ad719a`.
//: English plurals, for the ENGLISH FALLBACKS only. The zh-Hant table has no plural form and needs
//: none, so this never touches a translated string - it fixes "1 sources \u00b7 0 turns" in the orbit
//: picker and "1 blocks \u00b7 189 characters" in the source viewer, both of which every reader opens.
function plural(n, word) {
  return `${Number(n).toLocaleString()} ${word}${Number(n) === 1 ? "" : "s"}`;
}

// **The server speaks English; the interface may not.** Injection-scan flags and a citation's
// "why unverified" reason are English sentences built on the server, so a zh-Hant reader got an
// English line inside a Chinese card. Each known sentence maps to a key; anything unrecognised is
// shown as the server wrote it, which is still true, only untranslated.
//
// Keyed on the EXACT flag text `injection_scan.py` emits. `tests/test_server_sentences.py` checks that
// every description there has an entry here, so a new pattern cannot ship untranslated silently.
const FLAG_KEYS = {
  "text telling a model to ignore its instructions": [
    "flag.ignoreInstructions", "text telling a model to ignore its instructions"],
  "text trying to reassign the model's role": ["flag.reassignRole", "text trying to reassign the model's role"],
  "a chat role label (System:/User:/Assistant:) opening a line": [
    "flag.roleLabel", "a chat role label (System:/User:/Assistant:) opening a line"],
  "text telling a model to disregard its rules": [
    "flag.disregardRules", "text telling a model to disregard its rules"],
  "text asking a model to reveal its prompt or credentials": [
    "flag.revealSecrets", "text asking a model to reveal its prompt or credentials"],
  "a long run of base64-like characters (possibly an encoded payload)": [
    "flag.base64", "a long run of base64-like characters (possibly an encoded payload)"],
};

function readableFlag(flag) {
  const known = FLAG_KEYS[flag];
  return known ? t(known[0], known[1]) : flag;
}

// The two shapes `citations.verify_citations` writes. Python's repr quotes with single quotes, and the list
// of known locators can run to hundreds of pages, so only the first few are named.
function readableReason(reason, name) {
  const text = String(reason || "");
  const unquote = (v) => v.replace(/^['"]|['"]$/g, "");
  let m = text.match(/^no source with id (.+) in this orbit$/);
  if (m) {
    const id = name || unquote(m[1]);
    return t("cite.reasonNoSource", `There is no source ${id} in this orbit. It may have been removed.`, { id });
  }
  m = text.match(/^source (.+) has no block at locator (.+); known locators: \[(.*)\]$/);
  if (m) {
    const id = name || unquote(m[1]);
    const locator = unquote(m[2]);
    const all = m[3].split(",").map((v) => unquote(v.trim())).filter(Boolean);
    const shown = all.slice(0, 6).join(", ") + (all.length > 6 ? ", …" : "");
    // `whole` is the coordinate for a one-block source; "has no whole" reads as a typo.
    if (locator === "whole") {
      return t("cite.reasonNoWhole", `${id} is split into parts, so a citation has to name one: ${shown}.`, {
        id, known: shown,
      });
    }
    return t("cite.reasonNoBlock", `Source ${id} has no ${locator}. It has: ${shown}.`, {
      id, locator, known: shown,
    });
  }
  return text;
}

// A source's KIND as a reader-facing word. The values are the schema's (`web`, `pdf`, `text`,
// `youtube`, `docx`), which read as code in a Chinese interface; an unknown kind shows as stored.
function kindLabel(kind) {
  const labels = { web: "web", pdf: "pdf", text: "text", youtube: "youtube", docx: "Word" };
  return kind in labels ? t(`kind.${kind}`, labels[kind]) : kind;
}

// **A label drawn by a renderer that a language switch does not re-run.** `applyStaticI18n`
// re-translates anything carrying `data-i18n`, so tagging the element with its key and its ENGLISH
// source is enough; the source must be the English text, not whatever `t()` returned, or switching
// back to English would fall back to the Chinese. The steps pill and the "audio is gone" line kept
// their first language until the next repaint that happened to rebuild them.
function i18nText(el, key, fallback, vars) {
  el.textContent = t(key, fallback, vars);
  if (!vars) {
    el.dataset.i18n = key;
    el.dataset.i18nSource = fallback;
  }
  return el;
}

function i18nTip(el, key, fallback) {
  el.dataset.tip = t(key, fallback);
  el.dataset.i18nTip = key;
  el.dataset.i18nTipSource = fallback;
  return el;
}

function sourceDisplayName(source) {
  //: **The scraped TITLE first, because that is the source's name.** This returned the host, so the
  //: one human-readable identifier the product has — the thing the Horizon's whole "if recall cannot
  //: be visual it has to be typographic" thesis rests on — appeared nowhere a reader could get at
  //: it: `.src-title` is line-clamped with no tooltip, the row's `aria-label` said "Open arxiv.org"
  //: and OVERRODE its own content so a screen reader never heard the title at all, and the source
  //: viewer headed itself with the host. Three surfaces, one cause.
  const previewTitle = (source.preview && source.preview.title || "").trim();
  if (previewTitle) return previewTitle;
  const origin = source.origin || "";
  if (origin.startsWith("pasted:")) {
    // Everything between the marker and the content hash IS the readable snippet `ingest_pasted_
    // text` deliberately puts there (invariant 30 — a bare hash was found to be a real regression).
    // Through `pastedExcerpt`, which is the helper that exists to MARK this cut. This call site
    // did its own slicing and returned the raw 60 characters, so the source viewer's heading read
    // "Christopher Alexander, A Pattern Language: each pattern desc" in 17px bold - with the whole
    // text four lines below it saying "each pattern describes a problem", so the reader could see
    // the title was a mutilation.
    return pastedExcerpt(origin) || t("source.pasted", "Pasted text");
  }
  try {
    const url = new URL(origin);
    // The host is what identifies a page at a glance; the path is detail, and it belongs in the
    // metadata rows below rather than in the title.
    return url.hostname.replace(/^www\./, "");
  } catch {
    return origin;
  }
}

// The metadata block above the text: what this source IS, where it came from, and how big it is.
// Every value goes in through `textContent` — an origin can carry attacker-supplied text from a
// page that was fetched (invariants 6 and 29).
function renderSourceMeta(source) {
  const meta = document.createElement("dl");
  meta.className = "source-meta";

  const rows = [];
  rows.push([t("source.kind", "Kind"), String(source.kind || "").toUpperCase()]);

  const origin = source.origin || "";
  if (/^https?:\/\//.test(origin)) {
    rows.push([t("source.url", "Address"), origin, origin]);
  } else if (origin.startsWith("pasted:")) {
    rows.push([t("source.origin", "Origin"), t("source.pastedIn", "Pasted into this orbit")]);
  } else {
    rows.push([t("source.origin", "Origin"), origin]);
  }

  const chars = (source.blocks || []).reduce((n, b) => n + (b.text ? b.text.length : 0), 0);
  rows.push([
    t("source.size", "Size"),
    t("source.sizeValue", `${plural(source.blocks.length, "block")} · ${plural(chars, "character")}`, {
      blocks: source.blocks.length,
      chars: chars.toLocaleString(),
    }),
  ]);

  if (source.flags && source.flags.length) {
    rows.push([t("source.flags", "Flagged"), source.flags.map(readableFlag).join("; ")]);
  }

  rows.forEach(([term, value, href]) => {
    const dt = document.createElement("dt");
    dt.textContent = term;
    meta.appendChild(dt);
    const dd = document.createElement("dd");
    if (href) {
      const link = document.createElement("a");
      link.href = href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = value;
      dd.appendChild(link);
    } else {
      dd.textContent = value;
    }
    meta.appendChild(dd);
  });

  return meta;
}

async function showSourceViewer(sourceId, locator, quote) {
  if (sourceViewerAbort) sourceViewerAbort.abort();
  const controller = new AbortController();
  sourceViewerAbort = controller;

  const overlay = document.getElementById("source-viewer-overlay");
  const title = document.getElementById("source-viewer-title");
  const body = document.getElementById("source-viewer-body");
  if (overlay.hidden) openModal(overlay);
  // The row that was clicked already knows the source's name, so the heading never flashes the
  // bare id while the text loads.
  const known = (state.sources || []).find((s) => s.id === sourceId);
  title.textContent = known ? sourceDisplayName(known) : sourceId;
  body.textContent = t("cite.loading", "Loading…");

  try {
    const source = await api(
      `/orbits/${encodeURIComponent(state.orbitId)}/sources/${encodeURIComponent(sourceId)}`,
      { signal: controller.signal }
    );
    if (controller.signal.aborted) return;
    title.textContent = sourceDisplayName(source);
    body.innerHTML = "";
    body.appendChild(renderSourceMeta(source));
    let targetSection = null;
    source.blocks.forEach((block) => {
      const section = document.createElement("div");
      section.className = "source-block";
      const label = document.createElement("div");
      label.className = "source-block-locator";
      label.textContent = block.locator;
      section.appendChild(label);
      const matches = locator && block.locator === locator;
      section.appendChild(renderTextWithOptionalHighlight(block.text, matches ? quote : null, block.locator));
      body.appendChild(section);
      if (matches) targetSection = section;
    });
    // The quote itself when there is one: a long block centred by its top can leave the cited
    // words below the fold.
    const hit = body.querySelector(".source-quote");
    (hit || targetSection)?.scrollIntoView({ block: "center" });
  } catch (err) {
    if (controller.signal.aborted) return;
    body.textContent = "";
    body.appendChild(failureBlock(t("sources.viewFailed", "Could not open this source"), err.message));
  }
}

function initSourceViewer() {
  document.getElementById("source-viewer-close").addEventListener("click", closeSourceViewer);
  document.getElementById("source-viewer-overlay").addEventListener("click", (event) => {
    if (event.target.id === "source-viewer-overlay") closeSourceViewer();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeSourceViewer();
  });
  store.on("orbit:switched", closeSourceViewer);
}

// --- Orbit switcher ---------------------------------------------------------------------------

// Orbits are located by TITLE. The id never appears — it is an internal handle (invariant 37),
// and putting it in front of the name (with `N sources, M turns` beside it) was the whole problem:
// a user could not tell which orbit was which without reading machine metadata.
async function refreshOrbitList() {
  const menu = document.getElementById("orbit-menu");
  let data;
  try {
    data = await api("/orbits");
  } catch {
    return; // the picker keeps whatever it last showed; opening it will retry
  }
  menu.innerHTML = "";

  data.orbits.forEach((orb) => {
    menu.appendChild(renderOrbitRow(orb));
  });

  const create = document.createElement("button");
  create.type = "button";
  create.className = "orbit-row orbit-row-new";
  // ASCII `+`, matching `#facet-new` in `index.html`. U+FF0B is a FULLWIDTH plus: it belongs in a
  // CJK run and reads as a stray wide glyph in an English one. Fixed in one of its two sites a
  // round ago - and at 375 the rail is hidden, so THIS is the only route to a new orbit.
  create.textContent = t("app.newOrbitRow", "+ New orbit");
  create.addEventListener("click", async () => {
    closeOrbitMenu();
    // MINT and OPEN, the same as the rail's "New facet". `resetToNewOrbit()` alone clears state
    // and switches nothing, so from inside an orbit it emptied the orbit you were looking at
    // and left its id in the address bar - the wordmark had the identical defect and this was the
    // other caller. The id is minted here and never asked for (invariant 37).
    await openOrbit(`orbit-${crypto.randomUUID().slice(0, 8)}`, { fresh: true });
  });
  menu.appendChild(create);

  if (data.unreadable.length) {
    console.warn("unreadable orbit files (flagged, not hidden):", data.unreadable);
  }
}

// Coarse on purpose: the row needs "which of these is recent", not a timestamp. Anything older
// than a week falls back to a real date, because "37 days ago" is not something anyone can place.
function relativeTime(epochSeconds) {
  const seconds = Math.max(0, Date.now() / 1000 - epochSeconds);
  if (seconds < 90) return t("time.justNow", "just now");
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t("time.minutes", `${minutes}m ago`, { n: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t("time.hours", `${hours}h ago`, { n: hours });
  const days = Math.round(hours / 24);
  if (days <= 7) return t("time.days", `${days}d ago`, { n: days });
  return new Date(epochSeconds * 1000).toLocaleDateString(uiLang());
}

function renderOrbitRow(orb) {
  const row = document.createElement("div");
  row.className = "orbit-row";
  if (orb.id === state.orbitId) row.classList.add("is-current");
  if (activeRuns.has(orb.id)) row.classList.add("is-running");

  const open = document.createElement("button");
  open.type = "button";
  open.className = "orbit-row-open";
  //: **`role="option"` is GONE, and so is the `role="listbox"` that wrapped it.** An option may not
  //: be an interactive element and may not have interactive siblings, and this was a `<button>`
  //: with a rename `<button>` (and now a delete one) beside it inside the same row — not a valid
  //: listbox in any assistive technology, and no option ever carried `aria-selected`, so the
  //: currently-open orbit was marked by a class and nothing else. Claiming a role and keeping
  //: none of its contract is worse than claiming none: a screen reader announces a list box and
  //: then behaves like a pile of buttons.
  //:
  //: A group of buttons with `aria-current` is the honest shape, and it is what the facet rail
  //: already needed too. The tablist next door went the other way — see `show()` — because those
  //: really are tabs over panels; this is a menu of places to go.
  if (orb.id === state.orbitId) open.setAttribute("aria-current", "true");

  if (activeRuns.has(orb.id)) {
    const dot = document.createElement("span");
    dot.className = "run-dot orbit-row-dot";
    dot.dataset.tip = t("app.generating", "Generating something in this orbit");
    open.appendChild(dot);
  }

  const title = document.createElement("span");
  title.className = "orbit-row-title";
  // textContent, never innerHTML: a title is model-authored text derived from source content a
  // prompt-injected source could influence (invariants 6 and 29).
  //
  // `derived_title` is the server's own fallback (from the orbit's origins, no model call), so a
  // orbit someone has only put sources into reads as its subject rather than as "Untitled" —
  // titling is lazy now, so that is the common case, not a rare one.
  // Through the same ladder the facet rail uses. Raw, `derived_title` is a sentence cut from the
  // first source at 60 characters, so the header read "…each pattern desc" - the mid-word fragment
  // this build fixed for nodes and for the rail, still live here.
  title.textContent = facetLabel(orb) || t("app.untitled", "Untitled orbit");
  open.appendChild(title);

  const meta = document.createElement("span");
  meta.className = "orbit-row-meta";
  const parts = [
    t("app.rowMeta", `${plural(orb.source_count, "source")} · ${plural(orb.turn_count, "turn")}`, {
      sources: orb.source_count,
      turns: orb.turn_count,
    }),
  ];
  // Model-authored titles are NOT unique — a user hit three orbits with near-identical generated
  // names. With the id no longer shown anywhere, "which did I touch last" is the only thing left to
  // tell them apart, so it goes on the row rather than being something to work out.
  if (orb.updated_at) parts.push(relativeTime(orb.updated_at));
  meta.textContent = parts.join(" \u00b7 ");
  open.appendChild(meta);

  open.addEventListener("click", () => {
    closeOrbitMenu();
    openOrbit(orb.id);
  });
  row.appendChild(open);

  const rename = document.createElement("button");
  rename.type = "button";
  rename.className = "orbit-row-rename";
  rename.textContent = "\u270e\ufe0e";
  rename.dataset.tip = t("app.rename", "Rename");
  rename.addEventListener("click", (event) => {
    event.stopPropagation();
    startRename(row, orb);
  });
  row.appendChild(rename);

  //: **An orbit could not be deleted from anywhere.** No endpoint, no CLI verb, no control — so
  //: once one existed it was permanent, and emptying it left "Untitled orbit · 0" in the facet
  //: rail forever. The product ships Forget for a Horizon node and ✕ for a source, and its premise
  //: is orbits you curate on purpose; curation without deletion is not curation. This file even
  //: carried the string "a deleted orbit" for a state nothing could produce.
  //:
  //: Here rather than inside the orbit view: this row is where the reader already renames one,
  //: and it is the only surface that lists an orbit you are NOT currently in — which is where
  //: "get rid of that empty one I made by accident" actually happens.
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "orbit-row-delete";
  remove.textContent = "\u2715";
  const deleteLabel = t("app.deleteOrbit", "Delete orbit");
  remove.dataset.tip = deleteLabel;
  remove.setAttribute("aria-label", deleteLabel);
  remove.addEventListener("click", async (event) => {
    event.stopPropagation();
    const label = facetLabel(orb) || t("app.untitled", "Untitled orbit");
    //: The confirm says what SURVIVES, not just what goes. A node was copied into the orbit at
    //: promotion (invariant 78), so deleting the orbit cannot lose a capture — and a reader who
    //: does not know that will not press the button.
    const ok = await confirmAction(
      t(
        "app.deleteOrbitAsk",
        `Delete “${label}”? Its sources and conversation go with it. Anything you captured stays in the Horizon.`,
        { name: label }
      )
    );
    if (!ok) return;
    try {
      await api(`/orbits/${encodeURIComponent(orb.id)}`, { method: "DELETE" });
    } catch (err) {
      // 409 while a run is in flight is the interesting one, and the server's sentence says so.
      notify(readableError(err.message), { tone: "error" });
      return;
    }
    if (orb.id === state.orbitId) {
      closeOrbitMenu();
      showHorizon();
    } else {
      refreshOrbitList();
      // The facet rail lists the same orbits and is rendered separately.
      void renderFacets();
    }
  });
  row.appendChild(remove);

  return row;
}

// Rename in place. A PUT, never the generate endpoint: setting a title is an instant write that
// always succeeds, generating one is a model run that can fail and be superseded.
//: The one control for naming an orbit: a field that saves on Enter or when it loses focus, Escape
//: to leave it, and Suggest, which asks the model for a name from what the orbit holds now and puts it
//: in the field for the reader to keep, edit or discard (`POST .../title/suggestion`, one model call a
//: press, never saved by itself). While it runs the button reads Stop and cancels that one run
//: (invariant 47). `done(title|null)` runs once, with the saved title or null. `orbitSlug` is the
//: orbit's file key, from which the run id is predictable, as for the overview.
//: The run id the server derives for a suggestion (`api._derive_run_id`: the orbit's slug, then the
//: token), which is what Stop cancels.
function suggestionRunId(orbitSlug, token) {
  return `${orbitSlug}-${token}`;
}

function titleEditor(orbitId, current, done, orbitSlug = orbitId) {
  const wrap = elt("div", "title-editor");
  const input = document.createElement("input");
  input.className = "orbit-rename-input";
  input.value = current || "";
  input.maxLength = 120;
  input.setAttribute("aria-label", t("app.rename", "Rename"));
  const suggest = elt("button", "title-suggest", t("rename.suggest", "Suggest"));
  suggest.type = "button";
  suggest.title = t("rename.suggestTip", "Ask the model for a name from what this orbit holds now. One model call.");
  wrap.appendChild(input);
  wrap.appendChild(suggest);
  //: `settled` once it has ended (saved, or left with Escape); `committing` while a save is on its way.
  //: Both are checked before any save, so Escape cannot be followed by a save from the blur its own
  //: repaint causes, and Enter followed by a blur sends one rename, not two.
  let settled = false;
  let committing = false;
  let suggesting = null; // the run id while a suggestion is on its way
  let stopped = false;
  const finish = (title) => {
    if (settled) return;
    settled = true;
    wrap.dataset.done = "1";
    // Closing the editor removes its Stop, so a suggestion still on its way is stopped with it.
    if (suggesting) void stopSuggestion();
    done(title);
  };
  const commit = async () => {
    if (settled || committing) return;
    committing = true;
    const value = input.value.trim();
    if (!value || value === current) {
      finish(null);
      return;
    }
    try {
      const updated = await api(`/orbits/${encodeURIComponent(orbitId)}/title`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: value }),
      });
      if (orbitId === state.orbitId) {
        state.title = updated.title;
        store.emit("orbit:titled", { title: state.title, orbitId });
      }
      finish(updated.title);
    } catch (err) {
      notify(t("err.rename", `Could not rename: ${err.message}`, { message: err.message }));
      finish(null);
    }
  };
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      // Mid-composition Enter COMMITS an IME candidate; stealing it renames the orbit to a
      // half-typed word. Same guard, same reason, as the ask box and the capture field.
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      void commit();
    }
    // Escape leaves without saving; the blur that follows finds it settled and does nothing.
    if (event.key === "Escape") finish(null);
  });
  // Leaving the field saves, unless the focus went to Suggest, which belongs to it.
  input.addEventListener("blur", (event) => {
    if (settled || event.relatedTarget === suggest) return;
    setTimeout(() => {
      if (settled) return;
      // Taken off the page by something else: leave without saving what was half typed.
      if (!wrap.isConnected) finish(null);
      else if (!wrap.contains(document.activeElement)) void commit();
    }, 0);
  });
  // Pressing Suggest keeps the focus in the field: WebKit does not focus a clicked button, so the
  // field's blur would otherwise save and close the editor before the suggestion arrived.
  suggest.addEventListener("pointerdown", (event) => event.preventDefault());
  suggest.addEventListener("mousedown", (event) => event.preventDefault());
  //: Cancels exactly this run, not whatever else the orbit is doing. A press before the server has
  //: announced the id gets a 404, so it asks again a few times while the reply is still awaited.
  async function stopSuggestion() {
    const runId = suggesting;
    if (!runId) return;
    stopped = true;
    suggest.disabled = true;
    suggest.textContent = t("run.stopping", "Stopping\u2026");
    for (let attempt = 0; attempt < 5 && suggesting === runId; attempt += 1) {
      try {
        await api(`/orbits/${encodeURIComponent(orbitId)}/runs/${encodeURIComponent(runId)}/cancel`,
          { method: "POST" });
        return;
      } catch (err) {
        if (err.status !== 404) return;
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    }
  }
  suggest.addEventListener("click", async () => {
    if (suggesting) {
      await stopSuggestion();
      return;
    }
    const token = crypto.randomUUID();
    suggesting = suggestionRunId(orbitSlug, token);
    stopped = false;
    suggest.textContent = t("rename.stop", "Stop");
    suggest.classList.add("is-running");
    try {
      const got = await api(`/orbits/${encodeURIComponent(orbitId)}/title/suggestion`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ run_id: token }),
      });
      if (got.title && !stopped) input.value = got.title;
    } catch (err) {
      if (!stopped) notify(readableError(err.message));
    } finally {
      suggesting = null;
      suggest.disabled = false;
      suggest.classList.remove("is-running");
      suggest.textContent = t("rename.suggest", "Suggest");
      if (!settled) {
        input.focus();
        input.select();
      }
    }
  });
  suggest.addEventListener("blur", (event) => {
    if (event.relatedTarget !== input && !settled && !suggesting) void commit();
  });
  queueMicrotask(() => {
    input.focus();
    input.select();
  });
  return wrap;
}

function startRename(row, orb) {
  row.textContent = "";
  row.appendChild(titleEditor(orb.id, orb.title || "", () => void refreshOrbitList(), orb.slug || orb.id));
}

//: Whether a title editor is open inside `root`. The rail and the planet card are repainted by the
//: Horizon's poll while intake or a summary runs, and a repaint would throw away what the reader is
//: typing and the Stop of a running suggestion, so they wait until it closes.
function editingTitleIn(root) {
  return Boolean(root && root.querySelector(".title-editor:not([data-done])"));
}

//: After a rename from the map or the rail: every place that shows the name reads it again.
function afterRename() {
  void renderFacets();
  void renderStarMap();
  void refreshOrbitList();
}

function closeOrbitMenu({ restoreFocus = false } = {}) {
  const menu = document.getElementById("orbit-menu");
  const button = document.getElementById("orbit-current");
  const hadFocus = menu.contains(document.activeElement);
  menu.hidden = true;
  button.setAttribute("aria-expanded", "false");
  //: **Focus goes back to the trigger.** Closing with Escape from inside the list dropped it to
  //: `<body>` and the next Tab restarted at the skip link — a popover owes the same return its
  //: modals already make (`closeModal` restores, verified). Only when focus was actually IN the
  //: menu, or when the caller says so: closing it because the reader clicked elsewhere on the page
  //: must not yank them back here.
  if (restoreFocus || hadFocus) button.focus();
}

//: `fresh` says the caller just MINTED this id (invariant 37), so a 404 is expected and the
//: placeholder below is the lazy-create path. Every other caller is naming an orbit it believes
//: already exists, and for those a 404 is news.
async function openOrbit(orbitId, { push = true, fresh = false } = {}) {
  const trimmed = orbitId.trim();
  if (!trimmed) return false;
  let orbit;
  //: Whether the SERVER has this orbit, which decides whether its id may go in the address bar.
  let onDisk = true;
  try {
    orbit = await api(`/orbits/${encodeURIComponent(trimmed)}`);
  } catch (err) {
    //: **One dropped request used to fabricate the reader's orbit.** A bare `catch` here treated
    //: every failure as "does not exist yet": an orbit with four sources and two turns rendered as
    //: an empty one, with no error, no retry and the `?orb=` silently dropped from the address bar —
    //: and "Add source" from that screen writes into an orbit the reader believes is empty. It did
    //: not heal when the network came back. Four false statements about the reader's own data, which
    //: is invariant 60's rule ("a status line may not claim something the page is not doing") aimed
    //: at the data instead of the status line.
    //:
    //: It also threw away what the server had gone to the trouble of saying. Invariant 27 makes a
    //: corrupted orbit file a 409 carrying the sentence that tells you how to fix it; this
    //: reported it as an empty orbit, and the boot path reported it as "not here any more".
    if (fresh && err.status === 404) {
      onDisk = false;
      orbit = { id: trimmed, sources: [], turns: [], notes: [] };
    } else if (err.status === 404) {
      notify(t("app.orbitGone", "That orbit is not here any more."), { tone: "info" });
      return false;
    } else {
      notify(
        t("app.orbitFailed", `Could not open that orbit: ${readableError(err.message)}`, {
          message: readableError(err.message),
        }),
        { tone: "error" }
      );
      return false;
    }
  }
  orbitGeneration += 1;
  state.orbitId = orbit.id;
  state.orbitSlug = orbit.slug || orbit.id;
  state.title = orbit.title || null;
  state.derivedTitle = orbit.derived_title || null;
  state.overview = orbit.overview || null;
  state.podcast = orbit.podcast || null;
  state.sources = orbit.sources;
  state.turns = orbit.turns;
  state.notes = orbit.notes || [];
  store.emit("orbit:switched", { orbitId: orbit.id });
  store.emit("orbit:titled", { title: state.title, orbitId: orbit.id });
  store.emit("sources:changed", { sources: state.sources });
  store.emit("notes:changed", { notes: state.notes });
  state.turns.forEach((turn) => store.emit("chat:turnAdded", { turn, restoring: true }));
  refreshOrbitList();
  // **The SWITCH belongs to opening.** It used to be a separate call every caller had to remember,
  // and one of six forgot: the header picker's row loaded the orbit's state and left the Horizon
  // on screen, so on a phone - where the rail is hidden and the picker is the ONLY route - you
  // could create an orbit and never open one. The address bar did not follow a switch either,
  // so a reload silently returned you to the orbit you had left. Both were the same missing
  // line, and a missing line in five places is a function boundary in the wrong place.
  //: **NO `?orb=` FOR A ORBIT THAT IS NOT THERE YET.** "+ New orbit" mints an id client-side
  //: and an orbit is created lazily by its first source, so writing the id into the address bar
  //: straight away produced a URL that leads nowhere: reload or share it and you land on the Horizon
  //: with "That orbit is not here any more" — which is false, because it never was and nothing
  //: was lost. The boot path's comment already distinguished the two cases and then gave them one
  //: message. The link appears the moment the orbit becomes real (see `sources:changed` below),
  //: which is also the moment it is worth sharing.
  showOrbitView({ push: push && onDisk });
  void reattachInFlightRuns(orbit.id, orbitGeneration);
  return true;
}

//: **A reload used to lose a run that kept spending.** The worker is a subprocess and survives the
//: page (invariant 21), but the run id lived only in the tab that started it: after F5 there was no
//: indicator, no Stop, and no way to find either — asking again simply started a SECOND run on the
//: same orbit. Invariant 47 does not have a reload exemption.
//:
//: The server knows (`GET /orbits/{id}/runs`), so the page asks on every open. Mounted into the
//: chat column with a deliberately GENERIC label: this recovers a run whose ACTION is not knowable
//: from an id, and naming a stage the page cannot see is what invariant 60 forbids. What it does
//: know, and what matters, is that something is running and that Stop reaches it.
async function reattachInFlightRuns(orbitId, generation) {
  let runs = [];
  try {
    runs = (await api(`/orbits/${encodeURIComponent(orbitId)}/runs`)).runs || [];
  } catch {
    // An older server, or none reachable. Nothing to recover is the safe reading.
    return;
  }
  // The orbit moved on while we asked. Same generation guard every other awaiting flow here
  // uses, and for the same reason.
  if (!runs.length || generation !== orbitGeneration) return;
  const history = document.getElementById("chat-history");
  if (!history) return;
  const status = runStatus({
    orbitId,
    runIds: runs,
    label: t("run.recovered", "Something is still running in this orbit"),
    // **Without this the Stop said "Stopping…" forever.** `runStatus`'s handler sets that text
    // before the request and only `finish()` clears it; every other caller passes an `onCancel`
    // that tears its own row down, and this one passed none - so the run was cancelled server-side
    // while the page went on claiming otherwise, which is invariant 60's own rule. This runs on
    // EVERY orbit open, so it was the default shape of Stop after a reload.
    //: **Stop goes through the SAME teardown as a run ending**, and that is the whole of this
    //: comment's second life. It used to set `watching = false` and remove the row by hand — which
    //: made `done()`'s own `if (!watching) return;` swallow the only `recoveredRuns.delete` in the
    //: file. So pressing Stop on a recovered row left this orbit marked as recovering FOREVER,
    //: and every ordinary in-tab run afterwards took the composer and ↻ Regenerate away: exactly
    //: the lie the guard's own comment refuses ("asking while an artifact generates is a reasonable
    //: thing to want"). A second teardown path is how the first one's bookkeeping gets missed.
    onCancel: () => stopWatching({ gone: true }),
  });
  history.appendChild(status.node);
  recoveredRow = status.node; // so `rebuildHistory` can put it back (see there)

  //: **AND IT HAS TO END.** This was the one `runStatus` mount of five that never called
  //: `openTicker` and never called `finish()`, so after a reload the recovered row counted upward
  //: for as long as the tab stayed open: the worker exited, `GET .../runs` went empty, the trace
  //: recorded `run_end`, and the page kept saying "still running · 2:05" beside a Stop. Pressing
  //: that Stop answered 404 and the page reported "couldn't stop it, it may still be going" - the
  //: opposite of the truth, on the paid path, which is invariant 60's own sentence. `finish()` is
  //: also the only route to `noteRunFinished`, so the header's run dot leaked for the session.
  //:
  //: TWO signals, because each alone has a hole. The ticker carries the model's words and ends on a
  //: terminal event - but a run that finished between the `/runs` answer and the stream opening
  //: emits none, which is precisely the race a reload sits in. So `/runs` is polled as well, and it
  //: is the authoritative one: it is the same question, asked of the same endpoint, that said the
  //: run existed in the first place.
  //: This orbit now has a run this tab did not start, which is what turns the composer guard on
  //: (see `RUN_GUARDED_ON_RECOVERY`).
  //: The flag is THIS MOUNT's. Re-opening the orbit mounts a new recovered row, and the old
  //: mount's poll then ends with `stopWatching({ gone: true })` — which deleted the flag by
  //: orbit id, i.e. the NEW mount's: the composer unlocked, a second paid question could start,
  //: and the next rebuild dropped the row with the first run's only Stop.
  const mount = {};
  recoveredRuns.set(orbitId, mount);
  // Lock what the composer's handler owns (Send, ↻ Regenerate, Clear) while this run is recovered.
  store.emit("chat:pending", { pending: false });
  syncRunGuards();

  let watching = true;
  const stopWatching = ({ gone = false } = {}) => {
    if (!watching) return;
    watching = false;
    if (recoveredRuns.get(orbitId) === mount) recoveredRuns.delete(orbitId);
    //: Re-decide the composer now the flag is gone. A ↻ Regenerate BUILT while the lock held (a
    //: rebuild or re-mount during recovery) is disabled by construction, and `syncRunGuards` only
    //: releases what it marked itself — so it stayed dead until a switch or a reload. The handler
    //: derives the hold from its owners, so this unlocks nothing another run still holds.
    store.emit("chat:pending", { pending: false });
    //: **CLOSE THE STREAMS.** This is the only `openTicker` caller that does not await a request
    //: that ends them, so without this each orbit open left one socket per recovered run alive
    //: for the life of the tab. At six, Chrome's per-origin HTTP/1.1 cap, the page could no longer
    //: make ANY request to its own server - `fetch` stalled past eight seconds while `curl`
    //: answered the same server in two milliseconds.
    // ONLY the streams this mount opened, proven by identity — see `closeTicker`.
    for (const [runId, source] of mine) closeTicker(runId, source);
    //: `finish()` FIRST, because it is the only route to `noteRunFinished` and therefore the only
    //: thing that puts the header's run dot out.
    status.finish();
    status.node.remove();
    if (recoveredRow === status.node) recoveredRow = null;
    //: And the row is REPLACED, not just stopped. `is-done` only stills the pulsing dot: the label
    //: would still read "something is still running" and the Stop would still be there to press,
    //: answering 404 and reporting "it may still be going". A finished run has a result sitting in
    //: the orbit file that this tab has not got, so the honest row says so and offers the one
    //: action that fetches it.
    if (gone || generation !== orbitGeneration) return;
    //: **A FAILED run must not be reported as a finished one.** This said "That run has finished."
    //: and offered "Load the result" whatever had happened — so a recovered run that failed lost
    //: the reader's question, showed no reason anywhere, and handed them a button whose only
    //: outcome was nothing, on the one path that has no other channel. The call was still billed.
    //: Invariant 60's own sentence.
    //:
    //: The ticker's terminal event is where the page can learn this: `failed` carries the server's
    //: message, and the chat turn's own failure surface already knows how to render it. With no
    //: terminal event at all (the poll won the race) the honest word is ENDED, not finished — and
    //: reloading is the right offer either way, because the orbit file has whatever landed.
    if (outcome && outcome.kind === "failed") {
      history.appendChild(
        failureBlock(t("chat.askFailed", "That question did not run"), outcome.detail || "")
      );
      return;
    }
    const line = elt("div", "run-recovered-done");
    line.appendChild(elt("span", null, t("run.recoveredDone", "That run has ended.")));
    const load = elt("button", "btn btn-small", t("run.loadResult", "Load the result"));
    load.type = "button";
    load.addEventListener("click", () => openOrbit(orbitId, { push: false }));
    line.appendChild(load);
    history.appendChild(line);
  };
  //: The streams THIS mount owns, and the last terminal kind each reported. The first is what makes
  //: the teardown safe (a later mount's stream must not be closed by this one); the second is the
  //: only place the page can learn whether the run it recovered SUCCEEDED.
  const mine = new Map();
  let outcome = null;
  for (const runId of runs) {
    // Best effort: a stream that never opens must not keep the row alive on its own.
    openTicker(
      orbitId,
      runId,
      (evt) => {
        if (evt && (evt.kind === "failed" || evt.kind === "done")) outcome = evt;
        status.onEvent(evt);
      },
      (source) => mine.set(runId, source)
    ).then(() => {
      // One run ending is not all of them; the poll below decides. This only forwards the words.
    });
  }
  const poll = setInterval(async () => {
    if (!watching || generation !== orbitGeneration) {
      clearInterval(poll);
      // Leaving the orbit is not the run ending, but the row went with the repaint, so the
      // header's dot has to be released or it stays lit with nothing behind it.
      if (generation !== orbitGeneration) stopWatching({ gone: true });
      return;
    }
    let live = [];
    try {
      live = (await api(`/orbits/${encodeURIComponent(orbitId)}/runs`)).runs || [];
    } catch {
      return; // a blip is not an ending; the next tick asks again
    }
    if (runs.some((id) => live.includes(id))) return;
    clearInterval(poll);
    stopWatching();
  }, 2500);
}

// Everything that mutates an orbit acts on `state.orbitId`, which is set only by
// `openOrbit`. The id box is a REQUEST, not the current state — typing a new name in it and
// pressing "Add source" without pressing Open used to silently write into whatever orbit was
// already open, with the box on screen showing a different name entirely. Reported by a user, who
// hit it as "I can't create a second orbit without reloading the page". Two fixes, together:
// the box is now rewritten from `state` on every switch so it can never disagree with what the app
// is acting on, and the wordmark is a real button that starts an empty one.
// Asks the server to name the orbit from the sources it now holds. Fired after the FIRST
// source lands, never blocking it: ingestion must not wait on (or fail because of) a model call,
// and the source list should render the moment it exists. The generation check drops the result if
// the user has moved to another orbit while it was in flight.
//
// Silent on failure by design — the endpoint already falls back to a deterministic title, and a
// missing title is a cosmetic loss, never worth an alert over a source that was added fine.
// Title on DEMAND. Called by the actions that already run a model, never by adding a source.
// Fire-and-forget on purpose: a title must never delay or fail the thing the user actually asked
// for (the same "never lose what already succeeded" rule invariants 19 and 37 encode).
//: **Fired when a run SUCCEEDS, never alongside one.** This used to run at the start of ask,
//: overview, guide and podcast, on the reasoning that by then the reader had committed to a model
//: call anyway. They had committed to THAT call. Pressing Stop 1.8s into a question correctly
//: prevented the question - and left the title's own language pre-work and its main worker to spawn
//: six seconds later, two full round trips with no indicator and no Stop anywhere, because the
//: title run has a different id that no Stop names. Invariant 47 is absolute and its file lists
//: exactly one un-stoppable action (TTS synthesis), which it says must SAY so rather than pretend.
//:
//: Moving it after success keeps the original reasoning intact - a reader who got an answer has
//: certainly paid for one - and makes Stop mean what it says. A reader who only ever stops runs
//: never gets a generated title, which is correct: titling is lazy (invariant 37) and the picker
//: falls back to the derived label.
function ensureTitle() {
  if (!state.orbitId || state.title || !state.sources.length) return;
  void suggestTitle(state.orbitId, orbitGeneration);
}

async function suggestTitle(orbitId, generation) {
  try {
    const orbit = await api(`/orbits/${encodeURIComponent(orbitId)}/title`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ run_id: crypto.randomUUID() }),
    });
    if (generation !== orbitGeneration) return;
    state.title = orbit.title || null;
    store.emit("orbit:titled", { title: state.title, orbitId });
    refreshOrbitList();
  } catch {
    // keep whatever label is already on screen
  }
}

// --- Settings ---------------------------------------------------------------------------------
//
// PRESENTATION settings only: the language the model writes in, and the voices that read it.
// Trace retention, the upload cap and every model/credential variable are deliberately absent —
// "non-secret" is the wrong filter, since lowering retention DELETES traces holding ingested source
// text and raising the upload cap is a DoS lever. Those are safety bounds, and every holder of
// this API's token is fully privileged (invariants 25 and 77).
//
// Every row shows where its value comes from. A row pinned by an environment variable is DISABLED
// and says which one: a form that accepts a value and then quietly loses to the env would be a UI
// that lies, which is worse than not having the control.

// A FUNCTION, not a module-level const: the labels go through `t()`, and a const would freeze
// whatever language was active when the script loaded.
//: The orbits the landing row offers, fetched with the page's other choices.
let settingsOrbits = [];

function settingRows() {
  // ONE sentence, on the FIRST voice row only. The two were byte-identical and sixty pixels apart,
  // which reads as a template rather than as help - and they named `edge-tts`, `chatterbox` and the
  // `host-a`/`host-b` enum, three internal words for a reader who picked neither.
  const voiceHelp = t(
    "settings.voiceHelp",
    "Leave empty to let the orbit's language choose the pair."
  );
  return [
    {
      key: "output_language",
      choicesKey: "output_languages",
      label: t("settings.outputLanguage", "Output language"),
      placeholder: t("settings.outputLanguagePlaceholder", "e.g. Traditional Chinese"),
      // Unset, it follows the interface language (`config.reader_language`), so the empty choice
      // says so and names the language it currently means.
      blankLabel: () => {
        const found = UI_LANGUAGES.find((l) => l.code === uiLang());
        const name = found ? found.label : "";
        return t("settings.followInterface", `Follow the interface language (${name})`, { name });
      },
      help: t(
        "settings.outputLanguageHelp",
        "Summaries and new orbit names follow the interface language unless you choose one here. An orbit also leans towards it, though one you question in another language may answer in that."
      ),
    },
    // Provider-aware on purpose: with chatterbox `default_voices` returns null for EVERY language,
    // so "empty" means its two shipped clips, not "follow the language" (invariant 43).
    {
      key: "tts_voice_host_a",
      choicesKey: "voices",
      label: t("settings.voiceA", "Podcast voice: host A"),
      placeholder: "e.g. zh-TW-YunJheNeural or host-a",
      help: voiceHelp,
    },
    {
      key: "tts_voice_host_b",
      choicesKey: "voices",
      label: t("settings.voiceB", "Podcast voice: host B"),
      placeholder: "e.g. zh-TW-HsiaoChenNeural or host-b",
      help: "",
    },
    // **The toggle the product decision promised and the page never had.** "Manual by default, with
    // a settings-page auto toggle" was the shape agreed for invariant 80; `GET`/`PUT /settings`
    // carried `auto_distil` from the start and `penumbra/web/` never mentioned it, so the only
    // way to turn it on was to hand-edit the settings file - and the next legitimate Save wiped it,
    // because the payload is built from the RENDERED inputs and a key with no row is a key with no
    // value. A capability reachable only by editing a file that the UI then destroys is worse than
    // one that does not exist.
    //
    // A fixed two-value choice rather than a checkbox, so it reads the same as every other row here
    // and so "use the default" stays distinguishable from "explicitly off" - which is the whole
    // point of `source` on this page.
    {
      key: "auto_distil",
      label: t("settings.autoDistil", "Summarise new captures automatically"),
      values: ["on", "off"],
      // Its default is one of its two choices, so the page shows "Off" rather than a third
      // "Use the default" that means the same thing.
      noDefault: true,
      effective: (state_) => {
        const entry = state_.auto_distil;
        return (entry && entry.source !== "default" && entry.value) || "off";
      },
      // LABELLED, not raw. Every other string on this page is translated, and the one row that
      // spends money read "使用預設 / on / off". The VALUE stays `on`/`off` - the wire format
      // `config.auto_distil_enabled` reads - and only the label is localised.
      labels: { on: t("settings.on", "On"), off: t("settings.off", "Off") },
      help: t(
        "settings.autoDistilHelp",
        "Off by default. Each summary is a model call on your own key, so a 200-bookmark import costs nothing until you turn this on."
      ),
    },
    {
      key: "auto_distil_long",
      label: t("settings.autoDistilLong", "Also summarise long captures automatically"),
      values: ["on", "off"],
      noDefault: true,
      effective: (state_) => {
        const entry = state_.auto_distil_long;
        return (entry && entry.source !== "default" && entry.value) || "off";
      },
      labels: { on: t("settings.on", "On"), off: t("settings.off", "Off") },
      help: t("settings.autoDistilLongHelp",
        "A long capture takes several model calls, and while one is summarised a new capture waits. Off, long ones wait for you to press Summarise. Worth turning on with a fast or local model."),
    },
    {
      key: "distil_batch",
      label: t("settings.distilBatch", "Captures per summary pass"),
      values: ["5", "10", "20", "50", "100", "200", "500"],
      noDefault: true,
      effective: (state_) => {
        const entry = state_.distil_batch;
        return (entry && entry.source !== "default" && entry.value) || "20";
      },
      help: t("settings.distilBatchHelp",
        "How many one pass takes, automatic or pressed. 20 by default; each is at least one model call, so a larger number suits a fast or local model."),
    },
    // Three ways a capture in no orbit gets filed (`config.filing_mode`). The default is manual:
    // the map's to-do card is where the reader files. "Assign" opens a second choice, the orbit,
    // whose VALUE is the orbit's slug, the filename token the server files by, always inside the
    // setting's own pattern even for an orbit named in Chinese (invariant 10).
    {
      key: "filing_mode",
      label: t("settings.filing", "How new captures are filed"),
      values: ["manual", "auto", "assign"],
      noDefault: true,
      // Unset means manual, unless an orbit was chosen before the mode existed: the server reads
      // that as assign (`config.filing_mode`), so the page must show the same.
      effective: (state_) => {
        const mode = state_.filing_mode;
        if (mode && mode.source !== "default" && mode.value) return mode.value;
        const orbit = state_.landing_orbit && state_.landing_orbit.value;
        return orbit && orbit !== "off" ? "assign" : "manual";
      },
      labels: {
        manual: t("settings.filingManual", "Manual"),
        auto: t("settings.filingAuto", "Automatic"),
        assign: t("settings.filingAssign", "Assign"),
      },
      helps: {
        manual: t("settings.filingManualHelp",
          "New captures stay in the Horizon until you file them from the waiting card beside the star map."),
        auto: t("settings.filingAutoHelp",
          "A capture goes into an orbit on its own. Once summaries are written, the ones that clearly match an orbit are filed without a model call, and the model places the rest: into an orbit that fits, or, when none does and two or more captures share the subject, into a new orbit it names. A capture alone on its subject waits for a second."),
        assign: t("settings.filingAssignHelp", "Every new capture is filed into the orbit you choose."),
      },
      sub: {
        key: "landing_orbit",
        when: "assign",
        label: t("settings.filingOrbit", "Orbit"),
        values: settingsOrbits.map((o) => o.slug),
        labels: Object.fromEntries(settingsOrbits.map((o) => [o.slug, o.label])),
      },
    },
  ];
}

// Local relations: the one setting that is a download rather than a value. Its model is fetched
// once, on a press, with its size stated beside the button; removing it deletes the model and every
// stored vector. No model call and no money, so it is not a safety bound (invariant 41).
// The browser extension: whether one is paired, how to install it (the folder to load, shown
// with a copy button because a browser's "Load unpacked" needs a path), and Connect. Connect mints
// a capture key and opens the pairing page in the reader's browser; in the desktop app a new window
// opens in the system browser, which is where the extension lives.
function renderExtensionRow(body) {
  const wrap = elt("div", "setting-row ext-row");
  const head = elt("div", "vec-head");
  head.appendChild(elt("label", "", t("settings.extension", "Browser extension")));
  const pill = elt("span", "vec-pill", "");
  head.appendChild(pill);
  wrap.appendChild(head);
  wrap.appendChild(elt("div", "setting-source", t("settings.extensionHelp",
    "Keeps the page you are reading, a selected passage with its source, or a link, straight from Chrome, Arc, Brave or Edge. Pages behind a login are kept as you see them.")));
  const steps = elt("ol", "ext-steps");
  const folderLine = elt("li", "");
  folderLine.appendChild(document.createTextNode(t("settings.extensionStep1",
    "In the browser, open the extensions page, turn on Developer mode, press Load unpacked and choose this folder:")));
  const folder = elt("div", "ext-folder");
  const path = elt("code", "ext-path", "");
  const copy = elt("button", "btn ext-copy", t("settings.extensionCopy", "Copy"));
  copy.type = "button";
  folder.appendChild(path);
  folder.appendChild(copy);
  folderLine.appendChild(folder);
  steps.appendChild(folderLine);
  steps.appendChild(elt("li", "", t("settings.extensionStep2",
    "Press Connect browser below. A page opens in your browser and pairs it.")));
  wrap.appendChild(steps);
  const actions = elt("div", "ext-actions");
  const connect = elt("button", "btn btn-primary", t("settings.extensionConnect", "Connect browser"));
  connect.type = "button";
  const unpair = elt("button", "btn", t("settings.extensionUnpair", "Disconnect"));
  unpair.type = "button";
  actions.appendChild(connect);
  actions.appendChild(unpair);
  wrap.appendChild(actions);
  body.appendChild(wrap);

  async function paint() {
    let state = { paired: false, folder: "" };
    try {
      state = await api("/extension/pairing");
    } catch {
      // The row still offers Connect; the press says what went wrong.
    }
    pill.textContent = state.paired ? t("settings.extensionPaired", "Connected") : t("settings.extensionUnpaired", "Not connected");
    pill.classList.toggle("is-on", Boolean(state.paired));
    path.textContent = state.folder || "";
    unpair.hidden = !state.paired;
  }
  copy.addEventListener("click", () => {
    navigator.clipboard?.writeText(path.textContent).then(
      () => notify(t("settings.extensionCopied", "Folder path copied."), { tone: "ok", timeout: 2400 }),
      () => {}
    );
  });
  connect.addEventListener("click", async () => {
    connect.disabled = true;
    try {
      const { pair_url: url } = await api("/extension/pairing", { method: "POST" });
      window.open(url, "_blank");
      notify(t("settings.extensionOpened", "The pairing page opened in your browser."), { tone: "ok", timeout: 4000 });
    } catch (err) {
      notify(readableError(err.message));
    } finally {
      connect.disabled = false;
      void paint();
    }
  });
  unpair.addEventListener("click", async () => {
    try {
      await api("/extension/pairing", { method: "DELETE" });
    } catch (err) {
      notify(readableError(err.message));
    }
    void paint();
  });
  void paint();
}

function renderVectorsRow(body) {
  const wrap = elt("div", "setting-row vec-row");
  const head = elt("div", "vec-head");
  head.appendChild(elt("label", "", t("settings.vectors", "Local relations")));
  const pill = elt("span", "vec-pill", "");
  head.appendChild(pill);
  wrap.appendChild(head);
  wrap.appendChild(elt("div", "setting-source", t("settings.vectorsHelp",
    "Finds captures with similar content on this computer, so ones not yet summarised can be linked too. Free; the model is downloaded once.")));
  const stage = elt("div", "vec-stage");
  wrap.appendChild(stage);
  body.appendChild(wrap);
  let timer = null;
  const mb = (n) => (n / 1048576).toFixed(0);

  async function act(path, method) {
    try {
      await api(path, { method });
    } catch (err) {
      notify(readableError(err.message));
    }
    void paint();
  }

  async function paint() {
    let st;
    try {
      st = await api("/horizon/vectors");
    } catch (err) {
      stage.textContent = readableError(err.message);
      return;
    }
    if (!stage.isConnected) return;
    stage.textContent = "";
    const dl = st.download;
    const working = st.embedding && st.embedding.running;
    pill.className = "vec-pill";
    if (dl.running) {
      const pct = dl.total ? Math.min(100, Math.round((dl.done / dl.total) * 100)) : 0;
      pill.textContent = t("settings.vectorsPillDownloading", `Downloading ${pct}%`, { pct });
      pill.classList.add("is-busy");
      const bar = elt("div", "vec-bar");
      bar.setAttribute("role", "progressbar");
      bar.setAttribute("aria-valuemin", "0");
      bar.setAttribute("aria-valuemax", "100");
      bar.setAttribute("aria-valuenow", String(pct));
      bar.setAttribute("aria-label", t("settings.vectorsDownloadLabel", "Model download"));
      const fill = elt("span", "vec-bar-fill");
      fill.style.width = `${pct}%`;
      bar.appendChild(fill);
      stage.appendChild(bar);
      const meta = elt("div", "vec-meta");
      meta.appendChild(elt("span", "vec-count", t("settings.vectorsBytes", `${mb(dl.done)} of ${mb(dl.total)} MB`,
        { done: mb(dl.done), total: mb(dl.total) })));
      const stop = elt("button", "vec-link", t("settings.vectorsStop", "Stop"));
      stop.type = "button";
      stop.addEventListener("click", () => { stop.disabled = true; void act("/horizon/vectors/cancel", "POST"); });
      meta.appendChild(stop);
      stage.appendChild(meta);
    } else if (st.installed) {
      pill.textContent = working ? t("settings.vectorsPillWorking", "On, comparing") : t("settings.vectorsPillOn", "On");
      pill.classList.add(working ? "is-busy" : "is-on");
      const meta = elt("div", "vec-meta");
      meta.appendChild(elt("span", "vec-count", t("settings.vectorsCount", `${st.count || 0} captures compared`,
        { n: st.count || 0 })));
      const off = elt("button", "vec-link is-danger", t("settings.vectorsRemoveShort", "Delete the model"));
      off.type = "button";
      off.addEventListener("click", () => { off.disabled = true; void act("/horizon/vectors", "DELETE"); });
      meta.appendChild(off);
      stage.appendChild(meta);
    } else {
      pill.textContent = t("settings.vectorsPillOff", "Off");
      const go = elt("button", "vec-go", "");
      go.type = "button";
      go.appendChild(elt("span", "", t("settings.vectorsDownloadShort", "Download the model")));
      go.appendChild(elt("span", "vec-go-size", `${mb(st.bytes)} MB`));
      go.addEventListener("click", () => { go.disabled = true; void act("/horizon/vectors/download", "POST"); });
      stage.appendChild(go);
    }
    const why = dl.error || (st.embedding && st.embedding.error);
    if (why) stage.appendChild(elt("p", "vec-error", readableError(why)));
    clearTimeout(timer);
    if (dl.running || working) timer = setTimeout(paint, 700);
  }
  void paint();
}

// The INTERFACE language row. Client-side only — it never reaches the server, because it is not a
// server setting: `PN_OUTPUT_LANGUAGE` decides what the MODEL writes, this decides what the buttons
// say, and a reader who wants a Chinese interface over English papers needs both to be expressible.
function renderUiLanguageRow(body) {
  const wrap = document.createElement("div");
  wrap.className = "setting-row";

  const label = document.createElement("label");
  label.textContent = t("settings.uiLanguage", "Interface language");
  label.htmlFor = "setting-ui-language";
  wrap.appendChild(label);

  const select = document.createElement("select");
  select.id = "setting-ui-language";
  const current = uiLang();
  UI_LANGUAGES.forEach((lang) => {
    const option = document.createElement("option");
    option.value = lang.code;
    option.textContent = lang.label;
    option.selected = lang.code === current;
    select.appendChild(option);
  });
  select.addEventListener("change", () => setUiLang(select.value));
  wrap.appendChild(select);

  const help = document.createElement("div");
  // The same class every other row's help line uses; `setting-help` had no rule at all, so this one
  // line rendered at full size and full contrast, unlike the four below it.
  help.className = "setting-source";
  help.textContent = t(
    "settings.uiLanguageHelp",
    "Only affects the text on this screen, never what the model writes."
  );
  wrap.appendChild(help);

  body.appendChild(wrap);
}

// When the star map rests. Like the interface language, a preference of this browser: it changes
// nothing the server does, so it is kept here and applies at once.
function renderRestRow(body) {
  const wrap = document.createElement("div");
  wrap.className = "setting-row";
  const label = document.createElement("label");
  label.textContent = t("settings.rest", "Rest the map when idle");
  label.htmlFor = "setting-rest";
  wrap.appendChild(label);
  const select = document.createElement("select");
  select.id = "setting-rest";
  const current = restMinutes();
  [[0, t("settings.restOff", "Never")], [2, t("settings.restMinutes", "After 2 minutes", { n: 2 })],
    [5, t("settings.restMinutes", "After 5 minutes", { n: 5 })], [10, t("settings.restMinutes", "After 10 minutes", { n: 10 })],
    [30, t("settings.restMinutes", "After 30 minutes", { n: 30 })]].forEach(([value, text]) => {
    const option = document.createElement("option");
    option.value = String(value);
    option.textContent = text;
    option.selected = value === current;
    select.appendChild(option);
  });
  select.addEventListener("change", () => writeStored(AMBIENT_IDLE_KEY, select.value));
  wrap.appendChild(select);
  const help = document.createElement("div");
  help.className = "setting-source";
  help.textContent = t("settings.restHelp",
    "Left alone on the star map, the interface steps aside and the map plays as a living wallpaper. It never starts while something is running.");
  wrap.appendChild(help);
  body.appendChild(wrap);
}

//: What the server says each setting may be set to, for the provider actually configured. Empty
//: until `initSettings` fetches it; a row with no choices falls back to a free-text input, so the
//: page still works if this request fails.
let settingsChoices = {};

//: **What the reader had typed but not yet saved.** Changing the INTERFACE language re-renders this
//: dialog from server state (it has to: every label, every help line and every voice name in it is
//: translated), and that rebuild threw away every unsaved change in the same dialog. Measured: set
//: the output language to Japanese, turn on auto-summary, then correct the interface language, and
//: both revert to "use the default" with nothing said - so pressing Save now saves auto-summary
//: OFF, on the one setting that decides whether captures spend money.
//:
//: A draft rather than a "are you sure": the reader changed a presentation setting, which is not a
//: reason to ask them anything, and their other choices are still on screen where they left them.
let settingsDraft = null;

function collectSettingsDraft() {
  const draft = {};
  settingRows().forEach((row) => {
    const input = document.getElementById(`setting-${row.key}`);
    if (input && !input.disabled) draft[row.key] = input.value;
  });
  return draft;
}

// The second choice a setting opens for one of its values ("Assign" opens the orbit). Shown only
// while that value is selected; a value it cannot offer (no orbit exists yet) is disabled in the
// first choice instead, so the page never offers an assignment with nowhere to go.
function settingSubChoice(row, parent, state_, inputs) {
  const sub = row.sub;
  const entry = state_[sub.key] || { value: null, source: "default", env_var: "" };
  const box = elt("div", "setting-sub");
  const label = elt("label", "", sub.label);
  label.htmlFor = `setting-${sub.key}`;
  box.appendChild(label);
  const select = document.createElement("select");
  select.id = `setting-${sub.key}`;
  const current = entry.value && entry.value !== "off" ? entry.value : "";
  const options = !current || sub.values.includes(current) ? sub.values : [current, ...sub.values];
  options.forEach((value) => {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = sub.labels[value] || value;
    option.selected = value === current;
    select.appendChild(option);
  });
  select.disabled = entry.source === "env";
  if (settingsDraft && sub.key in settingsDraft && !select.disabled
    && [...select.options].some((o) => o.value === settingsDraft[sub.key])) {
    select.value = settingsDraft[sub.key];
  }
  box.appendChild(select);
  inputs.set(sub.key, select);
  const assign = [...parent.options].find((o) => o.value === sub.when);
  if (assign && !options.length) assign.disabled = true;
  const sync = () => { box.hidden = parent.value !== sub.when; };
  parent.addEventListener("change", sync);
  sync();
  return box;
}

function renderSettings(state_) {
  const body = document.getElementById("settings-body");
  body.textContent = "";

  if (state_.error) {
    // Surfaced, never swallowed — the reader falls back to defaults on a corrupt file, and the one
    // place that can say so is here (the same "flag, never silently drop" shape the orbit
    // listing already uses for an unparseable file).
    const warn = document.createElement("div");
    warn.className = "setting-source";
    warn.textContent = t(
      "settings.readError",
      `The saved settings could not be read (${state_.error}); showing defaults.`,
      { error: state_.error },
    );
    body.appendChild(warn);
  }

  // The first thing a desktop reader looks for here is the model and its key, which this page
  // must never hold (invariant 41). It says where they are instead.
  if (isDesktopShell()) {
    body.appendChild(elt("p", "setting-source settings-where", t(
      "settings.modelWhere",
      `The model and its API key are set in ${menuItems().config}, not here.`,
      menuItems(),
    )));
  }

  const inputs = new Map();
  renderUiLanguageRow(body);
  renderRestRow(body);
  renderVectorsRow(body);
  renderExtensionRow(body);

  settingRows().forEach((row) => {
    const entry = state_[row.key] || { value: null, source: "default", env_var: "" };
    const wrap = document.createElement("div");
    wrap.className = "setting-row";

    const label = document.createElement("label");
    label.textContent = row.label;
    label.htmlFor = `setting-${row.key}`;
    wrap.appendChild(label);

    // A SELECT when the server told us what the valid values are, a text box otherwise. Free text
    // here was a way to typo an env-var value into a setting that then fails at synthesis time —
    // and `config._VOICE_PATTERN` has to refuse a bad one anyway, so offering the choices is both
    // safer and less work for the person. The options come from `GET /settings/choices` rather than
    // a list in this file, because the answer is provider-specific and a second copy would drift.
    // `row.values` is a list written HERE (a closed, two-value setting); `row.choicesKey` is a list
    // the SERVER supplies (voices, languages) because it is provider-specific and a second copy
    // would drift. Both end up as a `<select>`; only the source of the list differs.
    const choices = row.values || settingsChoices[row.choicesKey] || [];
    const current = row.effective
      ? row.effective(state_)
      : entry.source === "default" ? "" : entry.value || "";
    let input;
    if (choices.length) {
      input = document.createElement("select");
      // A setting whose default is one of its own choices shows that choice, not "Use the default".
      if (!row.noDefault) {
        const blank = document.createElement("option");
        blank.value = "";
        blank.textContent = row.blankLabel ? row.blankLabel() : t("settings.useDefault", "Use the default");
        input.appendChild(blank);
      }
      // A value already stored that is NOT in the list (an env var, or a voice from another
      // provider left behind by a switch) still has to be selectable, or opening the page and
      // pressing Save would silently clear it.
      const options = choices.includes(current) || !current ? choices : [current, ...choices];
      options.forEach((value) => {
        const option = document.createElement("option");
        option.value = value;
        // `row.labels` is a fixed pair written here (on/off); `settingsChoices.voice_labels` is the
        // SERVER's, because only it knows which language a provider's voice belongs to.
        option.textContent =
          (row.labels && row.labels[value]) ||
          (settingsChoices.voice_labels && settingsChoices.voice_labels[value]) ||
          value;
        option.selected = value === current;
        input.appendChild(option);
      });
    } else {
      input = document.createElement("input");
      input.type = "text";
      input.placeholder = row.placeholder;
      // textContent/value, never innerHTML — these are server-echoed, caller-writable strings.
      input.value = current;
    }
    input.id = `setting-${row.key}`;
    input.disabled = entry.source === "env";
    // The reader's unsaved value wins over the server's, because it is newer. Guarded on the option
    // still existing: a `<select>` handed a value it has no option for silently becomes "".
    if (settingsDraft && row.key in settingsDraft && !input.disabled) {
      const wanted = settingsDraft[row.key];
      const exists =
        input.tagName !== "SELECT" || [...input.options].some((o) => o.value === wanted);
      if (exists) input.value = wanted;
    }
    wrap.appendChild(input);
    inputs.set(row.key, input);

    const note = document.createElement("div");
    note.className = "setting-source";
    const helpFor = () => (row.helps ? row.helps[input.value] || "" : row.help);
    note.textContent =
      entry.source === "env"
        ? withShellHint(t("settings.pinnedBy", `Pinned by ${entry.env_var}. Unset it to edit here.`, { env: entry.env_var }))
        : helpFor();
    if (row.sub) wrap.appendChild(settingSubChoice(row, input, state_, inputs));
    wrap.appendChild(note);
    if (row.helps && entry.source !== "env") {
      input.addEventListener("change", () => { note.textContent = helpFor(); });
    }

    body.appendChild(wrap);
  });

  // Consumed exactly once: a draft that outlived its rebuild would overwrite the values a SAVE
  // just round-tripped through the server.
  settingsDraft = null;


  const save = document.createElement("button");
  save.type = "button";
  save.className = "btn btn-primary";
  save.textContent = t("settings.save", "Save");
  save.addEventListener("click", async () => {
    save.disabled = true;
    const payload = {};
    inputs.forEach((input, key) => {
      if (!input.disabled && input.value.trim()) payload[key] = input.value.trim();
    });
    try {
      renderSettings(await api("/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }));
      // **SAY SO.** The only global, persistent write in the product reported nothing at all on
      // success: a review's MutationObserver over the whole document caught exactly two mutations,
      // 4ms apart, both the button's own `disabled` flag. The failure path notifies; a write that
      // changes behaviour for every orbit and survives a restart must not be the quieter of the
      // two. `tone: "ok"` so it fades on its own rather than needing a dismiss.
      notify(t("settings.saved", "Settings saved."), { tone: "ok", timeout: 2600 });
    } catch (err) {
      notify(t("settings.saveFailed", `Could not save settings: ${err.message}`, { message: err.message }));
    } finally {
      save.disabled = false;
    }
  });
  body.appendChild(save);
  // Exporting everything, after Save and before clearing: taking a copy is what a reader should
  // reach first. It saves nothing and acts at once.
  const keep = elt("div", "setting-row setting-export");
  keep.appendChild(elt("span", "setting-export-title", t("settings.export", "Export everything")));
  keep.appendChild(elt("span", "setting-source", t("settings.exportHelp",
    "One zip with every capture and orbit: Markdown notes that Obsidian, Logseq, Notion and other note apps can open, a bookmark file for browsers and read-later apps, and the complete data in JSON.")));
  const keepButton = elt("button", "btn", t("settings.exportButton", "Export\u2026"));
  keepButton.type = "button";
  keepButton.addEventListener("click", () => void exportEverything(keepButton));
  keep.appendChild(keepButton);
  body.appendChild(keep);
  // Clearing everything sits after Save, apart from the settings and not saved with them: it acts at
  // once, after its own warning panel.
  const wipe = elt("div", "setting-row setting-danger");
  wipe.appendChild(elt("span", "setting-danger-title", t("settings.clearAll", "Clear everything")));
  wipe.appendChild(elt("span", "setting-source", t("settings.clearAllHelp",
    "Deletes every orbit and every capture, with their text, conversations, overviews, audio, asks and removal records. Settings, the model configuration, the downloaded model for local relations and the paired browser extension stay.")));
  const wipeButton = elt("button", "btn btn-quiet-danger", t("settings.clearAllButton", "Clear everything\u2026"));
  wipeButton.type = "button";
  wipeButton.addEventListener("click", () => void clearEverything());
  wipe.appendChild(wipeButton);
  body.appendChild(wipe);
}

//: MODAL FOCUS, in one place, because the two overlays had none.
//:
//: `role="dialog"` and `aria-modal="true"` were already on both `.modal`s, which is the half that
//: is cheap. The half that was missing is the one a keyboard reader actually feels: opening
//: Settings left focus on the trigger BEHIND the scrim, and eight Tabs later an independent
//: reviewer was still walking the theme toggle, the facet rail and the capture field - typing into
//: a field they could not see, under a dialog that claimed to be modal. `aria-modal` is a promise
//: to assistive technology; it does nothing to the tab order on its own.
//:
//: `inert` does the real work: it removes a subtree from the tab order AND from the accessibility
//: tree, which is exactly the two things `aria-modal` only asserts. Supported everywhere this app
//: runs, and it degrades to "the old behaviour" rather than to a broken page where it is not.
//:
//: The trigger is remembered and restored, because returning the reader to where they were is the
//: other half of a dialog closing.
//: **`alert()` and `confirm()` are gone from this application.** Thirteen and three of them.
//:
//: Three reasons, in increasing order of weight. They cannot be styled, so a product with a
//: deliberate voice speaks in the browser's. They BLOCK — an `alert` freezes the renderer, which
//: is how one of them was found at all (a hung page during a review). And the shell this is headed
//: for is Tauri, where they become OS-level modals stacked over the window, which is a very
//: different thing from a line under the control you pressed.
//:
//: A NOTICE is for something that already happened and needs no answer. It does not steal focus
//: (`role="status"` + `aria-live="polite"` announces it without moving the caret), it stacks, and
//: an error stays until dismissed while an ordinary message leaves on its own — the reader should
//: not have to race a timer to read why something failed.
//: The SENTENCE, not the exception's class name in front of it.
//:
//: `FetchError: refused: '...' resolves to a disallowed address` and `RuntimeError: PN_MAIN_MODEL is
//: not set` both carry a message a self-hosted operator can act on and a Python type name they
//: cannot. The content is right for this audience — an independent review said so explicitly — and
//: the prefix is the product speaking in the traceback's voice.
//:
//: Stripped at the DISPLAY boundary, exactly as invariant 62 strips `[[SRC:...]]` markers: the
//: stored `Node.error` and the logged line keep the class name, where it is worth having, and
//: nothing on disk is rewritten. Only a leading `SomethingError:` / `SomethingException:` goes, so
//: a message that happens to contain a colon is untouched.
//: Two jobs: drop the exception's class name, and translate the handful of server sentences that
//: are ABOUT THE READER'S OWN ACTION rather than about a failure.
//:
//: The second one arrived from a reviewer who opened the same orbit in two tabs - which
//: `reattachInFlightRuns` actively invites - asked in one and pressed Stop in the other. The asking
//: tab then rendered `499: run 'reading-4d2662ef-79ea-4598-83a0-00a573fc9dff' was stopped before it
//: started`, or after the spawn, `502: worker for run '...' produced no output (exit -9); stderr:`.
//: Neither is an error: the reader asked for exactly that. A run id and a signal number are the
//: two things this CHANGELOG has already twice recorded as defects when they reached a reader.
//: `\b499\b` is gated on the message being about a RUN, for the same reason the provider branches
//: are gated on `FROM_PROVIDER`: a website answering 499 (nginx's "client closed request") was
//: reported to the reader as "You stopped this one." about a capture they had not touched. The
//: other three alternatives name run machinery and cannot collide.
//: **The PAGE cannot reach its own server** — a rejected `fetch`, which carries no status at all.
//: Not the same thing as `UNREACHABLE`, which is the SERVER failing to fetch a source for you.
//: Every browser spells it differently and all three spellings are internal wording that means
//: nothing to a reader: Chrome "Failed to fetch", Firefox "NetworkError when attempting to fetch
//: resource.", Safari "Load failed". They reached the reader verbatim, untranslated even in a
//: zh-Hant interface, and never said the one thing that is actually true and actionable — this all
//: runs on loopback, so the overwhelmingly likely cause is that `penumbra serve` is no longer
//: running. Anchored, because a rejected fetch's message is exactly one of these and nothing else.
const NO_SERVER =
  /^(TypeError: )?(Failed to fetch|NetworkError when attempting to fetch resource\.?|Load failed|Network request failed)$/;
const CANCELLED_RUN = /was stopped before it started|exit -9|SIGKILL/;
const CANCELLED_STATUS = /\b499\b/;
const SIZE_REFUSED = /\b413\b.*exceeding the (\d+)-byte limit/;
const NO_MODEL = /PN_MAIN_MODEL is not set|No LM is loaded/;
const NO_CLAUDE_CODE = /Claude Code not found/;
const MISCONFIGURED = /server misconfigured:\s*(.+)$/;
const CORPUS_CAP = /over the \d+ cap \(PN_MAX_CORPUS_CHARS\)/;
const REFUSED_TARGET = /is not a permitted external|resolves to a disallowed address/;
const FAKE_IP_HINT = /fake-IP proxy|PN_FETCH_ALLOW_CIDRS/;
//: Everything a fetch can fail with that the reader cannot act on: DNS, TLS, resets, timeouts. The
//: message behind these is `<urlopen error [SSL: UNEXPECTED_EOF_WHILE_READING] EOF occurred in
//: violation of protocol (_ssl.c:1028)>` — four lines of Python and OpenSSL internals, in the
//: reading column.
const UNREACHABLE = /urlopen error|SSLError|SSL:|getaddrinfo|Name or service not known|timed out|Connection (refused|reset)/i;
//: **The wall-clock backstop firing is a DESIGNED outcome, not a network fault.** `UNREACHABLE`
//: matches the bare words "timed out" anywhere and is tested above every provider branch, so a run
//: that hit `PN_RUN_TIMEOUT_SECONDS` — the thing invariant 68 exists for, since a `long` podcast
//: asking for 60-90 utterances could not fit under the 300s default — was reported to the reader as
//: "Could not reach that address." for a run in which no address was involved, after they had just
//: paid for a 5x-budget episode. `runner.py` names the knob in the message precisely so the reader
//: can act on it; this kept the knob and dropped the diagnosis.
const RUN_TIMED_OUT = /timed out after [\d.]+s and was cancelled|PN_RUN_TIMEOUT_SECONDS/;
//: The model PROVIDER not answering — a local ollama/LM Studio that is not running is the commonest
//: first-run failure for a BYOK product, and it is a different sentence from a source URL being
//: unreachable. Gated on provenance for the same reason every provider branch below is.
const PROVIDER_DOWN = /APIConnectionError|APITimeoutError|ServiceUnavailableError/;
//: A proxy or a captive portal answering a MODEL request with a web page. 645 characters of raw
//: `<!doctype html>` reached the reader in a toast; the tags carry nothing they can act on.
const HTML_BODY = /<!doctype html|<html[\s>]/i;

//: **WHERE A MESSAGE CAME FROM, decided before what it says.** A bare HTTP status is not evidence
//: of anything on its own: `403` inside a provider error is a rejected key, and `403` inside
//: `fetch error for 'https://…': HTTP Error 403: FORBIDDEN` is a page that does not want to be read
//: - the single commonest capture failure there is. Matching the number alone told a reader their
//: API key was wrong because a website had blocked a bot, and told them to go and change it.
//: `\bLM[A-Za-z]*Error\b` misses `RLMTaskError`, which is the class the CHAT path raises — there is
//: no word boundary before `LM` inside `RLMTaskError`, so the gate that decides "this came from the
//: provider" was closed on the product's primary verb. `[A-Za-z]*LM[A-Za-z]*Error` catches both.
const FROM_PROVIDER =
  /\[[a-z0-9_.-]+\/[^\]]+\]|litellm|OpenAIException|AnthropicException|\b[A-Za-z]*LM[A-Za-z]*Error\b|No LM is loaded/;
//: **A URL is never evidence of where a message came from.** Every token above is a word that can
//: appear in somebody's address: `fetch error for 'https://docs.litellm.ai/…': HTTP Error 403`
//: matched `litellm`, so a page that blocks bots was reported as "Your API key was rejected" and
//: the reader was sent to change a credential that was fine. Same shape as the `\b499\b` gate
//: directly above — a status or a word inside a URL belongs to the SITE, not to this install.
//: Stripped before the provenance question is asked, never before the message is read: the URL
//: still appears in whatever is shown.
const URL_ANYWHERE = /\bhttps?:\/\/\S+/gi;

function fromProviderNotAUrl(text) {
  return FROM_PROVIDER.test(String(text).replace(URL_ANYWHERE, " "));
}
const FROM_FETCH = /FetchError|fetch error for|HTTP Error \d{3}/;
const HTTP_STATUS = /HTTP Error (\d{3})/;

//: **The ways a BYOK install fails at the provider**, which between them are the likeliest errors
//: this product will ever show. Every one of them arrived here as raw `litellm` text - a bracketed
//: model tag, a dotted exception class, an HTTP status, a Python dict repr, and a literal
//: two-character `\n` - on the most-read surface in the product. Each is gated on `FROM_PROVIDER`,
//: because the sentence they produce names a credential or an environment variable and must never
//: be said about somebody else's web server.
//: `Missing credentials` is the FIRST-RUN failure — no key configured at all — and it was the one
//: shape this branch did not know, so the commonest thing a new BYOK install can do printed raw
//: provider text on the Horizon front page. The provider's own wording names three credentials this
//: product has no concept of (`workload_identity`, `admin_api_key`, `OPENAI_ADMIN_KEY`) and never
//: names `PN_API_KEY`, which is the variable it actually reads.
const BAD_KEY =
  /AuthenticationError|Incorrect API key|invalid_api_key|Missing credentials|\b40[13]\b/;
const OVER_QUOTA = /RateLimitError|insufficient_quota|rate.?limit|\b429\b/i;
//: `Received Model Group=` is GONE from this. It is litellm's router boilerplate and appears in
//: every router error, so a `max_tokens` refusal rendered as "your provider has no model called
//: gpt-4o-mini" - sending the reader to pick another OpenAI model, which fails identically, while
//: the Horizon strip on the same page correctly blamed the key.
//: `(?<!Module)`: Python's `ModuleNotFoundError` ends in the same word, and a desktop runtime
//: missing a package (mid-rebuild) was reported as the provider having no such model.
const NO_SUCH_MODEL = /(?<!Module)NotFoundError|model_not_found/;
const MISSING_PACKAGE = /ModuleNotFoundError: No module named '([\w.]+)'/;
//: Two refusals about SIZE, which are different problems with different actions: the reply this
//: build asked for is longer than the model will produce, and the sources are longer than it can
//: read. The first names `PN_MAX_TOKENS` because that is the lever.
const REPLY_TOO_LONG = /max_tokens is too large|max_tokens.{0,40}too (large|big)/i;
const CONTEXT_TOO_LONG = /ContextWindowExceededError|maximum context length|context_length_exceeded/i;
//: The model string is the one ACTIONABLE thing in a provider error: it says which credential and
//: which line of the environment to go and look at. `litellm` puts it in a leading `[vendor/model]`.
const MODEL_TAG = /\[([a-z0-9_.-]+\/[^\]]+)\]/i;

//: Two shapes a parser failure arrives in, both with an action behind them. The alternative is
//: `PdfiumError: Failed to load document (PDFium: Data format error)` and a Python LIST LITERAL of
//: extensions, which is the register this whole function exists to keep off the page.
const BAD_PDF = /PdfiumError|Failed to load document|Data format error/;
const BAD_FILE_TYPE = /unsupported file type/;

//: **Noise wherever it sits, not only at the start.** The two strips this replaced were `^`-anchored,
//: so they matched `ValueError: …` and nothing else — while the real messages are nested:
//: `[openai/gpt-4o-mini] litellm.AuthenticationError: …` leads with a bracket, `422: could not
//: ingest: PdfiumError: …` carries the class in the MIDDLE, and the Horizon's capture note wrapped the
//: whole thing in a translated sentence BEFORE cleaning it, which killed both anchors outright.
//: A dotted class name (`litellm.AuthenticationError`) did not match either.
//: **The class name is stripped BEFORE the leading noise, and both run until nothing more comes
//: off.** `LEADING_NOISE` is `^`-anchored, so a class-name prefix shielded the `[vendor/model]` tag
//: from the only rule that removes it: `LMServerError: [openai/gpt-4o-mini] litellm.…` kept its tag
//: all the way to the reader, on the front page. Alternating until the string stops changing is the
//: only order-independent answer — any fixed order has a shape that defeats it.
//:
//: `CLASS_NAME` also learned the DASH separator: `OpenAIException - ` is how litellm joins its
//: provider exceptions, and a rule that only knew `:` walked straight past it.
const LEADING_NOISE = /^(?:\[[^\]]*\]\s*|\d{3}:\s*)+/;
const CLASS_NAME = /\b[A-Za-z_][\w.]*(?:Error|Exception|Failure)\s*(?::|\s-)\s*/g;
//: A Python exception REPR, which the podcast and the overview printed whole, quotes and all.
const EXC_REPR = /^[A-Za-z_][\w.]*\((["\'])([\s\S]*)\1,?\s*\)$/;
//: A trailing dict blob: ` - {'error': {'message': …}}`. Nothing in it is for a reader.
//:
//: **BRACES ONLY, and it has to keep the character before them.** This read `[[{]` and was
//: unanchored, so it matched the FIRST `[` in the string — which in every litellm message is the
//: `[vendor/model]` tag at position 0 — and returned the empty string. A provider failure rendered
//: as a blank `.distil-error-why` and a toast whose only content was its dismiss button; the
//: message shape the CHANGELOG cites as the reason this function was rewritten was one of them.
//: A square bracket is ordinary prose here anyway (`The locator [page:3] is not in this corpus`,
//: `expected one of ['.md', '.pdf', '.txt']`), and that second case has had its own branch since
//: before this line existed.
const TRAILING_BLOB = /([^\s{])\s*[-—:]?\s*\{[\s\S]*\}\s*$/;

//: The sentence a READER can act on, from whatever the server said.
//:
//: The rule is not "make it friendly" — this is a self-hosted BYOK tool and a specific cause is
//: worth more than a soothing one. The rule is that nothing reaches this surface which the reader
//: cannot do anything with: an HTTP status code, a Python exception class, an OpenSSL source line,
//: a run UUID, a signal number, a shell command. Each branch below replaces one of those with the
//: thing it means; anything unrecognised keeps its sentence and loses only the class-name prefix
//: and a leading status code.
function isDesktopShell() {
  try {
    return sessionStorage.getItem("penumbra-shell") === "desktop";
  } catch {
    return false;
  }
}

// **An error that names an environment variable has to say where that variable lives.** In a
// terminal it is the shell's environment; in the desktop app there is no shell to set it in, and
// the settings live in a file the File menu opens. `restart` is for an error whose fix is only to
// start the server again, which the desktop app does from the same menu.
function withShellHint(text, kind = "config") {
  if (!isDesktopShell()) return text;
  const menu = menuItems();
  const hint = kind === "restart"
    ? t("err.desktopRestart", `${menu.restart} starts it again.`, menu)
    : t(
      "err.desktopWhere",
      `In the desktop app, these settings are in ${menu.config}, and ${menu.restart} applies them.`,
      menu
    );
  return `${text} ${hint}`;
}

//: The desktop menu items a message sends the reader to, spelled the way the menu bar spells them.
//: The menu follows the OS language and the page follows its own setting, so a Chinese interface on
//: an English Mac quoted 「檔案 > 開啟設定檔…」 at a menu that reads "File > Open Configuration File…".
//: The shell says which language its menu is in; without that, the interface language is the guess.
const MENU_ITEMS = {
  en: { config: "File > Open Configuration File…", restart: "File > Restart Server" },
  zh: { config: "檔案 > 開啟設定檔…", restart: "檔案 > 重新啟動伺服器" },
};

function menuItems() {
  let lang = null;
  try {
    lang = sessionStorage.getItem("penumbra-menu");
  } catch {
    // blocked storage: fall through to the interface language
  }
  if (!MENU_ITEMS[lang]) lang = uiLang().startsWith("zh") ? "zh" : "en";
  return MENU_ITEMS[lang];
}

function readableError(text) {
  //: UNWRAP FIRST, then recognise. A `litellm` failure reaches the podcast and the overview as a
  //: Python exception repr with the message inside quotes and a literal two-character `\n` in it,
  //: so every test below was being run against `LMInvalidRequestError('…` rather than against the
  //: sentence, and the printed result carried the backslash-n to the reader.
  let raw = String(text || "");
  const repr = raw.trim().match(EXC_REPR);
  if (repr) raw = repr[2];
  raw = raw.replace(/\\n/g, " ").replace(/\s+/g, " ").trim();
  if (/Incomplete model output|AdapterParseError|JSONDecodeError|json_invalid|EOF while parsing|Unterminated string starting at/i.test(raw)) {
    return t("err.incompleteModel",
      "The model returned an incomplete or unreadable answer. Try a shorter request or fewer sources.");
  }
  if (/Incomplete worker response|worker output for run .* was not valid JSON/i.test(raw)) {
    return t("err.incompleteWorker", "The run ended without a complete response. Try again.");
  }
  if (NO_SERVER.test(raw.trim())) {
    return withShellHint(t(
      "err.noServer",
      "Lost contact with the Penumbra server. Check that it is still running, then try again."
    ), "restart");
  }
  if (CANCELLED_RUN.test(raw)) return t("run.wasStopped", "You stopped this one.");
  if (CANCELLED_STATUS.test(raw) && !FROM_FETCH.test(raw)) {
    return t("run.wasStopped", "You stopped this one.");
  }
  if (NO_MODEL.test(raw)) {
    // The env-var name stays — it is the actionable half, and this is a tool its reader installed.
    // The `set -a; . ./.env; set +a` incantation does not: a shell command in a chat bubble is the
    // product speaking in the terminal's voice.
    return withShellHint(t("err.noModel", "No model is configured. Set PN_MAIN_MODEL and restart the server."));
  }
  //: The subscription path runs the Claude Code on this computer, and the SDK's own message tells a
  //: developer to `npm install` it and edit PATH, which is not something to say in a chat bubble.
  if (NO_CLAUDE_CODE.test(raw)) {
    return withShellHint(t(
      "err.noClaudeCode",
      "A claude-agent-sdk model runs on your Claude subscription through Claude Code, which is not installed on this computer. Install Claude Code, run claude once in a terminal to log in, then restart the server."
    ), "restart");
  }
  //: **A setting the server cannot run with keeps its reason.** This fell to the generic 500 line
  //: below, "its log has the detail", over a log that had none: a typo in PN_FETCH_ALLOW_CIDRS, a
  //: provider the desktop app does not include or a malformed model id all read the same. The
  //: reason is the server's own sentence, in English, because it names the setting and the value.
  const misconfigured = raw.match(MISCONFIGURED);
  if (misconfigured) {
    return withShellHint(t("err.misconfigured", `A setting stops the server from running this: ${misconfigured[1]}`, {
      why: misconfigured[1],
    }));
  }
  if (CORPUS_CAP.test(raw)) {
    return withShellHint(t(
      "err.corpusCap",
      "This is more text than one run reads at once. Remove a source, or raise PN_MAX_CORPUS_CHARS and restart the server."
    ));
  }
  //: **A refusal that names its own fix must keep it.** Behind a fake-IP proxy (Clash, Surge,
  //: Mihomo) every public hostname resolves into a reserved range, so the guard refuses EVERY link,
  //: and the server's message says which setting fixes that (invariant 76). Collapsing it into the
  //: generic sentence below left a reader who could not add a single URL with no idea why.
  if (REFUSED_TARGET.test(raw) && FAKE_IP_HINT.test(raw)) {
    return withShellHint(t(
      "err.fakeIp",
      "This link resolved to a reserved address, which usually means a fake-IP proxy or VPN (Clash, Surge) is answering DNS. Set PN_FETCH_ALLOW_CIDRS to the range it uses, often 198.18.0.0/15, and restart the server."
    ));
  }
  if (REFUSED_TARGET.test(raw)) {
    return t("err.refusedTarget", "That address is not one this can fetch.");
  }
  if (RUN_TIMED_OUT.test(raw)) {
    return withShellHint(t(
      "err.runTimedOut",
      "This run hit the time limit and was stopped. If it needs longer, raise PN_RUN_TIMEOUT_SECONDS and restart the server."
    ));
  }
  if (HTML_BODY.test(raw)) {
    return t(
      "err.htmlReply",
      "The model server answered with a web page instead of a reply. A proxy or a sign-in portal is probably in the way."
    );
  }
  if (PROVIDER_DOWN.test(raw) || (fromProviderNotAUrl(raw) && UNREACHABLE.test(raw))) {
    return withShellHint(t(
      "err.providerDown",
      "The model server did not answer. Check it is running and that PN_BASE_URL points at it."
    ));
  }
  //: Only once it is NOT about a run and NOT about the provider: this sentence is about a source
  //: URL, and saying it about anything else sends the reader to check their network for a fault
  //: that is not there.
  if (UNREACHABLE.test(raw)) {
    return t("err.unreachable", "Could not reach that address.");
  }
  const size = raw.match(SIZE_REFUSED);
  if (size) {
    return t("horizon.tooBigToUpload", `That file is larger than the ${humanBytes(+size[1])} limit.`, {
      limit: humanBytes(Number(size[1])),
    });
  }
  //: **SOMEBODY ELSE'S WEB SERVER, before anything that could name a credential.** A page answering
  //: 401/403/429 is the commonest capture failure there is, and every one of those numbers also
  //: appears in a provider error. The status is the whole diagnosis here and a reader can act on it
  //: — log in, pick another URL, wait — so it is translated into what it MEANS rather than printed.
  if (FROM_FETCH.test(raw) && !fromProviderNotAUrl(raw)) {
    const status = Number((raw.match(HTTP_STATUS) || [])[1] || 0);
    if (status === 401 || status === 403) {
      return t("err.pageRefused", "That page would not let us read it. It may need a login, or it blocks automated readers.");
    }
    if (status === 404 || status === 410) {
      return t("err.pageGone", "That page is not there any more.");
    }
    if (status === 429) {
      return t("err.pageBusy", "That site asked us to slow down. Try again in a while.");
    }
    if (status >= 500) {
      return t("err.pageBroken", "That site had an error of its own. Try again later.");
    }
    //: **ANY other status, rather than the five that were named.** 402, 406, 451 and a bare 400 are
    //: ordinary paywall and bot-block answers, and each fell through to the tail and printed
    //: `fetch error for 'https://…': HTTP Error 402: PAYMENT REQUIRED` — the status code and the
    //: URL, both of which this function exists to keep off the page, on the surface that reports a
    //: failed capture. A generic sentence is worth more than a precise number nobody can act on,
    //: and the row this appears in already shows the URL.
    if (status) {
      return t("err.pageRefused", "That page would not let us read it. It may need a login, or it blocks automated readers.");
    }
  }

  //: BEFORE the generic 500 branch. A provider rejecting a key answers 401 through a route that can
  //: surface as a 500 from here, and "something went wrong on the server" would send the reader to
  //: a log to find out what their own key is doing.
  const model = (raw.match(MODEL_TAG) || [])[1] || "";
  const fromProvider = fromProviderNotAUrl(raw);
  if (fromProvider && REPLY_TOO_LONG.test(raw)) {
    return withShellHint(t("err.replyTooLong", "This model will not produce a reply as long as Penumbra asks for. Lower PN_MAX_TOKENS and restart the server."));
  }
  if (fromProvider && CONTEXT_TOO_LONG.test(raw)) {
    return t("err.contextTooLong", "The sources are longer than this model can read at once. Remove one, or use a model with a larger context.");
  }
  if (fromProvider && BAD_KEY.test(raw)) {
    return withShellHint(model
      ? t("err.badKey", `The model provider rejected the API key for ${model}. Check PN_API_KEY and restart the server.`, { model })
      : t("err.badKeyPlain", "The model provider rejected the API key. Check PN_API_KEY and restart the server."));
  }
  if (fromProvider && OVER_QUOTA.test(raw)) {
    return t("err.overQuota", "The model provider refused: rate limit or quota. Wait and try again, or check your plan.");
  }
  const missing = raw.match(MISSING_PACKAGE);
  if (missing) {
    return t("err.missingPackage",
      `Penumbra's own Python could not load ${missing[1]}. Quit and reopen the app; if it happens again, reinstall it.`,
      { name: missing[1] });
  }
  if (fromProvider && NO_SUCH_MODEL.test(raw)) {
    return withShellHint(model
      ? t("err.noSuchModel", `Your provider has no model called ${model}. Check PN_MAIN_MODEL and restart the server.`, { model })
      : t("err.noSuchModelPlain", "Your provider does not have that model. Check PN_MAIN_MODEL and restart the server."));
  }
  if (BAD_FILE_TYPE.test(raw)) {
    return t("err.badFileType", "That file type is not supported. PDF, Word, TXT and Markdown work.");
  }
  if (BAD_PDF.test(raw)) {
    return t("err.badPdf", "That PDF could not be read. It may be damaged, or not really a PDF.");
  }
  //: A LEADING status, the shape this project's own errors carry (`500: …`), not the digits
  //: anywhere. `\b500\b` matched `'code': 500` inside a provider's JSON payload and replaced a
  //: real reason with "something went wrong on the server" — sending the reader to a log that has
  //: nothing to say about their key.
  if (/(?:^|\s)500:\s/.test(raw)) {
    return t("err.serverFault", "Something went wrong on the server. Its log has the detail.");
  }
  //: Anything unrecognised keeps its SENTENCE and loses only what a reader cannot act on. The
  //: class name is stripped globally rather than at the start, because the sentence that matters is
  //: routinely nested behind one: `422: could not ingest: PdfiumError: …`.
  let cleaned = raw.replace(TRAILING_BLOB, "$1");
  // Until it stops changing, because each strip can expose the next: a class name hides a leading
  // `[vendor/model]` tag, and removing the tag can expose another class name behind it.
  for (let pass = 0; pass < 4; pass += 1) {
    const before = cleaned;
    cleaned = cleaned.replace(LEADING_NOISE, "").replace(CLASS_NAME, "").trim();
    if (cleaned === before) break;
  }
  //: **NEVER EMPTY.** Every strip above is a guess about what is noise, and a guess that eats the
  //: whole sentence leaves a blank space where the reason was - which is strictly worse than the
  //: raw text it was trying to improve on. That is not hypothetical: the previous `TRAILING_BLOB`
  //: returned "" for two of the commonest provider failures, and the page rendered an error toast
  //: whose only content was its own dismiss button.
  return cleaned || raw;
}

function humanBytes(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.round(n / 1e3)} KB`;
}

//: `action` is one button beside the text, such as Undo; pressing it runs it and closes the notice.
function notify(message, { tone = "bad", timeout = 0, action = null } = {}) {
  const host = document.getElementById("notices");
  if (!host || !message) return;
  const note = elt("div", `notice notice-${tone}`);
  note.appendChild(elt("span", "notice-text", readableError(message)));
  if (action) {
    const act = elt("button", "notice-action", action.label);
    act.type = "button";
    act.addEventListener("click", () => {
      note.remove();
      action.run();
    });
    note.appendChild(act);
  }
  const close = elt("button", "notice-close", "\u2715");
  close.type = "button";
  close.setAttribute("aria-label", t("app.dismiss", "Dismiss"));
  close.addEventListener("click", () => note.remove());
  note.appendChild(close);
  host.appendChild(note);
  const life = timeout || (tone === "bad" ? 0 : 6000);
  if (life) setTimeout(() => note.remove(), life);
}

//: A real confirm, on the modal machinery above, so it inherits the focus handling and the inert
//: background rather than reimplementing them. Returns a promise, so every call site keeps the
//: shape it had with `confirm()` and only gains an `await`.
function confirmAction(message) {
  return chooseAction(message).then((answer) => answer === "yes");
}

//: The confirm dialog, with an optional second, milder choice (`alt`) between Cancel and the
//: destructive button. Resolves "yes", "alt" or null (Cancel or Escape).
function chooseAction(message, { yes: yesLabel, alt: altLabel } = {}) {
  return new Promise((resolve) => {
    const overlay = document.getElementById("confirm-overlay");
    const yes = document.getElementById("confirm-yes");
    const alt = document.getElementById("confirm-alt");
    const no = document.getElementById("confirm-no");
    document.getElementById("confirm-text").textContent = message;
    yes.textContent = yesLabel || t("app.confirm", "Delete");
    alt.textContent = altLabel || "";
    alt.hidden = !altLabel;
    const settle = (answer) => {
      yes.removeEventListener("click", onYes);
      alt.removeEventListener("click", onAlt);
      no.removeEventListener("click", onNo);
      overlay.removeEventListener("keydown", onKey);
      closeModal(overlay);
      alt.hidden = true;
      yes.textContent = t("app.confirm", "Delete");
      resolve(answer);
    };
    const onYes = () => settle("yes");
    const onAlt = () => settle("alt");
    const onNo = () => settle(null);
    // Escape is "no". A destructive confirm that treats an interrupted gesture as consent is the
    // one dialog where the default must be the safe answer.
    const onKey = (event) => {
      if (event.key === "Escape") settle(null);
    };
    yes.addEventListener("click", onYes);
    alt.addEventListener("click", onAlt);
    no.addEventListener("click", onNo);
    overlay.addEventListener("keydown", onKey);
    openModal(overlay);
    // Focus lands on CANCEL, not on the destructive button, so a stray Enter cannot delete.
    no.focus({ preventScroll: true });
  });
}

let modalReturnFocus = null;
let modalInerted = [];

//: SIBLINGS, walking up - not the app shell. The first version set `.layout.inert = true`, and the
//: overlays live INSIDE `.layout`, so it made the dialog inert along with everything else: focus
//: fell to `<body>` and ten Tabs landed nowhere at all. Measured, not reasoned about; `inert` is
//: inherited by descendants, which is exactly what makes it the right tool and exactly what makes
//: "mark the ancestor" wrong.
//:
//: Every sibling at every level from the overlay up to `<body>` is marked, which leaves precisely
//: the overlay's own ancestor chain live. Remembered in a list so closing restores exactly what was
//: changed, rather than clearing `inert` from something that had it for another reason.
//: **Two siblings are NOT "the page behind", and inerting them broke things the overlay itself
//: needs.**
//:
//: `#notices` is where every toast lands. Inerted, a toast raised FROM a dialog is unreachable and
//: unannounced: its ✕ is dead (a click passes straight through to the dialog behind it) and a
//: screen reader never hears it, because `inert` removes the subtree from the accessibility tree
//: as well as from hit-testing. `notify` defaults to `tone: "bad"` with `life = 0`, so such a toast
//: never auto-dismisses either — it sits there, unreadable and undismissable, until the dialog
//: closes. `settings.saveFailed` is the only error the Settings dialog can raise and it takes
//: exactly that path.
//:
//: A panel's own BACKDROP is the other: `.traj-backdrop` carries `pointer-events: auto` and a
//: `closeTrajectory` click listener, and `inert` removes it from hit-testing — so click-outside-to-
//: close, which worked before focus management was added, silently stopped working while the CSS
//: and the listener both still promised it. Escape and ✕ still closed it, which is exactly why
//: nothing noticed.
//:
//: Neither is reachable by Tab, so sparing them gives back nothing the trap is for.
const ALWAYS_LIVE = "#notices";

function inertEverythingExcept(overlay, keep = []) {
  const spared = new Set([...document.querySelectorAll(ALWAYS_LIVE), ...keep].filter(Boolean));
  const touched = [];
  for (let node = overlay; node && node !== document.body; node = node.parentElement) {
    for (const sibling of node.parentElement ? node.parentElement.children : []) {
      if (sibling !== node && !sibling.inert && !spared.has(sibling)) {
        sibling.inert = true;
        touched.push(sibling);
      }
    }
  }
  return touched;
}

function openModal(overlay) {
  modalReturnFocus = document.activeElement;
  overlay.hidden = false;
  modalInerted = inertEverythingExcept(overlay);
  overlay.addEventListener("keydown", overlay._trap || (overlay._trap = (e) => trapTab(overlay, e)));
  // The first thing inside, so the reader is where the dialog is. Preferring a real control over
  // the close button, so Tab does not start at "leave" - and falling back to the dialog itself,
  // which carries `tabindex="-1"` for exactly this case (a body that has not loaded yet).
  const focusable = overlay.querySelector(
    "input, select, textarea, button:not(.modal-close), [tabindex]:not([tabindex='-1'])"
  );
  const target = focusable || overlay.querySelector(".modal-close") || overlay.querySelector(".modal");
  if (target) target.focus({ preventScroll: true });
}

//: Tab WRAPS at the dialog's edges. `inert` on everything outside keeps focus off the page, but it
//: does not close the cycle: tabbing past the last control inside still lands on the document for
//: one press, with no visible focus anywhere, before the browser comes back round. A reviewer
//: counted it at press 13 of a 22-press sweep. One press of nothing is small, and it is exactly the
//: kind of small that makes a dialog feel unfinished.
function trapTab(overlay, event) {
  if (event.key !== "Tab") return;
  const focusable = [...overlay.querySelectorAll(
    "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), " +
    "textarea:not([disabled]), [tabindex]:not([tabindex='-1'])"
  )].filter((el) => el.offsetParent !== null || el === document.activeElement);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function closeModal(overlay) {
  overlay.hidden = true;
  modalInerted.forEach((el) => {
    el.inert = false;
  });
  modalInerted = [];
  if (modalReturnFocus && typeof modalReturnFocus.focus === "function") {
    modalReturnFocus.focus({ preventScroll: true });
  }
  modalReturnFocus = null;
}

//: The fetch-and-render half, separated from the OPEN half. Re-rendering after an interface-language
//: change used to be done by clicking `#settings-open` again, which re-ran `openModal` on an already
//: open dialog: it re-recorded `modalReturnFocus` as the control it was about to destroy, re-inerted
//: everything, and left focus on `<body>`. Reloading is not opening.
async function loadSettings() {
  const body = document.getElementById("settings-body");
  body.textContent = t("cite.loading", "Loading…");
  try {
    // Fetched alongside the settings themselves, and tolerated failing: a row with no choices
    // falls back to free text, so a page that cannot reach this still works.
    settingsChoices = await api("/settings/choices").catch(() => ({}));
    const listed = await api("/orbits").catch(() => ({ orbits: [] }));
    settingsOrbits = (listed.orbits || []).map((o) => ({
      slug: o.slug,
      label: o.title || o.derived_title || t("app.untitled", "Untitled orbit"),
    }));
    renderSettings(await api("/settings"));
  } catch (err) {
    body.textContent = "";
    body.appendChild(failureBlock(t("settings.loadFailed", "Settings did not load"), err.message));
  }
}

//: Export everything as one zip (`GET /data/export`), handed to the browser as a download, which the
//: desktop shell saves to Downloads and reveals.
async function exportEverything(button) {
  const label = button.textContent;
  button.disabled = true;
  button.textContent = t("settings.exporting", "Exporting\u2026");
  try {
    const blob = await api("/data/export", { asBlob: true });
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `penumbra-export-${stamp}.zip`;
    link.click();
    // Revoked a moment later: revoking at once can cancel the download in WebKit.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify(t("settings.exported", "The export is downloading."), { tone: "good", timeout: 3000 });
  } catch (err) {
    notify(readableError(err.message));
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

//: Clear everything, from the settings page, through its own warning panel (`#wipe-overlay`): what
//: goes, with counts, what stays, and a button that stays off until the reader types the words
//: shown. The settings dialog closes first, because a dialog stacked on an open one takes over its
//: record of what it made inert and closing the pair would leave the page behind them unusable.
//: Cancelling goes back to settings.
async function clearEverything() {
  document.getElementById("settings-close").click();
  const overlay = document.getElementById("wipe-overlay");
  const input = document.getElementById("wipe-input");
  const go = document.getElementById("wipe-go");
  const error = document.getElementById("wipe-error");
  const words = t("wipe.words", "clear everything");
  document.getElementById("wipe-body").textContent = t("wipe.body",
    "This deletes everything Penumbra holds for you, and nothing can restore it. To keep a copy, use Export everything in Settings first.");
  const goes = document.getElementById("wipe-goes");
  // The list says what goes; the numbers arrive after the panel is open, so a slow reply never leaves
  // the page with no dialog showing.
  const paintGoes = (orbits, captures) => {
    goes.textContent = "";
    [
      orbits === null ? t("wipe.orbitsAll", "Every orbit, with its sources, notes, conversation, overview and audio")
        : t("wipe.orbits", `${orbits} orbit${orbits === 1 ? "" : "s"}, with their sources, notes, conversations, overviews and audio`, { n: orbits }),
      captures === null ? t("wipe.capturesAll", "Every capture in the Horizon, with its text and summary")
        : t("wipe.captures", `${captures} capture${captures === 1 ? "" : "s"} in the Horizon, with their text and summaries`, { n: captures }),
      t("wipe.rest", "Every ask, alias and removal record, and every run's trace"),
    ].forEach((line) => goes.appendChild(elt("li", "", line)));
  };
  paintGoes(null, null);
  // The words as a node of their own, never interpolated into markup.
  const label = document.getElementById("wipe-label");
  label.textContent = "";
  const parts = t("wipe.label", "Type \u0000 to confirm", { words: "\u0000" }).split("\u0000");
  label.append(parts[0] || "", elt("code", "wipe-words", words), parts[1] || "");
  input.value = "";
  go.disabled = true;
  go.textContent = t("wipe.go", "Clear everything");
  error.hidden = true;
  delete go.dataset.working;
  document.getElementById("wipe-cancel").disabled = false;
  openModal(overlay);
  input.focus({ preventScroll: true });
  const [orbits, captures] = await Promise.all([
    api("/orbits").then((r) => (r.orbits || []).length).catch(() => null),
    api("/horizon?limit=1").then((r) => r.total).catch(() => null),
  ]);
  if (!overlay.hidden) paintGoes(orbits, captures);
}

function initWipe() {
  const overlay = document.getElementById("wipe-overlay");
  const input = document.getElementById("wipe-input");
  const go = document.getElementById("wipe-go");
  const error = document.getElementById("wipe-error");
  const matches = () => input.value.trim() === t("wipe.words", "clear everything");
  const cancel = () => {
    closeModal(overlay);
    document.getElementById("settings-open").click();
  };
  input.addEventListener("input", () => {
    go.disabled = !matches();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229 && matches()) go.click();
  });
  document.getElementById("wipe-cancel").addEventListener("click", cancel);
  overlay.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !go.dataset.working) cancel();
  });
  go.addEventListener("click", async () => {
    if (!matches()) return;
    go.disabled = true;
    go.dataset.working = "1";
    go.textContent = t("wipe.working", "Clearing\u2026");
    let cleared;
    try {
      cleared = await api("/data/clear", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The API's own guard words, fixed in English whatever the reader typed.
        body: JSON.stringify({ confirm: "clear everything" }),
      });
    } catch (err) {
      error.textContent = readableError(err.message);
      error.hidden = false;
      go.disabled = false;
      go.textContent = t("wipe.go", "Clear everything");
      delete go.dataset.working;
      return;
    }
    // The panel stays up, both buttons off, until the page starts again: every view and cache on
    // it describes what is gone, so it reloads from the Horizon rather than repainting each one.
    document.getElementById("wipe-cancel").disabled = true;
    go.textContent = t("settings.cleared",
      `Cleared ${cleared.orbits} orbit${cleared.orbits === 1 ? "" : "s"} and ${cleared.captures} capture${cleared.captures === 1 ? "" : "s"}.`,
      { orbits: cleared.orbits, captures: cleared.captures });
    syncAddressBar("", { replace: true });
    setTimeout(() => window.location.reload(), 600);
  });
}

function initSettings() {
  const overlay = document.getElementById("settings-overlay");
  const close = () => {
    // **The draft dies with the dialog.** `settingsDraft` is cleared inside `renderSettings`, which
    // is skipped when the reload fetch throws — so a draft could survive a failed reload, be
    // re-applied on the NEXT open and then saved, flipping `auto_distil` (the setting that decides
    // whether captures spend money) to a value the reader had abandoned. Narrow, and the fix is one
    // line at the only boundary that always runs.
    settingsDraft = null;
    closeModal(overlay);
  };

  document.getElementById("settings-open").addEventListener("click", async () => {
    closeSourceViewer(); // one overlay at a time — both carry z-index 1000, so DOM order would decide
    openModal(overlay);
    await loadSettings();
  });
  document.getElementById("settings-close").addEventListener("click", close);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) close();
  });
  // The source viewer's Escape handler is its own; without this one Escape would close that and
  // leave this open.
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !overlay.hidden) close();
  });
}

//: The key: every mark the product draws, grouped by WHERE it is drawn, because a reader arrives
//: having seen a mark somewhere and needs to find that somewhere. Each sample builds the real
//: element with its real class (a map dot, a graph pill, a citation), so the key is painted by the
//: same CSS as the screen; a key that drew its own copy would be a second implementation and drift.
function marksGroups() {
  const mac = /Mac/.test(navigator.platform || navigator.userAgent || "");
  const mod = mac ? "⌘" : "Ctrl ";
  // A small SVG canvas centred on its origin, for the marks that only exist inside the map or graph.
  const canvas = (w, h, draw) => () => {
    const svg = svgEl("svg", { viewBox: `${-w / 2} ${-h / 2} ${w} ${h}`, width: w, height: h, "aria-hidden": "true" }, "marks-svg");
    draw(svg);
    return svg;
  };
  const dot = (cls) => canvas(18, 18, (svg) => svg.appendChild(svgEl("circle", { r: 4.5 }, cls)));
  const line = (cls, style = "") => canvas(64, 18, (svg) => {
    const l = svgEl("line", { x1: -28, y1: 0, x2: 28, y2: 0 }, cls);
    if (style) l.setAttribute("style", style);
    svg.appendChild(l);
  });
  const hue = (el, h) => {
    el.style.setProperty("--hue", String(h));
    return el;
  };
  const chip = (tag, cls, text, extra) => () => {
    const el = elt(tag, cls, text);
    if (extra) extra(el);
    return el;
  };
  // The list's chips are styled as buttons inside `.node-chips`, so they are shown in that context;
  // taken out of the tab order, since a sample is not a control.
  const nodeChip = (cls, text) => () => {
    const row = elt("span", "node-chips");
    const el = cls === "node-tag" ? tagMark(text.replace(/^#/, ""), elt("button", cls))
      : elt("button", cls === "node-orbit" ? "mark mark-orbit" : cls, text);
    el.type = "button";
    el.tabIndex = -1;
    row.appendChild(el);
    return row;
  };
  const keys = (...caps) => () => {
    const box = elt("span", "marks-keys");
    caps.forEach((cap) => box.appendChild(elt("kbd", "keycap", cap)));
    return box;
  };
  return [
    {
      id: "map",
      title: t("marks.g.map", "The star map"),
      note: t("marks.g.mapNote", "Each orbit is a planet, circling the Horizon at the centre."),
      rows: [
        [canvas(40, 40, (svg) => {
          drawWorld(svg, 12, planetSurface(12, stableHash("planet:marks")), "marks-clip");
          svg.appendChild(svgEl("circle", { r: 12 }, "map-planet-rim"));
        }), t("marks.map.planet", "An orbit. Its look comes from its name, so it is the same planet every visit. A new orbit takes the next free place outward; drag a planet to put it on another ring or elsewhere on its own.")],
        [dot("map-dot is-done"), t("marks.map.moon", "A capture in that orbit, one moon each. Point at it for its name, click it to open it, drag it onto another planet to move it there.")],
        [canvas(40, 40, (svg) => {
          svg.appendChild(svgEl("circle", { r: 14 }, "map-hole-rim"));
          svg.appendChild(svgEl("circle", { r: 13 }, "map-hole-core"));
        }), t("marks.map.hole", "The Horizon, where every capture lands first. The dots circling it are in no orbit yet; click it to list them.")],
        [line("map-bridge is-rest"), t("marks.map.rest", "Two orbits mention the same name. At rest each planet shows only its strongest link.")],
        [line("map-bridge is-lit", "--w: 2px"), t("marks.map.lit", "Pointing at a planet lights all its links, thicker for more names they share. Click a link to see what each side says.")],
        [canvas(18, 18, (svg) => svg.appendChild(svgEl("circle", { r: 2.4 }, "map-planet-linkmark"))),
          t("marks.map.linkmark", "From 15 planets up no link is drawn at rest, and this mark says a planet has some.")],
        [chip("span", "lens", "#nasa", (el) => el.appendChild(elt("span", "lens-count", "5"))),
          t("marks.map.lens", "A tag and how many captures carry it. Pressing it lights those captures and dims the rest; press several to combine them.")],
      ],
    },
    {
      id: "state",
      title: t("marks.g.state", "Where a capture stands"),
      note: t("marks.g.stateNote", "The moons on the map and the dots in the list use the same colours."),
      rows: [
        [dot("map-dot is-done"), t("marks.state.done", "Summarised: it has a summary, tags and mentions.")],
        [dot("map-dot"), t("marks.state.pending", "Not summarised yet. Its text is kept and readable; a summary pass adds the rest.")],
        [dot("map-dot is-busy"), t("marks.state.busy", "Being read or summarised now.")],
        [dot("map-dot is-failed"), t("marks.state.failed", "It could not be read or summarised. Open it to see why and try again.")],
        [dot("map-dot is-local"), t("marks.state.local", "Added inside an orbit and not yet recorded in the Horizon; the next start records it.")],
      ],
    },
    {
      id: "graph",
      title: t("marks.g.graph", "An orbit's knowledge graph"),
      note: t("marks.g.graphNote", "Inside an orbit: its captures, and what they talk about."),
      rows: [
        [canvas(56, 34, (svg) => {
          const g = hue(svgEl("g", {}, "graph-region"), GRAPH_HUES[1]);
          g.appendChild(svgEl("rect", { x: -24, y: -13, width: 48, height: 26, rx: 13 }, "graph-region-shape"));
          svg.appendChild(g);
        }), t("marks.graph.region", "A tag. The coloured area gathers the captures that carry it, and its name presses the tag.")],
        [canvas(18, 18, (svg) => {
          const g = hue(svgEl("g", {}, "graph-cap"), GRAPH_HUES[1]);
          g.appendChild(svgEl("circle", { r: GRAPH_CAPTURE_R }, "graph-cap-body"));
          svg.appendChild(g);
        }), t("marks.graph.capture", "A capture, in its tag's colour. Press it for its summary, what it names and what relates to it.")],
        [canvas(92, 24, (svg) => {
          const g = svgEl("g", {}, "graph-entity");
          g.appendChild(svgEl("rect", { x: -44, y: -11, width: 88, height: 22, rx: 5 }, "graph-entity-body"));
          g.appendChild(svgText(-34, 0, t("marks.graph.entityName", "Kuiper belt"), "graph-entity-label"));
          g.appendChild(svgText(36, 0, "3", "graph-entity-count"));
          svg.appendChild(g);
        }), t("marks.graph.entity", "A mention: a person, place or idea that two or more captures name, with how many. Click it to light them.")],
        [line("graph-link"), t("marks.graph.link", "This capture mentions that name.")],
        [line("graph-similar"), t("marks.graph.similar", "Close in content, from local relations, which are downloaded in Settings.")],
      ],
    },
    {
      id: "list",
      title: t("marks.g.list", "The list"),
      note: t("marks.g.listNote", "Everything kept, newest first, with removals where they happened."),
      rows: [
        [nodeChip("node-orbit", t("marks.list.orbitName", "Reading")), t("marks.list.orbit", "An orbit it is filed in. Click it to go there.")],
        [() => mentionMark("YARA"), t("marks.list.mention", "A name the capture mentions. Captures and orbits that mention the same name are linked.")],
        [() => elt("span", "mark mark-add", t("pick.add", "+ Orbit")), t("marks.list.add", "Adds a tag or files it into another orbit.")],
        [nodeChip("node-tag", "#focus"), t("marks.list.tag", "A tag. Click it to find everything carrying it.")],
        [nodeChip("node-more", "+3"), t("marks.list.more", "More tags than fit. Click it to show them all.")],
        [chip("span", "node-removed-badge", t("find.removedBadge", "Removed")), t("marks.list.removed", "A removal, kept at the moment it happened, saying which orbits it was taken out of too.")],
        [chip("span", "todo-tag", t("map.todoLeftTag", "waiting for a second")), t("marks.list.waiting", "On the waiting card: automatic filing found no orbit for it, and waits for a second capture on the same subject before opening one.")],
      ],
    },
    {
      id: "answers",
      title: t("marks.g.answers", "Answers and citations"),
      note: t("marks.g.answersNote", "Each cited claim in an answer points at a place in a source, and that place is checked."),
      rows: [
        [chip("span", "citation", t("marks.cite.claim", "a claim"), (el) => { el.dataset.reference = "1"; }),
          t("marks.cite.ok", "A cited claim. The number matches a row in the references under the answer; point at it to see how far the claim runs.")],
        [chip("span", "citation is-unverified", t("marks.cite.claim", "a claim"), (el) => { el.dataset.reference = "2"; }),
          t("marks.cite.bad", "The place it points at is not in the source. A check confirms that the place exists, never that the words are faithful to it.")],
        [chip("span", "reference-number", "1"), t("marks.cite.ref", "A row in the references. Open it to read the passage.")],
        [chip("span", "ref-card-unverified", t("cite.unverifiedShort", "unverified")), t("marks.cite.refBad", "That reference did not check out.")],
      ],
    },
    {
      id: "keys",
      title: t("marks.g.keys", "Keys"),
      note: t("marks.g.keysNote", "Shortcuts that work anywhere in the workspace."),
      rows: [
        [keys(`${mod}K`), t("marks.keys.k", "Go to the field this screen is for: capturing on the Horizon, asking in an orbit.")],
        [keys(`${mod}F`), t("marks.keys.f", "Find something kept.")],
        [keys(`${mod},`), t("marks.keys.settings", "Settings.")],
        [keys("/"), t("marks.keys.slash", "At the start of a question, choose what it asks about.")],
        [keys("+", "−", "0"), t("marks.keys.zoom", "On the map: zoom in, zoom out, back to the whole view.")],
        [keys("←", "→", "↓", "↑"), t("marks.keys.arrows",
          "On the map: step from planet to planet, go into a planet's moons and step between them, back to the planet.")],
        [keys("↑", "↓"), t("marks.keys.listArrows", "In the list: the previous or the next capture, its card opened beside it.")],
        [keys("Esc"), t("marks.keys.esc", "Close what is open.")],
      ],
    },
  ];
}

function renderMarks() {
  const body = document.getElementById("marks-body");
  const nav = document.getElementById("marks-nav");
  body.textContent = "";
  nav.textContent = "";
  for (const group of marksGroups()) {
    const section = elt("section", "marks-group");
    section.id = `marks-${group.id}`;
    section.appendChild(elt("h2", "marks-group-title", group.title));
    section.appendChild(elt("p", "marks-group-note", group.note));
    const rows = elt("dl", "marks-rows");
    for (const [sample, text] of group.rows) {
      const dt = elt("dt", "marks-sample");
      dt.appendChild(sample());
      rows.appendChild(dt);
      rows.appendChild(elt("dd", "marks-text", text));
    }
    section.appendChild(rows);
    body.appendChild(section);
    const jump = elt("button", "marks-jump", group.title);
    jump.type = "button";
    jump.addEventListener("click", () => section.scrollIntoView({ block: "start", behavior: "smooth" }));
    nav.appendChild(jump);
  }
}

function initMarks() {
  const overlay = document.getElementById("marks-overlay");
  const close = () => closeModal(overlay);
  document.getElementById("marks-open").addEventListener("click", () => {
    closeSourceViewer(); // one overlay at a time, as settings does
    // Built before it is shown, so the dialog opens at its real size.
    renderMarks();
    openModal(overlay);
    document.getElementById("marks-body").scrollTop = 0;
  });
  document.getElementById("marks-close").addEventListener("click", close);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) close();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !overlay.hidden) close();
  });
}

function initOrbitTitle() {
  const el = document.getElementById("orbit-title");
  const button = document.getElementById("orbit-current");
  // The header says whether the orbit you are LOOKING at is busy; the picker says which of the
  // others are. Between them "where is that generation I started" has an answer.
  const runDot = document.getElementById("orbit-run-dot");
  store.on("orbit:switched", syncRunGuards);
  store.on("runs:changed", () => {
    runDot.hidden = !activeRuns.has(state.orbitId);
    const menu = document.getElementById("orbit-menu");
    if (!menu.hidden) refreshOrbitList();
  });
  store.on("orbit:titled", ({ title, orbitId }) => {
    // textContent, never innerHTML - a title is model-authored text derived from source content
    // a prompt-injected source could influence (AGENTS.md invariants 6 and 29).
    //
    // The same CUT the picker row uses (`firstClause`), not the same RAW value. The old comment
    // here claimed they matched; they did not, and the difference was the biggest label on the
    // screen. No width cap: the header has room a 13rem rail does not, so the only thing removed is
    // the server's 60-character slice ending mid-word. The untruncated value goes on `title=`.
    const shown = title || firstClause(state.derivedTitle);
    el.textContent = orbitId
      ? shown || t("app.untitled", "Untitled orbit")
      : t("app.noOrbit", "No orbit yet");
    const full = title || state.derivedTitle || "";
    if (orbitId && full && full !== shown) el.title = full;
    else el.removeAttribute("title");
    if (document.body.dataset.view === "orbit") syncDocumentTitle(orbitId);
  });
}

function initOrbitSwitch() {
  const button = document.getElementById("orbit-current");
  const menu = document.getElementById("orbit-menu");

  button.addEventListener("click", (event) => {
    event.stopPropagation();
    const opening = menu.hidden;
    menu.hidden = !opening;
    button.setAttribute("aria-expanded", String(opening));
    if (opening) refreshOrbitList(); // always fresh: titles change, orbits appear
  });

  // Click-away and Escape both close it. Without these the panel stays open over the workspace and
  // the only way out is clicking the button again, which reads as broken.
  document.addEventListener("click", (event) => {
    if (!menu.hidden && !menu.contains(event.target)) closeOrbitMenu();
  });
  document.addEventListener("keydown", (event) => {
    //: Escape ALWAYS returns focus to the trigger, even when the reader had tabbed back out of the
    //: list: they pressed a key to dismiss this thing, so they are still here.
    if (event.key === "Escape" && !menu.hidden) closeOrbitMenu({ restoreFocus: true });
  });

  // **The wordmark is HOME.** It was labelled "Start a new orbit" and called
  // `resetToNewOrbit()`, which clears orbit state and never switches the view - so from the
  // Horizon it did nothing at all, and from an orbit it EMPTIED the orbit you were looking at
  // while leaving its id in the address bar. It is also the first tab stop. Starting an orbit
  // already has its own place, at the foot of the facet rail.
  // The Sources pane's file control, driven the way the Horizon's is.
  const sourceFile = document.getElementById("source-file");
  const sourcePick = document.getElementById("source-file-pick");
  if (sourceFile && sourcePick) {
    sourcePick.addEventListener("click", () => sourceFile.click());
    sourceFile.addEventListener("change", () => {
      // The chosen name, because a hidden input tells the reader nothing about what they picked.
      document.getElementById("source-file-name").textContent =
        sourceFile.files?.[0]?.name || "";
    });
  }

  // Home is the star map, not whichever Horizon view was last on screen: the list is a way of
  // reading the Horizon, the map is where the app starts.
  document.getElementById("new-orbit").addEventListener("click", () => {
    closeOrbitMenu();
    try {
      localStorage.setItem(MODE_KEYS.horizon, "map");
    } catch {
      /* storage blocked: the map is the default anyway */
    }
    showHorizon();
  });

  refreshOrbitList();
}

// Bumped by EVERY orbit switch (open or reset). Async renders that resolve after a switch must
// check it and drop their result: an independent review found three that didn't, and the new
// one-click wordmark made them trivially reachable — asking a question then switching had the
// answer's follow-up GET build `/orbits/null`, render `(error) 404 … 'null'` into the fresh
// blank orbit and kill the placeholder; the Guide fetch cached the OLD orbit's artifact
// UNDER the new one (so it reappeared on every later tab switch); and the podcast rendered the old
// episode after clearPlayer() had already run. The existing per-fetch guards (sourceViewerAbort,
// detailArea._requestToken) only protect against a newer request of the SAME kind, not against the
// orbit changing underneath.
let orbitGeneration = 0;

// A blank slate: no orbit selected, every panel cleared. Deliberately does NOT invent an id —
// `state.orbitId` stays null until the user names one (or, once auto-naming lands, until the
// first source is added), and every mutating call already refuses to run without one.

// --- Sources panel --------------------------------------------------------------------------------

// Built with createElement/textContent throughout, never innerHTML — `source.origin` is an
// ingested URL/path and, in principle, `source.flags` could one day carry excerpted source text
// (today's injection_scan.py flags don't, but nothing enforces that staying true), so nothing here
// assumes any of it is safe to treat as markup.
// A URL, shortened to what identifies it at a glance once the title is carrying the meaning.
function prettyOrigin(origin) {
  // Pasted text carries `pasted:{first 60 chars} #{hash}` as its origin. Rendered raw, a source row
  // read `pasted:Christopher Alexander, A Pattern Language: each pattern desc #8fe0a5cd` - a
  // sentence cut mid-word with a hash on the end. The Horizon already solved this; the same helper is
  // used here rather than a second one, so the two surfaces cannot drift apart.
  if (origin.startsWith("pasted:")) return pastedExcerpt(origin);
  try {
    const url = new URL(origin);
    const path = url.pathname === "/" ? "" : url.pathname;
    return url.hostname.replace(/^www\./, "") + path;
  } catch {
    return origin;
  }
}

function renderSourceItem(source) {
  const li = document.createElement("li");
  li.className = "source-item";
  // A DRAG THAT SELECTED SOMETHING WAS NEVER A PRESS. Same guard the Horizon row uses, and it is
  // what lets the whole row stay clickable while the description below stays selectable.
  li.addEventListener("click", (event) => {
    if (event.target.closest("button, a")) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    showSourceViewer(source.id, null, null);
  });

  //: **THE HEAD IS A REAL BUTTON**, because the row was a bare `<li>` with a click handler: the
  //: only focusable control in it was the destructive ✕, so a keyboard user could DELETE a source
  //: and had no way at all to OPEN one. Two sibling rows had already been given a real control for
  //: exactly this reason - `.node-open` in the Horizon and `.ref-card-head` in the references - and
  //: this is the third row of the same kind, still unfixed. It reaches
  //: `GET /orbits/{id}/sources/{source_id}`, one of the three deliberate whole-document
  //: exposures (invariant 31), so "you can see it with a mouse" is the whole feature.
  //:
  //: The kicker, the title and the origin go INSIDE it - they are the row's identity, a few words
  //: each. `.src-description` and `.src-flags` stay outside, because a three-line description is
  //: prose a reader may want to select, which is the trap the Horizon's own comment records.
  const open = document.createElement("button");
  open.type = "button";
  open.className = "src-open";
  // Named by the source, not by "open": a rail of rows each announcing "Open" tells a screen-reader
  // user nothing about which one they are on.
  open.setAttribute(
    "aria-label",
    t("sources.open", `Open ${sourceDisplayName(source)}`, { name: sourceDisplayName(source) })
  );
  open.addEventListener("click", () => showSourceViewer(source.id, null, null));
  li.appendChild(open);

  const kind = document.createElement("div");
  kind.className = "src-kind";
  kind.textContent = kindLabel(source.kind);
  open.appendChild(kind);

  // A PREVIEW CARD when the page told us what it is: its own title, a line of its own description,
  // and its site name. Falls back to the bare origin, which is all a pasted-text or file source
  // has. Every value goes in through `textContent` — a page controls its own `<meta>` tags, so this
  // is attacker-influenceable display text (invariants 6 and 29), and it is never citable: the
  // corpus is built from `blocks` alone. Deliberately NO image: rendering `og:image` would make the
  // reader's browser fetch a URL the page author chose, handing that third party an IP and a
  // request to log, for a thumbnail.
  const preview = source.preview || {};
  if (preview.title) {
    const heading = document.createElement("div");
    heading.className = "src-title";
    heading.textContent = preview.title;
    //: Clamped to two lines, so the full title has to be reachable somehow. A NATIVE `title`, for
    //: the reason the facet rail gives: invariant 54 is about a tooltip host that clips its own
    //: tooltip, and this rail is exactly such a host (`overflow-y: auto`); the browser's own is not
    //: inside the scroller.
    heading.title = preview.title;
    open.appendChild(heading);
  }

  const origin = document.createElement("div");
  origin.className = "src-origin";
  // ALWAYS through the helper, not only when a preview happened to be scraped. The raw form was
  // reaching the panel on exactly the sources that have no preview: pasted text and local files.
  origin.textContent = prettyOrigin(source.origin);
  open.appendChild(origin);

  if (preview.description) {
    const description = document.createElement("div");
    description.className = "src-description";
    description.textContent = preview.description;
    li.appendChild(description);
  }

  if (source.flags && source.flags.length) {
    const flags = document.createElement("div");
    flags.className = "src-flags";
    // The flag is advisory and gates nothing (invariant 6), so it says what was seen and — via the
    // tooltip — what that means. It used to print the raw regex, which a user reasonably asked
    // about; a warning nobody can act on teaches people to ignore the ones that matter.
    flags.textContent = `\u26a0 ${source.flags.map(readableFlag).join(", ")}`;
    flags.dataset.tip = t(
      "sources.flagHelp",
      "Found in this source's own text, not in your question. It is not blocked and answers can still cite it. This is a heads-up that the source contains something that looks like an instruction to a model."
    );
    li.appendChild(flags);
  }

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "src-remove";
  remove.textContent = "\u2715\ufe0e";
  remove.dataset.tip = t("sources.remove", "Remove this source");
  remove.addEventListener("click", async (event) => {
    // The row itself opens the source viewer; without this the remove click would do both.
    event.stopPropagation();
    const ok = await confirmAction(
      // `sourceDisplayName`, not the raw origin: the list row two pixels away already shows the
      // readable name, and the dialog was printing `pasted:The note says ... #32c5d6b2`.
      t("sources.removeConfirm", `Remove "${sourceDisplayName(source)}" from this orbit?`, {
        origin: sourceDisplayName(source),
      })
    );
    if (!ok) return;
    remove.disabled = true;
    try {
      const orbit = await api(
        `/orbits/${encodeURIComponent(state.orbitId)}/sources/${encodeURIComponent(source.id)}`,
        { method: "DELETE" }
      );
      state.sources = orbit.sources;
      state.overview = orbit.overview || null;
      state.podcast = orbit.podcast || null;
      //: The TURNS too: the server re-verified every saved citation against the smaller corpus,
      //: and a turn still holding the old `verified: true` rendered — and Copied, and Exported —
      //: a citation to the removed source as checked. `chat:rerender` carries a running question
      //: (invariant 60); the podcast is re-stamped by `refreshReferenceView` rather than rebuilt,
      //: because rebuilding it would interrupt playback.
      state.turns = orbit.turns;
      // `sources:changed` is what marks the overview and podcast stale and re-offers the Guide
      // tabs — removing a source moves the corpus exactly as adding one does.
      store.emit("sources:changed", { sources: state.sources });
      store.emit("chat:rerender", {});
      renderChatOverview();
      refreshReferenceView();
    } catch (err) {
      remove.disabled = false;
      notify(t("err.removeSource", `Could not remove source: ${err.message}`, { message: err.message }));
    }
  });
  li.appendChild(remove);

  return li;
}

//: **A button that does nothing when pressed is a button that lied.** Add source and Add note both
//: returned silently on an empty field - no request, no notice, no disabled state - while the two
//: fields beside them, `#capture-send` and `#ask-submit`, correctly disable themselves. Two of four
//: doing it is the shape this project keeps finding.
//:
//: Which field counts depends on the open TAB, so this is re-run on a tab switch as well as on
//: typing. The file tab is satisfied by a chosen file, not by text.
function syncAddSourceSubmit() {
  const form = document.getElementById("add-source-form");
  if (!form) return;
  const tab = document.querySelector("#source-kind-tabs .tab.is-active");
  const kind = tab ? tab.dataset.kind : "url";
  const filled =
    kind === "file"
      ? !!(document.getElementById("source-file").files || []).length
      : !!(document.getElementById(kind === "url" ? "source-url" : "source-text").value || "").trim();
  const submit = form.querySelector("button[type=submit]");
  // Never re-enable mid-submit: `Adding…` disables it and the finally clause owns it from there.
  if (submit && submit.textContent !== t("sources.adding", "Adding\u2026")) submit.disabled = !filled;
}

function initSourcesPanel() {
  const tabs = [...document.querySelectorAll("#source-kind-tabs .tab")];
  //: A real tablist, like the Studio strip and the Guide strip. It carried which kind is current in
  //: a fill ALONE — three separate tab stops, no `aria-selected`, no arrow keys. See `showKind`.
  const showSourceKind = (kind) => {
    tabs.forEach((tab) => {
      const on = tab.dataset.kind === kind;
      tab.classList.toggle("is-active", on);
      tab.setAttribute("aria-selected", on ? "true" : "false");
      tab.tabIndex = on ? 0 : -1;
    });
    document.querySelectorAll(".tab-body").forEach((kindBody) => {
      kindBody.hidden = kindBody.dataset.kindBody !== kind;
    });
    syncAddSourceSubmit();
  };
  tabs.forEach((tab) => {
    tab.addEventListener("click", () => showSourceKind(tab.dataset.kind));
    tab.addEventListener("keydown", (event) => {
      const step = { ArrowRight: 1, ArrowLeft: -1, Home: -tabs.length, End: tabs.length }[event.key];
      if (step === undefined) return;
      event.preventDefault();
      const next = tabs[Math.min(tabs.length - 1, Math.max(0, tabs.indexOf(tab) + step))];
      showSourceKind(next.dataset.kind);
      next.focus();
    });
  });
  //: Once at init, so the strip starts as ONE tab stop. Without it every tab kept `tabindex="0"`
  //: until the first click and the roving contract was only half kept — which is the same shape as
  //: declaring a role and not fulfilling it.
  const active = tabs.find((tab) => tab.classList.contains("is-active")) || tabs[0];
  if (active) showSourceKind(active.dataset.kind);

  ["source-url", "source-text"].forEach((id) => {
    const field = document.getElementById(id);
    if (field) field.addEventListener("input", syncAddSourceSubmit);
  });
  const chosen = document.getElementById("source-file");
  if (chosen) chosen.addEventListener("change", syncAddSourceSubmit);
  syncAddSourceSubmit();

  const form = document.getElementById("add-source-form");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    // No orbit open? Make one. Demanding a name before the first source made the very first
    // interaction with this product a naming puzzle about a thing that didn't exist yet — the user
    // hit "Open or name an orbit first" and had to invent an id. The id is a handle now, not a
    // label: it is minted here, never shown as the primary name, and `suggestTitle()` below fills
    // in something readable once there is a source to derive it from.
    const isFirstSource = !state.orbitId;
    if (isFirstSource) {
      state.orbitId = `orbit-${crypto.randomUUID().slice(0, 8)}`;
      // Already inside the slug whitelist, so it is its own slug until the
      // server confirms one on the next orbit response.
      state.orbitSlug = state.orbitId;
      orbitGeneration += 1;
    }
    const activeKind = document.querySelector("#source-kind-tabs .tab.is-active").dataset.kind;
    const orb = encodeURIComponent(state.orbitId);

    const submitBtn = form.querySelector("button[type=submit]");
    submitBtn.disabled = true;
    // Ingestion is a network fetch, a parse, and possibly OCR — seconds to tens of seconds, with
    // nothing on screen saying so. Disabling one button is not feedback: the panel simply stopped
    // responding, which a user described as feeling stuck. `is-busy` spins the button and dims the
    // form, so the pause reads as work rather than as a hang.
    form.classList.add("is-busy");
    const submitLabel = submitBtn.textContent;
    submitBtn.textContent = t("sources.adding", "Adding\u2026");
    try {
      let orbit;
      if (activeKind === "url") {
        const value = document.getElementById("source-url").value.trim();
        if (!value) return;
        orbit = await api(`/orbits/${orb}/sources`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sources: [value] }),
        });
        document.getElementById("source-url").value = "";
      } else if (activeKind === "text") {
        const value = document.getElementById("source-text").value.trim();
        if (!value) return;
        orbit = await api(`/orbits/${orb}/sources`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ texts: [value] }),
        });
        document.getElementById("source-text").value = "";
      } else {
        const fileInput = document.getElementById("source-file");
        const file = fileInput.files[0];
        if (!file) return;
        const formData = new FormData();
        formData.append("file", file);
        // Deliberately no `headers` here — the browser must set its own multipart boundary,
        // which a manually-set Content-Type would break. `api()` never sets one itself (it's a
        // thin `fetch` wrapper; each JSON call site sets its own headers explicitly), so this
        // reuses it exactly as-is rather than needing a second, bespoke fetch call.
        orbit = await api(`/orbits/${orb}/sources/upload`, {
          method: "POST",
          body: formData,
        });
        fileInput.value = "";
        // The chosen-name label goes with it, or the pane keeps advertising a file it has sent.
        const chosen = document.getElementById("source-file-name");
        if (chosen) chosen.textContent = "";
      }
      state.sources = orbit.sources;
      state.title = orbit.title || state.title;
      state.derivedTitle = orbit.derived_title || state.derivedTitle;
      // **The overview and the podcast go STALE when the sources move, and this handler was not
      // reading them back.** The server had already flipped `overview.stale` in the response; the
      // page kept repainting the object it was still holding, whose `stale` was false, so the
      // header stayed "概覽" indefinitely and invariant 38's third state - "generated, but the
      // sources moved" - was unreachable without a reload. The REMOVE handler does both lines; only
      // the add path was missing them, which is why the comment below about the re-render flipping
      // it "on its own" was true on exactly one of the two paths.
      state.overview = orbit.overview || null;
      state.podcast = orbit.podcast || null;
      store.emit("sources:changed", { sources: state.sources });
      // ...and repaint it, the way the remove path does. Reading the stale flag back is only half
      // the fix if nothing draws it.
      renderChatOverview();
      store.emit("orbit:titled", { title: state.title, orbitId: state.orbitId });
      // Titling used to fire HERE, on the first source. That spent a real model call the moment
      // someone added a source, before they had asked for anything — a user called it too
      // aggressive and they were right. It now runs lazily, from `ensureTitle()`, which the
      // generate actions call: by then the user has already committed to a model run, so the
      // title costs nothing they were not already paying.
    } catch (err) {
      notify(t("err.addSource", `Could not add source: ${err.message}`, { message: err.message }));
    } finally {
      form.classList.remove("is-busy");
      submitBtn.textContent = submitLabel;
      // The label goes back FIRST, then the sync decides: the fields are cleared on success, so
      // re-enabling unconditionally would leave a primary button promising to add nothing.
      submitBtn.disabled = false;
      syncAddSourceSubmit();
    }
  });

  store.on("sources:changed", ({ sources }) => {
    const list = document.getElementById("source-list");
    const empty = document.getElementById("sources-empty");
    list.innerHTML = "";
    sources.forEach((source) => list.appendChild(renderSourceItem(source)));
    empty.hidden = sources.length > 0;
  });
}

// --- Chat panel -----------------------------------------------------------------------------------

// The signature interaction (blueprint §2.3): a citation is a highlighter stroke woven into the
// answer text, not a footnote number appended after it.
//
// Built with createElement/textContent/setAttribute throughout, NEVER innerHTML or a raw HTML
// string — `text` is the model's own answer prose and `citation.quote`/`source_id`/`locator` could
// in principle echo attacker-supplied content from a prompt-injected source (AGENTS.md invariant 6:
// a source's content is untrusted, and injection_scan.py's flags are advisory, not a filter). An
// early version of this function built a `<span title="...">` via string interpolation, which a
// `"` character inside `source_id`/`locator` could have broken out of; rewritten before this was
// ever shipped once that was noticed. Same discipline the sibling studios' own `app.js` files
// already enforce for exactly this reason (see penumbra/web/DESIGN.md's Do/Don't).
// `runId` is optional (Phase 1/2 call sites that predate the trace fusion, or a loaded turn saved
// before `ChatTurn.run_id` existed, pass nothing) — when given, each citation span becomes
// clickable and opens the References view at that entry (`focusReference`).
// The "+ Save as note" affordance, as a factory rather than a line inside
// `renderAnswerWithCitations`. NotebookLM's own model is that generated artifacts BECOME notes, and
// this project already has the whole mechanism (Note -> promote_note -> a real citable Source) —
// what it lacked was any way to get an overview into it.
//
// The rule this preserves (blueprint's Notes addendum, audit round 1): the button belongs to a CALL
// SITE that opts in, never to the shared renderer, which Guide tabs and the podcast transcript also
// use. The line is what the user is looking at when they click: things rendered IN the chat thread
// (an answer, the overview) are theirs to curate; a Studio tab's artifact and a podcast transcript
// are not part of that thread.
// A BOOKMARK in the answer's top-right corner, not a labelled button under the text. A full-width
// "+ Save as note" bar under every answer competed with the answer for attention and pushed the
// next turn down; a bookmark is the gesture people already know for "keep this", and it lives where
// they expect to find it. The label survives as the tooltip, so what it does is still one hover
// away — and it still says the part nobody could guess (promotion is what makes a note citable).
//: **The product had no way to hand you the thing it exists to produce.** `README.md` and
//: `AGENTS.md` both describe the purpose as "get a distilled research artifact out the other end",
//: and the only export in 8,000 lines was the podcast's download link: no copy on an answer, on the
//: overview or on a Guide kind, no orbit export, and `@media print` matched zero rules, so
//: Cmd+P printed the three-column app shell. The one remaining route — select and copy — was itself
//: broken by the citation click handler firing on the mouseup that ends a drag.
//:
//: Markdown, because that is what the reader will paste into: the prose as the model wrote it
//: (markers are already stripped server-side, invariant 62) followed by the SAME numbered reference
//: list the panel shows, so a pasted artifact carries its evidence rather than bare assertions.
//: **A printed page carried numbered marks and no list to look them up in.** `@media print` hides
//: `.col-studio` — rightly, it is chrome — and `#panel-references` lives inside it, while
//: `.citation::after` kept printing its number. The stylesheet's own comment claimed "the
//: references print with it". Un-hiding the panel cannot fix it: the panel is only BUILT while its
//: view is showing, so what printed would depend on which tab the reader last clicked.
//:
//: So the list is built at `beforeprint` from `collectReferences()` — the same order every stroke
//: on the page was stamped from, so `[3]` on paper is entry 3 — and removed at `afterprint`.
function printReferenceList() {
  const refs = collectReferences();
  if (!refs.length) return null;
  const section = elt("section", "print-references");
  section.appendChild(elt("h2", null, t("copy.references", "References")));
  const list = elt("ol");
  refs.forEach((ref) => {
    const source = (state.sources || []).find((s) => s.id === ref.source_id);
    const where = ref.locator && ref.locator !== "whole" ? ` · ${ref.locator}` : "";
    const item = elt("li", null, `${source ? sourceLabel(source) : ref.source_id}${where}`);
    // Not `<em>`: most CJK faces have no italic, so the browser slants the glyphs itself, and a
    // synthesised oblique 未驗證 reads as a rendering fault on paper. Weight carries it instead.
    if (ref.claim_review) item.appendChild(elt("span", "print-unverified", claimReviewLabel(ref.claim_review)));
    if (ref.verified && ref.quote_match === false) {
      item.appendChild(elt("span", "print-unverified", t("cite.quoteMissing", "Quote not found in passage")));
    }
    if (ref.verified === false) {
      item.appendChild(elt("span", "print-unverified", t("copy.unverifiedTag", " (unverified)")));
    }
    if (ref.quote) item.appendChild(elt("blockquote", null, ref.quote));
    list.appendChild(item);
  });
  section.appendChild(list);
  return section;
}

function installPrintReferences() {
  let printed = null;
  let titled = null;
  window.addEventListener("beforeprint", () => {
    printed?.remove();
    printed = null;
    //: Only an orbit has references; the Horizon prints as the Horizon.
    if (document.body.dataset.view !== "orbit") return;
    printed = printReferenceList();
    const history = document.getElementById("chat-history");
    if (printed) history?.appendChild(printed);
    //: **The title.** The only place an orbit's name appears is the header, which print hides,
    //: so a printed orbit began with the panel label "CHAT". The document title already holds
    //: the name the reader sees.
    titled?.remove();
    titled = elt("h1", "print-title", state.title || state.derivedTitle || document.title);
    history?.prepend(titled);
  });
  window.addEventListener("afterprint", () => {
    printed?.remove();
    printed = null;
    titled?.remove();
    titled = null;
  });
}

//: **One line, always, for anything placed inside a Markdown list item.** A pasted-text source's
//: label is its opening words, blank lines included, so `1. Alpha…\n\nBeta…` ended the list item
//: and orphaned the quote beneath it — on the capture path the product leads with. A quote spanning
//: lines broke its blockquote the same way.
function markdownInline(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function referenceListMarkdown(citations) {
  const order = new Map(collectReferences().map((ref, i) => [referenceKey(ref), i + 1]));
  const seen = new Map();
  (citations || []).forEach((citation) => {
    const n = order.get(referenceKey(citation));
    if (!n) return;
    const previous = seen.get(n);
    const selected = !previous || citation.quote_match === false ? citation : previous;
    seen.set(n, { ...selected, claim_review: previous?.claim_review || citation.claim_review });
  });
  return [...seen.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([n, citation]) => {
      const source = (state.sources || []).find((s) => s.id === citation.source_id);
      const name = markdownInline(source ? sourceLabel(source) : citation.source_id);
      //: `whole` means "this source has one block" and is noise in a citation, exactly as it is in
      //: the hover label.
      const where = citation.locator && citation.locator !== "whole" ? ` · ${citation.locator}` : "";
      const quote = citation.quote ? `\n   > ${markdownInline(citation.quote)}` : "";
      const unverified = citation.verified === false ? ` *(${t("copy.unverified", "unverified")})*` : "";
      const mismatch = citation.quote_match === false
        ? ` *(${t("cite.quoteMissing", "Quote not found in passage")})*` : "";
      const review = citation.claim_review ? ` *(${claimReviewLabel(citation.claim_review)})*` : "";
      return `${n}. ${name}${where}${unverified}${mismatch}${review}${quote}`;
    })
    .join("\n");
}

function artifactMarkdown(text, citations, heading) {
  const refs = referenceListMarkdown(citations);
  const head = heading ? `## ${heading}\n\n` : "";
  const body = `${head}${(text || "").trim()}\n`;
  return refs ? `${body}\n### ${t("copy.references", "References")}\n\n${refs}\n` : body;
}

//: One control, used on every artifact surface. It reports back IN PLACE rather than through a
//: toast: the reader is looking at the thing they just copied.
//: The whole orbit as one document — the "research artifact" the README promises, which the
//: product could not previously hand over in any form. Built entirely from `state`, so it costs
//: nothing and works offline; a Blob download rather than the clipboard, because an orbit with
//: twenty-five turns is not something anyone pastes.
function orbitMarkdown() {
  const title = state.title || state.derivedTitle || t("app.untitled", "Untitled orbit");
  const out = [`# ${title}`, ""];

  const sources = state.sources || [];
  if (sources.length) {
    out.push(`## ${t("sources.head", "Sources")}`, "");
    //: The ORIGIN only when it is somewhere a reader can go. A pasted source's origin is the
    //: internal `pasted:<opening words> #<hash>` form the interface hides everywhere else, and its
    //: label already is those opening words.
    sources.forEach((source, i) => {
      const where = (source.origin || "").startsWith("pasted:") ? "" : `: ${source.origin}`;
      out.push(`${i + 1}. ${markdownInline(sourceLabel(source))}${where}`);
    });
    out.push("");
  }

  if (state.overview && state.overview.text) {
    out.push(artifactMarkdown(state.overview.text, state.overview.citations,
                              t("chat.overview", "Overview")), "");
  }

  const turns = state.turns || [];
  if (turns.length) {
    out.push(`## ${t("chat.head", "Conversation")}`, "");
    turns.forEach((turn) => {
      out.push(`### ${turn.question}`, "");
      out.push(artifactMarkdown(turn.answer, turn.citations, null), "");
    });
  }

  const notes = state.notes || [];
  if (notes.length) {
    out.push(`## ${t("notes.head", "Notes")}`, "");
    notes.forEach((note) => out.push(`- ${note.text}`));
    out.push("");
  }
  return out.join("\n");
}

function downloadOrbitMarkdown() {
  const title = state.title || state.derivedTitle || state.orbitId || "orbit";
  //: Slugged, not interpolated: a model-authored title reaches a filename here, and `download` is
  //: an attribute the browser turns into a path component (the same reasoning the podcast uses).
  const stem =
    title.replace(/[^\w\u4e00-\u9fff-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "orbit";
  const blob = new Blob([orbitMarkdown()], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${stem}.md`;
  link.click();
  //: Revoked on the next frame: revoking synchronously can cancel the download in WebKit, which is
  //: the engine the planned Tauri shell uses on macOS.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function copyButton(getMarkdown) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "copy-artifact";
  const label = t("copy.action", "Copy");
  btn.textContent = "\u29c9";  // U+29C9 TWO JOINED SQUARES — geometric, never emoji
  btn.setAttribute("aria-label", label);
  btn.dataset.tip = t("copy.help", "Copy this and its references as Markdown");
  btn.addEventListener("click", async (event) => {
    event.stopPropagation();
    const before = btn.dataset.tip;
    try {
      await navigator.clipboard.writeText(getMarkdown());
      btn.dataset.tip = t("copy.done", "Copied");
      btn.classList.add("is-done");
    } catch {
      //: A clipboard write can be refused (no permission, an insecure origin). Saying so beats a
      //: control that looks like it worked.
      btn.dataset.tip = t("copy.failed", "Could not copy. Select the text and copy it yourself.");
    }
    setTimeout(() => {
      btn.dataset.tip = before;
      btn.classList.remove("is-done");
    }, 1600);
  });
  return btn;
}

//: Keeping an answer as a moon: one press adds it as a note and promotes it at once, so it becomes
//: a source of this orbit (and so a moon on the map) that later questions can cite. It is the same
//: two steps invariant 32 asks for, taken together because the reader asked for both.
function keepAsMoonButton(text) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "keep-as-moon";
  // A span, not `::before`: the tooltip owns both pseudo-elements of anything with `data-tip`.
  btn.appendChild(elt("span", "keep-as-moon-mark"));
  btn.setAttribute("aria-label", t("chat.keepAsMoon", "Keep as a moon"));
  btn.dataset.tip = t("chat.keepAsMoonHelp",
    "Make this answer a source of this orbit, a moon on the map. Later questions can then cite it.");
  btn.addEventListener("click", async (event) => {
    event.stopPropagation();
    if (!state.orbitId) return;
    btn.disabled = true;
    const orbitId = state.orbitId;
    try {
      const before = new Set((state.notes || []).map((n) => n.id));
      const withNote = await api(`/orbits/${encodeURIComponent(orbitId)}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const added = (withNote.notes || []).find((n) => !before.has(n.id) && n.text === text);
      if (!added) throw new Error(t("chat.keepNoNote", "the note was not found after saving it"));
      const orbit = await api(
        `/orbits/${encodeURIComponent(orbitId)}/notes/${encodeURIComponent(added.id)}/promote`,
        { method: "POST" }
      );
      if (state.orbitId !== orbitId) return;
      state.sources = orbit.sources;
      state.notes = orbit.notes;
      store.emit("sources:changed", { sources: state.sources });
      store.emit("notes:changed", { notes: state.notes });
      btn.classList.add("is-kept");
      btn.dataset.tip = t("chat.kept", "Kept as a moon of this orbit");
      notify(t("chat.keptNotice", "Kept as a moon. Later questions can cite it."), { tone: "ok", timeout: 2600 });
    } catch (err) {
      notify(t("err.keepAsMoon", `Could not keep it: ${err.message}`, { message: err.message }));
      btn.disabled = false;
    }
  });
  return btn;
}

function saveAsNoteButton(text) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "save-as-note";
  btn.setAttribute("aria-label", t("chat.saveAsNote", "Save as note"));
  btn.textContent = "\u2606";  // U+2606 WHITE STAR — geometric, never emoji (see the theme toggle)
  btn.dataset.tip = t(
    "chat.saveAsNoteHelp",
    "Keep a copy in Notes, in the Studio on the right. Promote a note into a source later and your questions can cite it."
  );
  btn.addEventListener("click", async (event) => {
    event.stopPropagation();
    btn.disabled = true;
    try {
      await addNote(text);
      btn.classList.add("is-saved");
      btn.textContent = "\u2605";  // filled
      btn.dataset.tip = t("chat.saved", "Saved to Notes");
    } finally {
      setTimeout(() => {
        btn.classList.remove("is-saved");
        btn.textContent = "\u2606";
        btn.disabled = false;
        btn.dataset.tip = t(
          "chat.saveAsNoteHelp",
          "Keep a copy in Notes, in the Studio on the right. Promote a note into a source later and your questions can cite it."
        );
      }, 1800);
    }
  });
  return btn;
}

// --- Markdown ---------------------------------------------------------------------------------
//
// A deliberately SMALL subset, HAND-WRITTEN, built entirely with `createElement`/`textContent`.
// Answers arrived full of raw `**bold**`, `## headings` and `- lists` because the model writes
// markdown whether or not anyone asked it to, and we were rendering the source text verbatim.
//
// No library, and no `innerHTML` with an interpolated string — the same discipline a sibling
// studio states outright for the same reason: every string here came out of a model that has been
// reading source content an attacker may have written (invariants 6 and 29). The sibling studios
// build markup as HTML strings with an `esc()` helper; one missed `esc()` there is an XSS sink, and
// building nodes removes the failure mode rather than guarding it.
//
// **A link is rendered but NOT navigable**, and that is the one place this diverges from what a
// markdown renderer usually does. Invariant 1 refuses to let the model reach a URL because a
// prompt-injected source could steer it into exfiltrating orbit contents to an address of the
// attacker's choosing; an `<a href>` in an answer is the same hazard with the reader's click as the
// transport, and it would arrive looking exactly like a citation-grounded reference. The URL is
// shown on hover and COPIED on click, so reaching it stays a deliberate act with an address the
// reader has seen. One line to flip if that trade stops being worth it.
//
// Every block callback receives RAW OFFSETS into the original string and appends through `emit`,
// never by creating text nodes itself. That is what keeps the citation strokes exact: `emit` is
// where a highlighted range is split out, so markdown structure and citation ranges compose instead
// of one having to be applied on top of the other's output.

const MD_FENCE = /^\s*(```|~~~)/;
const MD_HEADING = /^(#{1,6})\s+(.*)$/;
const MD_QUOTE = /^\s*>\s?(.*)$/;
const MD_BULLET = /^(\s*)([-*+])\s+(.*)$/;
const MD_ORDERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const MD_RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const MD_TABLE_DIVIDER = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;

//: Inline markers, longest-first so `**` is tried before `*`.
const MD_INLINE = [
  { open: "`", close: "`", tag: "code", className: "md-code" },
  { open: "**", close: "**", tag: "strong" },
  { open: "__", close: "__", tag: "strong" },
  // GFM strikethrough. Models write it ("~~chunk size~~ matters less than overlap"), and printed
  // raw, the tildes read as noise and the retraction the writer meant is lost.
  { open: "~~", close: "~~", tag: "del" },
  { open: "*", close: "*", tag: "em" },
  { open: "_", close: "_", tag: "em" },
];

function mdLines(text) {
  const out = [];
  let start = 0;
  for (const line of text.split("\n")) {
    out.push({ text: line, start, end: start + line.length });
    start += line.length + 1;
  }
  return out;
}

// `[label](url)` — the label's raw range, plus the url as plain text.
function mdLinkAt(text, at, limit) {
  if (text[at] !== "[") return null;
  const close = text.indexOf("]", at + 1);
  if (close === -1 || close >= limit || text[close + 1] !== "(") return null;
  const end = text.indexOf(")", close + 2);
  if (end === -1 || end >= limit) return null;
  return { labelFrom: at + 1, labelTo: close, url: text.slice(close + 2, end), end: end + 1 };
}

//: A simplified CommonMark "flanking" rule, and it is not pedantry: without it `3 * 4 * 5` becomes
//: `3 <em>4</em> 5` and `my_var and other_var_name` becomes `my<em>var and other</em>var_name`.
//: Multiplication and snake_case identifiers both appear in this project's own subject matter.
//: Backticks are exempt — code spans have no flanking rule in CommonMark either.
const mdIsSpace = (ch) => !ch || /\s/.test(ch);
const mdIsWord = (ch) => !!ch && /[\w\u00c0-\uffff]/.test(ch);

function mdMarkerOpens(text, marker, at) {
  if (marker.tag === "code") return true;
  // An opener must hug its content: `* 4` is a bullet or a multiplication, never emphasis.
  if (mdIsSpace(text[at + marker.open.length])) return false;
  // `_` additionally never opens inside a word, which is what protects `snake_case`.
  if (marker.open.startsWith("_")) return !mdIsWord(text[at - 1]);
  return true;
}

function mdMarkerCloses(text, marker, at) {
  if (marker.tag === "code") return true;
  if (mdIsSpace(text[at - 1])) return false;
  if (marker.close.startsWith("_")) return !mdIsWord(text[at + marker.close.length]);
  return true;
}

//: The first VALID closing marker at or after `from`, or -1.
function mdFindClose(text, marker, from, limit) {
  let at = text.indexOf(marker.close, from);
  while (at !== -1 && at < limit) {
    if (at > from && mdMarkerCloses(text, marker, at)) return at;
    at = text.indexOf(marker.close, at + 1);
  }
  return -1;
}

function renderInline(parent, text, from, to, emit) {
  let cursor = from;
  let plain = from;
  const flush = (upTo) => {
    if (upTo > plain) emit(parent, plain, upTo);
  };

  while (cursor < to) {
    const link = mdLinkAt(text, cursor, to);
    if (link) {
      flush(cursor);
      const span = document.createElement("span");
      span.className = "md-link";
      // Shown, never navigable — see the note at the top of this section.
      span.dataset.tip = link.url;
      // ...and COPYABLE, which the tooltip alone is not: `[data-tip]::after` is CSS generated
      // content, which no browser lets you select, and it only appears on hover — so an
      // independent review found the "see and copy it deliberately" affordance half-missing and
      // unreachable by keyboard or touch entirely. A click copies; `tabindex` makes it reachable.
      // Still not navigable: this writes to the clipboard, it never follows anything.
      span.tabIndex = 0;
      span.setAttribute("role", "button");
      const copyUrl = () => {
        navigator.clipboard?.writeText(link.url).then(
          () => {
            const was = span.dataset.tip;
            span.dataset.tip = t("md.urlCopied", "Link address copied");
            setTimeout(() => {
              span.dataset.tip = was;
            }, 1400);
          },
          () => {},
        );
      };
      span.addEventListener("click", copyUrl);
      span.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          copyUrl();
        }
      });
      renderInline(span, text, link.labelFrom, link.labelTo, emit);
      parent.appendChild(span);
      cursor = plain = link.end;
      continue;
    }

    const marker = MD_INLINE.find(
      (m) =>
        text.startsWith(m.open, cursor)
        && mdMarkerOpens(text, m, cursor)
        && mdFindClose(text, m, cursor + m.open.length, to) !== -1
    );
    if (marker) {
      const innerFrom = cursor + marker.open.length;
      const closeAt = mdFindClose(text, marker, innerFrom, to);
      // A marker whose partner is past this block, or which wraps nothing, is literal text.
      if (closeAt !== -1 && closeAt < to && closeAt > innerFrom) {
        flush(cursor);
        const node = document.createElement(marker.tag);
        if (marker.className) node.className = marker.className;
        if (marker.tag === "code") {
          // Inline code is verbatim by definition: no nested inline parsing, but still emitted
          // through `emit` so a citation stroke can cross it.
          emit(node, innerFrom, closeAt);
        } else {
          renderInline(node, text, innerFrom, closeAt, emit);
        }
        parent.appendChild(node);
        cursor = plain = closeAt + marker.close.length;
        continue;
      }
    }
    cursor += 1;
  }
  flush(to);
}

function mdTableRowCells(line) {
  const trimmed = line.text.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells = [];
  let from = line.start + line.text.indexOf(trimmed);
  for (const piece of trimmed.split("|")) {
    // Each cell's own padding is trimmed OFF THE RANGE rather than off a string, so the offsets
    // still point at the original text and a citation stroke inside a cell lands correctly.
    const lead = piece.length - piece.trimStart().length;
    const tail = piece.length - piece.trimEnd().length;
    cells.push({ from: from + lead, to: from + piece.length - tail });
    from += piece.length + 1;
  }
  return cells;
}

// Renders `text` into `root` as blocks. `emit(parent, from, to)` appends the raw slice, and owns
// citation splitting.
function renderMarkdownInto(root, text, emit) {
  const lines = mdLines(text);
  let i = 0;

  const startsTable = (index) =>
    index + 1 < lines.length
    && lines[index].text.includes("|")
    && MD_TABLE_DIVIDER.test(lines[index + 1].text);

  const isBlockStart = (line, index) =>
    !line.text.trim()
    || MD_FENCE.test(line.text)
    || MD_HEADING.test(line.text)
    || MD_QUOTE.test(line.text)
    || MD_BULLET.test(line.text)
    || MD_ORDERED.test(line.text)
    || MD_RULE.test(line.text)
    // Without this a table written directly under a sentence — no blank line, which is how people
    // actually write one — was swallowed by the paragraph and its pipes shown raw, the exact
    // symptom this renderer exists to remove.
    || startsTable(index);

  while (i < lines.length) {
    const line = lines[i];

    if (!line.text.trim()) {
      i += 1;
      continue;
    }

    if (MD_FENCE.test(line.text)) {
      const fence = line.text.trim().slice(0, 3);
      const body = [];
      i += 1;
      while (i < lines.length && !lines[i].text.trim().startsWith(fence)) {
        body.push(lines[i]);
        i += 1;
      }
      i += 1; // the closing fence, or the end of the text
      const pre = document.createElement("pre");
      pre.className = "md-pre";
      const code = document.createElement("code");
      if (body.length) emit(code, body[0].start, body[body.length - 1].end);
      pre.appendChild(code);
      root.appendChild(pre);
      continue;
    }

    if (MD_RULE.test(line.text)) {
      root.appendChild(document.createElement("hr"));
      i += 1;
      continue;
    }

    const heading = line.text.match(MD_HEADING);
    if (heading) {
      // Shifted down two levels (h1..h6 -> h3..h6): these sit INSIDE a chat bubble, so an `<h1>`
      // would outrank the panel's own heading and read as a page title.
      const level = Math.min(6, 2 + heading[1].length);
      const node = document.createElement(`h${level}`);
      node.className = "md-head";
      const from = line.start + line.text.indexOf(heading[2], heading[1].length);
      renderInline(node, text, from, line.end, emit);
      root.appendChild(node);
      i += 1;
      continue;
    }

    if (MD_QUOTE.test(line.text)) {
      const quote = document.createElement("blockquote");
      quote.className = "md-quote";
      while (i < lines.length && MD_QUOTE.test(lines[i].text)) {
        const inner = lines[i].text.match(MD_QUOTE);
        const para = document.createElement("p");
        const from = lines[i].start + lines[i].text.length - inner[1].length;
        renderInline(para, text, from, lines[i].end, emit);
        quote.appendChild(para);
        i += 1;
      }
      root.appendChild(quote);
      continue;
    }

    if (MD_BULLET.test(line.text) || MD_ORDERED.test(line.text)) {
      i = renderMdList(root, lines, i, text, emit, 0);
      continue;
    }

    // A GitHub pipe table needs its divider row to be a table at all; without it the pipes are
    // ordinary text and rendering a table would invent structure the model did not write.
    if (startsTable(i)) {
      const table = document.createElement("table");
      table.className = "md-table";
      const head = document.createElement("thead");
      const headRow = document.createElement("tr");
      mdTableRowCells(line).forEach((cell) => {
        const th = document.createElement("th");
        renderInline(th, text, cell.from, cell.to, emit);
        headRow.appendChild(th);
      });
      head.appendChild(headRow);
      table.appendChild(head);
      const body = document.createElement("tbody");
      i += 2;
      // A row must LOOK like one: leading pipe, or at least as many separators as the header has
      // columns. Otherwise ordinary prose that happens to contain a pipe was pulled into the table.
      const columns = mdTableRowCells(line).length;
      const leadingPipe = line.text.trim().startsWith("|");
      // Matched against the HEADER's own shape: a header that opens with `|` means every row does,
      // which is what keeps ordinary prose containing a single pipe out of the table.
      const looksLikeRow = (l) =>
        (leadingPipe ? l.text.trim().startsWith("|") : true)
        && (l.text.match(/\|/g) || []).length >= columns - 1;
      while (i < lines.length && lines[i].text.trim() && looksLikeRow(lines[i])) {
        const row = document.createElement("tr");
        mdTableRowCells(lines[i]).forEach((cell) => {
          const td = document.createElement("td");
          renderInline(td, text, cell.from, cell.to, emit);
          row.appendChild(td);
        });
        body.appendChild(row);
        i += 1;
      }
      table.appendChild(body);
      const scroller = document.createElement("div");
      scroller.className = "md-table-wrap";
      scroller.appendChild(table);
      root.appendChild(scroller);
      continue;
    }

    // Paragraph: everything up to a blank line or the next block starter.
    const para = document.createElement("p");
    para.className = "md-p";
    const from = line.start;
    let last = line;
    i += 1;
    while (i < lines.length && !isBlockStart(lines[i], i)) {
      last = lines[i];
      i += 1;
    }
    renderInline(para, text, from, last.end, emit);
    root.appendChild(para);
  }
}

// Lists, one nesting level at a time. `indent` is the column the current level starts at, so a
// deeper item opens a nested list and a shallower one ends this call.
function renderMdList(root, lines, start, text, emit, indent) {
  const ordered = !lines[start].text.match(MD_BULLET);
  const list = document.createElement(ordered ? "ol" : "ul");
  list.className = "md-list";
  let i = start;

  while (i < lines.length) {
    const line = lines[i];
    const match = line.text.match(MD_BULLET) || line.text.match(MD_ORDERED);
    if (!match) break;
    const depth = match[1].length;
    if (depth < indent) break;
    if (depth > indent) {
      // A level whose first item is already indented has no `<li>` to nest under, and appending to
      // the list itself produced `<ul>` directly inside `<ul>` — invalid, and it renders unindented.
      let host = list.lastElementChild;
      if (!host) {
        host = document.createElement("li");
        list.appendChild(host);
      }
      i = renderMdList(host, lines, i, text, emit, depth);
      continue;
    }
    const item = document.createElement("li");
    const body = match[match.length - 1];
    const from = line.start + line.text.length - body.length;
    renderInline(item, text, from, line.end, emit);
    list.appendChild(item);
    i += 1;
  }
  root.appendChild(list);
  return i;
}

function renderAnswerWithCitations(text, citations, runId) {
  const container = document.createElement("div");

  // Numbered from the ORBIT-WIDE reference list, not per artifact. This comment used to claim
  // that "this sentence" and "reference 2" are visibly the same thing while the code counted 1..n
  // within each artifact separately: an overview citing two sources numbered them 1 and 2, the next
  // chat answer numbered ITS first citation 1 again, and the References panel — which numbers the
  // deduped whole — called that one 3. Every artifact after the first disagreed with the panel it
  // points into. `collectReferences` is the single ordering both ends now read.
  const order = new Map(collectReferences().map((ref, i) => [referenceKey(ref), i + 1]));
  // Fallback for a citation not yet in `state` (an artifact rendered before its state assignment).
  // 0 renders no number at all, which is the honest outcome — better than a number that points at
  // the wrong row.
  const referenceNumberFor = (citation) => order.get(referenceKey(citation)) || 0;

  // Locate each citation's quote as a literal substring of the RAW answer text (never
  // pre-escaped — a DOM text node needs no escaping, only innerHTML does). The model may
  // paraphrase around a quote rather than reproducing it verbatim; when a quote can't be located,
  // the citation still surfaces in the citation list below, just not inline.
  const matches = [];
  citations.forEach((citation) => {
    // `answer_span` FIRST: the model's own words, in the reader's language, already confirmed
    // server-side to occur in this exact text (`citations.locate_answer_spans`). `quote` is the
    // fallback for turns saved before that field existed — it only ever matched when the answer and
    // the source shared a language, which stopped being the common case at invariant 39, and that
    // is why the strokes vanished.
    const needle = citation.answer_span || citation.quote;
    if (!needle) return;
    const at = text.indexOf(needle);
    if (at !== -1) matches.push({ start: at, end: at + needle.length, citation });
  });
  matches.sort((a, b) => a.start - b.start);
  // Overlapping spans: keep the first, drop the rest. Done HERE rather than inside `emit`, which
  // walks ranges per text run and would otherwise have to re-decide the same thing every time.
  const ranges = [];
  matches.forEach((match) => {
    if (ranges.length && match.start < ranges[ranges.length - 1].end) return;
    ranges.push(match);
  });

  // Every fragment emitted for a given citation, so the reference number can be stamped on the LAST
  // one after the whole answer is built. Deciding "is this the last fragment" inside `emit` — the
  // first version's `sliceTo === match.end` — is wrong whenever a span's final characters are
  // markdown syntax the renderer DROPS (a closing `**`, a backtick, a link's `](url)`): no emit
  // call ever reaches `match.end`, so no fragment qualified and the stroke got NO number at all,
  // while the References panel numbered it anyway. Found by an independent review fuzzing the
  // renderer; the invariant even reasoned about this line and had the direction backwards, since
  // duplicate numbers were the risk it guarded and zero numbers was the one that happened.
  const fragments = new Map();

  const strokeFor = (match, slice) => {
    const span = document.createElement("span");
    span.className = match.citation.verified ? "citation" : "citation is-unverified";
    // A number, so a stroke can be matched to its entry in the reference list below — and so the
    // page reads as annotated prose rather than as a block of highlighter. Set as a CSS counter
    // rather than injected text, which keeps the answer's own words exactly as the model wrote
    // them (a copy-paste must not pick up UI furniture). Only the LAST fragment carries it: a
    // stroke crossing an inline `**bold**` is emitted as more than one span, and every fragment
    // carrying the number would print it two or three times. Stamped after the render, below.
    const seen = fragments.get(match) || [];
    seen.push(span);
    fragments.set(match, seen);
    // The coordinate this stroke points at, so `focusReference` can light up every stroke sharing
    // it. `.citation.is-focused` has been in the stylesheet promising that since the References
    // view landed, with nothing ever setting it — found by an independent review.
    span.dataset.refKey = referenceKey(match.citation);
    // The SOURCE, not the raw coordinate. It used to read `s1 · whole`, which is the interface's
    // own filing system — a user pointed out that nobody can tell what `s1` is. `sourceLabel` is
    // the same title the reference card shows, so hovering a stroke and reading its row agree.
    // The locator is appended only when it says something a reader can use (a page, a timestamp);
    // `whole` means "this source has one block" and is pure noise here.
    span.title = citationHoverLabel(match.citation);
    span.textContent = slice;
    // The other half of the reciprocal highlight: pointing at a stroke lights up its reference row,
    // exactly as pointing at the row lights up the stroke. Registered whether or not the stroke is
    // clickable — a reader hovering prose is asking "which source is this", and the answer should
    // not depend on whether the turn happens to carry a run id.
    const key = referenceKey(match.citation);
    span.addEventListener("mouseenter", () => linkReference(key, true));
    span.addEventListener("mouseleave", () => linkReference(key, false));
    //: **The reciprocal highlight on FOCUS as well as hover.** Everything below is what makes this
    //: reachable without a mouse; leaving the lighting-up on `mouseenter` alone would hand a
    //: keyboard reader the destination and not the answer to "which source is this".
    span.addEventListener("focus", () => linkReference(key, true));
    span.addEventListener("blur", () => linkReference(key, false));
    if (runId) {
      span.classList.add("citation-clickable");
      //: **A `click` listener is not an affordance.** `DESIGN.md` §2 calls this stroke "the literal
      //: visual expression of the product's core value" and it was mouse-only: no `tabindex`, no
      //: `role`, no key handler. A recorded Tab walk of a whole orbit — 37 stops — reached not
      //: one citation, and a screen reader read it as ordinary prose that happened to do nothing.
      //: That is SC 2.1.1 (Keyboard) and SC 4.1.2 (Name, Role, Value), both Level A, on the one
      //: interaction the product is about. At rest the only thing marking a clickable stroke was
      //: `cursor: pointer` and a hover filter — neither of which exists for a keyboard OR on touch.
      //:
      //: The same pattern the markdown link's copy affordance already uses, and for the same reason
      //: an independent review gave there: `tabindex` makes it reachable, `role` says what it is,
      //: and Enter/Space do what a click does.
      span.tabIndex = 0;
      span.setAttribute("role", "button");
      const open = () => focusReference(match.citation);
      //: **`click` also fires on the mouseup that ends a drag-selection.** Selecting an answer to
      //: quote it therefore switched the Studio to References mid-drag — and select-and-copy is the
      //: only way a reader currently gets prose out of this product at all. The podcast transcript's
      //: line handler has had exactly this guard, with exactly this argument, since it shipped; this
      //: surface is the one it was never applied to. `getSelection`, not a pixel threshold: it
      //: answers the actual question.
      const openUnlessSelecting = () => {
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed && selection.toString().trim()) return;
        open();
      };
      // Opens the References view and takes the reader to that entry, rather than expanding a
      // panel inside the paragraph they are reading — which pushed the rest of the answer down and
      // made a crowded column worse.
      span.addEventListener("click", openUnlessSelecting);
      span.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          open();
        }
      });
    }
    return span;
  };

  // The ONE place raw text becomes nodes. The markdown renderer hands it raw offsets and never
  // creates a text node itself, which is what lets block structure and citation ranges compose:
  // a stroke that crosses a heading boundary or an inline marker is split here, not lost.
  const emit = (parent, from, to) => {
    if (to <= from) return;
    let cursor = from;
    ranges.forEach((match) => {
      if (match.end <= cursor || match.start >= to) return;
      const sliceFrom = Math.max(match.start, cursor);
      const sliceTo = Math.min(match.end, to);
      if (sliceFrom > cursor) {
        parent.appendChild(document.createTextNode(text.slice(cursor, sliceFrom)));
      }
      parent.appendChild(strokeFor(match, text.slice(sliceFrom, sliceTo)));
      cursor = sliceTo;
    });
    if (cursor < to) parent.appendChild(document.createTextNode(text.slice(cursor, to)));
  };

  renderMarkdownInto(container, text, emit);

  // Exactly one number per citation, on its last fragment — decided here, where every fragment is
  // known, rather than guessed at while emitting.
  fragments.forEach((spans, match) => {
    const n = referenceNumberFor(match.citation);
    // Absent, not "0": `content: attr(data-reference)` renders the literal character, so a 0 puts a
    // superscript zero next to the prose instead of the "no number at all" this fallback claims.
    //: `strokeEnd` marks WHICH fragment may carry the number, so `renumberStrokes` can re-stamp
    //: it later without stamping every fragment — which it did, printing ¹a ¹parametric¹.
    spans[spans.length - 1].dataset.strokeEnd = "";
    if (n) spans[spans.length - 1].dataset.reference = String(n);
    //: **ONE tab stop per citation, not one per fragment.** A stroke crossing an inline `**` is
    //: emitted as several spans, and making every stroke operable turned one reference into three
    //: identical-sounding buttons — two of them announcing no number at all, because only the last
    //: fragment carries `data-reference`. Visually they join into one mark and only one superscript
    //: renders, so this was keyboard-only, and it arrived with the keyboard fix itself.
    //:
    //: The LAST fragment keeps the stop, because that is the one the number is on. The others stay
    //: hoverable and clickable — a mouse reader points at a word, not at a fragment — and leave the
    //: accessibility tree alone.
    spans.slice(0, -1).forEach((span) => {
      if (!span.classList.contains("citation-clickable")) return;
      span.tabIndex = -1;
      span.removeAttribute("role");
      span.setAttribute("aria-hidden", "true");
    });
  });

  if (citations.length) {
    container.appendChild(renderReferenceLink(citations));
  }
  return container;
}

// One line under an answer, not a second copy of the reference list. The list itself lives in the
// References view now, where it is shared across every turn instead of repeating per answer.
function renderReferenceLink(citations) {
  const keys = new Set(citations.map(referenceKey));
  const link = document.createElement("button");
  link.type = "button";
  link.className = "reference-link";
  //: English has a singular and this printed "1 references." three times on one screen. `plural`
  //: is the helper every other count in this file already goes through; the zh-Hant string is
  //: unaffected, because Chinese has no plural and `{n} 則參考` was always right.
  link.textContent = t("cite.references", `${plural(keys.size, "reference")}`, { n: keys.size });
  link.addEventListener("click", () => focusReference(citations[0]));
  return link;
}

// A REFERENCE LIST, the way a paper carries one. It replaced a row of `✓ s3 · whole` repeated once
// per citation — four identical lines carrying no information, because a text or web source has a
// single block whose locator is literally "whole" — with one entry per DISTINCT source span,
// numbered, named, and showing the quoted evidence, which is the thing a reader actually wants to
// check.
//
// **The inline highlighter stroke (blueprint §2) cannot be drawn in cross-language mode, and this
// is the honest fallback rather than a workaround.** That stroke is located by finding the
// citation's `quote` as a substring of the answer. Since invariant 39 the answer follows the
// READER's language while the quote stays verbatim in the SOURCE's, so the two never share a
// substring and no span can be located. Restoring it needs the model to mark which part of its own
// answer each citation supports — a schema and instruction change, not something this renderer can
// recover.
// The readable name for a source, shared by the reference list and the viewer modal.
function sourceLabel(source) {
  const preview = source.preview || {};
  if (preview.title) return preview.title;
  return sourceDisplayName(source);
}

// What a reader should see when they point at a citation: the source's own name, plus a locator
// ONLY when it locates something (`page:3`, `ts:04:10`). `whole` is the locator every single-block
// source gets, so showing it says nothing and crowds out the part that does.
function citationHoverLabel(citation) {
  const source = (state.sources || []).find((s) => s.id === citation.source_id);
  const name = source ? sourceLabel(source) : citation.source_id;
  const locator = citation.locator && citation.locator !== "whole" ? citation.locator : "";
  const label = locator ? `${name} · ${locator}` : name;
  return citation.verified
    ? label
    : t("cite.unverifiedHover", `Not found in this source: ${label}`, { label });
}

//: "Ask this again, and replace the answer." A separate factory rather than something
//: `renderAnswerWithCitations` grows, for the reason `saveAsNoteButton` is one: that renderer
//: serves SIX surfaces and a Guide artifact must never sprout a chat action.
function regenerateTurnButton(question, failed = false, replace = true) {
  const wrapper = document.createElement("div");
  wrapper.className = "turn-regenerate";
  const button = document.createElement("button");
  button.type = "button";
  // The same `.ticker-toggle` shape as the steps pill beside it: one row, one weight.
  button.className = "ticker-toggle trace-face";
  i18nText(button, "chat.regenerateTurn", "\u21bb Regenerate");
  i18nTip(
    button,
    "chat.regenerateTurnTip",
    "Ask this question again and replace this answer. Costs a full model run.",
  );
  button.disabled = composerLocked();
  if (failed) {
    i18nText(button, "chat.retry", "Try again");
    i18nTip(button, "chat.retryTip", "Run this question again. Uses another model request.");
    const edit = elt("button", "ticker-toggle trace-face", t("chat.editQuestion", "Edit question"));
    edit.type = "button";
    edit.disabled = composerLocked();
    edit.addEventListener("click", () => store.emit("chat:editQuestion", { question }));
    wrapper.appendChild(edit);
  }
  button.addEventListener("click", () => store.emit(replace ? "chat:regenerate" : "chat:ask", { question }));
  wrapper.appendChild(button);
  return wrapper;
}

// **ONE footer row under an answer, not three lines.** The references link, the steps pill and
// Regenerate each sat on a line of their own (a block button, a block wrapper, then an inline-block
// after it), so the newest answer ended in three short rows of chrome. The references link moves
// out of the rendered answer only when it is that answer's last child, which is where
// `renderAnswerWithCitations` puts it; every other caller of that function keeps its own layout.
function turnFooter(content, turn) {
  const footer = elt("div", "turn-footer");
  const refs = content && content.lastElementChild;
  if (refs && refs.classList.contains("reference-link")) footer.appendChild(refs);
  if (turn.run_id) footer.appendChild(renderTickerAffordance(turn.run_id));
  footer.appendChild(regenerateTurnButton(turn.question, turn.failed, !turn.failed || !!turn.regenerate));
  return footer;
}

function claimReviewLabel(reason) {
  switch (reason) {
    case "number": return t("cite.checkNumber", "Check the number or sign");
    case "unit": return t("cite.checkUnit", "Check the units");
    case "direction": return t("cite.checkDirection", "Check whether the value rose or fell");
    case "bound": return t("cite.checkBound", "Check the limit and whether it includes the endpoint");
    case "negation": return t("cite.checkNegative", "Check the wording of the negative statement");
    case "certainty": return t("cite.checkCertainty", "Check how certain the source is");
    case "causality": return t("cite.checkCause", "Check whether the source establishes a cause");
    case "scope": return t("cite.checkPeriod", "Check the time period of the conclusion");
    default: return t("cite.checkClaim", "Compare the claim with its source");
  }
}

function renderTurn(turn) {
  const wrapper = document.createElement("div");
  wrapper.className = "turn";

  const question = document.createElement("div");
  question.className = "turn-question";
  question.textContent = turn.question;
  wrapper.appendChild(question);

  const answer = document.createElement("div");
  answer.className = "turn-answer";
  if (turn.run_id) answer.dataset.runId = turn.run_id;
  if (turn.pending) {
    answer.classList.add("is-pending");
    //: `chat.thinking` exists and is used 600 lines below for the live ticker BESIDE this bubble —
    //: so the same pending turn read "Thinking…" in English and 思考中… in Chinese at once.
    // The live run row (status, clock, Stop) once it exists; plain text only before that.
    if (turn.statusNode) answer.appendChild(turn.statusNode);
    else answer.textContent = t("chat.thinking", "Thinking\u2026");
  } else if (turn.failed) {
    // Never through `renderAnswerWithCitations`: there is no answer here and nothing to cite. A
    // heading naming the state, then the server's own sentence, which for a BYOK tool is the
    // actionable part.
    answer.classList.add("is-failed");
    answer.appendChild(elt("div", "turn-failed-head", t("chat.askFailed", "That question did not run")));
    answer.appendChild(elt("div", "turn-failed-why", readableError(turn.answer)));
    //: **A WAY TO TRY AGAIN.** The failed branch rendered the heading, the reason and the steps
    //: pill and stopped — while the composer had already cleared, so the reader retyped their
    //: question by hand after a failure they did not cause. The Horizon's failed row has offered
    //: "Try again" the whole time: two tiers answering the same event differently.
    //:
    //: `.turn-regenerate` is hidden by a stylesheet rule on any turn but the last, so a mid-thread
    //: failure does not offer to redo an answer later turns were built on — the same rule the
    //: successful branch relies on, which is why this is the same factory and not a second button.
    answer.appendChild(turnFooter(null, turn));
  } else {
    const content = renderAnswerWithCitations(turn.answer, turn.citations || [], turn.run_id);
    answer.appendChild(content);
    if (!turn.citations?.length) {
      answer.appendChild(elt("small", "evidence-note", t("cite.none", "No passages cited for this answer.")));
    } else if (turn.citations.some(c => c.quote_match === false)) {
      answer.appendChild(elt("small", "evidence-note",
        t("cite.checkQuotes", "A quote differs from the cited passage. Check References.")));
    }
    for (const reason of new Set((turn.citations || []).map(c => c.claim_review).filter(Boolean))) {
      answer.appendChild(elt("small", "evidence-note", claimReviewLabel(reason)));
    }
    // `turn.run_id` is `None`/absent for any turn saved before this field existed — degrades
    // gracefully to no affordance rather than a broken link (schema.ChatTurn.run_id's own doc).
    // Regenerate lives in the row this answer's OTHER affordances already occupy — the references
    // link and the steps pill — at the same quiet weight. Deliberately not a primary button:
    // re-answering costs a full model run, so it must not be the loudest thing under an answer the
    // reader may be perfectly happy with. The overview's own control makes the same call.
    //
    // The LAST turn only, hidden by a stylesheet rule rather than a flag passed in, because turns
    // reach the DOM through two paths (`rebuildHistory` and the `chat:turnAdded` replay) and a rule
    // that reads the DOM is right for both — the same reasoning `.turn-followups` already uses. It
    // also handles the pending row for free: a question in flight is not a moment to redo another.
    answer.appendChild(turnFooter(content, turn));
    // Appended HERE, by renderTurn itself — NOT inside renderAnswerWithCitations, which five OTHER
    // call sites (Guide/Podcast) also use and must never show this button (blueprint's Notes
    // addendum, audit round 1). `generateOverview` appends its own via the same factory, for the
    // same reason: a shared helper the CALL SITE opts into, never a button the shared renderer
    // grows on its own.
    answer.appendChild(saveAsNoteButton(turn.answer));
    answer.appendChild(keepAsMoonButton(turn.answer));
    //: Beside Save-as-note, because they are the two things a reader does with an answer they
    //: value: keep it here, or take it somewhere else. Only the second existed as a select-and-drag.
    answer.appendChild(
      copyButton(() => artifactMarkdown(turn.answer, turn.citations, turn.question))
    );
    // Suggested next questions, from the SAME run that produced the answer — no extra model call.
    // A user found this affordance on the overview and pointed out it appeared exactly once per
    // orbit and never again. Labelled "Ask next" rather than the overview's "Start with":
    // deliberately NOT unified, because the overview's appears before any conversation exists, and
    // "ask next" there would be asking the reader to continue something they have not begun.
    if (turn.follow_ups && turn.follow_ups.length) {
      // Wrapped so the stylesheet can show it on the LAST turn only. Every turn carries its own
      // suggestions (they are persisted per answer), and rendering all of them put a row of chips
      // under every answer in the thread — ten rows in a ten-turn conversation, nine of them
      // offering to continue a conversation that has already continued past them.
      //
      // `:last-child` rather than a flag passed in: turns reach the DOM through TWO paths
      // (`rebuildHistory` and the `chat:turnAdded` replay), and a rule that reads the DOM is right
      // for both without either having to remember. It also handles the pending row for free — a
      // question already in flight is not a moment to suggest another one.
      const block = document.createElement("div");
      block.className = "turn-followups";
      const label = document.createElement("div");
      label.className = "chat-overview-head";
      label.textContent = t("chat.askNext", "Ask next");
      block.appendChild(label);
      block.appendChild(starterQuestionRow(turn.follow_ups));
      answer.appendChild(block);
    }
  }
  wrapper.appendChild(answer);

  return wrapper;
}

// --- The chat overview: the orbit's front page ---------------------------------------------
//
// Adding a source used to leave the screen doing nothing — Chat said "ask a question once you've
// added a source", Studio said "pick a tab to generate it", and both waited on the user to discover
// the next move. The guided feel of an orbit product comes from the artifact appearing IN the
// conversation and being something you ask follow-ups about; a Summary buried in a right-hand tab
// is disconnected from the thread, so even finding it leads nowhere.
//
// THREE states, not two. The first version had only "generated in this page session" vs "not", on a
// DOM flag — so every orbit opened showing the first-run button even mid-conversation (reported
// with a screenshot), and adding a source DELETED the overview and reverted to that same button, so
// "never generated" and "generated but the sources changed" rendered identically. Confiscating an
// overview the user just paid an RLM run for, because they added a source, is worse than showing it
// with a marker: it is still true about the sources it was computed from.
//
//   never generated          ->  the Generate button
//   generated, current       ->  the overview + Save as note
//   generated, sources moved ->  the overview, marked stale, + Regenerate  (+ Save as note: a stale
//                                overview is precisely the one worth keeping before regenerating)
//
// `state.overview` comes from the server, which owns both the artifact and the `stale` verdict.
// Deliberately still an explicit button, NOT auto-generated on open: a guide run is a real RLM loop
// and Phase 2's rule (never spend one nobody asked for) is unchanged.
let overviewToken = 0;

//: True while `generateOverview` owns `#chat-overview` — its pulsing dot, its elapsed counter and
//: its Stop button live there and nowhere else.
//:
//: `renderChatOverview` CLEARS that element, and FIVE things call it for reasons that have nothing
//: to do with the run: `sources:changed`, the source-delete handler, an orbit switch, the rebuild
//: after an `ask`, and an interface-language change. (An earlier version of this comment said three
//: and listed source removal twice; invariant 71 said a DIFFERENT three. The guard is at the TOP of
//: the function, so every caller was covered either way.) So adding a source while an overview
//: generated wiped the progress indicator AND the only Stop — invariant
//: 47's rule broken by a repaint, the same class invariant 60 fixed for the pending chat turn and
//: for exactly the same reason: a repaint must carry the run in flight with it.
//:
//: Worse than it sounds. `sources:changed` deliberately does NOT bump `overviewToken` (stranding a
//: generation the server has already paid for would be the bigger bug), so the run stays live with
//: no way to see or stop it until it lands minutes later.
let overviewRunning = false;

function renderChatOverview() {
  // A run owns this element. It repaints itself when it finishes, cancels or fails, and staleness
  // is recomputed server-side at that point anyway — so there is nothing to lose by deferring.
  if (overviewRunning) return;
  const el = document.getElementById("chat-overview");
  el.textContent = "";
  el.hidden = !state.sources.length;
  if (!state.sources.length) return;

  const overview = state.overview;
  if (!overview) {
    el.appendChild(overviewStarter(t("chat.generateOverview", "Summarise and suggest questions"), t("chat.orJustAsk", "\u2026or just ask a question below.")));
    return;
  }

  const head = document.createElement("div");
  head.className = "chat-overview-head";
  head.textContent = overview.stale
    ? t("chat.overviewStale", "Overview \u00b7 sources have changed since this")
    : t("chat.overview", "Overview");
  el.appendChild(head);

  //: **The overview is PROSE, and it was the one prose surface the reading face never reached.**
  //: `.turn-answer`, `.guide-body`, `.podcast-utterance` and `.source-text` are all set in Literata
  //: under a rule that says "prose is set for reading and everything else is set for scanning" —
  //: and this renders through the very same function as `.turn-answer`, one block above it in the
  //: same scroller. Measured side by side: Public Sans 14.4/21.6 here against Literata 14.4/24.48
  //: directly below. A class rather than putting `.chat-overview` itself in that list, because the
  //: block also holds a head, a Save-as-note button and a Steps pill, which stay in the UI face.
  const body = renderAnswerWithCitations(overview.text, overview.citations || [], overview.run_id);
  body.className = "chat-overview-body";
  el.appendChild(body);
  // The same one-row footer an answer has, so the overview above the thread does not end in two
  // lines of chrome right over an answer that ends in one. No cache guard on the steps pill: it
  // loads the record from the server when this page has none, which is every run after a reload.
  const footer = elt("div", "turn-footer");
  const refs = body.lastElementChild;
  if (refs && refs.classList.contains("reference-link")) footer.appendChild(refs);
  if (overview.run_id) footer.appendChild(renderTickerAffordance(overview.run_id));
  if (footer.children.length) el.appendChild(footer);
  el.appendChild(saveAsNoteButton(overview.text));
  el.appendChild(
    copyButton(() =>
      artifactMarkdown(overview.text, overview.citations, t("chat.overview", "Overview"))
    )
  );

  // FOUR states, not three. Invariant 38 named "never generated / current / stale"; an overview
  // that is current but arrived INCOMPLETE is a fourth, because `/overview` runs Summary and FAQ
  // concurrently and persists the summary even when the FAQ half dies. It rendered as nothing, then
  // (worse) as a note telling the reader to regenerate while the regenerate button was still gated
  // behind `stale` — a message naming an action the page did not offer.
  let offerRegenerate = overview.stale;

  // Only before the conversation starts. These are an invitation to BEGIN — that is the whole
  // reason this row says "Start with" while an answer's says "Ask next" (invariant 56) — and once
  // there are turns the live suggestion is the latest answer's, at the bottom of the thread where
  // the reader actually is. Leaving both on screen put two competing rows a scroll apart.
  if (state.turns && state.turns.length) {
    // nothing: the thread's own latest answer carries the suggestions now
  } else if (overview.starter_questions && overview.starter_questions.length) {
    const label = document.createElement("div");
    label.className = "chat-overview-head";
    label.textContent = t("chat.startWith", "Start with");
    el.appendChild(label);
    el.appendChild(starterQuestionRow(overview.starter_questions));
  } else {
    // An overview with NO starter questions is a half-failure, not an empty result: `/overview`
    // fires a Summary and an FAQ concurrently and persists the summary even when the FAQ half dies
    // (invariant 38). It rendered as nothing at all, so a user whose FAQ half had timed out reported
    // the suggestions as having disappeared from the product — the same "a superseded generation
    // says so" lesson invariant 47 records, on a different path. Saying it, with the button that
    // fixes it, costs one line.
    const note = document.createElement("div");
    note.className = "chat-overview-note";
    note.textContent = t(
      "chat.noStarters",
      "No suggested questions came back with this overview. Regenerate to try again.",
    );
    el.appendChild(note);
    offerRegenerate = true;
  }

  // ONE button, whichever state asked for it — a stale overview and an incomplete one both want
  // the same action, and appending it per-branch would have produced two on an orbit that is both.
  //
  // ALWAYS OFFERED once an overview exists, which it was not: it was gated behind `stale` or
  // "incomplete", so an overview that was current and complete but simply WRONG had no way to be
  // regenerated at all. A user hit exactly that — asked how to press a button that was not on the
  // page — while looking at an overview whose five citations had all failed coordinate
  // verification. Nothing about their sources had changed, so nothing ever made it stale. The
  // podcast has offered a quiet Regenerate in this same state since invariant 42; the overview
  // simply never gained it.
  el.appendChild(
    overviewStarter(
      offerRegenerate
        ? t("chat.regenerateOverview", "\u21bb Regenerate overview")
        : t("chat.refreshOverview", "\u21bb Regenerate"),
      "",
      !offerRegenerate,
    )
  );
}

function overviewStarter(labelText, hintText, quiet) {
  //: The first-run label NAMES BOTH HALVES of what this produces, and it is deliberately not
  //: "Generate overview". `/overview` runs two tasks: a summary AND the starter questions, and the
  //: short label mentioned neither. Worse, it sat one column away from Studio's "Generate Summary",
  //: which runs the SAME summary task while keeping nothing (invariant 38 persists the overview and
  //: not the four Studio kinds), so the two read as one feature offered twice. A user asked which
  //: was which. In Chinese the collision was sharper still: 概覽 and 摘要 are near synonyms.
  //:
  //: Only the FIRST-RUN button changed. The artifact keeps its own name in its heading, where it
  //: sits in the chat thread with nothing to be confused with, and the regenerate label with it.
  //:
  //: This comment lives INSIDE the function on purpose. Above it, it fell within the slice
  //: `test_a_message_naming_an_action_ships_with_that_action` takes of `renderChatOverview`, which
  //: counts a key's occurrences to prove there is exactly one regenerate control. Naming the key in
  //: prose made it two.
  const wrap = document.createElement("div");
  wrap.className = "chat-starter";
  const btn = document.createElement("button");
  btn.type = "button";
  // SECONDARY once an overview exists. Regenerating costs two real RLM runs, so it must not be the
  // loudest thing on a panel that already holds what it makes — the same weighting the podcast's
  // own generate button uses (invariant 42), applied to the control that had been missing entirely.
  btn.className = quiet ? "btn" : "btn btn-primary";
  btn.textContent = labelText;
  // Same reason as the Studio's offer: `renderChatOverview` runs for several reasons unrelated to
  // a run, and each one builds this button fresh.
  queueMicrotask(syncRunGuards);
  btn.addEventListener("click", () => {
    btn.disabled = true;
    void generateOverview();
  });
  wrap.appendChild(btn);
  if (hintText) {
    const hint = document.createElement("div");
    hint.className = "hint";
    hint.textContent = hintText;
    wrap.appendChild(hint);
  }
  return wrap;
}

function starterQuestionRow(questions) {
  const row = document.createElement("div");
  row.className = "starter-questions";
  questions.forEach((question) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "starter-question";
    // textContent, never innerHTML — model-authored text derived from source content a
    // prompt-injected source could influence (invariants 6 and 29).
    chip.textContent = question;
    chip.addEventListener("click", () => {
      // `requestSubmit()` submits as if by the form, so a DISABLED submit button never blocks it;
      // the chips live outside the region `chat:pending` disables, so the guard has to be here.
      //: The LOCK, not the button's state: Send is also disabled whenever the field is EMPTY, which
      //: is exactly when a chip is pressed — so every suggested question did nothing at all.
      if (composerLocked() || !(state.sources || []).length) return;
      //: Asked DIRECTLY, not by writing into the composer and submitting it: that replaced whatever
      //: the reader had half-typed there with the chip's question, and the draft was gone.
      store.emit("chat:ask", { question });
    });
    row.appendChild(chip);
  });
  return row;
}

// One POST; the server runs Summary and FAQ concurrently and persists the result, so nothing is
// lost if this tab closes while it runs.
async function generateOverview() {
  const el = document.getElementById("chat-overview");
  const generation = orbitGeneration;
  const token = (overviewToken += 1);
  const orbitId = state.orbitId;
  if (!orbitId) return;
  const live = () => generation === orbitGeneration && token === overviewToken;
  //: **Release only what is still THIS run's.** Both paths cleared `overviewRunning` and sent
  //: `chat:pending false` before asking whose run it was, so an overview ending in orbit A
  //: unlocked B's composer mid-question (a second paid question could start) and released B's
  //: own overview, whose Stop the next repaint then wiped. An orbit switch already resets both
  //: for the new orbit; a newer overview in this one owns them itself (`token`).
  const releaseIfMine = () => {
    if (!live()) return;
    overviewRunning = false;
    store.emit("chat:pending", { pending: false });
  };

  el.hidden = false;
  el.textContent = "";
  overviewRunning = true;
  // FREEZE THE COMPOSER, at the user's request and twice asked for. It is not needed for
  // correctness — the two runs are independent, `mutate_orbit` re-reads under a per-orbit
  // lock so both writes land (invariant 34), and neither repaint can delete the other's run
  // (invariants 60 and 71). It is what the person using it wants: a question asked into a thread
  // whose overview is being rewritten reads as two things fighting, whether or not they are.
  //
  // The composer only — never the thread. Clearing the conversation was offered as an alternative
  // and is the one thing not to do: it would destroy history to signal a transient state.
  store.emit("chat:pending", { pending: true });

  // The server appends `-summary`/`-faq` to the run id it derives, so both targets are predictable:
  // the ticker follows the summary, and Stop cancels BOTH (an orbit-scoped cancel would leave the
  // FAQ run burning a model call to completion).
    const runToken = crypto.randomUUID();
  const base = `${state.orbitSlug || orbitId}-${runToken}`;
  let cancelled = false;
  const status = runStatus({
    orbitId,
    runIds: [`${base}-summary`, `${base}-faq`],
    label: t("chat.readingSources", "Reading your sources\u2026"),
    onCancel: () => {
      cancelled = true;
      // Another orbit's panel and composer are not this run's to release (see `releaseIfMine`).
      if (!live()) return;
      overviewToken += 1; // strand this generation's own response
      overviewRunning = false; // release BEFORE the repaint, or the guard above swallows it
      store.emit("chat:pending", { pending: false });
      renderChatOverview(); // straight back to the pre-run state, nothing half-written left behind
    },
  });
  el.appendChild(status.node);

  void openTicker(orbitId, `${base}-summary`, (event) => {
    if (!live()) return;
    // `/overview` runs TWO tasks and this ticker follows only the summary. Forwarding its terminal
    // event made "完成" the whole action's headline while the FAQ half was still running and the
    // POST had not returned — measured: a 63KB summary trace beside a 226-byte FAQ trace, its
    // worker still alive, and no response yet. The panel then sat on "Finished" next to a live Stop
    // button, which is invariant 60's rule ("a status line may not claim something the page is not
    // doing") broken by the second run rather than by a phase.
    //
    // `setPhase` is exactly the seam invariant 60 added for a stage the trace cannot see. STOPPABLE,
    // because it genuinely is: `runIds` carries both ids and Stop cancels each by run id.
    if (TERMINAL_KINDS.has(event.kind)) {
      status.setPhase(t("chat.overviewSecondHalf", "Summary done \u00b7 writing suggested questions\u2026"));
      return;
    }
    status.onEvent(event);
  });

  try {
    const orbit = await api(`/orbits/${encodeURIComponent(orbitId)}/overview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // `fresh` when an overview already exists — i.e. the button said Regenerate. dspy's LM cache
      // is on by default, so without this a Regenerate on an unchanged corpus replays the previous
      // run byte-identically for zero model calls, and a button that returns what you already had
      // is a UI that lies. A FIRST generate keeps the cache, where a hit is a free correct answer.
      body: JSON.stringify({ run_id: runToken, fresh: Boolean(state.overview) }),
    });
    status.finish();
    releaseIfMine();
    if (cancelled) return;
    if (!live()) {
      // SUPERSEDED, not lost. Saying nothing here is what made a real report read as "pressed
      // generate, it said Finished, then nothing ever appeared": the response arrived, this guard
      // dropped it silently, and the last ticker line just sat there looking stuck.
      //
      // But `!live()` covers TWO situations and only one of them is this panel's business. If the
      // reader has SWITCHED ORBITS, `#chat-overview` now belongs to a different orbit and
      // writing here would overwrite ITS overview with a note about a run it never started.
      // Superseding is a same-orbit event: a second press of Generate.
      if (generation === orbitGeneration) supersededNote(el);
      return;
    }
    state.overview = orbit.overview;
    ensureTitle(); // the overview arrived, so a run was paid for
    refreshReferenceView();
    renderChatOverview();
    // The thread too: a regenerated overview changes which coordinates come FIRST in the
    // orbit-wide reference order, so every stroke already on screen would keep a number that no
    // longer matches the row it points at. Cheap, and the alternative is a page that is internally
    // inconsistent until the next reload.
    store.emit("chat:rerender", {});
  } catch (err) {
    status.finish();
    releaseIfMine();
    if (cancelled) return;
    if (!live()) {
      if (generation === orbitGeneration) supersededNote(el);
      return;
    }
    //: **The overview the reader already had stays.** This cleared the element and offered only
    //: "↻ Try again", so a failed REgeneration looked like it had deleted a paid overview that was
    //: still persisted (a reload brought it back). Stop already restored it; failure now does too,
    //: with the message above it and the overview's own ↻ Regenerate as the retry.
    if (state.overview) {
      renderChatOverview();
      el.prepend(failureBlock(t("chat.overviewFailed", "The overview did not get made"), err.message));
      return;
    }
    el.textContent = "";
    el.appendChild(
      failureBlock(t("chat.overviewFailed", "The overview did not get made"), err.message)
    );
    el.appendChild(overviewStarter(t("chat.tryAgain", "\u21bb Try again"), ""));
  }
}

// A generation whose result is no longer the current one (the user regenerated, or switched
// orbits and back). The old code returned silently, which is indistinguishable from a hang.
function supersededNote(el) {
  el.textContent = "";
  const note = document.createElement("div");
  note.className = "empty-note";
  note.textContent = t("chat.overviewSuperseded", "That overview was superseded by a newer one.");
  el.appendChild(note);
  el.appendChild(overviewStarter(t("chat.generateOverview", "Summarise and suggest questions"), ""));
}

// The empty orbit's start buttons: pick the source kind, bring the Sources panel forward (it is
// a separate tab in a narrow window), and put the reader in the field. A file opens the picker.
function wireChatStart(start) {
  start.querySelectorAll("[data-start-kind]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const kind = btn.dataset.startKind;
      document.getElementById(`ktab-${kind}`).click();
      setPanel("sources");
      if (kind === "file") document.getElementById("source-file").click();
      else document.getElementById(kind === "url" ? "source-url" : "source-text").focus();
    });
  });
}

function initChatPanel() {
  const history = document.getElementById("chat-history");
  const empty = document.getElementById("chat-empty");
  const overviewEl = document.getElementById("chat-overview");
  const start = document.getElementById("chat-start");
  wireChatStart(start);

  // ONE rebuild, used by every path that redraws the thread. The overview is the thread's first
  // entry now, so a `history.innerHTML = ""` that forgot to put it back would silently delete it —
  // which is exactly what the old sibling layout was avoiding.
  // The placeholder reads "Ask a question once you've added a source" — which is only TRUE while
  // there is no source. It used to be gated on turns alone, so an orbit with eight sources and no
  // conversation still told the reader to add one; a user reported it as confusing, and it is: the
  // sentence describes a precondition they have already met. Once a source exists the invitation is
  // the overview's own button (or its starter questions), a few lines above.
  const syncEmptyNote = (turns, pending) => {
    empty.hidden = turns.length > 0 || Boolean(pending) || (state.sources || []).length > 0;
    start.hidden = empty.hidden;
    // **A thread with nothing in it is an INVITATION, not a card pinned to the top of a void.** An
    // independent review measured it: a bordered box holding one button, above about 550 pixels of
    // empty column. A conversation that has not started has no reason to be top-aligned - there is
    // nothing above for it to sit under - and centring it turns the same two elements from "a
    // widget that loaded" into "the thing to do here".
    //
    // A class on the SCROLLER rather than on the overview, because it is the scroller that has the
    // height; `.chat-overview` also loses its box in this state, which is what stops one CTA
    // reading as a card.
    history.classList.toggle("is-invitation", !turns.length && !pending);
  };

  //: "Clear conversation". Declared up here because the handlers that keep it in sync are the
  //: EXISTING `chat:turnAdded` / `chat:rerender` / `orbit:switched` subscriptions — a second
  //: handler for one event inside one init is what `test_no_event_is_subscribed_twice_inside_one_
  //: init_function` forbids, and rightly: two of them make ordering matter.
  const clearBtn = document.getElementById("chat-clear");
  const syncClearBtn = () => {
    clearBtn.hidden = !state.orbitId || !(state.turns || []).length;
  };


  //: The question currently in flight, if any. `chat:rerender` has to put it back: an independent
  //: review reproduced regenerating the overview mid-question deleting the pending row, its status
  //: and its Stop, leaving a disabled composer with no way to cancel until the answer landed
  //: minutes later — invariant 47's rule broken by a repaint.
  let pendingTurn = null;

  //: How close to the bottom still counts as "at the bottom". A couple of lines of slack, because a
  //: reader who has nudged the wheel by 30px has not left the conversation.
  const PINNED_SLACK = 48;
  const atBottom = () =>
    history.scrollHeight - history.scrollTop - history.clientHeight <= PINNED_SLACK;

  const rebuildHistory = (turns, pending) => {
    //: **A settled turn was never re-scrolled, and the error state is where that costs something.**
    //: Only `chat:turnAdded` scrolled — i.e. when the SHORT pending row appears — never when the
    //: taller real answer or failure block replaced it. Measured after a failed question at
    //: 1440x900: 83px clipped below the fold, containing both of that turn's actions, `Steps` and
    //: `↻ Regenerate`. The one affordance that recovers from the error was the one you could not
    //: see.
    //:
    //: Asked BEFORE the rebuild, because clearing the element resets `scrollTop` to 0 and the
    //: question "was the reader following along" would then always answer yes. Re-pinned only if
    //: they already were: yanking someone back to the bottom while they are reading an earlier turn
    //: is the other half of this bug, and the commoner one.
    const wasPinned = atBottom();
    history.textContent = "";
    history.appendChild(overviewEl);
    history.appendChild(empty);
    history.appendChild(start);
    syncEmptyNote(turns, pending);
    turns.forEach((turn) => history.appendChild(renderTurn(turn)));
    if (pending) history.appendChild(renderTurn(pending));
    //: ...and a RECOVERED run's row (a run found still going after a reload or a return). It lives
    //: in this element too, and every rebuild — a source removed, Clear conversation, an answer
    //: landing — wiped it: its only Stop gone while the run kept billing.
    if (recoveredRow && recoveredRuns.has(state.orbitId)) history.appendChild(recoveredRow);
    if (wasPinned) history.scrollTop = history.scrollHeight;
  };
  const form = document.getElementById("ask-form");
  const input = document.getElementById("ask-input");
  const submitBtn = document.getElementById("ask-submit");

  // Enter sends, Shift+Enter breaks a line. The convention every chat composer uses, and the reason
  // the hint row exists at all: without it this is a rule you can only find by accident.
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey) return;
    // Never steal Enter mid-composition: an IME is still assembling a character, and submitting
    // there would send a half-typed word. `isComposing` is exactly what that flag is for, and this
    // matters far more here than in an English-only UI.
    if (event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    form.requestSubmit();
  });

  // The box grows with the question and stops at the CSS ceiling, then scrolls. Driven from the
  // real scrollHeight rather than a line count, so it is right for wrapped text too.
  const autoGrow = () => {
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight}px`;
    const filled = input.value.trim().length > 0;
    form.classList.toggle("has-text", filled);
    //: **A question needs something to ask ABOUT.** `title` and `overview` both refuse a
    //: source-less orbit and `ask` did not, so the composer accepted a question 20px from a
    //: Studio panel reading "Add a source first, then generate this" and ran a full model loop
    //: against an empty corpus — the one press in the product that spends money for nothing. The
    //: server refuses it now (422); this is the half that means the reader never has to find out.
    const grounded = (state.sources || []).length > 0;
    const send = document.getElementById("ask-submit");
    // The send control reflects whether there is a question to send, the same way the Horizon's
    // capture button does. It was never `disabled` at all, in either state.
    if (send) send.disabled = !filled || !grounded || composerLocked();
    input.placeholder = grounded
      ? t("chat.placeholder", "Ask a grounded question…")
      : t("chat.needsSource", "Add a source first, then ask about it.");
  };
  input.addEventListener("input", autoGrow);
  autoGrow();

  store.on("orbit:switched", () => {
    overviewToken += 1; // an orbit switch strands any generation still in flight
    // ...and releases the panel it owned. Without this the new orbit keeps the OLD run's
    // pulsing dot and Stop, because `renderChatOverview` defers while a run owns the element.
    overviewRunning = false;
    renderChatOverview();
    //: ...and the pending QUESTION, which belongs to the orbit that asked it. Left set, the next
    //: re-render in the new orbit drew orbit A's question as B's — pending, with A's Stop —
    //: and a failure landed in B's thread with a ↻ Regenerate that ran A's question on B's
    //: sources. Coming back to A finds the run through `reattachInFlightRuns`, Stop and all.
    pendingTurn = null;
    // ...and un-freezes the new orbit's composer. AFTER both owners above are released: the
    // handler holds the composer while either is live, so emitting first kept it locked.
    store.emit("chat:pending", { pending: false });
    // The placeholder comes back too: `chat:turnAdded` hides it, and without this a switch FROM a
    // orbit with turns TO an empty one left a blank panel with no "ask a question" prompt at all.
    rebuildHistory([]);
    syncClearBtn();
  });

  // Chat's own reaction to the corpus changing. Re-render only — deliberately NOT a token bump:
  // that would strand a generation the server has already persisted, leaving the user looking at
  // the button after paying for two RLM runs sitting on disk (adding a source while the model works
  // is the exact behaviour invariant 34 documents as real). The re-render flips the overview to
  // stale on its own, because the server's `source_ids` no longer match.
  store.on("sources:changed", ({ sources }) => {
    //: The orbit exists on the server the moment it has a source, so that is when its id becomes
    //: a link worth having — see `openOrbit`, which withholds it until then. `replace`, not
    //: push: this is the same place in history, now addressable.
    if ((sources || []).length && state.orbitId && document.body.dataset.view === "orbit") {
      syncAddressBar(state.orbitId, { replace: true });
    }
    renderChatOverview();
    // Adding the FIRST source has to retire the placeholder immediately — it is the moment its
    // sentence stops being true, and nothing else redraws the thread at that point.
    syncEmptyNote(state.turns || [], pendingTurn);
    //: ...and the composer, whose enabled state and placeholder both depend on there BEING a
    //: source. One subscriber, not two: `test_no_event_is_subscribed_twice_inside_one_init_function`
    //: refuses a second, because two handlers for one event in one function is how an ordering
    //: dependency gets written by accident.
    autoGrow();
  });
  renderChatOverview();

  store.on("chat:turnAdded", ({ turn, restoring }) => {
    empty.hidden = true;
    history.appendChild(renderTurn(turn));
    // Only a NEW turn scrolls to the bottom. Replaying a saved conversation on open used to run
    // this once per turn, so a returning reader landed with the overview — and, on an orbit with
    // turns but no overview yet, the "Generate overview" button — already a thousand pixels above
    // the fold. Invariant 57 says the overview scrolls AWAY as the conversation grows; starting
    // there is a different thing.
    if (!restoring) history.scrollTop = history.scrollHeight;
    syncClearBtn();
  });

  // Something outside the thread changed the orbit-wide reference order (regenerating the
  // overview is the one that does it today), so every turn's stroke numbers have to be recomputed.
  store.on("chat:rerender", () => {
    rebuildHistory(state.turns || [], pendingTurn);
    syncClearBtn();
  });

  store.on("chat:pending", ({ pending }) => {
    //: TWO owners, the overview and a question, and either may still be running when the other
    //: sends `pending: false` — an overview ending mid-question unlocked the composer, and so did a
    //: question ending mid-overview. Held while EITHER is live.
    composerHeld = pending || overviewRunning || Boolean(pendingTurn && pendingTurn.pending);
    document.querySelectorAll(".turn-regenerate button").forEach((button) => {
      button.disabled = composerLocked();
    });
    // While a question runs, disabled. When it finishes, disabled UNLESS there is something to
    // send: `pending: false` used to re-enable it unconditionally, which is why the button came
    // back to life over an empty composer the moment a turn completed.
    submitBtn.disabled = composerLocked() || !input.value.trim() || !(state.sources || []).length;
    input.disabled = composerHeld;
    // Clearing WHILE a question runs is a race with no upside: the server would delete the turns
    // and then `ask`'s own persist would append the answer to the empty list, so the conversation
    // the reader just cleared comes back with one entry. Stop is the control for a run in flight;
    // this one is for a conversation that has finished happening.
    // The SAME lock as Send: a recovered run's answer would bring a cleared conversation back.
    clearBtn.disabled = composerLocked();
  });

  // One flow, two entry points: the composer, and a turn's own "regenerate". Extracted rather than
  // copied — the pending row, the live ticker, the Stop button, the cancel path and the
  // rebuild-from-the-server's-own-record are the parts that would drift, and this file has already
  // paid for a duplicated affordance once (the two "N steps" pills).
  //
  // `regenerate` REPLACES the last turn server-side when the question still matches it. Only the
  // last: every later answer was produced with this one in its `history` (invariant 11), so
  // regenerating mid-thread would leave the answers after it derived from a conversation that no
  // longer exists. The button is offered on the last turn only, and the server re-checks.
  async function askQuestion(question, { regenerate = false } = {}) {
    if (!state.orbitId) {
      notify(t("err.openOrbitFirst", "Open an orbit first."));
      return;
    }
    if (!question) return;

    // The CLIENT picks the run id (blueprint P3.1) — a server-generated one would never reach us
    // until the request was already over, too late to open a live ticker against it.
    const generation = orbitGeneration;
    const askedOrbitId = state.orbitId;
    const token = crypto.randomUUID();
    const runId = `${state.orbitSlug || state.orbitId}-${token}`;

    pendingTurn = { question, regenerate, pending: true, run_id: runId };
    store.emit("chat:turnAdded", { turn: pendingTurn });
    store.emit("chat:pending", { pending: true });

    // The same live surface the Studio actions use, mounted into the pending answer row. Chat had
    // no way to stop a question either, and a question against a large corpus is not quick.
    let cancelled = false;
    const answerEl = history.querySelector(`.turn-answer[data-run-id="${CSS.escape(runId)}"]`);
    const status = runStatus({
      orbitId: askedOrbitId,
      runIds: [runId],
      label: t("chat.thinking", "Thinking\u2026"),
      onCancel: () => {
        cancelled = true;
        // Nothing is in flight any more; a rebuild must not resurrect the row.
        pendingTurn = null;
        store.emit("chat:pending", { pending: false });
        const row = history.querySelector(`.turn-answer[data-run-id="${CSS.escape(runId)}"]`);
        if (row) {
          row.classList.remove("is-pending");
          row.textContent = t("chat.stopped", "(stopped)");
          // Not a later turn: the answer above keeps its ↻ Regenerate and its chips (style.css).
          row.closest(".turn")?.classList.add("is-stopped");
        }
      },
    });
    if (answerEl) {
      answerEl.textContent = "";
      answerEl.appendChild(status.node);
      //: Re-pinned AFTER the status row is in: `chat:turnAdded` scrolled to the bottom while the
      //: row still read "Thinking…", the taller status row then left the thread ~62px short of the
      //: bottom — past `PINNED_SLACK` — and so the landed answer (or failure) was never followed.
      history.scrollTop = history.scrollHeight;
    }
    //: The row travels WITH the pending turn, so a rebuild re-attaches it (see `renderTurn`'s
    //: pending branch). Removing a source emits `chat:rerender`, and the rebuild drew a bare
    //: "Thinking…" — the run's only ⏹ Stop gone while it kept billing.
    if (pendingTurn && pendingTurn.run_id === runId) pendingTurn.statusNode = status.node;

    openTicker(state.orbitId, runId, (evt) => status.onEvent(evt));

    try {
      const result = await api(`/orbits/${encodeURIComponent(state.orbitId)}/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, run_id: token, regenerate }),
      }).catch(err => {
        if (!err.incompleteResponse) throw err;
        return { recoveryError: err };
      });
      // Re-render the whole history from the server's own record rather than mutating the
      // pending row in place — the server is the source of truth for what actually got persisted.
      // Capture the id BEFORE awaiting: re-reading `state.orbitId` here would build
      // `/orbits/null` if the user started a new orbit while the answer was in flight.
      status.finish();
      if (cancelled) return;
      if (generation !== orbitGeneration) return;
      const orbit = await api(`/orbits/${encodeURIComponent(askedOrbitId)}`);
      if (generation !== orbitGeneration) return;
      if (result?.recoveryError && !orbit.turns.some(turn => turn.run_id === runId)) {
        throw result.recoveryError;
      }
      state.turns = orbit.turns;
      // CLEARED before the rebuild: the turn is in `state.turns` now, so a later `chat:rerender`
      // that still held this object would render the same question twice.
      if (pendingTurn && pendingTurn.run_id === runId) pendingTurn = null;
      refreshReferenceView();
      rebuildHistory(state.turns);
      //: The first answer changes two things outside the thread: the overview's "Start with" row
      //: retires (the answer's own "Ask next" takes over), and Clear conversation now has something
      //: to clear. Neither re-decided itself, so a fresh orbit showed two competing chip rows and
      //: no Clear until the next question or a reload.
      renderChatOverview();
      syncClearBtn();
      ensureTitle(); // the answer arrived, so the reader has paid for a run either way
      void result; // already folded into orbit.turns above
    } catch (err) {
      status.finish();
      // `cancelled` covers Stop; `!pendingTurn` covers every other way the row can have gone away
      // before the request settled. Without it a failing run threw INSIDE its own error handler, so
      // the reader saw no error row and no alert — the question simply stopped.
      if (cancelled || !pendingTurn) return;
      //: ...and only THIS run's turn, in THIS orbit: the guard the guide and podcast catches
      //: already had. Without it a failure followed the reader into whichever orbit was open,
      //: with a ↻ Regenerate that ran this orbit's question on that one's sources.
      if (generation !== orbitGeneration || pendingTurn.run_id !== runId) return;
      pendingTurn.pending = false;
      // A FAILURE, flagged as one, rather than the exception text poured into the answer slot. It
      // used to render in the ordinary answer bubble - same surface, same reading face, no colour -
      // with a literal "(error)" prefix doing all the work, so a reader scrolling back read the
      // exception as the model's reply. Worse, the "save as note" control was attached to it, and a
      // note promotes into a real citable Source (invariant 32): the error text could become a
      // SOURCE. `renderTurn` reads this flag and gives the turn its own state.
      // A run the reader stopped is not a failed turn - it is a turn that did not happen. Dropping
      // the row entirely is what "I stopped that" should look like; `cancelled` already covers the
      // Stop pressed in THIS tab, and this covers one pressed in another.
      if (CANCELLED_RUN.test(String(err.message || ""))) {
        // SAY so. Dropping the row is right - a stopped question is not a failed one - but doing it
        // silently means a question stopped from ANOTHER TAB just vanishes, composer already
        // cleared, text unrecoverable. The in-tab Stop shows "(stopped)"; the remote one showed
        // nothing, and that asymmetry was the defect. `run.wasStopped` was written for this and was
        // unreachable on the chat path.
        pendingTurn = null;
        rebuildHistory(state.turns);
        notify(t("run.wasStopped", "You stopped this one."), { tone: "info" });
        return;
      }
      pendingTurn.failed = true;
      pendingTurn.answer = err.message;
      pendingTurn.citations = [];
      rebuildHistory(state.turns, pendingTurn);
    } finally {
      // Only in the orbit that asked: a run ending in A unlocked B's composer while B's own
      // question was still running. A switch already releases the composer for the new orbit.
      if (generation === orbitGeneration) store.emit("chat:pending", { pending: false });
    }
  }

  // The composer clears itself; `askQuestion` does not, because a regenerate has nothing to clear.
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question) return;
    // The lock the send button shows; Enter reaches here without the button (see `composerLocked`).
    if (composerLocked()) return;
    //: **The same gate the send button has.** Enter submits the form whether or not the button is
    //: disabled, so with no sources the question was cleared and came back as a failed turn quoting
    //: the server's `no orbit 'orbit-…' — POST sources to it first`. The question stays in the field.
    if (!(state.sources || []).length) {
      notify(t("chat.needSource", "Add a source first. Every answer is grounded in your sources."));
      setPanel("sources");
      return;
    }
    input.value = "";
    input.style.height = "auto";
    form.classList.remove("has-text");
    const sendBtn = document.getElementById("ask-submit");
    if (sendBtn) sendBtn.disabled = true;
    void askQuestion(question);
  });

  // A turn asks to be redone. Exposed on `store` rather than threaded through `renderTurn`'s six
  // call sites: the button is built far from here and this is the one flow that can run it.
  store.on("chat:ask", ({ question }) => {
    if (composerLocked() || !(state.sources || []).length) return;
    void askQuestion(question);
  });

  store.on("chat:editQuestion", ({ question }) => {
    if (composerLocked()) return;
    if (input.value.trim() && input.value !== question) {
      notify(t("chat.keepDraft", "Finish your current draft before editing another question."));
    } else {
      input.value = question;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    input.focus();
  });

  store.on("chat:regenerate", ({ question }) => {
    // The same lock as Send: ↻ Regenerate is a new paid question too (see `composerLocked`).
    if (composerLocked()) return;
    void askQuestion(question, { regenerate: true });
  });

  // Starting over. Turns were append-only, so a reader who wanted a fresh start had nowhere to go:
  // a source could be deleted and a note could be deleted, but a conversation could only grow.
  // Regenerate replaces the LAST answer and deliberately cannot reach further back (invariant 11);
  // this is the other end of that same fact, and the only honest way to undo a turn in the middle.
  clearBtn.addEventListener("click", async () => {
    // Irreversible, like every other delete here — and unlike removing ONE source, this discards
    // work that cost real model runs, so the confirmation names what survives as well as what goes.
    //
    // The generation is captured for the same reason every other awaiting flow here captures it
    // (`generateOverview`, `askQuestion`, `fetchKind`, the podcast): this one did not, and a
    // orbit switch during the DELETE applied the result to whichever orbit was open when it
    // landed — wiping the NEW orbit's conversation out of client state and off the screen.
    const generation = orbitGeneration;
    const n = (state.turns || []).length;
    const ok = await confirmAction(
      t(
        "chat.clearConfirm",
        `Delete all ${n} questions and answers? Sources, notes and the overview are kept.`,
        { n }
      )
    );
    if (!ok) return;
    clearBtn.disabled = true;
    try {
      const orbit = await api(`/orbits/${encodeURIComponent(state.orbitId)}/turns`, {
        method: "DELETE",
      });
      // The orbit that was cleared is not necessarily the one on screen any more.
      if (generation !== orbitGeneration) return;
      // From the server's own record, never from an assumption about what it did.
      state.turns = orbit.turns;
      refreshReferenceView();
      // `pendingTurn` is CARRIED, not dropped. Clearing is disabled while a question runs (below),
      // so this is defence rather than a live path — but `rebuildHistory(state.turns)` alone would
      // delete a running question's row along with its elapsed counter and its only Stop, which is
      // invariant 47 broken by a repaint and exactly what invariant 60 fixed for `chat:rerender`.
      // Nulling it was worse still: `askQuestion`'s own catch then threw on a null, so a run that
      // failed after a clear rendered no error row and raised no alert — it just stopped.
      rebuildHistory(state.turns, pendingTurn);
      // `refreshReferenceView` above already re-stamped every stroke on the page (`renumberStrokes`),
      // so this needs no `chat:rerender` — emitting one would only rebuild the thread a second time,
      // and `chat:rerender` has exactly one emitter for a reason (regenerating the overview is the
      // thing that changes the orbit-wide order from OUTSIDE the thread).
      //
      // The overview's starter questions come back: they are shown only before a conversation
      // exists, and one no longer does.
      renderChatOverview();
      syncClearBtn();
    } catch (err) {
      notify(t("err.generic", `${readableError(err.message)}`, { message: readableError(err.message) }));
    } finally {
      clearBtn.disabled = false;
    }
  });
  syncClearBtn();
}

// --- Studio panel: Guide tabs -----------------------------------------------------------------

// Fetched ONLY on first tab activation or an explicit regenerate click, never on every tab
// switch — a guide run is a real RLM loop (same latency class as `ask`), so re-running it on every
// idle click would burn a model call for nothing. Cached per orbit, keyed by kind; cleared on
// BOTH an orbit switch AND a source being added — a cached result is stale the moment the corpus
// it was computed from changes, not just when the orbit itself changes.
//: The four Guide kinds have three different shapes — `{text, citations}`, `{items:[{question,
//: answer, citations}]}` and `{events:[{when, what, citations}]}` — so flattening them is a small
//: switch rather than one generic walk. Every branch ends in `artifactMarkdown`, so all four carry
//: their references out in the same form.
//: Must match the tab labels in `index.html` (`#gtab-*`); pinned by a test.
const GUIDE_KIND_LABELS = { summary: "Summary", faq: "FAQ", timeline: "Timeline", insight: "Insight" };

function guideMarkdown(kind, data) {
  if (!data) return "";
  //: English has no dictionary (its words live in `index.html`), so the fallback IS the English
  //: label. Falling back to `kind` gave a copied artifact the heading `## summary`.
  const heading = t(`studio.tab.${kind}`, GUIDE_KIND_LABELS[kind] || kind);
  if (Array.isArray(data.items)) {
    const every = [];
    const body = data.items
      .map((item) => {
        every.push(...(item.citations || []));
        return `**${item.question}**\n\n${(item.answer || "").trim()}`;
      })
      .join("\n\n");
    return artifactMarkdown(body, every, heading);
  }
  if (Array.isArray(data.events)) {
    const every = [];
    const body = data.events
      .map((event) => {
        every.push(...(event.citations || []));
        //: `description`, which is what `schema.TimelineEvent` declares and what the renderer 40
        //: lines below reads. `event.what` existed exactly once in the product — here — so Copy on
        //: a Timeline produced a list of bare dates with every event's text dropped. The harness
        //: fixture was written to match THIS LINE rather than the wire, so the test asserting
        //: `"- **2012** — crossed"` passed on an input the server cannot produce.
        return `- **${event.when}**: ${(event.description || "").trim()}`;
      })
      .join("\n");
    return artifactMarkdown(body, every, heading);
  }
  return artifactMarkdown(data.text, data.citations, heading);
}

function renderGuideContent(kind, data, runId) {
  const container = document.createElement("div");
  container.className = "guide-prose";

  if (kind === "summary" || kind === "insight") {
    container.appendChild(renderAnswerWithCitations(data.text, data.citations || [], runId));
    return container;
  }

  if (kind === "faq") {
    if (!data.items || !data.items.length) {
      container.textContent = t("studio.noFaq", "No FAQ items. The sources did not give enough to ask about.");
      return container;
    }
    data.items.forEach((item) => {
      const div = document.createElement("div");
      div.className = "guide-item";
      const head = document.createElement("div");
      head.className = "guide-item-head";
      head.textContent = item.question;
      div.appendChild(head);
      div.appendChild(renderAnswerWithCitations(item.answer, item.citations || [], runId));
      container.appendChild(div);
    });
    return container;
  }

  // "timeline"
  if (!data.events || !data.events.length) {
    container.textContent = t("studio.noTimeline", "No timeline events. The sources had nothing to place in time.");
    return container;
  }
  data.events.forEach((event) => {
    const div = document.createElement("div");
    div.className = "guide-item";
    const when = document.createElement("div");
    when.className = "guide-item-when";
    when.textContent = event.when;
    div.appendChild(when);
    div.appendChild(renderAnswerWithCitations(event.description, event.citations || [], runId));
    container.appendChild(div);
  });
  return container;
}

//: What each Studio tab is FOR. Shown as the tab's own hover title and as the hint beside its
//: generate button, so the panel explains itself without a permanent paragraph of prose taking up
//: rail space — the pattern `toolscout`/`cve-reverser` already use for their own controls.
const GUIDE_LABELS = {
  summary: "summary",
  faq: "FAQ",
  timeline: "timeline",
  insight: "key insight",
};

function guideLabel(kind) {
  return t(`studio.kind.${kind}`, GUIDE_LABELS[kind] || kind);
}

const GUIDE_HINTS = {
  summary: "A few paragraphs covering what all your sources say, with citations you can check.",
  faq: "The questions your sources actually answer, each with its answer and a citation.",
  timeline: "Dated events pulled out of your sources and put in order.",
  insight: "The single most important takeaway, in one sentence.",
};

function guideHint(kind) {
  return t(`studio.tip.${kind}`, GUIDE_HINTS[kind] || "");
}

function initStudioPanel() {
  const tabs = document.querySelectorAll("#guide-tabs .tab");
  const body = document.getElementById("guide-body");
  const regenerateBtn = document.getElementById("guide-regenerate");
  // Cache VALUE widened to {result, runId} — storing the result alone (an earlier draft's shape)
  // would lose the run id the moment a user switches tabs and back, breaking citation-turn lookup
  // for a tab already left (found during this phase's own pre-implementation audit).
  // Keyed by kind, VALUE `{result, runId}` — storing the result alone would lose the run id the
  // moment a user switches tabs and back, breaking citation-turn lookup for a tab already left.
  const cache = {
    has: (kind) => kind in state.guides,
    get: (kind) => state.guides[kind],
    set: (kind, value) => {
      state.guides[kind] = value;
    },
    // `delete` was lost when this moved from a `Map` onto `state`, and `regenerateBtn` calls it —
    // so Studio's ↻ Regenerate threw `TypeError: cache.delete is not a function` and did nothing.

    delete: (kind) => {
      delete state.guides[kind];
    },
    clear: () => {
      state.guides = {};
      cacheEpoch += 1;
    },
  };
  //: Bumped whenever the cache is CLEARED (sources changed, orbit switched). A regeneration
  //: that is stopped or fails puts the previous guide back only if no clear happened in between —
  //: otherwise it would resurrect a guide made from a corpus that no longer exists.
  let cacheEpoch = 0;
  //: **A running guide OWNS its status row, not the shared panel.** Four tabs share one
  //: `#guide-body`, and every re-render (another tab, a language switch, a source change) wiped it —
  //: taking the run's only ⏹ Stop with it while the run kept billing, and later drawing the result
  //: into whichever tab happened to be open (Summary content under the FAQ label, with FAQ's Copy
  //: and Regenerate). Invariant 71's rule for `#chat-overview`, applied per kind: the row lives
  //: here, `showKind` re-attaches it, and a result lands in ITS kind's cache.
  const running = new Map(); // kind -> the run's status node
  const failures = new Map(); // kind -> the last run's error, shown above whatever that tab holds
  function markRunning(kind, on) {
    const tab = [...tabs].find((candidate) => candidate.dataset.guideKind === kind);
    if (!tab) return;
    tab.classList.toggle("is-running", on);
    tab.querySelector(".tab-busy")?.remove();
    if (on) {
      tab.setAttribute("aria-busy", "true");
      const dot = elt("span", "tab-busy");
      dot.setAttribute("aria-hidden", "true");
      tab.appendChild(dot);
    } else {
      tab.removeAttribute("aria-busy");
    }
  }
  let activeKind = "summary";

  function setActiveKind(kind) {
    activeKind = kind;
    //: **The same contract the outer strip keeps.** Round thirteen made `.studio-view-tab` a real
    //: tablist and left these — and `#source-kind-tabs`, and the podcast Length group — carrying
    //: which one is current in an underline ALONE. `DESIGN.md` §5.4 calls the two strips "the same
    //: idiom"; only one of them kept the promise, which is SC 4.1.2 fixed one level up and left
    //: open one level down inside the same panel.
    tabs.forEach((tab) => {
      const on = tab.dataset.guideKind === kind;
      tab.classList.toggle("is-active", on);
      tab.setAttribute("aria-selected", on ? "true" : "false");
      tab.tabIndex = on ? 0 : -1;
    });
    const panel = document.getElementById("guide-body");
    //: ONE body for four tabs, so the panel says which tab owns it right now rather than carrying
    //: four `aria-labelledby` targets that are mostly wrong.
    if (panel) panel.setAttribute("aria-labelledby", `gtab-${kind}`);
  }

  function renderCached(kind, cached) {
    body.innerHTML = "";
    if (cached.stale) {
      body.appendChild(
        elt("div", "chat-overview-note", t("studio.guideStale",
          "Made from your sources as they were before they changed. ↻ Regenerate to use the current set."))
      );
    }
    body.appendChild(renderGuideContent(kind, cached.result, cached.runId));
    body.appendChild(renderTickerAffordance(cached.runId));
    //: A Guide kind is an artifact too — arguably the most artifact-shaped thing here — and it had
    //: no way out either. `guideMarkdown` flattens whichever shape this kind is.
    body.appendChild(copyButton(() => guideMarkdown(kind, cached.result)));
  }

  async function fetchKind(kind, { previous = null } = {}) {
    if (!state.orbitId) {
      body.innerHTML = "";
      body.classList.remove("is-pending");
      const note = document.createElement("p");
      note.className = "empty-note";
      note.textContent = t("studio.noOrbit", "Open an orbit with sources, then pick a tab to generate it.");
      body.appendChild(note);
      return;
    }
        const generation = orbitGeneration;
    const epoch = cacheEpoch;
    //: **Stop cancels the NEW run; it must not delete the old result.** Regenerate removed the
    //: cached guide before the run began, so Stop showed the empty offer and a failure showed only
    //: the error — and guides live only in this page's memory (invariant 38), so the one the
    //: reader had paid for was gone for good. The overview and the podcast already put their old
    //: artifact back; this is the same rule for the four guides.
    const restorePrevious = () => {
      if (!previous || generation !== orbitGeneration || epoch !== cacheEpoch) return false;
      cache.set(kind, previous);
      refreshReferenceView();
      return true;
    };
    const token = crypto.randomUUID();
    const runId = `${state.orbitSlug || state.orbitId}-${token}`;
    failures.delete(kind);
    let cancelled = false;
    //: Only THIS run's entry. A Summary ending in orbit A deleted B's running Summary — its
    //: busy dot, and after a tab round trip its only Stop — while B's run kept billing. Identity,
    //: not kind, is what says whose row it is.
    const settle = () => {
      if (running.get(kind) !== status.node) return;
      running.delete(kind);
      markRunning(kind, false);
    };
    const status = runStatus({
      orbitId: state.orbitId,
      runIds: [runId],
      label: t("studio.generating", `Generating the ${guideLabel(kind)}\u2026`, { kind: guideLabel(kind) }),
      onCancel: () => {
        cancelled = true;
        settle();
        restorePrevious();
        // Back to the previous guide if there was one, else the offer — nothing half-written.
        if (activeKind === kind) showKind(kind);
      },
    });
    running.set(kind, status.node);
    markRunning(kind, true);
    if (activeKind === kind) showKind(kind);
    openTicker(state.orbitId, runId, (evt) => status.onEvent(evt));
    try {
      const data = await api(`/orbits/${encodeURIComponent(state.orbitId)}/guide/${kind}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ run_id: token }),
      });
      status.finish();
      if (cancelled) return;
      settle();
      if (generation !== orbitGeneration) return;  // switched away — never cache into the new one
      //: `stale` when the sources changed WHILE it ran: the result is paid for, so it is kept, but
      //: it was made from a corpus that no longer exists and must not read as current (a citation
      //: to a removed source looked verified). Invariant 38's third state, for a guide.
      cache.set(kind, { result: data, runId, stale: epoch !== cacheEpoch });
      ensureTitle(); // the guide arrived, so a run was paid for
      refreshReferenceView();
      // Into ITS kind; drawn now only if the reader is looking at that tab.
      if (activeKind === kind) showKind(kind);
    } catch (err) {
      status.finish();
      if (cancelled) return;
      settle();
      if (generation !== orbitGeneration) return;
      // The guide the reader already had comes back, with the failure above it; with nothing to
      // come back, the failure sits above the offer, whose Generate button is the retry.
      restorePrevious();
      failures.set(kind, err.message);
      if (activeKind === kind) showKind(kind);
    }
  }

  // Selecting a tab SHOWS it; it never starts a run. Switching tabs used to fire a real RLM call
  // immediately, so browsing the four kinds to see what they were cost four model runs and a user
  // could not tell which click had committed them to one. The offer is explicit now, matching the
  // chat overview's own "Generate" affordance.
  //: ↻ Regenerate is shown only where there is something to regenerate. It is static markup and
  //: nothing ever toggled it, so on a tab that had generated nothing it sat above the primary
  //: "Generate the Summary" button doing the identical thing under a label implying otherwise:
  //: `cache.delete` on a key that is not there, then the same `fetchKind`. Two controls, one
  //: action, and the quieter one claiming a result exists. This is invariant 71's rule for the
  //: chat overview (the button's WEIGHT varies, its EXISTENCE follows the artifact) applied to the
  //: panel that was missing it. Hiding is safe here: `.guide-regenerate` declares no `display` of
  //: its own and `.btn` carries its own `[hidden]` guard (invariants 36 and 44).
  function showRegenerate(kind) {
    regenerateBtn.hidden = !cache.has(kind);
  }

  function showKind(kind) {
    setActiveKind(kind);
    showRegenerate(kind);
    body.classList.toggle("is-pending", running.has(kind));
    if (running.has(kind)) {
      body.innerHTML = "";
      body.appendChild(running.get(kind));
      return;
    }
    renderIdle(kind);
    if (failures.has(kind)) {
      body.prepend(failureBlock(t("studio.guideFailed", "That did not run"), failures.get(kind)));
    }
  }

  // What a tab shows when nothing is running for it: its guide, or the offer to make one.
  function renderIdle(kind) {
    if (cache.has(kind)) {
      renderCached(kind, cache.get(kind));
      return;
    }
    body.innerHTML = "";
    if (!state.orbitId || !state.sources.length) {
      const note = document.createElement("p");
      note.className = "empty-note";
      note.textContent = t("studio.addSourceFirst", "Add a source first, then generate this.");
      body.appendChild(note);
      return;
    }
    const offer = document.createElement("div");
    offer.className = "chat-starter";
    const btn = document.createElement("button");
    btn.type = "button";
    // `.btn`, not `.btn-primary`. The Studio is a secondary surface, and its Generate sat 500px
    // from the chat's "Summarise and suggest questions" in an identical copper fill at an identical
    // weight - two primary actions with near-synonymous labels on one screen. Demoting this one
    // removes a fill and makes the pair read as what they are: the thread's opener, and a Studio
    // artifact you ask for.
    btn.className = "btn";
    btn.textContent = t("studio.generate", `Generate ${guideLabel(kind)}`, { kind: guideLabel(kind) });
    btn.addEventListener("click", () => fetchKind(kind));
    offer.appendChild(btn);
    // Rebuilt on every tab switch, so the guard has to be re-applied to the NEW button.
    queueMicrotask(syncRunGuards);
    const hint = document.createElement("p");
    // `.hint`, not `.empty-note`. It describes what the button above it will MAKE; an empty state
    // reports that there is nothing here. They shared a class and therefore a voice, which is the
    // thing the References panel was pulled up on - "what this is" and "there is nothing here" have
    // to read differently or neither lands.
    hint.className = "hint";
    hint.textContent = guideHint(kind);
    offer.appendChild(hint);
    body.appendChild(offer);
  }

  tabs.forEach((tab) => {
    tab.addEventListener("click", () => showKind(tab.dataset.guideKind));
    //: Arrow-key roving, which a tablist owes — see the same handler on `.studio-view-tab`.
    tab.addEventListener("keydown", (event) => {
      const list = [...tabs];
      const step = { ArrowRight: 1, ArrowLeft: -1, Home: -list.length, End: list.length }[event.key];
      if (step === undefined) return;
      event.preventDefault();
      const next = list[Math.min(list.length - 1, Math.max(0, list.indexOf(tab) + step))];
      showKind(next.dataset.guideKind);
      next.focus();
    });
  });

  regenerateBtn.addEventListener("click", () => {
    const previous = cache.get(activeKind) || null;
    cache.delete(activeKind);
    // Hidden for the duration: the run has no cached result behind it any more, and `runStatus`
    // owns the panel while it is in flight (invariant 47).
    showRegenerate(activeKind);
    fetchKind(activeKind, { previous });
  });

  function invalidateCache() {
    cache.clear();
  }

  // Opening an orbit does NOT auto-fetch a Guide kind — that would burn a model call just from
  // opening an orbit. Neither does SELECTING a tab any more (see `showKind`); every run is an
  // explicit button press.
  // The other orbit's runs are not this one's: their results are refused by the generation
  // guard, so their rows and marks must not follow the reader in.
  store.on("orbit:switched", () => {
    invalidateCache();
    running.forEach((_node, kind) => markRunning(kind, false));
    running.clear();
    failures.clear();
    showKind("summary");
  });
  // A source changing invalidates the cache AND re-renders, so the panel goes back to offering a
  // fresh generation rather than silently holding a result computed from a corpus that has moved.
  //: `relabel`: a LANGUAGE switch re-emits this to redraw labels, and treating it as a corpus
  //: change threw away every generated guide — memory-only (invariant 38), so gone for good —
  //: behind a setting whose own help says it "never" touches what the model writes.
  store.on("sources:changed", ({ relabel } = {}) => {
    if (!relabel) {
      invalidateCache();
      failures.clear();
    }
    showKind(activeKind);
  });

  showKind("summary");
}

// --- Studio panel: podcast player ------------------------------------------------------------

function formatTimecode(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const ss = String(total % 60).padStart(2, "0");
  const mm = Math.floor(total / 60) % 60;
  const hh = Math.floor(total / 3600);
  // An hour component only when there is one, so a three-minute episode stays `2:41` rather than
  // `0:02:41` — but a long one no longer renders `63:05`.
  return hh ? `${hh}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}

//: The play/scrub/time controls, driving a headless `<audio>`. A real `<button>` and a real
//: `<input type="range">` rather than hand-rolled widgets: both are keyboard-operable and
//: screen-reader-nameable for free, and a slider is the one control where re-implementing the
//: interaction (drag, arrows, Home/End, page keys) buys nothing and loses a lot.
function buildTransport(player) {
  const bar = elt("div", "transport");

  const toggle = elt("button", "transport-play");
  toggle.type = "button";
  const scrub = document.createElement("input");
  scrub.type = "range";
  scrub.className = "transport-scrub";
  scrub.min = "0";
  scrub.max = "0";
  scrub.step = "0.1";
  scrub.value = "0";
  scrub.disabled = true;
  scrub.setAttribute("aria-label", t("podcast.seek", "Seek"));
  const clock = elt("span", "transport-time", "--:-- / --:--");

  const paintToggle = () => {
    const playing = !player.paused && !player.ended;
    toggle.textContent = playing ? "\u23f8" : "\u25b6";
    const label = playing ? t("podcast.pause", "Pause") : t("podcast.play", "Play");
    toggle.setAttribute("aria-label", label);
    toggle.dataset.tip = label;
  };
  const paintClock = () => {
    const total = Number.isFinite(player.duration) ? formatTimecode(player.duration) : "--:--";
    clock.textContent = `${formatTimecode(player.currentTime || 0)} / ${total}`;
    //: A range's value is a NUMBER to a screen reader ("437"), which means nothing here. The
    //: position is a TIME, so it is announced as one.
    scrub.setAttribute("aria-valuetext", clock.textContent);
  };

  toggle.addEventListener("click", () => {
    if (player.paused || player.ended) {
      // Same swallow as `seek`: the promise rejects when the media cannot start (the persisted file
      // was cleared and `audio/file` 404s, or an autoplay policy blocks it).
      const played = player.play();
      if (played && typeof played.catch === "function") played.catch(() => {});
    } else {
      player.pause();
    }
  });
  //: Live scrubbing: `input` fires throughout a drag and for every arrow key, and seeking on each
  //: one is what makes the transcript's `.is-speaking` follow the handle instead of jumping at the
  //: end. `timeupdate` then writes the same value back, so the two never fight.
  scrub.addEventListener("input", () => {
    player.currentTime = Number(scrub.value);
    paintClock();
  });

  player.addEventListener("loadedmetadata", () => {
    if (!Number.isFinite(player.duration)) return;
    scrub.max = String(player.duration);
    scrub.disabled = false;
    paintClock();
  });
  player.addEventListener("timeupdate", () => {
    scrub.value = String(player.currentTime);
    paintClock();
  });
  ["play", "pause", "ended"].forEach((kind) => player.addEventListener(kind, paintToggle));

  paintToggle();
  paintClock();
  bar.append(toggle, scrub, clock);
  return bar;
}

function renderPodcastUtterance(utterance, runId, { start = null, onSeek = null } = {}) {
  const div = document.createElement("div");
  div.className = "podcast-utterance";

  const speaker = document.createElement("div");
  speaker.className = "podcast-speaker";
  //: Translated: this repeats once per utterance down a transcript of up to 90 lines, and the
  //: product already had the Chinese term — `settings.voiceA` says 主持人 A four screens away.
  speaker.textContent =
    utterance.speaker === "host_a"
      ? t("podcast.hostA", "Host A")
      : t("podcast.hostB", "Host B");

  // A timecode only when the provider actually reported one. Without it the line stays a plain
  // transcript entry rather than showing a made-up 0:00 or becoming a seek target that lies.
  if (start !== null) {
    const stamp = document.createElement("button");
    stamp.type = "button";
    stamp.className = "podcast-timecode";
    stamp.textContent = formatTimecode(start);
    stamp.addEventListener("click", () => onSeek && onSeek(start));
    speaker.appendChild(stamp);
    div.classList.add("is-seekable");
    div.addEventListener("click", (event) => {
      // The line itself seeks, but never when the click was meant for something inside it — a
      // citation span opens its reference, the timecode has its own handler, and
      // `.reference-link` is the "N references" button `renderAnswerWithCitations` appends as a
      // SIBLING inside this same utterance. That one was MISSING while two dead classes from the
      // replaced citation-list markup were still listed — found by an independent review, and it
      // meant clicking "2 references" both jumped the player and switched the panel away.
      if (event.target.closest(".citation, .reference-link, .podcast-timecode")) {
        return;
      }
      // `click` also fires on the mouseup that ends a drag-selection, so selecting transcript prose
      // to quote it would otherwise seek and autoplay.
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.toString().trim()) return;
      if (onSeek) onSeek(start);
    });
  }

  div.appendChild(speaker);
  div.appendChild(renderAnswerWithCitations(utterance.text, utterance.citations || [], runId));
  return div;
}

// Renders an episode: player, download, transcript. ONE function for both the just-generated case
// and the reopened-orbit case, so a persisted episode can never render differently from a fresh
// one — the shape the podcast was missing before it was persisted at all.
//
// `audioSrc` is a URL on this server (`GET .../audio/file`), not an object URL: the browser can
// range-request it, so seeking in a long episode doesn't re-download it, and reopening an orbit
// costs no re-synthesis. The `cacheBust` token is what makes REGENERATING visible — the path is
// stable per orbit, so without it the browser would keep serving the previous episode.
function renderPodcast(body, { utterances, runId, audioSrc, stale, suffix, offsets }) {
  body.innerHTML = "";

  //: **A persisted episode whose FILE is gone rendered a fully armed, completely dead transport.**
  //: `GET .../audio/file` 404s, `player.play()`'s promise rejects, and the rejection is swallowed
  //: (deliberately — an unhandled rejection in the console is worse) — so pressing Play produced
  //: nothing at all: no toast, no state change, no message, on the most expensive artifact the
  //: product makes (invariant 64) and the one it persists on purpose (invariant 42). Reachable by
  //: any backup restore, any `audio/` cleanup, or a desktop sync that moves the JSON without the
  //: blob. The Download link pointed at the same 404.
  //:
  //: The server already says so: `audio_suffix` is null when `find_audio` finds nothing. So the
  //: state is STATED — DESIGN §8's rule — and the transcript, which is the part that survived, is
  //: kept. A Play button that can never play is invariant 60's claim in a control.
  const missing = !suffix;

  if (stale) {
    const note = document.createElement("div");
    note.className = "chat-overview-head";
    note.textContent = t("podcast.stale", "Podcast · sources have changed since this");
    body.appendChild(note);
  }

  const player = document.createElement("audio");
  //: **Headless, with a transport built out of this product's own parts.** `controls = true` gave
  //: the most expensive artifact in the product the browser's stock black pill — play, slider,
  //: volume, a `⋮` overflow menu — sitting inside a hand-drawn ink-on-paper panel, and it was the
  //: only un-themed surface left: the native file picker was replaced for showing OS chrome in the
  //: wrong locale, and the scrollbars and `<select>`s were themed for the same reason. It is also
  //: the worst one to leave cross-platform, because a Tauri build is WKWebView on macOS, WebView2
  //: on Windows and WebKitGTK on Linux — three genuinely different players, none of them this one.
  //: The element still does all the work; only its chrome is ours.
  //: `metadata`, not `none`: `none` left the duration unknown until the reader pressed play, so the
  //: transport opened with a dead scrub bar and `--:--`. `metadata` fetches the header, not the
  //: episode, which is what the original "don't pull a multi-MB file on every orbit open" was
  //: protecting — and `audio/file` is a `FileResponse`, which serves ranges.
  if (missing) {
    const gone = elt("div", "podcast-gone");
    gone.appendChild(
      i18nText(
        elt("span", "podcast-gone-why"),
        "podcast.audioGone",
        "This episode's audio is gone. The transcript is still here."
      )
    );
    body.appendChild(gone);
  } else {
    player.preload = "metadata";
    player.src = audioSrc;
    body.appendChild(player);
    body.appendChild(buildTransport(player));
  }

  const download = document.createElement("a");
  download.className = "btn podcast-download";
  download.href = audioSrc;
  // A model-authored title reaches a filename here, so it is slugged rather than interpolated:
  // `download` is an attribute the browser turns into a path component.
  const stem = (state.title || state.orbitId || "orbit")
    .replace(/[^\w\u4e00-\u9fff-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  // The extension follows the SERVED file, not a hardcoded guess: chatterbox writes WAV and edge-tts
  // writes MP3, so naming the download `.mp3` unconditionally would mislabel half of them. An audit
  // found this listed among invariant 43's "handled" consequences when it was not.
  const ext = (suffix || "").replace(/^\./, "");
  download.download = ext ? `${stem || "orbit"}.${ext}` : stem || "orbit";
  download.textContent = ext
    ? t("podcast.download", `\u2913 Download ${ext}`, { ext })
    : t("podcast.downloadPlain", "\u2913 Download audio");
  //: Not offered when there is nothing behind it — it pointed at the same 404 as the Play button,
  //: with a `download` filename and no extension.
  if (!missing) body.appendChild(download);

  if (runId) body.appendChild(renderTickerAffordance(runId));

  const transcript = document.createElement("div");
  transcript.className = "podcast-transcript";

  // Timing is usable only when there is exactly one offset per utterance AND the offsets actually
  // advance. The length check alone is not enough: a provider that reports no boundaries at all
  // yields `[0.0, 0.0, ...]`, which is the RIGHT LENGTH and would stamp every line `0:00`, highlight
  // the second row for the whole episode and seek every click to zero (an independent review
  // simulated exactly that). A persisted episode from before offsets existed has none and falls
  // back here too — mis-aligned subtitles are worse than none, and `schema.Podcast.offsets` says so.
  const timed =
    Array.isArray(offsets) &&
    offsets.length === utterances.length &&
    offsets.every((v, i) => Number.isFinite(v) && v >= 0 && (i === 0 || v > offsets[i - 1]));
  const seek = (seconds) => {
    // `seconds`, not `t`. This parameter was RENAMED from `t` to stop it shadowing the i18n
    // function (an independent review found three such closures and warned that adding a
    // translated string inside one would throw) — and the body was not renamed with it, so every
    // seek assigned the i18n FUNCTION to `currentTime`, coerced to NaN, and did nothing. Clicking a
    // timecode silently stopped working, reported by a user.
    player.currentTime = seconds;
    // The play promise rejects when the media cannot start (the persisted file was cleared and
    // `audio/file` 404s, or autoplay policy blocks it). Seeking still worked; swallow it rather
    // than leaving an unhandled rejection in the console.
    const played = player.play();
    if (played && typeof played.catch === "function") played.catch(() => {});
  };
  const rows = utterances.map((u, i) => {
    const row = renderPodcastUtterance(u, runId, {
      start: timed ? offsets[i] : null,
      onSeek: timed ? seek : null,
    });
    transcript.appendChild(row);
    return row;
  });
  body.appendChild(transcript);

  if (!timed) return;
  // Only a timed transcript becomes its own scroll box; an untimed one has nothing following it and
  // reads better inline.
  transcript.classList.add("is-timed");

  // Subtitle behaviour: the line whose window contains the playhead is current. `timeupdate` fires
  // ~4x a second, so this runs often — it does an O(n) scan over a transcript of a few dozen lines
  // and touches the DOM only when the index actually changes.
  let current = -1;
  player.addEventListener("timeupdate", () => {
    const t = player.currentTime;
    let index = -1;
    for (let i = 0; i < offsets.length; i += 1) {
      if (offsets[i] <= t) index = i;
      else break;
    }
    if (index === current) return;
    if (rows[current]) rows[current].classList.remove("is-speaking");
    current = index;
    const row = rows[current];
    if (!row) return;
    row.classList.add("is-speaking");
    // Scroll the transcript's OWN box (it has `overflow-y: auto`), never `scrollIntoView` — that
    // walks EVERY scrollable ancestor, so a listener who had scrolled the studio column away to
    // read something else got dragged back to the podcast panel every few seconds. Measured with
    // rects rather than `offsetTop`, which is relative to whatever the offsetParent happens to be
    // and would silently mis-scroll if this box ever stops being positioned. Only move when the
    // line is actually outside the box.
    const rowBox = row.getBoundingClientRect();
    const viewBox = transcript.getBoundingClientRect();
    if (rowBox.top < viewBox.top) {
      transcript.scrollTop -= viewBox.top - rowBox.top;
    } else if (rowBox.bottom > viewBox.bottom) {
      transcript.scrollTop += rowBox.bottom - viewBox.bottom;
    }
  });
}

//: The reader's last choice, remembered across reloads. `localStorage` rather than a server
//: setting: it is a per-listen preference, not a property of the orbit, and the settings page is
//: deliberately narrow (invariant 41).
const PODCAST_LENGTH_KEY = "penumbra-podcast-length";
const PODCAST_LENGTHS = new Set(["short", "default", "long"]);

function podcastLength() {
  const stored = localStorage.getItem(PODCAST_LENGTH_KEY);
  return PODCAST_LENGTHS.has(stored) ? stored : "default";
}

function initPodcastPlayer() {
  const generateBtn = document.getElementById("podcast-generate");
  const body = document.getElementById("podcast-body");

  const lengthOpts = [...document.querySelectorAll(".podcast-length .length-opt")];
  const paintLength = () => {
    const current = podcastLength();
    //: `aria-pressed`, not `aria-selected`: these three change a VALUE the next run will use, they
    //: do not switch a view, so they are toggles rather than tabs. Which one is chosen was carried
    //: by a fill alone — and this one decides how much the next press costs (invariant 63).
    lengthOpts.forEach((opt) => {
      const on = opt.dataset.length === current;
      opt.classList.toggle("is-active", on);
      opt.setAttribute("aria-pressed", on ? "true" : "false");
    });
  };
  lengthOpts.forEach((opt) => {
    opt.addEventListener("click", () => {
      localStorage.setItem(PODCAST_LENGTH_KEY, opt.dataset.length);
      paintLength();
    });
  });
  paintLength();

  // No object-URL bookkeeping any more: the audio is a real URL on this server, so there is nothing
  // to revoke and no revocation ORDER to get right (blueprint P2.6's fix is moot rather than wrong).
  function clearPlayer() {
    body.innerHTML = "";
  }

  //: The persisted episode, rendered from `state.podcast`. Also what a STOPPED or FAILED
  //: regeneration falls back to: the panel is cleared when a run starts, and neither path put the
  //: old episode back, so pressing Stop looked like it had deleted the episode (the file on disk
  //: was fine — a reload brought it back). The overview's regenerate-then-Stop already restored
  //: its old content; now the podcast does too.
  function renderSavedEpisode() {
    const podcast = state.podcast;
    if (!podcast || !state.orbitId) return;
    renderPodcast(body, {
      utterances: podcast.utterances,
      runId: podcast.run_id,
      //: Versioned by the episode's run id, as the freshly generated path is: after a regeneration
      //: the plain URL may still be cached with the PREVIOUS episode's bytes.
      audioSrc: withToken(
        `/orbits/${encodeURIComponent(state.orbitId)}/audio/file` +
          (podcast.run_id ? `?v=${encodeURIComponent(podcast.run_id)}` : "")
      ),
      suffix: podcast.audio_suffix,
      offsets: podcast.offsets,
      stale: podcast.stale,
    });
  }

  // THREE states, the same shape the chat overview already has (invariant 38): never generated ->
  // an offer; generated -> the episode, with regeneration a quieter second action; generated but
  // STALE -> the episode, marked, and the same regenerate button reading as the obvious next move.
  // It used to be one permanent primary button sitting above a player that already existed, which
  // put the most prominent control in the panel on the one action a reader with an episode is least
  // likely to want — and made "have I already made one?" a question the button could not answer.
  //: Re-DECIDE the button rather than switching it on. A question may be running in this orbit
  //: (asking during a podcast is allowed), and `syncRunGuards` — which would keep every starter
  //: off while it does — skipped this button because it was already disabled by its own run. So
  //: Stop or a failure turned Generate back on mid-question.
  function releaseGenerate() {
    syncGenerateButton();
    queueMicrotask(syncRunGuards);
  }

  function syncGenerateButton() {
    const podcast = state.podcast;
    //: **The most expensive press in the product was live on an empty orbit.** The four Studio
    //: guide tabs are gated by `showKind` ("Add a source first, then generate this"); this button
    //: lives statically in `index.html` and its only guard was "is an orbit open". The selected
    //: Studio tab is remembered, so a reader who last used Audio presses "+ New orbit" and lands
    //: on an enabled Generate podcast — a `long` tier is `PODCAST_TIMEOUT_FACTOR` 5.0 over 60-90
    //: accumulated utterances (invariant 64), spent on a corpus that is the empty string. The
    //: server refuses it now; this is the half that means the reader never finds out that way.
    const grounded = (state.sources || []).length > 0;
    generateBtn.disabled = !grounded;
    generateBtn.dataset.tip = grounded
      ? t("podcast.generateTip", "Writes a script from your sources, then speaks it.")
      : t("podcast.needsSource", "Add a source first, then generate this.");
    if (!podcast) {
      generateBtn.textContent = t("podcast.generate", "Generate podcast");
      generateBtn.className = "btn btn-offer btn-block";
      return;
    }
    generateBtn.textContent = podcast.stale
      ? t("podcast.regenerateStale", "\u21bb Regenerate \u00b7 sources have changed")
      : t("podcast.regenerate", "\u21bb Regenerate podcast");
    // Secondary once an episode exists: regenerating costs a full model run plus synthesis
    // (invariant 43), so it must not be the loudest thing on a panel that already has what it makes.
    generateBtn.className = "btn btn-block";
  }

  // A persisted episode renders on open, which is the whole point of persisting it.
  store.on("orbit:switched", () => {
    clearPlayer();
    syncGenerateButton();
    renderSavedEpisode();
  });

  // Adding or removing a source flips `podcast.stale` server-side, and the button's LABEL carries
  // that verdict — so it has to follow. Only the button: re-rendering the panel would rebuild its
  // `<audio>` and interrupt playback, which is the same reason `renumberStrokes` re-stamps rather
  // than re-renders. The stale marker inside the player catches up on the next open.
  store.on("sources:changed", () => syncGenerateButton());

  generateBtn.addEventListener("click", async () => {
    if (!state.orbitId) {
      notify(t("err.openOrbitFirst", "Open an orbit first."));
      return;
    }
    generateBtn.disabled = true;
    const generation = orbitGeneration;
    const token = crypto.randomUUID();
    const runId = `${state.orbitSlug || state.orbitId}-${token}`;
    body.classList.add("is-pending");
    body.innerHTML = "";
    let cancelled = false;
    const status = runStatus({
      orbitId: state.orbitId,
      runIds: [runId],
      label: t("podcast.writing", "Writing the script\u2026"),
      onCancel: () => {
        cancelled = true;
        body.classList.remove("is-pending");
        clearPlayer();
        if (generation === orbitGeneration) renderSavedEpisode();
        releaseGenerate();
      },
    });
    body.appendChild(status.node);
    // TWO phases, and only the FIRST is a traced, cancellable subprocess run. When the script run
    // ends the server starts synthesizing in-process (invariant 29) — no trace events, no way to
    // stop it, and up to fifteen minutes on the local provider (invariant 43). The label said
    // "Writing the script" for that whole second stretch, which is not what was happening.
    openTicker(state.orbitId, runId, (evt) => {
      status.onEvent(evt);
      // `done` ONLY, not every terminal kind: announcing a stage that will never start — and
      // greying out Stop — is worse than saying nothing while the HTTP error lands.
      if (evt.kind === "done") {
        status.setPhase(
          t("podcast.synthesizing", "Synthesizing the audio\u2026 (this stage cannot be stopped)"),
          { stoppable: false },
        );
      }
    });
    try {
      const data = await api(`/orbits/${encodeURIComponent(state.orbitId)}/audio`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // See generateOverview: `fresh` exactly when this press is a REGENERATE.
        body: JSON.stringify({
          run_id: token,
          length: podcastLength(),
          fresh: Boolean(state.podcast),
        }),
      });
      status.finish();
      if (cancelled) return;
      if (generation !== orbitGeneration) return;  // switched away — the old episode is not theirs
      body.classList.remove("is-pending");
      body.innerHTML = "";

      if (!data.utterances.length) {
        //: The server CLEARED the episode and its audio for an empty script (invariant 42), so the
        //: page must forget it too — or a later Stop would restore it with a Play that 404s.
        state.podcast = null;
        body.textContent = t("podcast.empty", "No podcast script. The sources did not give enough to discuss.");
        syncGenerateButton();
        return;
      }

      state.podcast = {
        utterances: data.utterances,
        run_id: runId,
        offsets: data.offsets,
        //: Kept, because `renderSavedEpisode` reads it to know the file exists: without it a Stop or
        //: failed REgeneration re-rendered this episode as "This episode's audio is gone" and took
        //: away Play and Download, while the mp3 sat intact on disk.
        audio_suffix: data.audio_suffix,
        stale: false,
      };
      ensureTitle(); // the episode arrived, so a run was paid for
      renderPodcast(body, {
        utterances: data.utterances,
        runId,
        // Cache-busted: the path is stable per orbit, so without this the browser would keep
        // serving the episode it already has and "Regenerate" would look like it did nothing.
        audioSrc: withToken(
          `/orbits/${encodeURIComponent(state.orbitId)}/audio/file?v=${token}`
        ),
        stale: false,
        suffix: data.audio_suffix,
        offsets: data.offsets,
      });
      // The panel now HAS an episode, so the button stops offering to make one.
      syncGenerateButton();
    } catch (err) {
      status.finish();
      if (cancelled) return;
      if (generation !== orbitGeneration) return;
      body.classList.remove("is-pending");
      body.textContent = "";
      // The episode that was there before is still there: show it under the failure.
      renderSavedEpisode();
      body.prepend(failureBlock(t("podcast.failed", "The episode did not get made"), err.message));
    } finally {
      //: Only in the orbit that pressed it. An episode ending in A switched B's Generate back ON
      //: in the middle of B's own run, and a press started a second paid run whose status row the
      //: first one's render then overwrote — no Stop for it anywhere. A switch re-decides the
      //: button for the new orbit (`syncGenerateButton`).
      if (generation === orbitGeneration) releaseGenerate();
    }
  });

  // NO second `orbit:switched` subscriber here. There used to be one (`clearPlayer`), registered
  // AFTER the render handler above — and `store.emit` runs subscribers in registration order, so it
  // blanked the panel the render handler had just filled. A persisted episode therefore never
  // appeared on orbit open, which is the entire point of persisting it. The render handler
  // clears first itself.
}

// --- Notes section (Studio panel) ----------------------------------------------------------------
//
// NotebookLM's research-loop closing feature: a manual note, or a Chat answer saved as one
// (`addNote`, wired from `renderTurn`), can later be PROMOTED into a real, independently-
// citable source — the "read a source → note something → the note becomes a source → keep going"
// loop this project had no concept of at all before this. Built with createElement/textContent
// throughout, same discipline every other list in this file already follows — a note's `text` is
// user-authored (or copied from a model answer) and never assumed safe to treat as markup.

function renderNoteItem(note) {
  const li = document.createElement("li");
  li.className = "note-item";

  const text = document.createElement("div");
  text.className = "note-text";
  text.textContent = note.text;
  li.appendChild(text);

  const actions = document.createElement("div");
  actions.className = "note-actions";

  const promoteBtn = document.createElement("button");
  promoteBtn.type = "button";
  promoteBtn.className = "btn note-promote";
  promoteBtn.textContent = t("notes.promote", "→ Keep as a moon");
  // `data-tip`, not the native `title`: this project's own tooltip is instant and styled, and the
  // native one's ~1s delay is what made hover help feel disconnected from the hover effect.
  promoteBtn.dataset.tip = t(
    "notes.promoteHelp",
    "Turn this note into a real source. Only then can a later question cite it; a note on its own is just text, with no citations.",
  );
  promoteBtn.addEventListener("click", async () => {
    promoteBtn.disabled = true;
    try {
      const orbit = await api(
        `/orbits/${encodeURIComponent(state.orbitId)}/notes/${encodeURIComponent(note.id)}/promote`,
        { method: "POST" }
      );
      state.sources = orbit.sources;
      state.notes = orbit.notes;
      store.emit("sources:changed", { sources: state.sources });
      store.emit("notes:changed", { notes: state.notes });
    } catch (err) {
      notify(t("err.promoteNote", `Could not promote note: ${err.message}`, { message: err.message }));
      promoteBtn.disabled = false;
    }
  });
  actions.appendChild(promoteBtn);

  const deleteBtn = document.createElement("button");
  deleteBtn.type = "button";
  deleteBtn.className = "btn note-delete";
  deleteBtn.textContent = "✕";
  //: Named, and CONFIRMED like every other delete here (source, orbit, Horizon Forget): a note is
  //: the reader's own words, and one stray click removed it for good with nothing to undo.
  deleteBtn.setAttribute("aria-label", t("notes.delete", "Delete this note"));
  deleteBtn.dataset.tip = t("notes.delete", "Delete this note");
  deleteBtn.addEventListener("click", async () => {
    if (!(await confirmAction(t("notes.deleteConfirm", "Delete this note? This cannot be undone.")))) return;
    deleteBtn.disabled = true;
    try {
      const orbit = await api(
        `/orbits/${encodeURIComponent(state.orbitId)}/notes/${encodeURIComponent(note.id)}`,
        { method: "DELETE" }
      );
      state.notes = orbit.notes;
      store.emit("notes:changed", { notes: state.notes });
    } catch (err) {
      notify(t("err.deleteNote", `Could not delete note: ${err.message}`, { message: err.message }));
      deleteBtn.disabled = false;
    }
  });
  actions.appendChild(deleteBtn);

  li.appendChild(actions);
  return li;
}

async function addNote(text) {
  if (!state.orbitId) return;
  try {
    const orbit = await api(`/orbits/${encodeURIComponent(state.orbitId)}/notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    state.notes = orbit.notes;
    store.emit("notes:changed", { notes: state.notes });
  } catch (err) {
    notify(t("err.saveNote", `Could not save note: ${err.message}`, { message: err.message }));
    // **RETHROWN, so the caller does not clear the field.** Swallowing it here left the submit
    // handler on its success path, which does `input.value = ""` — so a failed save deleted what
    // the reader had typed and left a toast where their note used to be. Invariant 32 content,
    // gone. The add-SOURCE path gets this right: its clear is on the success line inside the try.
    throw err;
  }
}

function initNotesPanel() {
  const form = document.getElementById("add-note-form");
  // The other half of `syncAddSourceSubmit`'s reason: Add note returned silently on an empty
  // textarea too. One field, so no tab to consult.
  const noteField = document.getElementById("note-text");
  const noteSubmit = form.querySelector("button[type=submit]");
  const syncNoteSubmit = () => {
    if (noteSubmit) noteSubmit.disabled = !noteField.value.trim();
  };
  noteField.addEventListener("input", syncNoteSubmit);
  syncNoteSubmit();
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!state.orbitId) {
      notify(t("err.openOrbitFirst", "Open an orbit first."));
      return;
    }
    const input = document.getElementById("note-text");
    const value = input.value.trim();
    if (!value) return;
    const submitBtn = form.querySelector("button[type=submit]");
    submitBtn.disabled = true;
    try {
      await addNote(value);
      input.value = "";
    } catch {
      // `addNote` has already shown the reason; this exists so the rethrow that PROTECTS the typed
      // text does not become an unhandled rejection. The field keeps what the reader wrote.
    } finally {
      // Through the sync, not a bare `false`: the field is empty again, so the button that
      // promises to add a note has nothing to add. Re-enabling it unconditionally is the same
      // small lie `syncCaptureSend` was written to stop in the Horizon.
      submitBtn.disabled = false;
      syncNoteSubmit();
    }
  });

  store.on("notes:changed", ({ notes }) => {
    const list = document.getElementById("note-list");
    const empty = document.getElementById("notes-empty");
    list.innerHTML = "";
    notes.forEach((note) => list.appendChild(renderNoteItem(note)));
    empty.hidden = notes.length > 0;
  });
}

// --- Studio rail: four views behind one switcher, collapsible ------------------------------------
//
// It used to be three sections stacked in one scrolling column, each with its own heading and body.
// An orbit with a generated guide, an episode and a few notes became a column nobody could find
// anything in — and there was nowhere to put a fourth thing. Views also give References a home.

const STUDIO_VIEW_KEY = "penumbra-studio-view";
const STUDIO_COLLAPSED_KEY = "penumbra-studio-collapsed";
const STUDIO_WIDTH_KEY = "penumbra-studio-width";

//: The panel's size limits. Below `STUDIO_COLLAPSE_AT` a drag means "put it away" rather than "make
//: it very narrow" — a 90px panel is useless, so snapping to the icon rail is what the gesture
//: actually meant.
const STUDIO_MIN_WIDTH = 240;
const STUDIO_MAX_WIDTH = 720;
const STUDIO_COLLAPSE_AT = 170;
//: HYSTERESIS, and the ORDER is the whole point: a two-state toggle driven by one continuous value
//: is stable only while the "open" threshold is at or above the "close" one. An earlier attempt put
//: it BELOW (expand at 90, collapse at 170) to make re-opening from the rail cheap, which turned
//: 90–170 into a band where every single pointermove flipped the state — the panel visibly
//: shuddering between two widths. Expanding at exactly the minimum width is the value that both
//: satisfies the ordering AND opens the panel with no jump at all: at the crossing the pointer and
//: the panel are the same number. The dead band [170, 240) is then precisely the range the panel
//: could not have honoured anyway, and `--studio-rail` below keeps it from feeling dead.
const STUDIO_EXPAND_AT = STUDIO_MIN_WIDTH;
//: 2.9rem, the collapsed track in `style.css`. Repeated here because JS has to clamp against it.
const STUDIO_RAIL_WIDTH = 46;

// --- resizable side panels ----------------------------------------------------------------------
//
// One behaviour for every side panel, the same the Studio's grip already had: drag the grip to size
// it, drag it narrower than it can be to put it away (to a strip, or a rail), double-click to
// toggle, arrow keys to size, Enter to toggle. The width follows the pointer during a drag and is
// only remembered when the drag ends open, so putting a panel away never overwrites the width the
// reader chose. The column between the panels keeps at least `PANEL_MIDDLE_MIN`: a panel stops
// growing there rather than squeezing the map or the conversation to nothing.

const PANEL_MIDDLE_MIN = 360;

function readStored(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(value));
  } catch {
    // blocked storage: the width lasts for this page only
  }
}

//: `side` is the edge the grip sits on: "right" for a left-hand panel (it grows as the pointer
//: moves right), "left" for a right-hand one. `others` lists the other panels in the same view, so
//: the middle column's floor can be kept. Collapse hysteresis as the Studio's: put away below
//: `collapseAt`, open again only at `min`, so no pointer position flips it back and forth.
function makePanelGrip({
  panel, handle, side, cssVar, railVar, min, max, collapseAt, railPx, key, initial = min, others = () => [],
}) {
  let applied = min;
  const isCollapsed = () => panel.classList.contains("is-collapsed");
  const setCollapsed = (value, { persist = true } = {}) => {
    if (isCollapsed() === value) return;
    panel.classList.toggle("is-collapsed", value);
    handle.setAttribute("aria-expanded", String(!value));
    if (persist) writeStored(`${key}-collapsed`, value ? "1" : null);
    window.dispatchEvent(new Event("panels-changed"));
  };
  const cap = () => {
    const taken = others().reduce((sum, el) => sum + (el && el.offsetParent ? el.getBoundingClientRect().width : 0), 0);
    return Math.max(min, Math.min(max, window.innerWidth - taken - PANEL_MIDDLE_MIN));
  };
  const applyWidth = (px) => {
    applied = Math.min(cap(), Math.max(min, px));
    document.documentElement.style.setProperty(cssVar, `${Math.round(applied)}px`);
    const span = max - min;
    handle.setAttribute("aria-valuenow", String(span ? Math.round(((applied - min) / span) * 100) : 0));
    return applied;
  };
  const edge = () => {
    const box = panel.getBoundingClientRect();
    return side === "right" ? box.left : box.right;
  };
  let dragging = false;
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    dragging = true;
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add("is-resizing");
    event.preventDefault();
  });
  handle.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    const width = side === "right" ? event.clientX - edge() : edge() - event.clientX;
    if (width < (isCollapsed() ? min : collapseAt)) {
      setCollapsed(true);
      // The strip follows the pointer through the dead band, so pulling always shows something.
      document.documentElement.style.setProperty(railVar, `${Math.round(Math.min(min, Math.max(railPx, width)))}px`);
      return;
    }
    setCollapsed(false);
    document.documentElement.style.removeProperty(railVar);
    applyWidth(width);
  });
  const endDrag = (event) => {
    if (!dragging) return;
    dragging = false;
    try {
      handle.releasePointerCapture(event.pointerId);
    } catch {
      // the pointer was already gone
    }
    document.body.classList.remove("is-resizing");
    document.documentElement.style.removeProperty(railVar);
    if (!isCollapsed()) writeStored(`${key}-width`, Math.round(applied));
    window.dispatchEvent(new Event("panels-changed"));
  };
  handle.addEventListener("pointerup", endDrag);
  handle.addEventListener("pointercancel", endDrag);
  handle.addEventListener("dblclick", () => setCollapsed(!isCollapsed()));
  handle.addEventListener("keydown", (event) => {
    const grow = side === "right" ? "ArrowRight" : "ArrowLeft";
    const shrink = side === "right" ? "ArrowLeft" : "ArrowRight";
    if (event.key === "Enter" || event.key === " ") {
      setCollapsed(!isCollapsed());
    } else if (event.key === grow || event.key === shrink) {
      if (isCollapsed()) setCollapsed(false);
      else applyWidth(applied + (event.key === grow ? 1 : -1) * (event.shiftKey ? 48 : 16));
      writeStored(`${key}-width`, Math.round(applied));
    } else {
      return;
    }
    event.preventDefault();
  });
  const saved = Number(readStored(`${key}-width`));
  applyWidth(Number.isFinite(saved) && saved > 0 ? saved : initial);
  setCollapsed(readStored(`${key}-collapsed`) === "1", { persist: false });
  // A window that shrank can leave a remembered width wider than there is room for.
  window.addEventListener("resize", () => applyWidth(applied));
  return { setCollapsed, isCollapsed };
}

let mapPanelGrip = null;

function initPanels() {
  const facets = document.getElementById("facets");
  const mapPanel = document.getElementById("map-panel");
  const sources = document.getElementById("col-sources");
  makePanelGrip({
    panel: facets, handle: document.getElementById("facets-grip"), side: "right",
    cssVar: "--facets-w", railVar: "--facets-rail", min: 180, max: 360, collapseAt: 110, railPx: 0, initial: 208,
    key: "penumbra-facets", others: () => [mapPanel],
  });
  mapPanelGrip = makePanelGrip({
    panel: mapPanel, handle: document.getElementById("map-panel-grip"), side: "left",
    cssVar: "--map-panel-w", railVar: "--map-panel-rail", min: 280, max: 640, collapseAt: 200, railPx: 46, initial: 320,
    key: "penumbra-map-panel", others: () => [facets],
  });
  document.getElementById("map-panel-open").addEventListener("click", () => {
    starMap.keepPanel = true;
    mapPanelGrip.setCollapsed(false);
  });
  // Opening it by its grip is the reader's choice too.
  document.getElementById("map-panel-grip").addEventListener("pointerdown", () => { starMap.keepPanel = true; });
  const graphSide = document.getElementById("graph-side");
  const graphGrip = makePanelGrip({
    panel: graphSide, handle: document.getElementById("graph-panel-grip"), side: "left",
    cssVar: "--graph-panel-w", railVar: "--graph-panel-rail", min: 280, max: 640, collapseAt: 200, railPx: 46,
    initial: 340, key: "penumbra-graph-panel",
  });
  document.getElementById("graph-panel-open").addEventListener("click", () => graphGrip.setCollapsed(false));
  [mapPanel, document.getElementById("graph-panel"), facets].forEach(watchPanelScroll);
  makePanelGrip({
    panel: sources, handle: document.getElementById("sources-grip"), side: "right",
    cssVar: "--sources-w", railVar: "--sources-rail", min: 220, max: 480, collapseAt: 150, railPx: 0, initial: 280,
    key: "penumbra-sources", others: () => [document.getElementById("col-studio")],
  });
}

function initStudioRail() {
  const col = document.getElementById("col-studio");
  const tabs = [...document.querySelectorAll(".studio-view-tab")];
  const bodies = [...document.querySelectorAll("[data-view-body]")];

  function show(view) {
    //: **`role="tablist"` is a PROMISE, and it was keeping none of it.** The four tabs declared
    //: `role="tab"` and `aria-selected` was `null` on all of them, so every tab reported NOT
    //: selected and which panel was showing was conveyed by an underline alone — there was not one
    //: `aria-selected` anywhere in the product. SC 4.1.2 Name, Role, VALUE, on the control the whole
    //: right column depends on. The same class round twelve fixed for the citation span, one
    //: element short.
    //:
    //: `tabindex` moves with the selection (roving), which is the other half a tablist owes: a tab
    //: strip is ONE tab stop and the arrow keys move within it — see the `keydown` handler below.
    tabs.forEach((tab) => {
      const on = tab.dataset.view === view;
      tab.classList.toggle("is-active", on);
      tab.setAttribute("aria-selected", on ? "true" : "false");
      tab.tabIndex = on ? 0 : -1;
    });
    bodies.forEach((viewBody) => {
      viewBody.hidden = viewBody.dataset.viewBody !== view;
    });
    localStorage.setItem(STUDIO_VIEW_KEY, view);
    // Expanding on selection: picking a view while collapsed can only mean "show me that".
    setCollapsed(false);
    if (view === "references") renderReferenceView();
  }

  //: Arrow-key roving, which a `role="tablist"` owes and this file had nowhere: the only
  //: `ArrowLeft`/`ArrowRight` handler in it was the splitter's. Home/End too, because a four-tab
  //: strip is exactly where "jump to the last one" is cheapest to offer.
  tabs.forEach((tab) =>
    tab.addEventListener("keydown", (event) => {
      const step = { ArrowRight: 1, ArrowLeft: -1, Home: -tabs.length, End: tabs.length }[event.key];
      if (step === undefined) return;
      event.preventDefault();
      const at = tabs.indexOf(tab);
      const next = tabs[Math.min(tabs.length - 1, Math.max(0, at + step))];
      show(next.dataset.view);
      next.focus();
    })
  );

  // No separate collapse BUTTON any more: the grip resizes and collapses, and a second control for
  // the same thing was eating the width the four labels needed — they were truncating to one
  // character each.
  //: **Collapsed is a SIDE-COLUMN state, so it applies only where the Studio is one** (above
  //: 1024px — the stylesheet makes it a full-width row below that). A collapse remembered from a
  //: wide window used to follow the reader into a narrow one: the collapse grid took over the
  //: layout, squeezed the panel switch into a 280px column and left the Studio a strip of icons.
  //: The WISH is kept and re-applied when the window is wide again; only the class follows width.
  const sideColumn = window.matchMedia("(min-width: 1025px)");
  let collapsedWanted = col.classList.contains("is-collapsed");
  const applyCollapsed = () => col.classList.toggle("is-collapsed", collapsedWanted && sideColumn.matches);
  sideColumn.addEventListener("change", applyCollapsed);

  function setCollapsed(value) {
    // Only on an actual CHANGE: `pointermove` calls this on every event, and an unconditional
    // synchronous `localStorage` write there is 60-120 writes a second during a drag.
    if (collapsedWanted === value) return;
    collapsedWanted = value;
    applyCollapsed();
    localStorage.setItem(STUDIO_COLLAPSED_KEY, value ? "1" : "");
  }

  // APPLYING a width and REMEMBERING one are deliberately separate. Persisting on every pointermove
  // is what made dragging the panel away overwrite the user's own width with the 240px clamp; the
  // previous fix for that (skip `setWidth` below the minimum) then left the CSS variable holding a
  // stale width, so re-opening snapped to the OLD size before catching up to the pointer — the
  // "彈回前一次設置的寬度再快速閃現" half of the report. A drag now always follows the pointer and
  // only commits when it ends.
  let appliedWidth = STUDIO_MIN_WIDTH;

  function applyWidth(px) {
    appliedWidth = Math.min(STUDIO_MAX_WIDTH, Math.max(STUDIO_MIN_WIDTH, px));
    document.documentElement.style.setProperty("--studio-width", `${appliedWidth}px`);
    //: **`aria-valuenow` was the literal `50` in the markup and never moved.** The splitter is well
    //: built — arrows step it, Enter collapses it, `setPointerCapture` keeps a fast drag alive —
    //: and an AT user pressing those arrows was told nothing had happened, because the one attribute
    //: that reports a separator's position was a constant. Reported as a PERCENTAGE of its own
    //: range, which is what `aria-valuemin="0"`/`aria-valuemax="100"` in the markup already promise.
    const handleEl = document.getElementById("studio-resize");
    if (handleEl) {
      const span = STUDIO_MAX_WIDTH - STUDIO_MIN_WIDTH;
      const pct = span ? Math.round(((appliedWidth - STUDIO_MIN_WIDTH) / span) * 100) : 0;
      handleEl.setAttribute("aria-valuenow", String(pct));
    }
    return appliedWidth;
  }

  function rememberWidth() {
    localStorage.setItem(STUDIO_WIDTH_KEY, String(appliedWidth));
  }

  // Drag the edge to size the panel; drag it past the threshold to put it away. `setPointerCapture`
  // is what keeps the drag alive when the cursor outruns the 6px handle, which it always does.
  const handle = document.getElementById("studio-resize");
  let dragging = false;
  handle.addEventListener("pointerdown", (event) => {
    dragging = true;
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add("is-resizing");  // suppress the width transition and text selection
    event.preventDefault();
  });
  handle.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    // The panel is on the RIGHT, so its width grows as the pointer moves left.
    const width = window.innerWidth - event.clientX;
    const collapsed = col.classList.contains("is-collapsed");
    if (width < (collapsed ? STUDIO_EXPAND_AT : STUDIO_COLLAPSE_AT)) {
      setCollapsed(true);
      // The panel cannot open below its minimum, but the HANDLE can still follow you: the rail
      // stretches under the pointer through the dead band, so pulling always does something
      // visible. Without it the ordering above costs ~194px of motionless drag before the panel
      // opens, which is the "卡住" this replaced.
      const rail = Math.min(STUDIO_MIN_WIDTH, Math.max(STUDIO_RAIL_WIDTH, width));
      document.documentElement.style.setProperty("--studio-rail", `${rail}px`);
      return;
    }
    setCollapsed(false);
    document.documentElement.style.removeProperty("--studio-rail");
    applyWidth(width);
  });
  const endDrag = (event) => {
    if (!dragging) return;
    dragging = false;
    try {
      handle.releasePointerCapture(event.pointerId);
    } catch {
      // the pointer was already gone; nothing to release
    }
    document.body.classList.remove("is-resizing");
    // The stretch is a drag affordance, never a persisted size.
    document.documentElement.style.removeProperty("--studio-rail");
    // Only a drag that ended OPEN was the user choosing a width. One that ended collapsed passed
    // through the clamp on its way out, and committing that would lose the size they had picked.
    if (!col.classList.contains("is-collapsed")) rememberWidth();
  };
  handle.addEventListener("pointerup", endDrag);
  handle.addEventListener("pointercancel", endDrag);
  // Double-click the grip toggles, the shortcut every resizable panel has.
  handle.addEventListener("dblclick", () => setCollapsed(!col.classList.contains("is-collapsed")));
  // Keyboard: the handle is focusable, so it has to be operable without a pointer.
  handle.addEventListener("keydown", (event) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      // Ignored while collapsed: the collapsed track reads `--studio-rail`, not `--studio-width`,
      // so this used to walk the REMEMBERED width down to the 240 clamp with nothing moving on
      // screen — and re-opening then landed at 240 instead of the size the user had chosen.
      // `endDrag` already has the equivalent guard.
      if (col.classList.contains("is-collapsed")) return;
      // No drag to end, so a key press commits immediately.
      applyWidth(appliedWidth + (event.key === "ArrowLeft" ? 24 : -24));
      rememberWidth();
    } else if (event.key === "Enter" || event.key === " ") {
      setCollapsed(!col.classList.contains("is-collapsed"));
    } else return;
    event.preventDefault();
  });

  tabs.forEach((tab) => tab.addEventListener("click", () => show(tab.dataset.view)));

  applyWidth(parseInt(localStorage.getItem(STUDIO_WIDTH_KEY) || "340", 10));
  const stored = localStorage.getItem(STUDIO_VIEW_KEY);
  show(tabs.some((tab) => tab.dataset.view === stored) ? stored : "studio");
  // AFTER `show`, which expands on purpose — restoring a collapsed panel must win over that.
  setCollapsed(localStorage.getItem(STUDIO_COLLAPSED_KEY) === "1");

  // A reference is only interesting while it exists; both of these change what there is to show.
  store.on("chat:turnAdded", () => renderReferenceView());
  store.on("sources:changed", () => renderReferenceView());
  window.addEventListener("ui-lang-changed", () => renderReferenceView());
}

function showStudioView(view) {
  //: In a narrow window the Studio is a separate panel, so a citation that opens References has to take
  //: the reader there — otherwise the click lights up a list on a screen nobody can see.
  setPanel("studio");
  const tab = document.querySelector(`.studio-view-tab[data-view="${view}"]`);
  if (tab) tab.click();
}

// Every passage cited ANYWHERE in this orbit, deduplicated and numbered — the thing a reader
// wants when they are checking work rather than reading it. Collected from the turns and the
// overview, which is everything the client holds that carries citations.
function collectReferences() {
  const byCoordinate = new Map();
  const add = (citation) => {
    const key = referenceKey(citation);
    const existing = byCoordinate.get(key);
    if (!existing) {
      byCoordinate.set(key, { ...citation, quotes: citation.quote ? [citation.quote] : [], uses: 1 });
      return;
    }
    existing.uses += 1;
    if (citation.quote && !existing.quotes.includes(citation.quote)) existing.quotes.push(citation.quote);
    existing.verified = existing.verified && citation.verified;
    if (citation.quote_match === false) existing.quote_match = false;
    if (citation.claim_review) existing.claim_review = citation.claim_review;
  };
  //: **In READING order, which is not the order the model emitted them.** The numbering the
  //: interface owns (invariant 48.5 exists so there is exactly one scheme) was assigned in array
  //: order, so a model that cited a source out of the order it wrote about it produced marks
  //: running 1, 3, 4, 6, 5 down a single answer — measured on a seeded orbit. `answer_span` is
  //: the model pointing at its own prose (invariant 49), which is precisely the coordinate needed
  //: to sort by where the reader will MEET each mark. A citation with no span keeps its array
  //: position, which is the honest fallback: nothing locates it.
  //: **A span-less citation keeps its slot; the rest are sorted INTO the slots they already
  //: occupy.** The first version of this compared `a.seen < 0 || b.seen < 0 ? a.at - b.at : …`,
  //: which is not a consistent ordering: one span-less citation dragged its neighbours back into
  //: emission order, so `[s3(Gamma), sX(none), s1(Alpha)]` came out `s3, sX, s1` and the reader met
  //: `[3] … [1]` — the same defect this function was written to fix, reintroduced in the case the
  //: product's own prompt asks for (`instructions.py` tells the model to leave `answer_span` out
  //: when it cannot point precisely, and `citations.locate_answer_spans` nulls any span it cannot
  //: find verbatim, so a MIXED array is the designed common case, not an edge one).
  //:
  //: Permuting only the locatable ones among the positions they already hold is consistent by
  //: construction, and it makes true the thing the old comment claimed: a citation with no span
  //: does not move at all.
  const inReadingOrder = (citations, prose) => {
    const all = [...(citations || [])];
    const slots = [];
    const locatable = [];
    all.forEach((citation, at) => {
      const seen = citation.answer_span ? (prose || "").indexOf(citation.answer_span) : -1;
      if (seen < 0) return;
      slots.push(at);
      locatable.push({ citation, seen, at });
    });
    locatable.sort((a, b) => (a.seen === b.seen ? a.at - b.at : a.seen - b.seen));
    slots.forEach((slot, i) => {
      all[slot] = locatable[i].citation;
    });
    return all;
  };

  inReadingOrder(state.overview?.citations, state.overview?.text).forEach(add);
  (state.turns || []).forEach((turn) =>
    inReadingOrder(turn.citations, turn.answer || turn.text).forEach(add)
  );
  // Every OTHER surface that renders a clickable citation has to be here too, or clicking one
  // opens a list that cannot contain it — see `state.guides`.
  //: Every one of these renders the SAME numbered stroke through `renderAnswerWithCitations`, so
  //: each needs the same reading-order pass against its OWN prose — the chat answer was simply
  //: where the out-of-order marks were first measured. Leaving the other five in emission order
  //: made a Timeline read `[3] … [1] … [2]` while the overview above it read `[1] [2] [3]`, and
  //: the Copy/Download artifact (which renumbers from this same list) carried that out of the
  //: product as a file.
  (state.podcast?.utterances || []).forEach((u) =>
    inReadingOrder(u.citations, u.text).forEach(add)
  );
  Object.values(state.guides || {}).forEach(({ result }) => {
    if (!result) return;
    inReadingOrder(result.citations, result.text).forEach(add);              // summary / insight
    (result.items || []).forEach((item) =>
      inReadingOrder(item.citations, item.answer).forEach(add)              // faq
    );
    (result.events || []).forEach((event) =>
      inReadingOrder(event.citations, event.description).forEach(add)       // timeline
    );
  });
  return [...byCoordinate.values()];
}

// The References view is built from a snapshot of `state`, so anything that ADDS a citation has to
// ask for a rebuild. Cheap and idempotent; a no-op when the reader is looking at another view.
// Re-stamp every stroke ON THE PAGE from the current orbit-wide order. `collectReferences`
// orders overview -> turns -> podcast -> guides, so adding one chat turn shifts the number of every
// podcast and guide coordinate — and those panels do not re-render. An independent review measured
// a podcast stroke still saying 1 while the panel called that coordinate 2.
//
// Re-stamping rather than re-rendering, deliberately: re-rendering the podcast rebuilds its
// `<audio>` and would interrupt playback, and it is the NUMBER that went stale, nothing else.
//:
//: **The VERDICT is re-stamped too, not only the number.** Removing a source re-verifies every
//: saved citation server-side (invariants 5 and 11), and the page re-rendered only the overview:
//: chat turns and the podcast transcript kept showing citations to the removed source as verified
//: until a reload, while the References panel beside them said unverified. Verification is a
//: property of the COORDINATE against the current corpus, and `referenceKey` is exactly that
//: coordinate, so every use of a key shares one verdict and `collectReferences` already ANDs them.
function renumberStrokes() {
  const refs = new Map(collectReferences().map((ref, i) => [referenceKey(ref), { ref, n: i + 1 }]));
  document.querySelectorAll(".citation[data-ref-key]").forEach((span) => {
    const hit = refs.get(span.dataset.refKey);
    //: The NUMBER only on a stroke's last fragment (`data-stroke-end`, set by the renderer). This
    //: stamped every fragment, so a claim crossing `*emphasis*` read "¹a ¹parametric¹ model" after
    //: any guide or answer triggered a re-stamp — measured by an independent review.
    // No attribute rather than "0": `content: attr(data-reference)` renders a literal 0, which is
    // the opposite of the "no number at all" the fallback claims.
    if (hit && "strokeEnd" in span.dataset) span.dataset.reference = String(hit.n);
    else delete span.dataset.reference;
    if (!hit) return;
    span.classList.toggle("is-unverified", !hit.ref.verified);
    span.title = citationHoverLabel(hit.ref);
  });
}

function refreshReferenceView() {
  const host = document.getElementById("reference-view");
  if (host && !host.closest("[data-view-body]")?.hidden) renderReferenceView();
  // Every OTHER surface's strokes are numbered from the same order, and none of them re-renders.
  renumberStrokes();
}

//: The coordinate key, and the SEPARATOR is load-bearing. It used to be U+0000, which meant every
//: `[data-ref-key="…"]` selector built from it matched NOTHING: `CSS.escape` maps U+0000 to U+FFFD
//: by spec, and so does the CSS tokenizer when it parses a selector, so there is no spelling of that
//: selector that could ever match. The reciprocal highlight was dead on arrival and `focusReference`
//: had never once focused a card — found by an independent review measuring it in a real browser
//: rather than by reading. U+001F round-trips through `CSS.escape` and is just as impossible inside
//: a source id or a locator.
const REFERENCE_KEY_SEP = "\u001f";

function referenceKey(citation) {
  return `${citation.source_id}${REFERENCE_KEY_SEP}${citation.locator}`;
}

//: A source's HOST or kind, the small grey chip Kagi and Google both put beside a reference title
//: so a row's provenance reads at a glance without opening anything.
function referenceOrigin(source) {
  if (!source) return "";
  if (source.kind === "web" || source.kind === "youtube") {
    try {
      return new URL(source.origin).hostname.replace(/^www\./, "");
    } catch {
      return kindLabel(source.kind);
    }
  }
  return kindLabel(source.kind);
}

// Reciprocal highlight: pointing at a reference lights up the strokes it backs, and pointing at a
// stroke lights up its reference. The thing the user pointed at in Kagi's assistant — without it a
// numbered stroke and a numbered row are two lists the reader has to join up by eye.
function linkReference(key, on) {
  document
    .querySelectorAll(`.citation[data-ref-key="${CSS.escape(key)}"], .ref-card[data-ref-key="${CSS.escape(key)}"]`)
    .forEach((el) => el.classList.toggle("is-linked", on));
}

function renderReferenceView() {
  const host = document.getElementById("reference-view");
  const empty = document.getElementById("references-empty");
  if (!host) return;
  const references = collectReferences();
  host.textContent = "";
  empty.hidden = references.length > 0;

  references.forEach((reference, index) => {
    const source = (state.sources || []).find((s) => s.id === reference.source_id);
    const item = document.createElement("div");
    item.className = reference.verified ? "ref-card" : "ref-card is-unverified";
    item.dataset.refKey = referenceKey(reference);
    item.addEventListener("mouseenter", () => linkReference(item.dataset.refKey, true));
    item.addEventListener("mouseleave", () => linkReference(item.dataset.refKey, false));

    const head = document.createElement("button");
    head.type = "button";
    head.className = "ref-card-head";

    const number = document.createElement("span");
    number.className = "reference-number";
    number.textContent = String(index + 1);
    head.appendChild(number);

    // Title on the first line, provenance on the second — one ROW, not a card full of quotes. The
    // previous version rendered every quote as a full blockquote, always open, so a source cited
    // eight times filled the whole column and the list stopped being scannable at all.
    const main = document.createElement("span");
    main.className = "ref-card-main";

    const name = document.createElement("span");
    name.className = "ref-card-name";
    name.textContent = source ? sourceLabel(source) : reference.source_id;
    main.appendChild(name);

    const meta = document.createElement("span");
    meta.className = "ref-card-meta";
    const origin = referenceOrigin(source);
    if (origin) {
      const chip = document.createElement("span");
      chip.className = "ref-card-chip";
      chip.textContent = origin;
      meta.appendChild(chip);
    }
    if (reference.locator && reference.locator !== "whole") {
      const locator = document.createElement("span");
      locator.className = "reference-locator";
      locator.textContent = reference.locator;
      meta.appendChild(locator);
    }
    // NOTE the locator above is model output and can be arbitrarily long. A run was observed
    // writing a whole section heading into it, which stretched this flex row until the rest of the
    // meta line was pushed out of the card — the "broken render" half of the same report the
    // pre-SUBMIT coordinate check now prevents at the source. `.reference-locator` clamps it, so a
    // future bad value is ugly in one chip instead of destroying the row.
    const uses = document.createElement("span");
    uses.className = "ref-card-uses";
    uses.textContent = t("references.uses", `${reference.uses}\u00d7`, { n: reference.uses });
    meta.appendChild(uses);
    if (!reference.verified) {
      const badge = document.createElement("span");
      badge.className = "ref-card-unverified";
      badge.textContent = t("cite.unverifiedShort", "unverified");
      meta.appendChild(badge);
    }
    if (reference.verified && reference.quote_match === false) {
      meta.appendChild(elt("span", "ref-card-unverified", t("cite.quoteMismatch", "Check quote")));
    }
    if (reference.claim_review) {
      meta.appendChild(elt("span", "ref-card-unverified", claimReviewLabel(reference.claim_review)));
    }
    main.appendChild(meta);
    head.appendChild(main);

    const caret = document.createElement("span");
    caret.className = "ref-card-caret";
    caret.textContent = "\u203a";
    head.appendChild(caret);
    item.appendChild(head);

    // One clamped line of the passage, so a row says what it is without being opened. Kagi's
    // popover and Google's card both lead with a snippet for the same reason.
    if (reference.quotes.length) {
      const snippet = document.createElement("div");
      snippet.className = "ref-card-snippet";
      snippet.dir = "auto";
      snippet.textContent = reference.quotes[0];
      item.appendChild(snippet);
    }

    const cardBody = document.createElement("div");
    cardBody.className = "ref-card-body";
    cardBody.hidden = true;

    // Opening the row reveals every passage cited from this coordinate, then the original text with
    // the relevant one highlighted — the whole loop, still inside this view rather than over the
    // page. `wanted` is the quote the reader actually clicked, when they arrived by clicking a
    // stroke: a source cited eight times has eight quotes here, and landing on the card without
    // being told WHICH one was meant is the "還是得自己點開並慢慢追" a user reported.
    let loadedQuote, opening = 0;
    const openCard = async (wanted) => {
      const generation = ++opening;
      item.classList.add("is-open");
      cardBody.hidden = false;
      const target = reference.quotes.includes(wanted) ? wanted : reference.quotes[0] || null;
      if (cardBody.dataset.loaded && loadedQuote === target) {
        markWantedQuote(cardBody, target);
        return;
      }
      delete cardBody.dataset.loaded;
      cardBody.textContent = "";
      // An unverified reference explains ITSELF, here, in the one place a reader who wants to know
      // is already looking. The badge in the row above says only "unverified", which a user
      // reasonably asked the meaning of — and the answer matters, because it is narrow: the
      // COORDINATE could not be found (invariant 5 verifies coordinates, never faithfulness), so
      // the quote below may still be a perfectly good quote that was filed under the wrong address.
      if (!reference.verified) {
        const why = document.createElement("p");
        why.className = "ref-card-why";
        why.textContent = t(
          "cite.unverifiedWhy",
          "This citation points at a place that does not exist in this source, so it could not be checked. The passage below may still be accurate: what failed is the address, not necessarily the claim.",
        );
        cardBody.appendChild(why);
        if (reference.reason) {
          const detail = document.createElement("p");
          detail.className = "ref-card-why-detail";
          detail.textContent = readableReason(reference.reason, source ? sourceLabel(source) : "");
          cardBody.appendChild(detail);
        }
      }
      reference.quotes.forEach((quote) => {
        const blockquote = document.createElement("blockquote");
        blockquote.className = "reference-quote";
        blockquote.dir = "auto";
        blockquote.dataset.quote = quote;
        blockquote.textContent = quote;
        cardBody.appendChild(blockquote);
      });
      const passage = document.createElement("div");
      passage.className = "ref-card-passage";
      passage.textContent = t("cite.loading", "Loading\u2026");
      cardBody.appendChild(passage);
      markWantedQuote(cardBody, target);
      try {
        const data = await api(
          `/orbits/${encodeURIComponent(state.orbitId)}/sources/${encodeURIComponent(reference.source_id)}`
        );
        if (generation !== opening) return;
        passage.textContent = "";
        passage.appendChild(renderSourceMeta(data));
        const blocks = (data.blocks || []).filter((block) => block.locator === reference.locator);
        // An unverified coordinate matches NO block, so filtering by it would render the source
        // meta and then nothing at all — the reader gets an empty box for the citation they most
        // wanted to inspect. Fall back to the whole source and let the quote highlight find itself.
        (blocks.length ? blocks : data.blocks || []).forEach((block) => {
          passage.appendChild(renderTextWithOptionalHighlight(block.text, target, block.locator));
        });
        //: Bring the cited words into view INSIDE the passage, which scrolls on its own (24rem):
        //: a quote deep in a long page sat below its fold...
        const hit = passage.querySelector(".source-quote");
        if (hit) {
          const offset = hit.getBoundingClientRect().top - passage.getBoundingClientRect().top;
          passage.scrollTop += offset - passage.clientHeight / 3;
          //: ...and then the COLUMN, to the words themselves. `focusReference` scrolled the card
          //: while it was still a collapsed head; loading the passage grows it, so a card low in
          //: the list — the newest answer's, the commonest case — left the marked words below the
          //: window at 1280×800. `nearest` moves the column only as far as the words need.
          hit.scrollIntoView({ block: "nearest" });
        }
        loadedQuote = target;
        cardBody.dataset.loaded = "1";
      } catch (err) {
        passage.textContent = t("err.generic", `${readableError(err.message)}`, { message: readableError(err.message) });
      }
    };
    item._openCard = openCard;

    head.addEventListener("click", () => {
      if (!cardBody.hidden) {
        cardBody.hidden = true;
        item.classList.remove("is-open");
        return;
      }
      openCard(null);
    });

    item.appendChild(cardBody);
    host.appendChild(item);
  });
}

// Clicking a citation in the chat opens the References view and takes the reader to that entry,
// rather than expanding a panel inside the answer they are reading.
// Which of a card's quotes the reader asked about. A card is re-openable and already-loaded, so
// this is a separate re-stampable step rather than something decided while building the list.
function markWantedQuote(cardBody, quote) {
  cardBody.querySelectorAll(".reference-quote").forEach((el) => {
    el.classList.toggle("is-wanted", quote != null && el.dataset.quote === quote);
  });
}

function focusReference(citation) {
  showStudioView("references");
  const key = referenceKey(citation);
  const card = document.querySelector(`.ref-card[data-ref-key="${CSS.escape(key)}"]`);
  if (!card) return;
  // OPEN it, rather than only scrolling to it. Arriving at a collapsed row still left the reader
  // to click it and then work out which of its quotes was theirs.
  if (card._openCard) card._openCard(citation.quote || null);
  document.querySelectorAll(".ref-card.is-focused, .citation.is-focused")
    .forEach((el) => el.classList.remove("is-focused"));
  card.classList.add("is-focused");
  // ...and every stroke pointing at the SAME coordinate lights up with it. `.citation.is-focused`
  // has always existed in the stylesheet promising exactly this; nothing ever set it.
  document.querySelectorAll(`.citation[data-ref-key="${CSS.escape(key)}"]`)
    .forEach((el) => el.classList.add("is-focused"));
  card.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

// --- Boot -------------------------------------------------------------------------------------

// Static markup FIRST, before any panel renders: every `init*` below writes copy of its own, and a
// panel that rendered against the English strings would keep them until something re-rendered it.
document.documentElement.lang = uiLang();
applyStaticI18n();

// A language change re-applies the static markup (in `setUiLang`) and re-renders every panel that
// holds generated copy. Cheaper and far less error-prone than threading a language argument through
// each renderer — and it means a renderer added later is translated by construction rather than by
// somebody remembering to subscribe.
window.addEventListener("ui-lang-changed", () => {
  renderChatOverview();
  //: `relabel`: the SOURCES did not change, only the words around them. Without the flag the Studio
  //: took this for a corpus change and discarded every generated guide.
  store.emit("sources:changed", { sources: state.sources, relabel: true });
  store.emit("notes:changed", { notes: state.notes });
  //: **AND TIER 0, which this listener had never covered.** `data-i18n` attributes are re-applied
  //: by `i18n.js` itself, so the static half of the Horizon followed the switch and the RENDERED half
  //: did not: eight seconds after switching to English the stream still read `4 則還沒摘要`,
  //: `摘要其中 4 則` (the button that spends money), `今天`, `讀不到` and `約 4 萬字`, with
  //: `documentElement.lang` already `en`. Everything a node row draws goes through `t()` at render
  //: time, so the fix is to render again - the orbit column has done exactly this since it was
  //: built, three lines up.
  //:
  //: `reset: false`: a language switch is not a reason to throw away the reader's scroll position
  //: or the pages they have already asked for.
  if (document.getElementById("view-horizon") && !document.getElementById("view-horizon").hidden) {
    refreshHorizon({ reset: false });
  }
  renderFacets();
  //: The browser tab, and the Tauri window title after it, follow the interface language too. It
  //: was the one thing this listener rebuilt nothing for: the rail read "Horizon" under
  //: `lang="en"` while the tab still said 收納袋.
  syncDocumentTitle(document.body.dataset.view === "orbit" ? state.orbitId || "" : "");
  const settingsOverlay = document.getElementById("settings-overlay");
  if (settingsOverlay && !settingsOverlay.hidden) {
    //: RELOAD, not re-open, and carry the reader's unsaved values across it. Clicking the open
    //: button re-ran `openModal` on an already-open dialog and dropped focus on the floor.
    settingsDraft = collectSettingsDraft();
    loadSettings().then(() => {
      const picker = document.getElementById("setting-ui-language");
      if (picker) picker.focus({ preventScroll: true });
    });
  }
});

initTheme();
initSettings();
initMarks();
initWipe();
initOrbitTitle();
initOrbitSwitch();
initSourcesPanel();
initChatPanel();
initStudioPanel();
initPodcastPlayer();
initSourceViewer();
initNotesPanel();
initStudioRail();

// --- Trajectory drawer ---------------------------------------------------------------------------
//
// A bottom sheet that replays one RLM run: a sibling project's own shape, brought here
// because the inline step log put the planner's own reasoning PROSE inside the chat bubble, where a
// user reported it as unreadable and space-consuming ("文鄒鄒的看不懂"). Reasoning belongs somewhere
// a reader opts into, not in the middle of the answer they came for.
//
// TWO views on the run's two clocks (`trajectory.py` explains why they are different): the left nav
// walks the planner's REPL turns, the top strip is the tool timeline where segment width is
// proportional to real elapsed time — so a slow call is visibly wide rather than a number to
// compare. Works on a RUNNING trace as well as a finished one, which is the point for a `long`
// podcast that takes minutes.

const TRAJ_SPEEDS = [1, 2, 4, 8, 16, 32, 64];
const TRAJ_DWELL_FLOOR_MS = 50;    // a stop never dwells less than this, so a tiny turn still shows
const TRAJ_NOMINAL_MS = 1500;      // a stop with no live timing gets a brief nominal length

let trajData = null;      // the fetched decomposition
let trajRunIds = [];      // every run id this drawer was opened for (an overview fires two)
let trajSel = null;       // {kind: "init"|"turn"|"tool", index}
let trajSpeed = 2;
let trajPlayTimer = null;
let trajPoll = null;      // while the run is live, re-fetch so the drawer keeps up
let trajMatches = [];
let trajMatchCur = -1;
let trajCloseTimer = null;

const trajEl = {};

function trajInit() {
  [
    "backdrop", "drawer", "name", "stat", "run", "note", "budget", "timeline", "axis-end", "search",
    "search-count", "prev", "play", "next", "speed", "steps", "detail", "expand", "close",
    "progress",
  ].forEach((name) => {
    trajEl[name.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = document.getElementById(`traj-${name}`);
  });
  if (!trajEl.drawer) return;
  trajEl.close.addEventListener("click", closeTrajectory);
  trajEl.backdrop.addEventListener("click", closeTrajectory);
  trajEl.expand.addEventListener("click", () => {
    const full = trajEl.drawer.classList.toggle("is-full");
    trajEl.expand.textContent = full ? "⤡" : "⤢";
  });
  trajEl.prev.addEventListener("click", () => trajStep(-1));
  trajEl.next.addEventListener("click", () => trajStep(1));
  trajEl.play.addEventListener("click", trajTogglePlay);
  trajEl.speed.addEventListener("click", () => {
    trajSpeed = TRAJ_SPEEDS[(TRAJ_SPEEDS.indexOf(trajSpeed) + 1) % TRAJ_SPEEDS.length];
    trajEl.speed.textContent = `${trajSpeed}×`;
  });
  trajEl.run.addEventListener("change", () => openTrajectory(trajRunIds, trajEl.run.value));
  trajEl.search.addEventListener("input", () => trajSearch(trajEl.search.value));
  trajEl.search.addEventListener("keydown", (event) => {
    // A text input, so the same composition guard as every other one: Enter commits an IME
    // candidate, and jumping to the next match instead loses the word being typed.
    if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) trajCycleMatch();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !trajEl.drawer.hidden) closeTrajectory();
  });
}

//: Returns whether a trajectory was actually opened, so a control that offered it can retire
//: itself when there was none (see `renderTickerAffordance`). `false` is not an error: a trace is
//: only as durable as retention keeps it, and a run that failed before its first REPL turn never
//: had one.
//: Whose runs these are. A Horizon ask runs under its own handle (no orbit may take that prefix,
//: the server refuses it), so its trajectory is read from there even while no orbit is open.
function trajOwner(runId) {
  return runId && runId.startsWith(`${HORIZON_ASK_KEY}-`) ? HORIZON_ASK_KEY : state.orbitId;
}

async function openTrajectory(runIds, wanted) {
  const owner = trajOwner(wanted || (runIds || []).find(Boolean));
  if (!trajEl.drawer || !owner) return false;
  //: **THE TRIGGER IS RECORDED HERE, before the fetch below.** `trajTakeFocus` reads
  //: `document.activeElement` when the drawer opens — which is after an `await`, by which time the
  //: Steps pill that was pressed has been replaced by a chat re-render, so what got recorded was
  //: `<body>`. On the way IN is the only moment the real control is still there.
  trajOpenedFrom = document.activeElement;
  trajRunIds = (runIds || []).filter(Boolean);
  const runId = wanted || trajRunIds[0];
  if (!runId) return false;
  try {
    trajData = await api(
      `/orbits/${encodeURIComponent(owner)}/runs/${encodeURIComponent(runId)}/trajectory`
    );
  } catch (err) {
    // A trace is only as durable as retention keeps it (invariant 34). Losing one must degrade
    // THIS affordance, never the page.
    //
    // TWO situations, and they want opposite things. Opening the drawer from a steps pill on a run
    // with no trace should NOT open it at all: a transport, a search box and an empty timeline
    // wrapped around one sentence reads as a broken drawer rather than a missing trace, and the
    // reader asked for a trajectory that does not exist. The page is left alone and the pill
    // corrects itself — see the branch below, which also says why this is no longer the `alert`
    // that rename/save-settings/add-source use. (This paragraph went on recommending that `alert`
    // for a while after the code below stopped doing it, directly above the comment reversing it.)
    // But SWITCHING runs inside an already-open drawer cannot close it under the
    // reader, so that one clears every pane instead; leaving them would show the previous run's
    // task, notes and timeline beside a "no trajectory" line, reading as facts about this one.
    trajData = null;
    const message = t("traj.missing", `No trajectory for this run (${readableError(err.message)})`, {
      message: readableError(err.message),
    });
    if (trajEl.drawer.hidden) {
      // No dialog. The caller is told, and the control that asked corrects ITSELF - see
      // `renderTickerAffordance`. Opening a drawer with a transport, a search box and an empty
      // timeline around one sentence reads as a broken drawer rather than a missing trace, so the
      // drawer still stays shut; what changed is that the reader is no longer interrupted by a
      // modal carrying a run UUID they have no use for.
      return false;
    }
    trajEl.stat.textContent = message;
    trajEl.steps.textContent = "";
    trajEl.detail.textContent = "";
    trajEl.timeline.textContent = "";
    trajEl.name.textContent = "";
    trajEl.axisEnd.textContent = "";
    trajEl.note.textContent = "";
    trajEl.note.hidden = true;
    if (trajEl.budget) {
      trajEl.budget.textContent = "";
      trajEl.budget.hidden = true;
    }
  }
  // A drawer left open on a run with no trajectory does not need 80vh for one line.
  trajEl.drawer.classList.toggle("is-empty", !trajData);
  //: **RENDER FIRST, THEN TAKE FOCUS.** `trajShowDrawer` focuses the drawer's first focusable —
  //: which is `#traj-run` — and `renderTrajectory` then does `trajEl.run.hidden = runIds.length < 2`.
  //: Every persisted "Steps" pill opens with ONE run id, so the picker was always hidden a moment
  //: after being focused, and hiding a focused element blurs it to `<body>`. Measured on the real
  //: path: two Tab presses to reach anything, with `aria-modal="true"` hiding the page behind from
  //: a screen reader's virtual cursor the whole time — worse than an honest non-modal, which is the
  //: argument `trajTakeFocus`'s own comment makes. It stayed invisible because the drawer opened
  //: correctly from `trajShowDrawer()` alone, which is the path every test and probe used.
  if (trajData) renderTrajectory(runId);
  trajShowDrawer();
  return Boolean(trajData);
}

//: **`aria-modal="true"` is a PROMISE, and this drawer was not keeping any of it.** It took no
//: focus, marked nothing `inert`, and six consecutive Tabs walked the page behind the full-screen
//: overlay — the wordmark, the orbit picker, Settings, the theme toggle, the URL field, Add
//: source, and the destructive ✕ that removes a source. Escape closed it but could not return
//: focus to the trigger, because focus was never taken. And `aria-modal` makes it worse than an
//: honest non-modal: it hides the page behind from a screen reader's virtual cursor while leaving
//: every control on it reachable by Tab.
//:
//: The `.modal` family beside it does all three correctly and already knows about this drawer —
//: `inertEverythingExcept` marks `.traj-drawer` inert when the source viewer opens. The machinery
//: existed; it just never ran for the one surface invariant 70 calls "where a run's reasoning
//: lives".
//:
//: Its OWN pair of slots rather than `modalReturnFocus`/`modalInerted`: those are single-valued,
//: and a source viewer opened from inside this drawer would overwrite them and un-inert the page
//: on the way out.
let trajReturnFocus = null;
let trajInerted = [];
//: Set by `openTrajectory` BEFORE it awaits anything; `trajTakeFocus` prefers it over whatever
//: happens to be focused by the time the drawer actually appears, which is after the fetch.
let trajOpenedFrom = null;

function trajTakeFocus() {
  if (trajInerted.length) return; // already held; a re-render must not re-record the trigger
  trajReturnFocus = trajOpenedFrom || document.activeElement;
  trajOpenedFrom = null;
  // Its own backdrop is spared: it is this drawer's click-outside-to-close target, not the page.
  trajInerted = inertEverythingExcept(trajEl.drawer, [trajEl.backdrop]);
  trajEl.drawer.addEventListener(
    "keydown",
    trajEl.drawer._trap || (trajEl.drawer._trap = (event) => trapTab(trajEl.drawer, event))
  );
  // A real control first, so Tab does not start at "leave" - the same preference `openModal` has.
  //: `:not([hidden])` on every branch, because a hidden control is not a place to put focus even
  //: when the render order is right — `#traj-run` is hidden on any single-run trace, and the
  //: transport buttons are disabled on a trace with no turns.
  const focusable = trajEl.drawer.querySelector(
    "input:not([hidden]), select:not([hidden]), textarea:not([hidden]), " +
      "button:not(#traj-close):not(:disabled):not([hidden]), " +
      "[tabindex]:not([tabindex='-1']):not([hidden])"
  );
  const target = focusable || trajEl.close || trajEl.drawer;
  if (target && typeof target.focus === "function") target.focus({ preventScroll: true });
}

//: Where focus goes when the drawer closes. The recorded trigger FIRST — but it is very often a
//: `.ticker-toggle` inside a chat turn, and any re-render between opening and closing replaces that
//: node, leaving a detached element whose `.focus()` is a silent no-op. Measured: zero `focusin`
//: events during close and focus ending on `<body>`, which is the same "parked outside an
//: `aria-modal` dialog" state as opening on `<body>`. So a detached trigger falls back to the
//: equivalent live control, and then to the composer, which is where a reader who has just finished
//: reading a trajectory most likely wants to be.
//: **`<body>` IS NOT A RETURN TARGET**, and `document.body.contains(document.body)` is `true` — so
//: a recorded `<body>` sailed through the attachment guard and made the whole fallback chain below
//: unreachable. Measured: closing by Escape, ✕ or backdrop all called `focus()` on `<body>`, which
//: strands the reader outside the focus order with no indicator, and the next Tab restarts at the
//: wordmark. The guard now asks the question it always meant to: is this a real, attached,
//: FOCUSABLE element?
const FOCUSABLE_TARGET = "a[href], button, input, select, textarea, [tabindex]";

function trajReturnTarget() {
  const recorded = trajReturnFocus;
  //: ONE question, not two. An earlier version also tested `recorded !== document.body` — which
  //: can never change the answer, because `<body>` does not match `FOCUSABLE_TARGET` either, and
  //: two guards that mask each other mean a mutation to either one is invisible. The focusable test
  //: is the question that was always meant: is this somewhere a reader can actually be?
  if (
    recorded &&
    recorded.nodeType === 1 &&
    typeof recorded.matches === "function" &&
    recorded.matches(FOCUSABLE_TARGET) &&
    !recorded.disabled &&
    document.body.contains(recorded)
  ) {
    return recorded;
  }
  return (
    document.querySelector(".turn:last-of-type .ticker-affordance .ticker-toggle") ||
    document.querySelector(".ticker-affordance .ticker-toggle") ||
    document.getElementById("ask-input")
  );
}

function trajReleaseFocus() {
  trajInerted.forEach((el) => {
    el.inert = false;
  });
  trajInerted = [];
  const target = trajReturnTarget();
  if (target && typeof target.focus === "function") target.focus({ preventScroll: true });
  trajReturnFocus = null;
}

function trajShowDrawer() {
  clearTimeout(trajCloseTimer);
  trajEl.backdrop.hidden = false;
  trajEl.drawer.hidden = false;
  // Flush the unhide before animating: coming from `display: none`, a transition has no start
  // frame and would jump straight to its end.
  void trajEl.drawer.offsetHeight;
  trajEl.backdrop.classList.add("is-shown");
  trajEl.drawer.classList.add("is-open");
  trajTakeFocus();
}

function closeTrajectory() {
  trajStopPlay();
  clearInterval(trajPoll);
  trajPoll = null;
  // BEFORE the 280ms slide-out, not after: the reader pressed Escape and their focus has to land
  // somewhere now, not a third of a second later.
  trajReleaseFocus();
  trajEl.drawer.classList.remove("is-open", "is-full");
  trajEl.backdrop.classList.remove("is-shown");
  trajEl.expand.textContent = "⤢";
  // ≥ the drawer's own transform transition, so the slide-out is never cut short by `hidden`.
  trajCloseTimer = setTimeout(() => {
    trajEl.drawer.hidden = true;
    trajEl.backdrop.hidden = true;
  }, 280);
}

//: Family colour + glyph per timeline segment. `--fam` is what the `.seg` rules tint themselves
//: from, so one assignment drives border, background, hover and the current-state ring together.
//: A segment never narrows past this, whatever its share of the run — the strip scrolls instead.
//: Squashing every call into a sliver is what made the first version unreadable.
const TRAJ_SEG_MIN_PX = 108;

const TRAJ_FAMILIES = {
  skill: { color: "var(--accent)", glyph: "\u25a4" },
  validate: { color: "var(--ok)", glyph: "\u2713" },
  lifeline: { color: "var(--warn)", glyph: "\u21d7" },
};

//: Chip labels for `run_start`'s meta. A raw key is the wire format, not a name a reader chose —
//: and `source_chars` in particular means nothing until it says what it counts.
const TRAJ_META_LABELS = {
  main_model: "planner",
  sub_model: "sub-LM",
  max_iterations: "max turns",
  max_tokens: "max tokens",
  max_retries: "retries",
  source_chars: "corpus chars",
  output_language: "language",
  language: "language",   // `naming.SuggestTitle` names it this way
  target_length: "length",
  question: "question",
  accept_language: "Accept-Language",
  interface_language: "interface",
};

function trajFamily(entry) {
  if (entry.ok === false || entry.passed === false) return { color: "var(--bad)", glyph: "\u2715" };
  return TRAJ_FAMILIES[entry.label] || { color: "var(--text-dim)", glyph: "\u25c6" };
}

function plannerContextText(ctx) {
  const modes = {
    full: t("traj.historyFull", "Full history"),
    latest: t("traj.historyLatest", "Recent steps"),
    keep_latest: t("traj.historyLatest", "Recent steps"),
    auto: t("traj.historyAuto", "Automatic"),
    budget: t("traj.historyBudget", "Input budget"),
    token_budget: t("traj.historyBudget", "Input budget"),
  };
  const parts = [modes[ctx.mode] || t("traj.historyUnknown", "History policy unknown")];
  if (ctx.reason === "no_room") parts.push(t("traj.noRoom", "No input room after the generation reserve"));
  if (ctx.reason === "unknown_limit") parts.push(t("traj.noLimit", "Window or generation reserve unknown"));
  const fmt = n => n.toLocaleString();
  if (ctx.peak != null) {
    parts.push(t("traj.inputPeak", "Observed peak input {peak} tokens", { peak: fmt(ctx.peak) }));
    if (ctx.window && ctx.ratio != null) {
      parts.push(t("traj.window", "{pct}% of {window}", {
        pct: Math.round(ctx.ratio * 1000) / 10, window: fmt(ctx.window),
      }));
    }
    if (ctx.unmeasured) parts.push(t("traj.partialUsage", "Partial usage"));
  } else {
    parts.push(t("traj.inputUnknown", "Input usage unavailable"));
  }
  if (ctx.peak != null && !ctx.window) parts.push(t("traj.unknownWindow", "Window unknown"));
  if (ctx.target) parts.push(t("traj.inputTarget", "Input target {n}", { n: fmt(ctx.target) }));
  if (ctx.calls && ctx.mode && ctx.mode !== "full") {
    parts.push(t("traj.views", "History changed on {changed}/{calls} calls", ctx));
    if (ctx.recalls) parts.push(t("traj.recalls", "{recalls} recalls, {failed_recalls} failed", ctx));
  }
  return parts.join(" · ");
}

// The generation caps the run actually ran under, and what it used against them. Built with
// createElement/textContent like every other model-adjacent string here (invariants 29 and 55).
//
// THREE states, and the third is the one that matters: `budget === null` means the trace predates
// rlm-harness 1.10.0 and simply does not carry the fields. That must read "not recorded" and never
// "no truncation" — reading an absent field as a zero is how a corpus boundary gets mistaken for a
// property of the code (CHANGELOG.md forbids averaging any rate across that upgrade).
function renderTrajBudget(budget, context) {
  if (!trajEl.budget) return;
  trajEl.budget.textContent = "";
  const tag = document.createElement("span");
  tag.className = "note-tag";
  const body = document.createElement("span");
  body.className = "note-body";
  let tone;

  if (!budget) {
    tag.textContent = t("traj.budgetTagNone", "\u24d8 budget");
    body.textContent = t(
      "traj.budgetNone",
      "This trace does not record token usage because it predates the field. That is not the same as \"nothing was truncated\".",
    );
    tone = "is-info";
  } else if (budget.truncated) {
    tag.textContent = t("traj.budgetTagCut", "\u26a0 truncated");
    body.textContent = t(
      "traj.budgetCut",
      "A turn hit the generation cap: {used} tokens against a cap of {cap}. A truncated code cell is usually repaired by the planner's next turn; a truncated final answer ends the run.",
      { used: budget.peak_completion, cap: budget.cap },
    );
    tone = "is-cut";
  } else if (budget.cap != null && budget.peak_completion != null) {
    tag.textContent = t("traj.budgetTag", "\u25cf budget");
    body.textContent = t(
      "traj.budgetOk",
      "Busiest turn used {used} of {cap} tokens ({pct}%).",
      { used: budget.peak_completion, cap: budget.cap, pct: Math.round(budget.ratio * 100) },
    );
    tone = "is-live";
  } else if (budget.cap != null) {
    // A cap WITH no usage is its own state, not "no cap": not every provider returns a usage
    // block. Collapsing the two said a cap of 16384 had never been reported.
    tag.textContent = t("traj.budgetTagNone", "\u24d8 budget");
    body.textContent = t(
      "traj.budgetNoUsage",
      "The generation cap was {cap} tokens; this run recorded no token usage to compare against it.",
      { cap: budget.cap },
    );
    tone = "is-info";
  } else {
    tag.textContent = t("traj.budgetTagNone", "\u24d8 budget");
    body.textContent = t("traj.budgetPartial", "No generation cap was reported for this run.");
    tone = "is-info";
  }

  if (context) {
    if (!budget) body.textContent = t("traj.noGeneration", "No generation usage recorded.");
    body.textContent += "  " + plannerContextText(context);
  }
  trajEl.budget.appendChild(tag);
  trajEl.budget.appendChild(body);

  // `dropped` means dspy rejected the budget kwargs outright and every cap reverted to its own
  // default — so the numbers above were NOT the ones applied. APPENDED, never a replacement: a run
  // can both hit the cap and have its step budgets rejected, and an earlier version overwrote the
  // truncation colour here, which is the one thing the colours exist to keep separable.
  if (budget && budget.iterations && budget.iterations.dropped) {
    const warn = document.createElement("span");
    warn.className = "note-body";
    warn.textContent = t(
      "traj.budgetDropped",
      "The step budgets were rejected and reverted to the library's defaults, so the configured caps did not apply.",
    );
    trajEl.budget.appendChild(warn);
    tone = tone === "is-cut" ? "is-cut" : "is-info";
  }
  trajEl.budget.className = `traj-note ${tone}`;
  trajEl.budget.hidden = false;
}

function renderTrajectory(runId) {
  const turns = trajData.iterations || [];
  const line = trajData.timeline || [];

  // The run's own NAME, not a slug: the reader started this action and knows it by what it makes.
  trajEl.name.textContent = trajTaskLabel(trajData.initial?.task);
  trajEl.stat.textContent = t(
    "traj.stat",
    `${turns.length} turns \u00b7 ${line.length} tool calls${
      trajData.total_s != null ? ` \u00b7 ${formatTimecode(trajData.total_s)}` : ""
    }`,
    { turns: turns.length, tools: line.length }
  );

  // The run picker only earns its space when there IS more than one — an overview fires a summary
  // run and an FAQ run, and landing in one with no way to reach the other is the same
  // "which one did I just watch" problem the orbit picker has.
  trajEl.run.hidden = trajRunIds.length < 2;
  trajEl.run.textContent = "";
  trajRunIds.forEach((id) => {
    const option = document.createElement("option");
    option.value = id;
    option.textContent = id.split("-").slice(-1)[0];
    option.selected = id === runId;
    trajEl.run.appendChild(option);
  });

  // Built from the BOOLEAN, not from the server's sentence. `timing_note` is English prose written
  // in `trajectory.py`, and rendering it verbatim put an English line in the middle of a Chinese
  // drawer — interface copy belongs to the interface (invariant 48), and the server's job here is
  // to say WHICH case holds.
  trajEl.note.hidden = false;
  trajEl.note.textContent = "";
  const tag = document.createElement("span");
  tag.className = "note-tag";
  tag.textContent = trajData.per_turn_timing
    ? t("traj.timingTag", "\u25cf per-turn timing")
    : t("traj.timingTagOff", "\u24d8 timing");
  const noteBody = document.createElement("span");
  noteBody.className = "note-body";
  noteBody.textContent = trajData.per_turn_timing
    ? t("traj.timingLive", "Per-turn timing is live, recorded as each turn was parsed.")
    : t(
        "traj.timingStale",
        "Per-turn timing isn't available for this trace; the tool timeline still carries real times.",
      );
  trajEl.note.appendChild(tag);
  trajEl.note.appendChild(noteBody);
  trajEl.note.className = `traj-note ${trajData.per_turn_timing ? "is-live" : "is-info"}`;
  renderTrajBudget(trajData.budget, trajData.context);
  //: **The axis labels what the strip PARTITIONS, which is tool time — not the run's wall clock.**
  //: `renderTrajTimeline` normalises segment widths by the sum of `duration_s`, so on a 99.1s run
  //: whose four tool calls took 185ms in total, a 180ms `read_skill` was drawn as 67% of an axis
  //: reading `START … 1:39`, the 40.6s the model spent thinking between calls was drawn as nothing,
  //: and a 2.9s sub-LM call got the same 108px floor as a 2ms validator. A TRUE label over an
  //: untrue layout is what invariant 60 forbids, and it is the worse of the two halves to keep.
  //:
  //: Laying out against `total_s` instead would be the other fix and is the wrong one here: the
  //: floor (`TRAJ_SEG_MIN_PX`) exists because these calls are milliseconds, so every segment would
  //: collapse to a sliver and the strip would carry no labels at all. The run's wall clock is
  //: already on the header stat, where it is true.
  trajEl.axisEnd.textContent = trajAxisLabel(trajData);

  // A LIVE run re-renders every few seconds, so the rebuild must not throw away where the reader
  // is. Resetting unconditionally sent someone watching a long podcast back to "Start" with an
  // empty search box every 4 seconds — in the one case the live read exists to serve.
  const priorSel = trajSel;
  const priorQuery = trajEl.search.value;
  renderTrajTimeline(line, turns);
  renderTrajSteps(turns);
  trajSearch(priorQuery);
  const stillThere =
    priorSel &&
    (priorSel.kind === "init" ||
      (priorSel.kind === "turn" && priorSel.index < turns.length) ||
      (priorSel.kind === "tool" && priorSel.index < line.length));
  trajSelect(stillThere ? priorSel.kind : "init", stillThere ? priorSel.index : 0);
  trajRefreshTransport();

  clearInterval(trajPoll);
  trajPoll = trajData.running
    ? setInterval(() => {
        if (trajEl.drawer.hidden) return;
        openTrajectory(trajRunIds, runId);
      }, 4000)
    : null;
}

// `penumbra.guide:GenerateSummary` -> `GenerateSummary`. The dotted path is how the worker is
// addressed, not what the reader asked for.
function trajTaskLabel(task) {
  if (!task) return "";
  return String(task).split(":").pop();
}

//: What the axis says, as a function so a test can run the REAL one. Written inline first, and the
//: scenario written for it rebuilt the same expression by hand — so reverting the product left the
//: test green, which is the shape this project keeps finding in its own suite.
function trajAxisLabel(data) {
  const toolTotal = ((data && data.timeline) || []).reduce((sum, e) => sum + (e.duration_s || 0), 0);
  return toolTotal > 0 ? formatTrajDuration(toolTotal) : "";
}

//: Sub-second durations are the normal case on this strip, and `formatTimecode` floors to whole
//: seconds — so four calls of 2-180ms all read `0:00` and the axis claimed the run took no time.
function formatTrajDuration(seconds) {
  if (seconds < 1) return `${Math.round(seconds * 1000)}ms`;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
  return formatTimecode(seconds);
}

function renderTrajTimeline(line, turns) {
  trajEl.timeline.textContent = "";
  if (!line.length) {
    const empty = document.createElement("div");
    empty.className = "traj-empty";
    // Says WHICH empty it is (invariant 70): the model never called the pre-SUBMIT validator its
    // own instructions ask for. This used to appear on every run for a different reason — the
    // validator did not record a `tool_call` event at all — so an empty strip meant nothing.
    empty.textContent = t(
      "traj.noTools",
      "This run called no tools, not even the validator its instructions ask it to run before SUBMIT.",
    );
    trajEl.timeline.appendChild(empty);
    return;
  }
  const total = line.reduce((sum, e) => sum + (e.duration_s || 0), 0) || 1;
  // **`flex-grow` must SUM to at least 1 or the strip does not fill.** CSS distributes free space
  // in proportion to the grow values and stops at their sum: four millisecond calls floored to
  // 0.01 each sum to 0.04, so 96% of the strip stayed empty (reported, with a screenshot).
  // Normalising by the total makes the sum exactly 1 — the free space is fully distributed and the
  // RATIOS between segments are unchanged, which is the half that has to survive.
  const weight = (entry) => Math.max(entry.duration_s || 0, 0.01);
  const weightTotal = line.reduce((sum, e) => sum + weight(e), 0) || 1;
  let markedTurn = -1;
  line.forEach((entry) => {
    // A "from here = Turn N" marker wherever the owning turn changes, so the strip and the nav are
    // one story rather than two lists to correlate by eye.
    if (entry.turn_index != null && entry.turn_index !== markedTurn) {
      markedTurn = entry.turn_index;
      const mark = document.createElement("button");
      mark.type = "button";
      mark.className = "turn-mark";
      const markLabel = document.createElement("span");
      markLabel.className = "tm-lab";
      // `+ 1`, because every OTHER surface counts turns from one — the nav rail says "Turn 3" and
      // the detail head says "Turn 3" for the call this mark sits on. The trace data stays
      // 0-indexed; only the label is human. Without it the strip said T2 for what the two panes
      // beside it both called turn 3.
      markLabel.textContent = `T${entry.turn_index + 1}`;
      mark.appendChild(markLabel);
      const markArrow = document.createElement("span");
      markArrow.className = "tm-arrow";
      markArrow.textContent = "\u25b8";
      mark.appendChild(markArrow);
      mark.addEventListener("click", () => {
        trajStopPlay();
        trajSelect("turn", entry.turn_index);
      });
      trajEl.timeline.appendChild(mark);
    }

    const family = trajFamily(entry);
    const seg = document.createElement("button");
    seg.type = "button";
    seg.className = "seg";
    seg.style.setProperty("--fam", family.color);
    // `flex: <duration> 0 <floor>px`, which is the sibling's own sizing and the part a first pass
    // reimplemented from scratch and got wrong twice. GROW is what makes a run with one tool call
    // fill the strip instead of sitting at a fixed width beside empty space (reported), and the
    // basis is a floor so a fast call stays readable rather than collapsing to a sliver (also
    // reported, from the version before that, which grew against the strip's total with no basis).
    const dur = Math.max(entry.duration_s || 0, 0);
    const basis = Math.max(TRAJ_SEG_MIN_PX, Math.round((dur / total) * 720));
    seg.style.flex = `${(weight(entry) / weightTotal).toFixed(4)} 0 ${basis}px`;

    const icon = document.createElement("span");
    icon.className = "seg-ic";
    icon.textContent = family.glyph;
    seg.appendChild(icon);

    const label = document.createElement("span");
    label.className = "seg-lab";
    // The TARGET is the name a reader recognises — `corpus-navigation`, not `skill
    // corpus-navigation`. The family is already carried by the icon and the segment's own colour,
    // so repeating it in words is the redundancy a user asked about. It falls back to the family
    // for a call that has no target, and the tooltip keeps both.
    label.textContent = entry.target || entry.label;
    seg.appendChild(label);

    const durEl = document.createElement("span");
    durEl.className = "seg-dur";
    durEl.textContent = trajSecs(entry.duration_s);
    seg.appendChild(durEl);

    seg.addEventListener("click", () => {
      trajStopPlay();
      trajSelect("tool", entry.seq);
    });
    trajEl.timeline.appendChild(seg);
  });
}

function trajSecs(s) {
  if (s == null) return "";
  if (s < 1) return `${Math.round(s * 1000)}ms`;
  return s < 60 ? `${s.toFixed(1)}s` : formatTimecode(s);
}

function renderTrajSteps(turns) {
  trajEl.steps.textContent = "";
  trajEl.steps.appendChild(
    trajStepRow("init", 0, t("traj.init", "Init"), t("traj.initSub", "input + env"), null, 1)
  );
  const longest = turns.reduce((m, tn) => Math.max(m, tn.duration_s || 0), 0) || 1;
  turns.forEach((turn) => {
    trajEl.steps.appendChild(
      trajStepRow(
        "turn",
        turn.index,
        t("traj.turn", `Turn ${turn.index + 1}`, { n: turn.index + 1 }),
        turn.reasoning || turn.code || "",
        trajSecs(turn.duration_s),
        (turn.duration_s || 0) / longest
      )
    );
  });
}

function trajStepRow(kind, index, name, preview, duration, share) {
  const row = document.createElement("button");
  row.type = "button";
  row.className = "tstep";
  row.dataset.kind = kind;
  row.dataset.index = String(index);

  const title = document.createElement("span");
  title.className = "tstep-name";
  title.textContent = name;
  row.appendChild(title);

  if (preview) {
    const line = document.createElement("span");
    line.className = "tstep-preview";
    line.textContent = preview;
    row.appendChild(line);
  }
  if (duration) {
    const dur = document.createElement("span");
    dur.className = "tstep-dur";
    dur.textContent = duration;
    row.appendChild(dur);
    // The bar is the point: a column of numbers makes the reader compare, a bar makes the slow turn
    // findable at a glance. Only where there IS a duration — an untimed trace gets no fake bars.
    const bar = document.createElement("span");
    bar.className = "tstep-bar";
    bar.style.width = `${Math.max(4, Math.round((share || 0) * 100))}%`;
    row.appendChild(bar);
  }

  row.addEventListener("click", () => {
    trajStopPlay();
    trajSelect(kind, index);
  });
  return row;
}

function trajSelect(kind, index) {
  trajSel = { kind, index };
  trajEl.steps.querySelectorAll(".tstep").forEach((row) => {
    row.classList.toggle(
      "is-current",
      row.dataset.kind === kind && Number(row.dataset.index) === index
    );
  });
  let seen = -1;
  trajEl.timeline.querySelectorAll(".seg").forEach((seg) => {
    seen += 1;
    seg.classList.toggle("is-current", kind === "tool" && seen === index);
  });
  const current = trajEl.steps.querySelector(".tstep.is-current");
  if (current) current.scrollIntoView({ block: "nearest" });
  renderTrajDetail();
}

function renderTrajDetail() {
  const host = trajEl.detail;
  host.textContent = "";
  if (!trajData || !trajSel) return;

  if (trajSel.kind === "init") {
    trajDetailHead(host, t("traj.initTitle", "Initial state"), t("traj.initSub", "input + env"));
    const chips = document.createElement("div");
    chips.className = "ini-chips";
    Object.entries((trajData.initial || {}).meta || {}).forEach(([key, value]) => {
      // `task` is already the drawer's headline. A chip repeating it is the whole reason this panel
      // read as empty when it was the only key there was.
      if (key === "task") return;
      const chip = document.createElement("span");
      chip.className = "ini-chip";
      const name = document.createElement("b");
      //: Through `t()`: these twelve chips are the whole "Initial state" panel of the drawer, and
      //: they rendered the raw English key — in the same function that REJECTS the server's
      //: `timing_note` because "interface copy belongs to the interface" (invariant 48).
      const label = TRAJ_META_LABELS[key];
      name.textContent = label ? t(`traj.meta.${key}`, label) : key;
      chip.appendChild(name);
      chip.appendChild(
        document.createTextNode(
          key === "source_chars" ? ` ${Number(value).toLocaleString()}` : ` ${value}`
        )
      );
      chips.appendChild(chip);
    });
    if (chips.children.length) {
      host.appendChild(chips);
    } else {
      // An empty panel reads as broken, so the empty STATE says which one this is. Two live causes,
      // and neither of them is "an old trace" — that was only the first one anybody hit:
      //
      //  - NOTHING WRITTEN YET. `_run_isolated` reserves `traces/{run_id}.jsonl` exclusively BEFORE
      //    spawning (invariant 29), and `run_trajectory` stops at a torn final line because the
      //    writer is mid-flush. So a run opened in its first moments, or one whose spawn failed, or
      //    one killed instantly, has a real file with zero events. `traces._is_ours` accepts an
      //    empty file for exactly this reason.
      //  - NO CONFIGURATION RECORDED. A trace written by an older build of this project, which
      //    stamped only `task`.
      //
      // An earlier wording named only the second and dated it, and a user asked what it meant;
      // deleting the old traces would have made it a sentence describing a cause nobody could hit
      // any more while the branch stayed reachable through the first.
      const note = document.createElement("div");
      note.className = "det-sub";
      note.textContent = trajData.started_at
        ? t("traj.noMeta", "No configuration was recorded for this run.")
        : t(
            "traj.notStarted",
            "Nothing has been recorded for this run yet. It may still be starting, or it never got going.",
          );
      host.appendChild(note);
    }
    if (trajData.error) trajField(host, t("traj.error", "Error"), trajData.error);
    return;
  }

  if (trajSel.kind === "turn") {
    const turn = (trajData.iterations || [])[trajSel.index];
    if (!turn) return;
    trajDetailHead(
      host,
      t("traj.turn", `Turn ${turn.index + 1}`, { n: turn.index + 1 }),
      [
        trajSecs(turn.duration_s),
        turn.input_peak && t("traj.stepPeak", "Peak input {n} tokens", { n: turn.input_peak.toLocaleString() }),
        turn.history_changed && t("traj.stepChanged", "Earlier steps were shortened for this call"),
      ].filter(Boolean).join(" · ")
    );
    if (turn.reasoning) {
      const reason = document.createElement("div");
      reason.className = "det-reason";
      reason.textContent = turn.reasoning;
      host.appendChild(reason);
    }
    trajField(host, t("traj.code", "Code"), turn.code);
    trajField(host, t("traj.output", "Output"), turn.output);
    return;
  }

  const entry = (trajData.timeline || [])[trajSel.index];
  if (!entry) return;
  // The facts a tooltip would have carried live HERE — a `.seg` clips its own tip and sits inside
  // an `overflow-x` scroller besides (invariant 54), and clicking one lands on this pane anyway.
  trajDetailHead(
    host,
    entry.target ? `${entry.label} \u00b7 ${entry.target}` : entry.label,
    [
      entry.rel_s != null ? `+${trajSecs(entry.rel_s)}` : "",
      trajSecs(entry.duration_s),
      entry.turn_index != null
        ? t("traj.turn", `Turn ${entry.turn_index + 1}`, { n: entry.turn_index + 1 })
        : "",
    ]
      .filter(Boolean)
      .join(" \u00b7 ")
  );
  if (entry.verdict) trajField(host, t("traj.verdict", "Verdict"), entry.verdict);
  if (entry.content) trajField(host, t("traj.result", "Result"), entry.content);
  if (entry.input) trajField(host, t("traj.input", "Input"), entry.input);
  if (entry.output) trajField(host, t("traj.output", "Output"), entry.output);
  if (entry.error) trajField(host, t("traj.error", "Error"), entry.error);
  Object.entries(entry.fields || {}).forEach(([key, value]) => trajField(host, key, String(value)));
  // A way BACK to the turn whose code made this call. The head already names it, and naming a turn
  // a reader then has to find in the nav by eye is the two-lists-to-correlate problem the strip's
  // own turn marks exist to remove. On EVERY attributed segment, not only a failed one: "why was
  // this called" is the same question whether or not it worked. Absent when the trace has no live
  // per-turn timing, since nothing is attributed then and a button reading "open turn null" is
  // worse than no button.
  if (entry.turn_index != null) {
    const jump = document.createElement("button");
    jump.type = "button";
    jump.className = "btn det-jump";
    jump.textContent = t("traj.openTurn", `\u2191 Open turn ${entry.turn_index + 1}`, {
      n: entry.turn_index + 1,
    });
    jump.addEventListener("click", () => {
      trajStopPlay();
      trajSelect("turn", entry.turn_index);
    });
    host.appendChild(jump);
  }
}

function trajDetailHead(host, title, sub) {
  const head = document.createElement("div");
  head.className = "det-head";
  const h = document.createElement("h3");
  h.textContent = title;
  head.appendChild(h);
  if (sub) {
    const s = document.createElement("span");
    s.className = "det-sub";
    s.textContent = sub;
    head.appendChild(s);
  }
  host.appendChild(head);
}

function trajField(host, label, value) {
  if (value == null || value === "") return;
  const wrap = document.createElement("div");
  wrap.className = "det-field";
  const name = document.createElement("div");
  name.className = "det-field-name";
  name.textContent = label;
  wrap.appendChild(name);
  const body = document.createElement("div");
  // `textContent`, always — every string here came out of a model that has been reading source
  // content an attacker may have written (invariant 29's rule, at the surface it matters most).
  body.className = "det-field-body";
  body.textContent = value;
  wrap.appendChild(body);
  host.appendChild(wrap);
}

// ---- replay transport ----------------------------------------------------------------------
// Dwell on each stop for the time it REALLY took, divided by the speed — so watching at 1× is
// watching the run happen. A stop with no live timing gets a brief nominal length rather than
// being skipped, which would silently drop every turn of a finalize-flushed trace.

function trajStops() {
  return [{ kind: "init", index: 0 }].concat(
    (trajData?.iterations || []).map((turn) => ({ kind: "turn", index: turn.index }))
  );
}

function trajRealMs(stop) {
  if (stop.kind === "turn" && trajData?.per_turn_timing) {
    const turn = (trajData.iterations || [])[stop.index];
    return Math.max(0, (turn?.duration_s || 0) * 1000);
  }
  return TRAJ_NOMINAL_MS;
}

function trajStep(direction) {
  trajStopPlay();
  const stops = trajStops();
  // A TOOL selection is not a walkable stop, so stepping from one starts at its own turn — the
  // reader keeps moving through the run instead of being bounced back to the start.
  const from = trajSel && trajSel.kind === "tool"
    ? stops.findIndex((s) => s.kind === "turn" && s.index === trajToolTurn(trajSel.index))
    : stops.findIndex((s) => trajSel && s.kind === trajSel.kind && s.index === trajSel.index);
  const at = from < 0 ? 0 : from;
  const next = stops[Math.min(stops.length - 1, Math.max(0, at + direction))];
  if (next) trajSelect(next.kind, next.index);
}

function trajToolTurn(seq) {
  const entry = (trajData?.timeline || [])[seq];
  return entry && entry.turn_index != null ? entry.turn_index : 0;
}

function trajTogglePlay() {
  if (trajPlayTimer) return trajStopPlay();
  trajEl.play.textContent = "⏸";
  trajAdvance(true);
}

function trajAdvance(first) {
  const stops = trajStops();
  let at = stops.findIndex((s) => trajSel && s.kind === trajSel.kind && s.index === trajSel.index);
  if (at < 0) at = 0;
  if (!first) at += 1;
  if (at >= stops.length) return trajStopPlay();
  trajSelect(stops[at].kind, stops[at].index);
  const dwell = Math.max(TRAJ_DWELL_FLOOR_MS, trajRealMs(stops[at]) / Math.max(1e-9, trajSpeed));
  trajShowProgress(stops[at], dwell);
  trajPlayTimer = setTimeout(() => trajAdvance(false), dwell);
}

function trajStopPlay() {
  clearTimeout(trajPlayTimer);
  trajPlayTimer = null;
  if (trajEl.play) trajEl.play.textContent = "▶";
  if (trajEl.progress) trajEl.progress.hidden = true;
}

// The replay dwells on each stop for the time it REALLY took divided by the speed, and without a
// bar that is indistinguishable from a frozen panel — a reader watching a 7-second turn has no way
// to tell playback from a hang, which is the same complaint the run ticker's long-wait tier exists
// to answer. Names the stop as well as drawing the bar, because a bar alone says how long is left
// and not what it is waiting for.
function trajShowProgress(stop, dwell) {
  // `bar`, not `row`: `test_every_hidden_toggled_class_still_honours_the_hidden_attribute` matches
  // `<var>.hidden =` across the WHOLE file, and three other functions here build `const row =
  // document.createElement(...)`. Its documented answer to that collision is to rename the local
  // rather than loosen the tripwire, and it duly failed the build naming `orbit-row`,
  // `starter-questions` and `tstep`.
  const bar = trajEl.progress;
  if (!bar) return;
  const label = bar.querySelector(".tp-label");
  const fill = bar.querySelector(".tp-fill");
  if (!label || !fill) return;
  bar.hidden = false;
  const name =
    stop.kind === "init"
      ? t("traj.init", "Init")
      : t("traj.turn", `Turn ${stop.index + 1}`, { n: stop.index + 1 });
  label.textContent = `\u25b6 ${name} \u00b7 ${trajSecs(dwell / 1000)}`;
  // RESTART the transition rather than letting it continue: clear it, snap to zero, force a
  // reflow, then run it. Without the reflow the browser coalesces both writes into one style
  // recalculation and the bar jumps straight to 100% with no animation at all.
  fill.style.transition = "none";
  fill.style.width = "0%";
  void fill.offsetWidth;
  fill.style.transition = `width ${dwell}ms linear`;
  fill.style.width = "100%";
}

function trajRefreshTransport() {
  const off = trajStops().length <= 1;
  [trajEl.prev, trajEl.play, trajEl.next].forEach((b) => {
    if (b) b.disabled = off;
  });
  if (off) trajStopPlay();
}

// ---- search --------------------------------------------------------------------------------

function trajSearch(query) {
  const needle = (query || "").trim().toLowerCase();
  trajMatches = [];
  trajMatchCur = -1;
  trajEl.steps.querySelectorAll(".tstep").forEach((row) => {
    const kind = row.dataset.kind;
    const index = Number(row.dataset.index);
    let hay = "";
    if (kind === "turn") {
      const turn = (trajData?.iterations || [])[index] || {};
      hay = `${turn.reasoning || ""}\n${turn.code || ""}\n${turn.output || ""}`;
    } else {
      hay = JSON.stringify(trajData?.initial || {});
    }
    const hit = needle !== "" && hay.toLowerCase().includes(needle);
    row.classList.toggle("is-match", hit);
    if (hit) trajMatches.push({ kind, index });
  });
  trajEl.searchCount.textContent = needle === ""
    ? ""
    : t("traj.matches", `${trajMatches.length} matches`, { n: trajMatches.length });
}

function trajCycleMatch() {
  if (!trajMatches.length) return;
  trajMatchCur = (trajMatchCur + 1) % trajMatches.length;
  const target = trajMatches[trajMatchCur];
  trajStopPlay();
  trajSelect(target.kind, target.index);
}

trajInit();

// ==================================================================================================
// THE HORIZON (Tier 0) — the default surface
// ==================================================================================================
//
// Everything captured lands here; an orbit is a place you go INTO (invariant 78's two tiers).
//
// The design constraint that shapes this file: invariant 51 forbids rendering `og:image`, so there
// is no thumbnail to recognise a node by. Recall has to be TYPOGRAPHIC, which is why a row renders
// its title and summary as prose in the reading face and why `renderNode` spends its effort on
// those two fields rather than on a card.
//
// Never `innerHTML` (invariant 55): every node here is built with `createElement` and `textContent`.
// A captured page's title is attacker-influenced text and a summary is model output, so both are
// exactly the inputs that rule exists for.

//: A tiny element builder. The rest of this file predates it and uses raw `createElement` 168 times;
//: this is not a refactor of that, only a way to keep the new surface readable. `text` goes through
//: `textContent`, which is what makes the never-`innerHTML` rule structural here rather than a
//: convention someone has to remember at each call site.
function elt(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

const horizonState = {
  nodes: [],
  total: 0,
  undistilled: 0,
  offset: 0,
  pollTimer: null,
  open: new Set(),
  query: "",
  findTimer: null,
  //: The list's conditions beyond the text (`GET /horizon`), all ANDed: tags any or all of them,
  //: orbits and states any, a date range, an order, and which actions to show.
  filters: {
    tags: [], tagMode: "any", orbits: [], states: [], date: "all", from: "", to: "",
    sort: "newest", added: true, removed: true,
  },
  removed: [],
  allTags: null,
  //: The summary pass's last reported state, kept here rather than read straight off the poll,
  //: because `updateStreamFoot` runs from several paths that have no status in hand.
  distil: { running: false, done: 0, total: 0, failed: 0, error: "" },
  //: The ceiling a node must fit under to be usable in an orbit (invariant 8). Reported by the
  //: listing, because the upload cap is six times larger and nothing else would say so.
  corpusCharCap: 0,
  //: Whether the last poll found a parse or a pass running, so its end can be noticed.
  wasWorking: false,
};

const HORIZON_PAGE = 25;

//: Node states that mean the server is still working on it, so the stream keeps polling. Written
//: down once: a state added later and missed here would leave a row pulsing forever.
const HORIZON_BUSY_STATES = new Set(["queued", "parsing", "stored_unindexed", "distilling"]);

function horizonEl(id) {
  return document.getElementById(id);
}

// --- view switching ---------------------------------------------------------------------------

//: `data-view` on <body> is what the header reads to decide whether the Horizon crumb is the only
//: route home. The rail is inside `#view-horizon`, so once an orbit is open there is no rail and no
//: sibling selector that reaches the header from here - the attribute is the seam. Set in BOTH
//: functions and nowhere else, so the two can never disagree about which view is up.
//:
//: **They also write the address bar, and that is the other half of "an orbit is a place you go
//: into".** There was no URL state at all: `location.href` was the same string whether you were
//: looking at the Horizon or three levels into an orbit, so Back navigated out of the APPLICATION
//: rather than out of the orbit, a reload always landed on the Horizon, and an orbit could not
//: be bookmarked, linked or reopened. Back is the first motion a reader reaches for once the front
//: door is somewhere else.
//:
//: `?orb=` and not a path segment, because the app is served from one route and a path would need
//: the server to know about it. `pushState` here, `replaceState` for the token (`captureApiToken`):
//: the token must never become a history entry, and an orbit must always be one.
//: The browser tab, and the Tauri window title after it. It said the product name alone on every screen,
//: so a reader with three tabs open had three identical ones and no way to tell which orbit was
//: which - the one job a title bar has.
function syncDocumentTitle(orbitId) {
  const where = orbitId
    ? state.title || firstClause(state.derivedTitle) || t("app.untitled", "Untitled orbit")
    : t("horizon.home", "Horizon");
  document.title = `${where} \u2014 Penumbra`;
}

function syncAddressBar(orbitId, { replace = false } = {}) {
  try {
    const url = new URL(window.location.href);
    if (orbitId) url.searchParams.set("orb", orbitId);
    else url.searchParams.delete("orb");
    const next = url.pathname + url.search + url.hash;
    if (next === window.location.pathname + window.location.search + window.location.hash) return;
    const how = replace ? "replaceState" : "pushState";
    window.history[how]({ orb: orbitId || "" }, "", next);
  } catch {
    // Same reasoning as `captureApiToken`: no `URL`/`history` in some contexts (a Node `vm` is
    // one), and losing the address bar must never cost the reader the application.
  }
}

//: **Keyboard shortcuts, because a window with none is a browser tab with the chrome removed.**
//: Every global `keydown` in this file handled exactly one key — `Escape` — so the product had no
//: ⌘K, no ⌘F, no ⌘,, no accesskey and no palette, and on the screen built for capture the field was
//: the SIXTEENTH tab stop (three header controls plus one per orbit, a list that grows). An
//: independent review called it the clearest "web page, not app" tell in the product, and it is the
//: one that matters most for the planned Tauri shell.
//:
//: Modifier combinations ONLY, and `metaKey || ctrlKey` so one binding serves macOS and
//: Windows/Linux. A bare-letter shortcut would have to know whether the reader is typing, and this
//: product is mostly a text field — the guessing is where that class of bug lives. `Escape` is
//: deliberately NOT here: the overlays own it, each returning focus to what opened it, and a global
//: handler would fight them.
//: **Each binding REPORTS whether it did anything, and only then is the browser's own shortcut
//: swallowed.** ⌘F is the case that forces this: the find field is hidden on an empty Horizon, so an
//: unconditional `preventDefault` would take the browser's Find away and put nothing in its place —
//: the reader presses a key they have used for thirty years and the page silently eats it. A
//: shortcut that cannot act declines, and the browser does its own thing.
const SHORTCUTS = [
  //: ⌘K goes to the primary text field of the screen you are ON — capture on the Horizon, the
  //: composer in an orbit. One key, one meaning ("start typing the thing this screen is for"),
  //: rather than two bindings a reader has to remember the difference between.
  { key: "k", run: () => focusIfUsable(viewIsHorizon() ? "capture-input" : "ask-input") },
  { key: "f", run: () => focusFind() },
  { key: ",", run: () => clickIfPresent("settings-open") },
];

function viewIsHorizon() {
  return document.body.dataset.view === "horizon";
}

//: **The first tab stop on every screen, and it pointed at a hidden element.** `#capture-input`
//: lives inside `#view-horizon`, which is `hidden` whenever an orbit is open — so in an orbit the
//: skip link moved focus nowhere, left a dead `#capture-input` fragment in the address bar, and
//: named a destination that is not on that screen. SC 2.4.1 (Bypass Blocks) unsatisfied and SC
//: 2.4.4 on the label, on the very first thing a keyboard reader meets.
//:
//: Both halves follow the view, and the press does the focusing itself rather than trusting the
//: fragment: a fragment moves focus only if the target is focusable AND rendered, which is exactly
//: the condition that failed here.
//: **The rail said the Horizon was current while you were inside an orbit.** `is-current` was
//: written into the rail's old Horizon row and nothing ever took it off, so the one control that
//: shows the two-tier model marked the wrong tier the moment you went into an orbit — and no
//: facet carried `aria-current`, so a screen reader was told nothing either way.
function syncFacetCurrent() {
  const horizon = viewIsHorizon();
  //: The rail lists orbits only. It used to open with a "Horizon" row, a second way home beside the
  //: moon and the crumb in the header, and on the Horizon it repeated the screen you were on.
  //: `page`, not `true`: these are places you navigate to, which is what the token means.
  document.querySelectorAll("#facet-list .facet").forEach((item) => {
    const on = !horizon && item.dataset.orbitId === state.orbitId;
    item.classList.toggle("is-current", on);
    if (on) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
}

function syncSkipLink() {
  const link = document.querySelector(".skip-link");
  if (!link) return;
  const horizon = viewIsHorizon();
  link.setAttribute("href", horizon ? "#capture-input" : "#ask-input");
  link.textContent = horizon
    ? t("app.skipToCapture", "Skip to capture")
    : t("app.skipToAsk", "Skip to the question box");
}

//: Focuses `id` and says whether it could. A hidden or disabled control is not somewhere focus can
//: go — `HTMLElement.focus()` is simply a no-op there — and the caller has to know, or it reports
//: having handled a key it did nothing with.
function focusIfUsable(id) {
  const field = document.getElementById(id);
  if (!field || field.disabled || !field.offsetParent) return false;
  field.focus();
  return document.activeElement === field;
}

function clickIfPresent(id) {
  const el = document.getElementById(id);
  if (!el || el.disabled || !el.offsetParent) return false;
  el.click();
  return true;
}

function focusFind() {
  //: The find field lives on the Horizon only. From an orbit, ⌘F goes home first rather than doing
  //: nothing — "find something I kept" is a Tier 0 question, and the Horizon is where it is answered.
  if (!viewIsHorizon()) showHorizon();
  return focusIfUsable("stream-search");
}

function installShortcuts() {
  const skip = document.querySelector(".skip-link");
  if (skip) {
    skip.addEventListener("click", (event) => {
      event.preventDefault();
      focusIfUsable(viewIsHorizon() ? "capture-input" : "ask-input");
    });
  }
  syncSkipLink();
  document.addEventListener("keydown", (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
    const hit = SHORTCUTS.find((s) => s.key === event.key.toLowerCase());
    if (!hit) return;
    if (hit.run()) event.preventDefault();
  });
}

//: **Narrow windows: one orbit panel at a time** (`.col-switch`, below 640px only — a narrow
//: desktop window or high zoom; this is a desktop app). The data
//: attribute is inert on wider screens — the stylesheet reads it only inside that media query — so
//: every caller can set a panel without asking how wide the window is.
//:
//: Each panel keeps its own scroll position. The stacked page was one scroller, and a reader who
//: switched to Studio and back would otherwise land at the top of a long conversation.
const panelScroll = {};

function setPanel(name, { focus = false } = {}) {
  const cols = document.getElementById("view-orbit");
  if (!cols) return;
  const was = cols.dataset.panel;
  if (was && was !== name) panelScroll[was] = cols.scrollTop;
  cols.dataset.panel = name;
  document.querySelectorAll(".col-switch-tab").forEach((tab) => {
    const on = tab.dataset.panel === name;
    tab.setAttribute("aria-selected", on ? "true" : "false");
    tab.tabIndex = on ? 0 : -1;
    if (on && focus) tab.focus();
  });
  if (was !== name) cols.scrollTop = panelScroll[name] || 0;
}

function installColumnSwitch() {
  const tabs = [...document.querySelectorAll(".col-switch-tab")];
  tabs.forEach((tab, at) => {
    tab.addEventListener("click", () => setPanel(tab.dataset.panel));
    //: The WAI-ARIA tabs pattern, as the Studio's own view tabs already do: arrows move between
    //: tabs, and the tab list is ONE stop in the Tab order.
    tab.addEventListener("keydown", (event) => {
      const step = { ArrowRight: 1, ArrowLeft: -1, Home: -tabs.length, End: tabs.length }[event.key];
      if (step === undefined) return;
      event.preventDefault();
      const next = tabs[Math.min(tabs.length - 1, Math.max(0, at + step))];
      setPanel(next.dataset.panel, { focus: true });
    });
  });
  //: An orbit opens on the conversation — unless it has no sources, where the only useful
  //: thing to do is add one and the Chat panel would show a disabled composer.
  store.on("orbit:switched", () => {
    Object.keys(panelScroll).forEach((key) => delete panelScroll[key]);
    setPanel((state.sources || []).length ? "chat" : "sources");
  });
  setPanel("chat");
}

function showHorizon({ push = true } = {}) {
  orbitVisit.orbitId = null; // leaving the orbit ends the visit
  horizonEl("view-horizon").hidden = false;
  horizonEl("view-orbit").hidden = true;
  horizonEl("view-graph").hidden = true;
  horizonEl("horizon-home").classList.add("is-current");
  document.body.dataset.view = "horizon";
  if (push) syncAddressBar("");
  syncDocumentTitle("");
  refreshHorizon({ reset: true });
  //: The capture field is a drawer now, so it is NOT focused on arrival: focus would hold it open
  //: over the map for good. N opens it and puts the cursor in it from anywhere on the Horizon, and
  //: its grip is among the first tab stops, so capturing is still one key away.
  syncCaptureDock();
  syncSkipLink();
  syncFacetCurrent();
  applyViewMode();
}

function showOrbitView({ push = true } = {}) {
  horizonEl("view-horizon").hidden = true;
  horizonEl("view-orbit").hidden = false;
  horizonEl("horizon-home").classList.remove("is-current");
  document.body.dataset.view = "orbit";
  //: AFTER `dataset.view`, not before: both of these ASK which view is showing, and asking before
  //: the answer has been written gets the previous one. The first version of this ran three lines
  //: up and left the rail marking the Horizon as current from inside an orbit — the exact bug it
  //: was added to fix.
  syncSkipLink();
  syncFacetCurrent();
  if (push) syncAddressBar(state.orbitId || "");
  syncDocumentTitle(state.orbitId || "");
  stopHorizonPolling();
  beginOrbitVisit();
  applyViewMode();
}

//: Back and Forward. `push: false` on both branches, or restoring a state would push a NEW entry
//: for the one being restored and the reader could never leave.
window.addEventListener("popstate", async (event) => {
  const wanted = (event.state && event.state.orb) || new URL(window.location.href).searchParams.get("orb") || "";
  if (!wanted) {
    showHorizon({ push: false });
    return;
  }
  await openOrbit(wanted, { push: false });
});

// --- rendering ------------------------------------------------------------------------------------

//: Text pasted straight in has no title and no origin: `ingest_pasted_text` builds
//: `pasted:{first 60 chars} #{hash}`, which is a fragment cut mid-word. The first render of this
//: surface put that fragment in the TITLE slot, and rows read "Less, but bette" and "the reason I
//: cannot" - text that looks broken rather than excerpted.
//:
//: So a pasted node has no title at all. Its fragment is PROSE and goes in the prose slot, trimmed
//: at a word boundary and with no ellipsis: the skill's rule for a fixed slot is to guarantee the
//: fit, not to rescue an overflow with a glyph, and an excerpt that ends on a whole word reads as
//: an excerpt while one that ends on "bette" reads as a defect.
//: **Only a CUT value is cut**, and the first two versions of this function both got that wrong.
//:
//: `ingest_pasted_text` builds the origin as `pasted:{text[:60].strip()} #{hash}`, so the snippet
//: is truncated ONLY when the note was longer than sixty characters. Both earlier versions cut at
//: `lastIndexOf(" ")` unconditionally whenever that space fell past index 24 — which is most
//: English notes — so "Swallow test note about editorial recall." arrived complete at 41
//: characters and rendered as "Swallow test note about editorial". The last word of a note that
//: FITTED was deleted, on the default screen, under a hint promising the text is kept as written.
//: An independent review caught it by pasting a sentence and reading the row.
//:
//: **And when it IS cut, it says so with an ellipsis.** The no-glyph rule comes from `facetLabel`,
//: and it belongs there: a rail label is a NAME in a thirteen-rem slot, where a tail ellipsis costs
//: width and conveys nothing. This is PROSE in a sixty-three-character column, where an ellipsis is
//: the ordinary typographic signal that a sentence continues — and without one, the hand-written
//: list of dangling function words below produced "...is a river, not" and "...the reason I", which
//: is precisely the reads-as-broken failure that list exists to prevent.
//:
//: A note of exactly sixty characters is ellipsised although nothing was lost. That is the one
//: conservative case, it is unfixable from this side (the origin carries no length), and "there may
//: be more" is the safe direction to be wrong in.
const PASTED_SNIPPET_CAP = 60;

//: Trailing function words, dropped after a cut so the excerpt does not end on "to" or "the".
//: English-only, deliberately: Chinese has no space to cut at, so `lastIndexOf(" ")` finds nothing
//: and the whole fragment is kept, which is right for a script with no word boundaries.
const DANGLING_TAIL =
  /[ ](?:a|an|and|as|at|but|by|for|from|if|in|into|is|it|of|on|or|so|that|the|to|with)$/i;

//: A capture's name as the server sends it in a suggestion or a filing: its title, or, with none,
//: its origin, which for a paste is `pasted:<text> #<hash>` and for a link a whole URL. Both are
//: shown the way the list shows them.
function captureName(name) {
  const raw = String(name || "");
  if (raw.startsWith("pasted:")) return pastedExcerpt(raw);
  return /^https?:\/\//.test(raw) ? originLabel(raw) : tidyPageTitle(raw);
}

function pastedExcerpt(origin) {
  const raw = origin.slice("pasted:".length).split(" #")[0].trim();
  // Nothing was lost: show it whole, with no mark. `<=`, not `<`: `ingest_pasted_text` is
  // `text[:60].strip()`, and the strip can drop the sixtieth character - so a cut sentence arrives
  // at 59 and `<` waved it through unmarked. The seeded data ships one ("...the reason I cannot").
  if (raw.length < PASTED_SNIPPET_CAP - 1) return raw;

  // **Truncated, so it is MARKED - whatever the script.** The word-boundary trim below is an
  // English nicety; the ellipsis is the part that carries meaning, and the first version made the
  // ellipsis depend on the trim. `lastIndexOf(" ")` returns -1 for a Chinese sentence, which has no
  // interword spaces, so the early return handed back the server's raw 60-character slice with no
  // mark at all - a cut sentence reading as a finished one, in the interface's DEFAULT language.
  const cut = raw.lastIndexOf(" ");
  if (cut <= 24) return `${raw}\u2026`;
  let text = raw.slice(0, cut);
  // Twice: "should never ask me to the" is two function words deep, which one pass leaves ending
  // on "the".
  for (let n = 0; n < 2; n += 1) text = text.replace(DANGLING_TAIL, "");
  return `${text}\u2026`;
}

//: The Horizon's failure block, in the SAME shape the chat turn and the summary pass use: a heading
//: naming the state, then the technical text in the mono face, inside a bordered tinted block.
//: Three failure surfaces reading three different ways is three chances not to recognise one.
//: **ONE SHAPE FOR A FAILURE, wherever it lands.** Four surfaces disagreed about what failure looks
//: like: the chat turn and the Horizon row each got a tinted block with a coloured head and the
//: server's sentence under it, while the guide body, the podcast panel and the chat overview got a
//: bare text node reading `（錯誤）…` — the literal "(error)" prefix round two banned, still in
//: place on the three actions that SPEND MONEY. `app.js` even carries the argument against that
//: prefix, in a comment, for the one surface it was applied to.
//:
//: `failureBlock` is that shape, with the heading as an argument because "that question did not
//: run" and "could not read this" are different sentences about the same kind of event.
function failureBlock(heading, message) {
  const block = elt("div", "failure-block");
  block.appendChild(elt("div", "failure-head", heading));
  block.appendChild(elt("div", "failure-why", readableError(message)));
  return block;
}

function nodeErrorBlock(message) {
  const block = elt("div", "node-error");
  block.appendChild(elt("span", "node-error-head", t("horizon.couldNotRead", "Could not read this")));
  block.appendChild(elt("span", "node-error-why", readableError(message)));
  return block;
}

//: The ladder: the distilled title, then the page's OWN title, then the host. The middle rung was
//: missing, and distillation is opt-in (invariant 80) so UNDISTILLED is the river's default state -
//: ten saved articles from one site were ten identical rows reading `en.wikipedia.org`. The title
//: was in hand the whole way (`preview.title`, scraped from html already fetched - invariant 51,
//: metadata never an image), and the orbit's source list already used it.
//: A page's own title without the encyclopedia's name the page appends to it: "咖啡 - 維基百科，
//: 自由的百科全書" is "咖啡". Only that suffix, in the scripts Wikipedia writes it in; other sites'
//: suffixes vary too much to cut without cutting a real title.
//: The few HTML entities a page's title or description can still carry when it was stored before
//: the server decoded them (`&#039;`, `&amp;`), decoded as text, never through markup.
function decodeEntities(text) {
  const named = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: "\u00a0" };
  return String(text || "").replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, code) => {
    if (code[0] !== "#") return named[code.toLowerCase()] ?? whole;
    const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
  });
}

function tidyPageTitle(title) {
  return decodeEntities(title).replace(/\s+[-\u2013\u2014|]\s*(?:Wikipedia|維基百科|维基百科)[^-\u2013\u2014|]*$/u, "").trim();
}

//: Where a capture really is: the page a shortened or redirected link led to (`preview.final_url`,
//: recorded by the server as it followed the link), else the address captured.
function nodeWhere(node) {
  return (node.preview && node.preview.final_url) || node.origin || "";
}

function nodeHeadline(node) {
  if (node.title) return tidyPageTitle(node.title);
  const preview = node.preview || {};
  if (preview.title) return tidyPageTitle(preview.title);
  const origin = node.origin || "";
  if (origin.startsWith("pasted:")) return "";
  return originLabel(nodeWhere(node));
}

function nodeProse(node) {
  if (node.summary) return node.summary;
  const origin = node.origin || "";
  return origin.startsWith("pasted:") ? pastedExcerpt(origin) : "";
}

//: The part of a URL that is NOT the host: `/papers/attention.pdf?v=2`. Falls back to the whole
//: origin when there is no path to show, so a bare domain still says something.
function originPath(origin) {
  try {
    const url = new URL(origin);
    const rest = `${url.pathname}${url.search}`.replace(/^\/$/, "");
    return rest || url.hostname.replace(/^www\./, "");
  } catch {
    return origin;
  }
}

function originLabel(origin) {
  try {
    const url = new URL(origin);
    return url.hostname.replace(/^www\./, "");
  } catch {
    // A path, or something that is not a URL at all. Keep the last segment, which is the part a
    // person recognises, and never more than the slot can hold without a glyph.
    const tail = origin.split("/").filter(Boolean).pop() || origin;
    return tail.length > 38 ? tail.slice(0, 38) : tail;
  }
}


function nodeMetaLine(node) {
  const meta = elt("div", "node-meta");
  const bits = [];
  // **Whenever the HEADLINE is not already the URL.** The condition was `&& node.title`, which is
  // only true after distillation - and distillation is manual by default, so the default state of
  // a captured page was a row reading `localtest.me` with an EMPTY meta line and no tooltip: three
  // captures from one host, three identical rows, the URL nowhere on the surface. The earlier fix
  // for that reached HTML pages through `preview.title` and left PDFs, text URLs and any page
  // without `og:title` exactly as they were. The origin is the one thing every capture has.
  const headlineIsHost = !node.title && !(node.preview || {}).title;
  if (node.origin && !node.origin.startsWith("pasted:") && !headlineIsHost) {
    // SHOWN, never navigable (invariant 55): a captured page's URL is exactly the transport
    // invariant 1 keeps away from the model, and a reader's click is the same transport.
    //
    // COMPACTED to the host rather than truncated with an ellipsis. A meta line is a fixed slot,
    // and a tail-truncated URL is the worst of both: it costs the width anyway and the part it
    // keeps (the scheme and the domain's first few letters) is the part you already knew. The
    // whole value stays reachable as the element's title.
    const origin = elt("span", "node-origin", originLabel(nodeWhere(node)));
    origin.title = nodeWhere(node);
    bits.push(origin);
  }
  // A link that led somewhere else says through what, so a shortener's name never stands in for
  // the page and a hop through an unexpected site is visible (`via t.co`).
  if (node.preview && node.preview.via) {
    const via = elt("span", "node-origin node-via", t("horizon.via", `via ${node.preview.via}`, { hosts: node.preview.via }));
    via.title = `${node.origin} \u2192 ${nodeWhere(node)}`;
    bits.push(via);
  }
  // When the headline fell back to the bare host, the PATH is what tells two captures apart. Shown
  // here rather than in the title, because a title is a name and a path is a coordinate - and with
  // the full URL on `title=` either way, nothing is hidden.
  if (node.origin && !node.origin.startsWith("pasted:") && headlineIsHost) {
    // **Only when it says something the headline did not.** An UPLOADED file's origin is its bare
    // filename, so `originLabel` (the headline's fallback) and `originPath` both return the whole
    // string and the row printed `note.txt` over `note.txt` - one fact twice, on the default state
    // of every uploaded and dropped file, since distillation is off by default (invariant 80). A
    // web capture is the case this branch was written for and still gets host + path, two facts.
    const path = originPath(nodeWhere(node));
    if (path && path !== nodeHeadline(node)) {
      const span = elt("span", "node-origin", path);
      span.title = nodeWhere(node);
      bits.push(span);
    }
  }
  // A length only when it is a fact about the DOCUMENT rather than about the sentence you can
  // already see. Below this it is noise dressed as data.
  if (node.chars > 2000) {
    // Chinese counts in 萬 above ten thousand; `約 20 千字` is not a thing anyone writes. Invariant
    // 39's own point, one level down: naming a language does not buy its idiom, so the SIZE of the
    // number picks the unit rather than one format being translated.
    const size = node.chars >= 10000
      ? t("horizon.sizeWan", `${Math.round(node.chars / 1000)}k chars`, {
          n: (node.chars / 10000).toFixed(1).replace(/\.0$/, ""),
        })
      : t("horizon.sizeK", `${Math.round(node.chars / 1000)}k chars`, {
          n: Math.round(node.chars / 1000),
        });
    bits.push(elt("span", null, size));
  }
  // Tags are on the chips row under the summary now (`nodeChips`), beside the orbits it is in.
  // Too big to ASK about. The capture is fine and the node is real; what it cannot do is be
  // promoted into an orbit and then answered from, because the assembled corpus has a hard
  // ceiling (invariant 8) six times below the upload cap. Said on the row, before the filing, as a
  // state rather than a filter - the same `.node-flag` the failure uses.
  if (horizonState.corpusCharCap && node.chars > horizonState.corpusCharCap) {
    bits.push(elt("span", "node-flag", t("horizon.tooBig", "too large to ask about")));
  }
  // A capture the reader STOPPED is not a failure, and the backend already distinguishes them: it
  // stores the reason "stopped before it was read". The row drew both as a red dot over
  // "could not read it", so a batch the reader cancelled looked like a batch that broke.
  if (node.state === "failed" && /stopped before it was read/.test(node.error || "")) {
    bits.push(elt("span", "node-flag node-flag-quiet", t("horizon.wasStopped", "you stopped this")));
  } else if (node.state === "failed" && node.error) {
    // `.node-flag`, NOT `.node-tag`. It was pixel-identical to the tag BUTTONS beside it - same
    // pill, same border, same size - so it read as a filter you could click, and an independent
    // reviewer clicked it expecting one. A state is not a filter; it gets the failure colour and no
    // pill, so the two cannot be confused before the click rather than after it.
    bits.push(elt("span", "node-flag", t("horizon.failed", "could not read it")));
  }
  bits.forEach((bit, index) => {
    if (index) meta.appendChild(elt("span", "sep", "·"));
    meta.appendChild(bit);
  });
  return meta;
}

//: The removals to show among the loaded captures: only in the two orders by time, and, while more
//: captures are still to load, only those within the stretch of time already shown.
function findRemovalsInView() {
  const f = horizonState.filters;
  if (!f.removed || !findTimeOrder(f.sort)) return [];
  const events = horizonState.removed || [];
  const more = horizonState.nodes.length < horizonState.total;
  if (!more || !horizonState.nodes.length) return events;
  const edge = horizonState.nodes[horizonState.nodes.length - 1].created_at;
  return events.filter((event) => (f.sort === "oldest" ? event.at <= edge : event.at >= edge));
}

//: An orbit's name from its slug, for a record that may outlive the orbit: a deleted one says so
//: rather than printing its handle (invariant 37).
function orbitNameOrGone(slug) {
  return orbitTitles.get(slug) || t("horizon.filedInGone", "a deleted orbit");
}

//: A capture that was removed, in the history where it would have been: when, its name, and from
//: where it went.
function renderRemoval(event) {
  const row = elt("div", "node node-removed");
  row.setAttribute("role", "listitem");
  const time = elt("time", "node-time", clockTime(event.at));
  time.dateTime = new Date(event.at * 1000).toISOString();
  time.title = new Date(event.at * 1000).toLocaleString(uiLang());
  row.appendChild(time);
  // The rail's dot, hollow: it holds the column the capture's own dot button holds in a live row.
  const rail = elt("span", "node-open node-removed-rail");
  rail.appendChild(elt("span", "node-dot"));
  row.appendChild(rail);
  const col = elt("div", "node-col");
  const head = elt("div", "node-removed-head");
  head.appendChild(elt("span", "node-removed-badge", t("find.removedBadge", "Removed")));
  head.appendChild(elt("span", "node-removed-title", captureName(event.title)));
  col.appendChild(head);
  // Each name quoted on its own, so two orbits never read as one name.
  const names = (event.orbits || [])
    .map((slug) => t("find.orbitQuoted", `\u201c${orbitNameOrGone(slug)}\u201d`, { name: orbitNameOrGone(slug) }))
    .join(t("list.sep", ", "));
  const where = event.everywhere && names
    ? t("find.removedEverywhere", `Removed from the Horizon and from ${names}.`, { where: names })
    : names
      ? t("find.removedHorizon", `Removed from the Horizon; ${names} kept its copy.`, { where: names })
      : t("find.removedLoose", "Removed from the Horizon.");
  col.appendChild(elt("p", "node-removed-note", where));
  if (event.origin && /^https?:/.test(event.origin)) col.appendChild(elt("p", "node-removed-origin", event.origin));
  row.appendChild(col);
  return row;
}

function renderNode(node, { isNew = false } = {}) {
  const row = elt("div", "node");
  row.dataset.state = node.state;
  row.dataset.nodeId = node.id;
  row.setAttribute("role", "listitem");
  if (isNew) row.classList.add("is-new");
  // A row the reader opened STAYS open across a repaint. `horizonState.open` was written and never
  // read, so while a PDF parsed, the 900ms poll snapped every open row shut about once a second.
  // Same family as "a repaint may not delete a run": the reader's state is not the server's to
  // discard.
  const wasOpen = false;
  if (starMap.focus && starMap.focus.kind === "node" && starMap.focus.node.id === node.id) {
    row.classList.add("is-selected");
    starMap.focus.node = node; // the list's copy is the newer one after a repaint
  }

  // The history: when, to the minute, in its own column beside a timeline rail.
  const time = elt("time", "node-time", clockTime(node.created_at));
  time.dateTime = new Date(node.created_at * 1000).toISOString();
  time.title = new Date(node.created_at * 1000).toLocaleString(uiLang());
  row.appendChild(time);

  const col = elt("div", "node-col");

  // **The disclosure is the DOT, and the prose is selectable.**
  //
  // Three shapes, each wrong in a way the next review found. It began as `<button class="node-head">`
  // wrapping an `<h3>` and four tag buttons - eight nested buttons on first paint, invalid on both
  // counts. That became a stretched overlay covering the head, which fixed the markup and made the
  // one sentence this product exists to hand back to you impossible to select: a 195px drag across
  // the summary returned an empty selection and toggled the row instead.
  //
  // So the row's left gutter - which already carried a state dot - IS the control. A real button,
  // one per row, keyboard-operable, wrapping the dot it already had. The head stays clickable for
  // convenience, but that click YIELDS to a selection: a drag that selected something was never a
  // press. `getSelection`, not a pixel threshold - it answers the actual question.
  const open = elt("button", "node-open");
  open.type = "button";
  open.setAttribute("aria-expanded", String(wasOpen));
  open.appendChild(elt("span", "node-dot"));
  open.addEventListener("click", () => toggleNode(node, row));
  row.appendChild(open);

  const head = elt("div", "node-head");
  const headline = nodeHeadline(node);
  const prose = nodeProse(node);
  open.setAttribute("aria-label", headline || prose || t("horizon.openNode", "Open this item"));

  if (headline) head.appendChild(elt("h3", "node-title", headline));
  if (prose) head.appendChild(elt("p", "node-summary", prose));
  head.appendChild(nodeMetaLine(node));
  const chips = nodeChips(node);
  if (chips) head.appendChild(chips);
  head.addEventListener("click", (event) => {
    if (event.target.closest("button, a")) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    toggleNode(node, row);
  });
  col.appendChild(head);

  const body = elt("div", "node-body");
  const inner = elt("div", "node-body-inner");
  body.appendChild(inner);
  col.appendChild(body);
  // Refill it rather than making the reader wait for the same two requests again.
  if (wasOpen) fillNodeBody(node, row, inner);

  row.appendChild(col);
  return row;
}

//: A commonplace book has datelines, and so does this. They do three jobs at once: they give the
//: page the anchor it had none of when every row carried the same weight, they group the stream the
//: way a person actually looks for something ("it was that afternoon"), and they replace the
//: per-row timestamp that would otherwise have to sit in the meta line.
//:
//: They are also what let the character count go. `189 字` on a three-sentence note was noise: it
//: is not how anyone finds anything. A size only appears now when it is genuinely a fact about the
//: thing rather than about the sentence, which is why the threshold is a document, not a note.
//: "14:32", in the reader's own locale, for the history's time column.
function clockTime(epochSeconds) {
  // 24-hour: "上午 03:55" took two lines of a narrow column to say what "03:55" says in one.
  return new Date(epochSeconds * 1000).toLocaleTimeString(uiLang(), { hour: "2-digit", minute: "2-digit", hour12: false });
}

//: "9/25 14:32", for a step on a capture's trail.
function stampTime(epochSeconds) {
  const when = new Date(epochSeconds * 1000);
  return `${when.toLocaleDateString(uiLang(), { month: "numeric", day: "numeric" })} ${clockTime(epochSeconds)}`;
}

//: A capture card's state line above its title: a dot in its moon's colour and the words for it,
//: then anything else (a date) after a middle dot. Never a pill, so it reads as a fact, not a button.
function cardStateLine(state, extra = "") {
  const line = elt("p", "card-kicker");
  const label = moonStateLabel({ kind: "capture", state });
  const cls = state === "ready" ? " is-done" : state === "failed" ? " is-failed" : "";
  line.appendChild(elt("span", `card-state${cls}`, extra ? `${label} \u00b7 ${extra}` : label));
  return line;
}

//: A card's section heading, the one style every card uses (`.card-section`).
function cardSection(text) {
  return elt("h3", "card-section", text);
}

//: A tag's mark (`.mark-tag`): a faint "#" and the name. Its text stays "#name" for search and tests.
function tagMark(tagName, el = elt("span")) {
  el.classList.add("mark", "mark-tag");
  el.appendChild(elt("span", "mark-hash", "#"));
  el.appendChild(document.createTextNode(tagName));
  return el;
}

//: A tag in a row of tags to press (the lenses): a tag's faint "#" and its name, at a toolbar's size.
function lensTag(tagName) {
  const button = elt("button", "lens");
  button.appendChild(elt("span", "mark-hash", "#"));
  button.appendChild(document.createTextNode(tagName));
  return button;
}

//: A mention's mark (`.mark-mention`): a name a summary found in the capture.
function mentionMark(name, tag = "span") {
  return elt(tag, "card-chip mark mark-mention", name);
}

//: Where it is and what it is about, under the summary: each orbit it is in, then up to three tags.
//: A tag narrows the list to it; an orbit opens the orbit.
function nodeChips(node, { all = false } = {}) {
  const orbits = node.orbits || [];
  const tags = node.tags || [];
  if (!orbits.length && !tags.length) return null;
  const row = elt("div", "node-chips");
  const orbitBySlug = new Map(starMap.orbits.map((o) => [o.slug, o]));
  orbits.forEach((m) => {
    const name = orbitTitles.get(m.orbit_id) || t("suggest.anOrbit", "an orbit");
    const orbit = orbitBySlug.get(m.orbit_id);
    const chip = elt("button", "mark mark-orbit", name);
    chip.type = "button";
    chip.title = t("horizon.filedAt", `Filed ${stampTime(m.promoted_at)}`, { when: stampTime(m.promoted_at) });
    chip.addEventListener("click", (event) => {
      event.stopPropagation();
      if (orbit) void enterOrbit(orbit);
    });
    row.appendChild(chip);
  });
  const shown = all ? tags : tags.slice(0, 3);
  shown.forEach((tag) => {
    const chip = tagMark(tag, elt("button", "node-tag"));
    chip.type = "button";
    chip.addEventListener("click", (event) => {
      event.stopPropagation();
      setHorizonQuery(tag);
    });
    row.appendChild(chip);
  });
  // The rest are one press away, in the details column, not a dead "+3".
  if (!all && tags.length > 3) {
    const more = elt("button", "node-more", `+${tags.length - 3}`);
    more.type = "button";
    more.setAttribute("aria-label", t("horizon.moreTags", `Show all ${tags.length} tags`, { n: tags.length }));
    more.addEventListener("click", (event) => {
      event.stopPropagation();
      const listRow = event.target.closest(".node");
      if (listRow) selectNode(node, listRow);
    });
    row.appendChild(more);
  }
  return row;
}

//: A capture's journey, oldest first: captured, filed into each orbit, and summarised.
function nodeTrail(node, detail) {
  const steps = [[node.created_at, t("horizon.trailCaptured", "Captured")]];
  (detail.orbits || []).forEach((m) => {
    const name = orbitTitles.get(m.orbit_id) || t("suggest.anOrbit", "an orbit");
    steps.push([m.promoted_at, t("horizon.trailFiled", `Filed into ${name}`, { name })]);
  });
  const current = detail.node || node;
  // `distilled_at`, not `updated_at`: every write moves the second, a rename included.
  if (current.state === "ready") {
    steps.push([current.distilled_at || current.updated_at, t("horizon.trailSummarised", "Summarised")]);
  }
  steps.sort((a, b) => a[0] - b[0]);
  const list = elt("ol", "node-trail");
  steps.forEach(([when, what]) => {
    const item = elt("li", "node-trail-step");
    item.appendChild(elt("time", "node-trail-time", stampTime(when)));
    item.appendChild(elt("span", "node-trail-what", what));
    list.appendChild(item);
  });
  return list;
}

//: The full text in the reading window the orbit's sources use, rather than poured into the list.
async function showNodeReader(node) {
  const overlay = document.getElementById("source-viewer-overlay");
  const title = document.getElementById("source-viewer-title");
  const body = document.getElementById("source-viewer-body");
  if (overlay.hidden) openModal(overlay);
  title.textContent = nodeHeadline(node) || originLabel(node.origin);
  body.textContent = t("cite.loading", "Loading…");
  try {
    const got = await api(`/horizon/${encodeURIComponent(node.id)}/source`);
    body.textContent = "";
    (got.source.blocks || []).forEach((block) => {
      const section = elt("div", "source-block");
      section.appendChild(elt("div", "source-block-locator", block.locator));
      section.appendChild(renderTextWithOptionalHighlight(block.text, null, block.locator));
      body.appendChild(section);
    });
  } catch (err) {
    body.textContent = "";
    body.appendChild(failureBlock(t("sources.viewFailed", "Could not open this source"), err.message));
  }
}

function dayLabel(epochSeconds) {
  const when = new Date(epochSeconds * 1000);
  const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(new Date()) - midnight(when)) / 86400000);
  // The YEAR once the date leaves the current one, and the date itself always: a history is read
  // by date, and "2 days ago" alone had to be counted back from today.
  const sameYear = when.getFullYear() === new Date().getFullYear();
  const date = when.toLocaleDateString(uiLang(), {
    year: sameYear ? undefined : "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  });
  if (days === 0) return `${t("horizon.today", "Today")} \u00b7 ${date}`;
  if (days === 1) return `${t("horizon.yesterday", "Yesterday")} \u00b7 ${date}`;
  if (days < 7) return `${t("horizon.daysAgo", `${days} days ago`, { n: days })} \u00b7 ${date}`;
  return date;
}

function updateStreamFoot() {
  const more = horizonEl("stream-more");
  more.hidden = horizonState.nodes.length >= horizonState.total;
  horizonEl("stream-foot").hidden = more.hidden;

  // Invariant 80 rendered: the count is stated and the action NAMES what it will cost, both before
  // anything is spent.
  //
  // **"Summarise them" was the wrong label, and it took an independent review to see it.** The line
  // read "324 not summarised yet" beside a button reading "Summarise them", and pressing it
  // summarised FIFTY - the real number appearing only afterwards, in the progress strip. Naming
  // 324 and spending on 50 is the same defect as naming nothing: invariant 80 is that the spend is
  // knowable BEFORE the press, and "them" was never a number. The button names the batch it will
  // actually run, and the count beside it stays the true backlog, so a reader with 324 pending can
  // see at a glance that this press is a bite out of it rather than all of it.
  const note = horizonEl("pending-note");
  const running = Boolean(horizonState.distil && horizonState.distil.running);
  // Hidden WHILE a pass runs, because the strip above is the live truth and the two disagreed in a
  // way that read as a bug: the strip said "0 / 2" while the line under it said "1 not summarised
  // yet". Both were true - a node in `distilling` has left `ready_undistilled` - and adjacent they
  // looked like a contradiction.
  note.hidden = horizonState.undistilled === 0 || running;
  if (!note.hidden) {
    horizonEl("pending-count").textContent = t(
      "horizon.pendingSummaries", `${horizonState.undistilled} not summarised yet`, {
        n: horizonState.undistilled,
      }
    );
    horizonEl("distil-btn").textContent = t("horizon.distil", `Summarise ${distilBatchSize()}`, {
      n: distilBatchSize(),
    });
    // A long capture is an RLM run, several calls rather than one, and the note says so before the
    // press (invariant 80). Fetched, not guessed: only the server knows which captures are long.
    void distilEstimate(null).then((est) => {
      if (!est || note.hidden) return;
      const base = t("horizon.pendingSummaries", `${horizonState.undistilled} not summarised yet`,
        { n: horizonState.undistilled });
      const extra = est.long
        ? t("horizon.longNote", `${est.long} are long and take several model calls each.`, { n: est.long })
        : "";
      const zh = uiLang().startsWith("zh");
      horizonEl("pending-count").textContent = `${base}${zh ? "\u3002" : ". "}${[extra,
        t("horizon.alignNote", "A pass may end by matching newly mentioned names to known ones, one more run.")]
        .filter(Boolean).join(zh ? "" : " ")}`;
    });
  }
  renderDistilError();
  refreshHorizonTodo();
}

//: The server's count of what summarising would cost, cached briefly per scope so a repaint does
//: not refetch it. `null` scope is the whole Horizon.
const distilEstimates = new Map();

async function distilEstimate(slug) {
  const key = slug || "";
  const hit = distilEstimates.get(key);
  if (hit && Date.now() - hit.at < 5000) return hit.value;
  let value = null;
  try {
    value = await api(`/horizon/distil/estimate${slug ? `?orbit=${encodeURIComponent(slug)}` : ""}`);
  } catch {
    value = null;
  }
  distilEstimates.set(key, { at: Date.now(), value });
  return value;
}

//: ONE definition of how many this press will pay for, read by the label and by the request. Two
//: numbers that have to agree is how the label came to promise 324 and the request to send 50.
//: The server's batch size (`PN_DISTIL_BATCH` or the settings page), delivered with the listing.
let DISTIL_BATCH_CAP = 20;

function distilBatchSize() {
  return Math.min(horizonState.undistilled, DISTIL_BATCH_CAP);
}

//: The summary pass's failure, shown where the reader pressed the button rather than in a log.
//:
//: Until an independent review pressed it on a machine with no credentials, this had nowhere to go
//: at all: the strip counted to 2 / 2 and vanished, the nodes were untouched, and the only record
//: was `ValueError: No LM is loaded` in the server's stdout. The message is shown VERBATIM for the
//: reason the chat surface already shows its own: this is a single-operator, BYOK tool, and
//: "PN_MAIN_MODEL is not set" is the sentence that tells them what to do. "Something went wrong"
//: would be shorter and useless.
//: A model server that did not answer: httpx, the OpenAI client and litellm each say it their way.
const MODEL_UNREACHABLE = /ConnectError|ConnectTimeout|Connection error|APIConnectionError|Connection refused/;
const REPLY_UNREADABLE = /Failed to produce a valid|AdapterParseError|Expected to find output fields/;

//: What a failed summary's reason MEANS, as a heading and one line on what to do. The raw text is
//: the server's; the reader needs the cause, and several captures usually share one.
function failureCause(raw) {
  const text = raw || "";
  if (RUN_TIMED_OUT.test(text)) {
    return { key: "timeout", label: t("horizon.causeTimeout", "Ran out of time"),
      hint: withShellHint(t("horizon.distilTimeoutHint",
        "Long documents already get more time by their length. If one still runs out, raise PN_RUN_TIMEOUT_SECONDS in the configuration file and restart the server.")) };
  }
  if (MODEL_UNREACHABLE.test(text)) {
    return { key: "unreachable", label: t("horizon.causeUnreachable", "Could not reach the model"),
      hint: t("horizon.causeUnreachableHint",
        "The model server did not answer. Check that it is running and reachable (its address, the network or a proxy), then try again.") };
  }
  if (REPLY_UNREADABLE.test(text)) {
    return { key: "reply", label: t("horizon.causeReply", "The model's reply could not be read"),
      hint: t("horizon.causeReplyHint", "A model sometimes answers out of shape. Trying again usually works.") };
  }
  const sentence = readableError(text);
  const first = sentence.split(/(?<=[.\u3002])\s*/)[0] || sentence;
  return { key: `other:${first}`, label: first, hint: "" };
}

function failureGroups(failures) {
  const groups = new Map();
  failures.forEach((f) => {
    const cause = failureCause(f.error);
    if (!groups.has(cause.key)) groups.set(cause.key, { ...cause, items: [] });
    groups.get(cause.key).items.push(f);
  });
  return [...groups.values()].sort((a, b) => b.items.length - a.items.length);
}

//: One cause: its name and count, what to do, the first three captures by name, and the rest
//: behind a native disclosure so a long list never pushes the card off the screen.
const FAILURE_NAMES_SHOWN = 3;

function failureGroupView(group) {
  const box = elt("div", "distil-fail-group");
  const head = elt("div", "distil-fail-head");
  head.appendChild(elt("span", "distil-fail-cause", group.label));
  // Said in words: a bare number beside a cause read as a code, not as how many it hit.
  head.appendChild(elt("span", "distil-fail-count",
    t("horizon.failItems", `${group.items.length} affected`, { n: group.items.length })));
  box.appendChild(head);
  if (group.hint) box.appendChild(elt("p", "distil-fail-hint", group.hint));
  const names = (items) => {
    const list = elt("ul", "distil-fail-names");
    items.forEach((f) => {
      const name = captureName(f.title);
      const row = elt("li", "", name);
      row.title = name;
      list.appendChild(row);
    });
    return list;
  };
  box.appendChild(names(group.items.slice(0, FAILURE_NAMES_SHOWN)));
  const rest = group.items.slice(FAILURE_NAMES_SHOWN);
  if (rest.length) {
    const more = document.createElement("details");
    more.className = "distil-fail-more";
    more.appendChild(elt("summary", "", t("map.todoMore", `and ${rest.length} more`, { n: rest.length })));
    more.appendChild(names(rest));
    box.appendChild(more);
  }
  return box;
}

async function retryFailedSummaries(ids, button) {
  button.disabled = true;
  try {
    const reply = await api("/horizon/distil", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ limit: ids.length, node_ids: ids }),
    });
    if (reply && reply.started === false) {
      await refreshHorizon({ reset: true });
      return;
    }
  } catch (err) {
    notify(readableError(err.message));
    button.disabled = false;
    return;
  }
  startHorizonPolling();
  await pollIntake();
}

//: Whether there is a failure to show: a pass that lost captures or could not start, or alignment
//: or organising that failed. The waiting card counts it as a to-do.
function distilTrouble() {
  const distil = horizonState.distil || {};
  if (distil.running) return false;
  return Boolean(Number(distil.failed || 0) || distil.error || (horizonState.align && horizonState.align.error)
    || (horizonState.organize && horizonState.organize.error));
}

//: The list shows failures in their own line above the stream; the map shows them as a section of
//: its waiting card instead, where every other to-do is, rather than as a bar under the map that
//: squeezed it.
function renderDistilError() {
  fillDistilError(horizonEl("distil-error"));
  if (viewIsHorizon() && viewMode("horizon") === "map") renderStarMapCard();
}

function fillDistilError(errline) {
  const distil = horizonState.distil || {};
  const failed = Number(distil.failed || 0);
  const alignError = (horizonState.align && horizonState.align.error) || "";
  const organizeError = (horizonState.organize && horizonState.organize.error) || "";
  if ((!failed && !distil.error && !alignError && !organizeError) || distil.running) {
    errline.hidden = true;
    errline.textContent = "";
    return;
  }
  errline.hidden = false;
  errline.textContent = "";
  errline.classList.remove("has-groups");
  if (!failed && !distil.error) {
    // Only alignment failed: the summaries are saved, and the line says what did not happen. It
    // takes the same dismiss below, which clears both on the server.
    errline.appendChild(elt("span", "distil-error-count",
      t("horizon.alignFailed", "New mentions were not matched")));
    errline.appendChild(elt("span", "distil-error-why", readableError(alignError)));
  }
  if (!failed && !distil.error && !alignError && organizeError) {
    // Only organising failed: the summaries are saved and the captures wait in the Horizon.
    errline.appendChild(elt("span", "distil-error-count",
      t("horizon.organizeFailed", "New captures were not put into orbits")));
    errline.appendChild(elt("span", "distil-error-why", readableError(organizeError)));
  }
  // TWO different sentences, because they are two different facts. A pass that ran and lost some
  // nodes has a COUNT; a pass that could not start has none, and saying "1 could not be summarised"
  // when nothing was attempted is the status line claiming something the page is not doing.
  if (failed || distil.error) {
    const lead = failed
      ? t("horizon.distilFailedCount", `${failed} could not be summarised`, { n: failed })
      : t("horizon.distilNoStart", "The summary pass could not start");
    errline.appendChild(elt("span", "distil-error-count", lead));
    const failures = distil.failures || [];
    if (failures.length) {
      // Grouped by cause: sixteen rows each repeating "Connection error" said one thing sixteen
      // times and cut off the reason. A cause is a heading with its count and what to do, once,
      // and the captures it hit are named under it, three at a time.
      if (distil.stopped_unreachable) {
        errline.appendChild(elt("p", "distil-fail-stopped", t("horizon.distilStoppedUnreachable",
          "The model could not be reached three times in a row, so the pass stopped. The rest are still waiting; nothing is lost.")));
      }
      errline.classList.add("has-groups");
      failureGroups(failures).forEach((group) => errline.appendChild(failureGroupView(group)));
      if (failed > failures.length) {
        const more = failed - failures.length;
        errline.appendChild(elt("p", "distil-fail-hint", t("map.todoMore", `and ${more} more`, { n: more })));
      }
      // They are waiting again, unsummarised, so trying again costs one press and only them.
      const retry = elt("button", "btn distil-retry",
        t("horizon.distilRetryN", `Try these ${failures.length} again`, { n: failures.length }));
      retry.type = "button";
      retry.addEventListener("click", () => void retryFailedSummaries(failures.map((f) => f.id), retry));
      errline.appendChild(retry);
    } else if (distil.error) {
      errline.appendChild(elt("span", "distil-error-why", readableError(distil.error)));
    }
  }
  //: **A dismiss, because this was otherwise IMMORTAL.** The error is process state on the server
  //: and only the START of the next pass ever cleared it, so one failed batch installed this
  //: banner above the stream for the life of the server — for every visitor, not just the one who
  //: pressed the button. On the commonest first-run condition (BYOK, no model configured yet) that
  //: is a permanent error on the default screen with no way out. It clears on the SERVER, because
  //: a dismiss the page kept to itself would come back on the next reload.
  const dismiss = elt("button", "distil-error-dismiss", "\u2715");
  dismiss.type = "button";
  dismiss.setAttribute("aria-label", t("horizon.distilDismiss", "Dismiss"));
  dismiss.dataset.tip = t("horizon.distilDismiss", "Dismiss");
  dismiss.addEventListener("click", async () => {
    dismiss.disabled = true;
    try {
      const reply = await api("/horizon/distil/dismiss", { method: "POST" });
      horizonState.distil = reply;
      horizonState.align = { running: false, error: "" };
      horizonState.organize = { running: false, error: "" };
    } catch {
      // A pass started in another tab owns these fields (409). Leave the line alone and let the
      // next poll say what is true now.
      dismiss.disabled = false;
      return;
    }
    renderDistilError();
  });
  // Beside the heading, top right, where a card's close sits; the rows and the retry wrap below.
  const heading = errline.querySelector(".distil-error-count");
  if (heading && heading.nextSibling) errline.insertBefore(dismiss, heading.nextSibling);
  else errline.appendChild(dismiss);
}

function renderStream({ append = false, newIds = new Set() } = {}) {
  const stream = horizonEl("stream");
  // Removals sit among the captures by time, so any in view means a full paint.
  const removals = findRemovalsInView();
  if (removals.length) append = false;
  if (!append) stream.textContent = "";
  const from = append ? Number(stream.dataset.rendered || 0) : 0;
  let lastDay = append ? stream.dataset.lastDay || "" : "";
  const oldestFirst = horizonState.filters.sort === "oldest";
  const items = horizonState.nodes.slice(from).map((node) => ({ at: node.created_at, node }));
  if (removals.length) {
    items.push(...removals.map((event) => ({ at: event.at, event })));
    items.sort((a, b) => (oldestFirst ? a.at - b.at : b.at - a.at));
  }
  for (const item of items) {
    const day = dayLabel(item.at);
    if (day !== lastDay && ["newest", "oldest"].includes(horizonState.filters.sort)) {
      const line = elt("div", "dateline");
      line.appendChild(elt("span", "dateline-label", day));
      stream.appendChild(line);
      lastDay = day;
    }
    // A link captured a moment ago was answered under its temporary id and may be read by now.
    const isNew = item.node && (newIds.has(item.node.id) || newIds.has(item.node.former_id));
    stream.appendChild(item.node ? renderNode(item.node, { isNew }) : renderRemoval(item.event));
  }
  stream.dataset.rendered = String(horizonState.nodes.length);
  stream.dataset.lastDay = lastDay;
  const empty = horizonEl("stream-empty");
  empty.hidden = horizonState.nodes.length > 0 || removals.length > 0;
  empty.classList.remove("is-error");
  const filtering = findActive().length > 0;
  // "Nothing here yet" and "nothing matched what you typed" are different facts, and showing the
  // first while a query is active would tell the reader their Horizon is empty when it is not.
  if (!empty.hidden) {
    empty.textContent = horizonState.query
      ? t("horizon.noMatch", `Nothing matched \u201c${horizonState.query}\u201d.`, { q: horizonState.query })
      : filtering
        ? t("find.noMatch", "Nothing matches these conditions.")
        : t("horizon.empty", "Nothing has landed yet. Paste a link above and Penny will keep it.");
  }
  // The first-run explanation belongs to an EMPTY Horizon, not to a search that found nothing: a
  // reader who just typed a query does not need to be told what a facet is.
  const firstRun = empty.hidden === false && !horizonState.query && !filtering;
  horizonEl("first-run").hidden = !firstRun;
  //: **And nor does Find belong on a Horizon with nothing in it.** "Find something you kept" over
  //: an empty river offers a search of nothing, next to a first-run note explaining that this is
  //: where things will go - the one screen where the secondary act is not merely quiet but
  //: impossible. It comes back the moment anything lands, and a query cannot be active here (that
  //: is what `firstRun` excludes), so nothing a reader typed is ever taken away.
  horizonEl("find").hidden = firstRun;

  updateStreamFoot();

  // The swallow plays once. Left on, a later repaint would replay it and the surface would twitch
  // every time anything refreshed.
  requestAnimationFrame(() => {
    stream.querySelectorAll(".node.is-new").forEach((row) => {
      row.addEventListener("animationend", () => row.classList.remove("is-new"), { once: true });
    });
  });
}

// --- loading ------------------------------------------------------------------------------------

async function refreshHorizon({ reset = false, newIds = new Set() } = {}) {
  if (reset) horizonState.offset = 0;
  // The list names the orbits each capture is in, and only the map used to load their titles.
  await ensureOrbitTitles();
  // The list's refresh is also the map's: a capture landing, a node finishing its parse or a pass
  // summarising something all change what the map draws. At most every few seconds, because this
  // runs on the Horizon's busy poll.
  if (viewIsHorizon() && viewMode("horizon") === "map" && Date.now() - (starMap.lastRender || 0) > 3000) {
    void renderStarMap({ quiet: true });
  }
  if (viewIsHorizon()) void refreshSuggestions();
  let data;
  try {
    data = await api(
      `/horizon?limit=${HORIZON_PAGE}&offset=${reset ? 0 : horizonState.offset}${horizonQuery()}`
    );
  } catch (err) {
    const empty = horizonEl("stream-empty");
    empty.hidden = false;
    empty.classList.add("is-error");
    empty.textContent = t("horizon.loadFailed", `${readableError(err.message)}`, {
      message: readableError(err.message),
    });
    return;
  }
  horizonState.nodes = reset ? data.nodes : horizonState.nodes.concat(data.nodes);
  horizonState.removed = data.removed || [];
  horizonState.offset = horizonState.nodes.length;
  horizonState.total = data.total;
  horizonState.undistilled = data.undistilled;
  if (data.corpus_char_cap) horizonState.corpusCharCap = data.corpus_char_cap;
  if (data.distil_batch) DISTIL_BATCH_CAP = data.distil_batch;
  renderStream({ newIds });
  renderFacets();
  // **Ask the SERVER, not the page.** Starting the poll only when a LISTED node looks busy was
  // wrong twice over. A summary pass claims exactly one node at a time, so after a reload whether
  // the strip appeared was a coin flip on that node being in the first twenty-five - measured with
  // the server reporting `running: true, done: 8/20` and the strip hidden for eight straight
  // samples. And an UPLOAD lands `ready_undistilled`, which is not a busy state, so an auto pass it
  // triggered was invisible for all twenty calls. One `pollIntake()` answers the actual question
  // ("is anything running?") and starts the interval itself when the answer is yes; when it is no,
  // `pollIntake` stops it again, so this costs one request.
  if (horizonState.nodes.some((node) => HORIZON_BUSY_STATES.has(node.state))) startHorizonPolling();
  else void pollIntake();
}

// --- the running strip (invariants 47 and 60) -----------------------------------------------------

async function pollIntake() {
  let status;
  try {
    status = await api("/horizon/status");
  } catch {
    stopHorizonPolling();
    return;
  }
  const strip = horizonEl("intake-strip");
  const distil = status.distil || { running: false, done: 0, total: 0, failed: 0, error: "" };
  horizonState.distil = distil;
  horizonState.align = status.align || { running: false, error: "" };
  horizonState.organize = status.organize || { running: false, error: "" };
  const parsing = Boolean(status.current) || status.pending > 0;
  const busy = parsing || distil.running;
  strip.hidden = !busy;
  if (busy) {
    // TWO things can be running and they are reported separately, because they fail, cost and stop
    // differently. Parsing wins the label when both are true: it is the one the reader just caused.
    if (parsing) {
      const current = horizonState.nodes.find((node) => node.id === status.current);
      // It says only what the server reported. `current` may be a node this page has not loaded, in
      // which case the honest line is "something", not a guessed title (invariant 60).
      horizonEl("intake-what").textContent = status.current
        ? t("horizon.reading", "Reading {what}", { what: current ? nodeHeadline(current) : "…" })
        : t("horizon.waiting", "Waiting");
      horizonEl("intake-pending").textContent = status.pending
        ? t("horizon.pending", `${status.pending} waiting`, { n: status.pending })
        : "";
    } else {
      horizonEl("intake-what").textContent = horizonState.organize && horizonState.organize.running
        ? t("map.organizing", "Putting new captures into orbits")
        : horizonState.align && horizonState.align.running
          ? t("map.aligning", "Matching new mentions to known names")
          : t("horizon.summarising", "Summarising");
      // Failures are counted IN THE STRIP too, not only after the pass. A pass where every call is
      // failing should look different at node three from one that is working, rather than reading
      // as progress right up until it disappears.
      const progress = t(
        "horizon.progress", `${distil.done} / ${distil.total}`, { done: distil.done, total: distil.total }
      );
      horizonEl("intake-pending").textContent = distil.failed
        ? `${progress} · ${t("horizon.distilFailedCount", `${distil.failed} failed`, { n: distil.failed })}`
        : progress;
    }
  }
  // PATCH, do not rebuild. `refreshHorizon({reset: true})` here emptied the stream and re-rendered
  // every row at 1.1Hz: open rows snapped shut, any text selection died, and a reader who had
  // pressed "Older" was thrown back to the first page. It also refetched `/orbits` at the same
  // rate. Only the rows whose state actually moved are touched now.
  await patchChangedNodes();
  // The foot carries the pass's outcome, so it is refreshed on every poll rather than only when the
  // stream's contents change - a pass that fails changes no row at all.
  updateStreamFoot();
  const stillWorking = busy || horizonState.nodes.some((node) => HORIZON_BUSY_STATES.has(node.state));
  // A pass or a parse just ended: that is when automatic filing happens on the server, and nothing
  // else would ask about it while the reader only watches the window.
  if (horizonState.wasWorking && !stillWorking) void refreshSuggestions({ force: true });
  horizonState.wasWorking = stillWorking;
  // Started HERE as well as stopped here, so the single boot/refresh probe above can turn into a
  // running poll without every caller having to remember to.
  if (stillWorking) startHorizonPolling();
  else stopHorizonPolling();
}

//: Re-reads the page the reader is actually looking at and swaps ONLY the rows that changed. A
//: node's identity is its id and its visible state is `state` plus the distilled fields, so a row
//: whose serialisation is unchanged is left alone - which is what keeps an open row open, a
//: selection alive, and the scroll position where it was.
//: Whether an orbit picker is open in a row of the list, which a repaint of that row would close.
function streamPickerOpen() {
  const wrap = orbitPickOpen.wrap;
  return Boolean(wrap && wrap.isConnected && horizonEl("stream").contains(wrap));
}

//: One patch at a time. Two in flight could land out of order and the older reply be applied
//: last, or both replace the same row; a call made meanwhile is folded into one more patch after
//: the running one, and is answered when that one is done.
const listPatch = { running: null, again: false };

function patchChangedNodes() {
  if (listPatch.running) {
    listPatch.again = true;
    return listPatch.running;
  }
  listPatch.running = (async () => {
    try {
      do {
        listPatch.again = false;
        await patchNodesOnce();
      } while (listPatch.again);
    } finally {
      listPatch.running = null;
    }
  })();
  return listPatch.running;
}

async function patchNodesOnce() {
  let data;
  try {
    data = await api(
      `/horizon?limit=${Math.max(horizonState.nodes.length, HORIZON_PAGE)}&offset=0${horizonQuery()}`
    );
  } catch {
    return;
  }
  const stream = horizonEl("stream");
  const byId = new Map(horizonState.nodes.map((node) => [node.id, node]));
  // A row whose orbit picker is open is not replaced under the reader: it keeps its old data, so the
  // next poll still sees the change and applies it once the picker has closed. A change in which
  // rows there are waits the same way, since it repaints the whole stream.
  // Which rows changed, and whether which rows there are changed, before anything is touched: a
  // change of that kind repaints the whole list, so while a picker is open nothing is applied at all
  // (replacing the other rows first and then stopping replaced them again on every poll).
  const held = new Set();
  const pickerOpen = streamPickerOpen();
  let structural = data.nodes.length !== horizonState.nodes.length;
  const changed = [];
  for (const fresh of data.nodes) {
    const known = byId.get(fresh.id);
    const row = known && stream.querySelector(`[data-node-id="${CSS.escape(fresh.id)}"]`);
    if (!known || !row) structural = true;
    else if (JSON.stringify(known) !== JSON.stringify(fresh)) changed.push([fresh, row]);
  }
  // What waits for the picker to close is applied then (`orbitPicker`'s close), since the poll may
  // have stopped by then.
  const holdsRow = changed.some(([, row]) => row.contains(orbitPickOpen.wrap));
  horizonState.patchHeld = pickerOpen && (structural || holdsRow);
  if (structural && pickerOpen) return;
  for (const [fresh, row] of changed) {
    if (pickerOpen && row.contains(orbitPickOpen.wrap)) {
      held.add(fresh.id);
      continue;
    }
    row.replaceWith(renderNode(fresh));
  }
  horizonState.nodes = data.nodes.map((node) => (held.has(node.id) ? byId.get(node.id) : node));
  horizonState.total = data.total;
  horizonState.undistilled = data.undistilled;
  if (data.corpus_char_cap) horizonState.corpusCharCap = data.corpus_char_cap;
  if (data.distil_batch) DISTIL_BATCH_CAP = data.distil_batch;
  updateStreamFoot();
  // A node appearing or disappearing changes the DATELINE grouping, which no per-row swap can fix.
  if (structural) renderStream({});
}

function startHorizonPolling() {
  if (horizonState.pollTimer) return;
  horizonState.pollTimer = setInterval(pollIntake, 900);
}

function stopHorizonPolling() {
  if (!horizonState.pollTimer) return;
  clearInterval(horizonState.pollTimer);
  horizonState.pollTimer = null;
  const strip = horizonEl("intake-strip");
  if (strip) strip.hidden = true;
}

// --- expand in place ------------------------------------------------------------------------------

//: A capture opens in the details column beside the list, as a message opens beside a mail list:
//: the whole summary, every tag, what it talks about, its trail and its actions, while the list
//: stays where it was. Opened inside the row, a long capture pushed every later one down and the
//: list jumped under the reader's hand; beside it, the list keeps its place and the width is used.
function selectNode(node, row) {
  const same = starMap.focus && starMap.focus.kind === "node" && starMap.focus.node.id === node.id;
  document.querySelectorAll(".node.is-selected").forEach((el) => {
    el.classList.remove("is-selected");
    el.querySelector(".node-open")?.setAttribute("aria-pressed", "false");
  });
  if (same) {
    starMap.focus = null;
  } else {
    starMap.focus = { kind: "node", node };
    row.classList.add("is-selected");
    row.querySelector(".node-open")?.setAttribute("aria-pressed", "true");
    // Opened for this capture, so closing it puts the column away again.
    starMap.keepPanel = false;
    if (mapPanelGrip && mapPanelGrip.isCollapsed()) mapPanelGrip.setCollapsed(false, { persist: false });
  }
  renderStarMapCard();
}

//: Up and Down in the list move from capture to capture, as the reader reads down it, rather than
//: scrolling the page: the next one is chosen, its card opens in the details column, and it is
//: scrolled into view and focused, so a screen reader names it. Home and End go to the ends. Left
//: alone while a field, a menu, a picker or a dialog has the keys (`arrowsTakenElsewhere`).
function listKeyStep(key, rows, at) {
  if (!rows.length) return -1;
  if (key === "Home") return 0;
  if (key === "End") return rows.length - 1;
  if (at < 0) return key === "ArrowUp" ? rows.length - 1 : 0;
  return Math.max(0, Math.min(rows.length - 1, at + (key === "ArrowDown" ? 1 : -1)));
}

function initListKeys() {
  document.addEventListener("keydown", (event) => {
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (!viewIsHorizon() || viewMode("horizon") !== "list" || arrowsTakenElsewhere(event)) return;
    // Removals hold no capture, so they are stepped over.
    const rows = [...horizonEl("stream").querySelectorAll(".node[data-node-id]")];
    const at = rows.findIndex((row) => row.classList.contains("is-selected"));
    const next = listKeyStep(event.key, rows, at);
    if (next < 0) return;
    event.preventDefault();
    if (next === at) return;
    const row = rows[next];
    const node = horizonState.nodes.find((one) => one.id === row.dataset.nodeId);
    if (!node) return;
    selectNode(node, row);
    row.querySelector(".node-open")?.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest", behavior: motionAllowed() ? "smooth" : "auto" });
  });
}

function renderNodeCard(card, node) {
  mapCardClose(card);
  card.appendChild(cardStateLine(node.state, stampTime(node.created_at)));
  // A pasted note has no headline of its own (the list shows its words instead), and a card with a
  // bare rename pencil where its title should be looked broken; its opening words stand in.
  const pasted = (node.origin || "").startsWith("pasted:");
  card.appendChild(captureTitleRow(node, nodeHeadline(node)
    || (pasted ? shortLabel(pastedExcerpt(node.origin), 40) : originLabel(node.origin))));
  if (node.summary) card.appendChild(elt("p", "card-summary", node.summary));
  // The same order as the map's card (`renderCaptureCard`): tags, mentions, orbits, then the trail
  // the list alone keeps, and the actions.
  card.appendChild(captureTagEditor(node));
  const inner = elt("div", "node-panel-body");
  card.appendChild(inner);
  void fillNodeBody(node, null, inner);
}

// --- a capture's own name and tags --------------------------------------------------------------
//
// The body is the source of truth and never changes; the title and the tags are labels for finding
// it, like a bookmark's name, and the summary pass chose them for the reader. So the reader can set
// both (`PUT /horizon/{id}/title`, `/tags`), and a later summary leaves what they set alone. Both
// editors carry `title-editor`, so a repaint of the card waits while one is open (`editingTitleIn`).

//: The card's heading with a rename button beside it, as an orbit's card has.
//: A capture's labels live on its memory item, which it has once its text is stored: its id is then
//: the item's (`m<n>`). Until then it cannot be renamed or retagged, and the card offers neither.
function isMemoryItem(node) {
  return /^m[1-9][0-9]*$/.test(String((node && node.id) || ""));
}

function captureTitleRow(node, headline) {
  const row = elt("div", "card-title-row");
  const title = elt("h2", "card-title", headline);
  if ((node.edited || []).includes("title")) title.title = t("capture.namedByYou", "You named this.");
  row.appendChild(title);
  if (!isMemoryItem(node)) return row;
  const rename = elt("button", "card-rename", "\u270e\ufe0e");
  rename.type = "button";
  rename.title = t("app.rename", "Rename");
  rename.setAttribute("aria-label", t("rename.labelled", `Rename ${headline}`, { name: headline }));
  rename.addEventListener("click", () => {
    row.textContent = "";
    row.appendChild(captureTitleEditor(node, node.title || headline, (saved) => {
      if (saved) afterCaptureEdit(saved);
      else renderStarMapCard();
    }));
  });
  row.appendChild(rename);
  return row;
}

//: A field over the title: Enter or leaving it saves, Escape leaves without saving, and an empty or
//: unchanged name saves nothing (the server refuses an empty one, invariant 53).
function captureTitleEditor(node, current, done) {
  const wrap = elt("div", "title-editor");
  const input = document.createElement("input");
  input.className = "orbit-rename-input";
  input.value = current || "";
  input.maxLength = 120;
  input.setAttribute("aria-label", t("app.rename", "Rename"));
  wrap.appendChild(input);
  let settled = false;
  let committing = false;
  const finish = (saved) => {
    if (settled) return;
    settled = true;
    wrap.dataset.done = "1";
    done(saved);
  };
  const commit = async () => {
    if (settled || committing) return;
    committing = true;
    const value = input.value.trim();
    if (!value || value === current) {
      finish(null);
      return;
    }
    try {
      const got = await api(`/horizon/${encodeURIComponent(node.id)}/title`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: value }),
      });
      finish(got.node);
    } catch (err) {
      notify(t("err.rename", `Could not rename: ${err.message}`, { message: err.message }));
      finish(null);
    }
  };
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      // Mid-composition Enter commits an IME candidate, not the name.
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      void commit();
    }
    if (event.key === "Escape") finish(null);
  });
  input.addEventListener("blur", () => {
    setTimeout(() => {
      if (settled) return;
      if (!wrap.isConnected) finish(null);
      else void commit();
    }, 0);
  });
  queueMicrotask(() => {
    input.focus();
    input.select();
  });
  return wrap;
}

//: The capture's tags, each with a remove button, and a field to add one. Every change saves the
//: whole list at once; the server cleans a typed tag exactly as it cleans the model's, so `Rust`
//: joins `rust`.
function captureTagEditor(node) {
  const box = elt("div", "tag-editor");
  box.appendChild(elt("h4", "node-section", t("tags.section", "Tags")));
  const list = elt("div", "tag-editor-list");
  box.appendChild(list);
  // Saves run one after another, each a change applied to the list the last one saved. Two at once
  // (a typed tag saved by the field's blur while a remove is pressed) were both computed from the
  // same old list, and the second dropped the tag just typed.
  let latest = [...(node.tags || [])];
  let queue = Promise.resolve();
  // The editor puts itself back as it now stands, wherever it is: the map's card, the list's, or the
  // knowledge graph's panel. Leaving that to a repaint of the map's card left the graph's panel
  // holding an empty "+ Tag" field once focus moved away.
  const repaint = () => {
    if (box.isConnected) box.replaceWith(captureTagEditor({ ...node, tags: latest }));
  };
  const save = (change) => {
    queue = queue.then(async () => {
      try {
        const got = await api(`/horizon/${encodeURIComponent(node.id)}/tags`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tags: change(latest) }),
        });
        latest = got.node.tags || [];
        afterCaptureEdit(got.node);
        repaint();
      } catch (err) {
        notify(t("err.retag", `Could not change the tags: ${err.message}`, { message: err.message }));
        repaint();
      }
    });
  };
  (node.tags || []).forEach((tag) => {
    // The pill is the mark; inside it the name (which finds the others carrying it) and a remove.
    const chip = elt("span", "tag-chip mark mark-tag");
    const name = elt("button", "node-tag");
    name.appendChild(elt("span", "mark-hash", "#"));
    name.appendChild(document.createTextNode(tag));
    name.type = "button";
    name.title = t("tags.find", `Find captures tagged ${tag}`, { tag });
    name.addEventListener("click", () => setHorizonQuery(tag));
    chip.appendChild(name);
    const remove = elt("button", "tag-remove mark-x", "\u00d7");
    remove.type = "button";
    remove.setAttribute("aria-label", t("tags.remove", `Remove the tag ${tag}`, { tag }));
    remove.title = remove.getAttribute("aria-label");
    remove.addEventListener("click", () => save((tags) => tags.filter((other) => other !== tag)));
    chip.appendChild(remove);
    list.appendChild(chip);
  });
  if (!isMemoryItem(node)) return box;   // still being read: tags come once it has landed
  const add = elt("button", "tag-add mark mark-add", t("tags.add", "+ Tag"));
  add.type = "button";
  add.addEventListener("click", () => {
    // The field is a tag being written: the same pill, its faint "#", the words as they will read,
    // growing with them (a hidden copy of the text sizes it), its edge lit while it has focus.
    const wrap = elt("span", "title-editor tag-add-editor mark mark-tag");
    wrap.appendChild(elt("span", "mark-hash", "#"));
    const field = elt("span", "tag-add-field");
    const sizer = elt("span", "tag-add-sizer");
    sizer.setAttribute("aria-hidden", "true");
    const input = document.createElement("input");
    input.className = "tag-add-input";
    input.maxLength = 40;
    // One character wide by itself, so its width is the sizer's and not a text field's default.
    input.size = 1;
    input.placeholder = t("tags.addPlaceholder", "tag");
    input.setAttribute("aria-label", t("tags.addLabel", "Add a tag"));
    const fit = () => { sizer.textContent = input.value || input.placeholder; };
    input.addEventListener("input", fit);
    fit();
    field.append(sizer, input);
    wrap.appendChild(field);
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      wrap.dataset.done = "1";
      const typed = (value || "").split(/[,\uff0c]/).map((part) => part.trim()).filter(Boolean);
      if (typed.length) save((tags) => [...tags, ...typed]);
      else repaint();
    };
    input.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter") {
        event.preventDefault();
        finish(input.value);
      }
      if (event.key === "Escape") finish("");
    });
    input.addEventListener("blur", () => setTimeout(() => finish(wrap.isConnected ? input.value : ""), 0));
    add.replaceWith(wrap);
    input.focus();
  });
  list.appendChild(add);
  return box;
}

//: After an edit: the capture's row in the list, the card and the map all read the new name and tags.
function afterCaptureEdit(node) {
  const known = horizonState.nodes.find((one) => one.id === node.id);
  const merged = { ...(known || {}), ...node };
  if (known) {
    horizonState.nodes = horizonState.nodes.map((one) => (one.id === node.id ? merged : one));
    const row = horizonEl("stream").querySelector(`[data-node-id="${CSS.escape(node.id)}"]`);
    if (row) {
      const fresh = renderNode(merged);
      if (row.classList.contains("is-selected")) {
        fresh.classList.add("is-selected");
        fresh.querySelector(".node-open")?.setAttribute("aria-pressed", "true");
      }
      row.replaceWith(fresh);
    }
  }
  if (starMap.focus && starMap.focus.kind === "node" && starMap.focus.node.id === node.id) {
    starMap.focus = { ...starMap.focus, node: { ...starMap.focus.node, ...node } };
  }
  if (starMap.focus && starMap.focus.kind === "capture" && starMap.focus.id === node.id) {
    starMap.focus = { ...starMap.focus, title: nodeHeadline(node) || starMap.focus.title };
  }
  const held = capturesHeld.byId.get(node.id);
  if (held) capturesHeld.byId.set(node.id, { ...held, node });
  renderStarMapCard();
  if (viewIsHorizon() && viewMode("horizon") === "map") void renderStarMap();
  // A tag is a region on the open orbit's knowledge graph.
  if (document.body.dataset.view === "orbit" && !horizonEl("view-graph").hidden) void renderGraph();
  // A list filtered by a tag or a query is asked again, so a capture that no longer matches (its
  // tag just removed, say) leaves at once rather than at the next refresh.
  if (findActive().length || horizonState.query) void patchChangedNodes();
}

async function toggleNode(node, row) {
  if (viewMode("horizon") === "list") {
    selectNode(node, row);
    return;
  }
  // `.node-open`, not `.node-head`: the head is a plain div now and `aria-expanded` belongs on the
  // control, not on its container. Left on the div it would have been announced by nothing.
  const open = row.querySelector(".node-open");
  const inner = row.querySelector(".node-body-inner");
  const wasOpen = row.classList.contains("is-open");
  row.classList.toggle("is-open", !wasOpen);
  open.setAttribute("aria-expanded", String(!wasOpen));
  if (wasOpen) {
    horizonState.open.delete(node.id);
    return;
  }
  horizonState.open.add(node.id);
  if (inner.childElementCount) return;
  await fillNodeBody(node, row, inner);
}

async function fillNodeBody(node, row, inner) {
  if (inner.childElementCount) return;
  inner.appendChild(elt("p", "node-full", t("horizon.loading", "Loading…")));

  let detail;
  try {
    detail = await api(`/horizon/${encodeURIComponent(node.id)}`);
  } catch (err) {
    inner.textContent = "";
    inner.appendChild(nodeErrorBlock(t("horizon.openFailed", `${err.message}`, {
      message: err.message,
    })));
    return;
  }

  // A node that FAILED to parse has no stored text, so asking for it returns a 404 that names an
  // internal id and the wrong cause. The node's own `error` says what actually happened - a refused
  // address, an unreadable PDF - and it was being thrown away. And because the old code returned
  // from the catch, a failed node had no actions at all: no Forget, no File into. It was stuck.
  inner.textContent = "";
  // A node still being read has no blocks yet, and asking for them returns a 404 naming an internal
  // id - which the row then showed under the heading "Could not read this", while it was being
  // read. Both halves wrong: the cause and the claim. Only `failed` avoided the fetch; every other
  // non-ready state fell through to it.
  if (node.state === "queued" || node.state === "parsing" || node.state === "stored_unindexed") {
    inner.appendChild(elt("p", "hint", t("horizon.stillReading", "Still reading this one\u2026")));
    inner.appendChild(await nodeActions(node));
    return;
  }
  if (node.state === "failed") {
    inner.appendChild(
      nodeErrorBlock(node.error || t("horizon.failed", "could not read it"))
    );
  } else {
    // The summary pass gave up on it after its own failed tries; a press names it and runs it again.
    const paused = (detail.node && detail.node.summary_paused) || node.summary_paused;
    if (paused) {
      inner.appendChild(elt("p", "hint node-paused", t("horizon.summaryPaused",
        `Gave up summarising this after ${paused.tries} tries: ${paused.error}`,
        { n: paused.tries, error: paused.error })));
    }
    const entities = (detail.node && detail.node.entities) || node.entities || [];
    if (entities.length) {
      inner.appendChild(cardSection(t("map.sectionNames", "Mentions")));
      const names = elt("div", "node-entities");
      entities.forEach((name) => names.appendChild(elt("span", "mark mark-mention", name)));
      inner.appendChild(names);
    }
  }
  // Where it is filed, as marks with "+ Orbit" (`orbitPicker`). **A node with no blocks cannot be
  // filed, so it is not offered.** `promote_node` requires the blocks file; a `failed`, `queued` or
  // `parsing` node has none, and choosing an orbit returned `400 no such node, or its blocks are
  // missing` for a node visibly on screen. The state is knowable here without asking, so the section
  // says why instead of offering a control whose only outcome contradicts the screen.
  inner.appendChild(cardSection(t("map.sectionFiled", "In orbits")));
  if (["ready", "ready_undistilled", "distilling"].includes(node.state)) {
    inner.appendChild(orbitPicker(node.id, detail.orbits || []));
  } else {
    inner.appendChild(elt("p", "node-filed", t("horizon.notFilable", "Nothing to file yet: it has no text.")));
  }
  // Its journey, and the full text one press away in the reading window rather than poured into
  // the row: a long document inside the list pushed every later capture off the screen.
  inner.appendChild(cardSection(t("horizon.trail", "Trail")));
  inner.appendChild(nodeTrail(node, detail));
  inner.appendChild(await nodeActions(node));
}

//: A capture's last row in the list: Try again for one that could not be read, Read it for one that
//: has text, and Forget alone at the far end. Filing is not here: it is the "In orbits" section.
async function nodeActions(node) {
  const actions = elt("div", "node-actions card-foot");
  if (node.state === "failed") {
    // The server decides how: text already stored is stored again, a link is read again, and a
    // paste or a file with nothing stored says to capture it anew (`POST /horizon/{id}/retry`).
    // Re-submitting the origin did the second only, and sent a paste's `pasted:` label as new text.
    const retry = elt("button", "btn node-retry", t("horizon.retry", "Try again"));
    retry.type = "button";
    retry.addEventListener("click", async () => {
      retry.disabled = true;
      try {
        await api(`/horizon/${encodeURIComponent(node.id)}/retry`, { method: "POST" });
      } catch (err) {
        showCaptureError(err.message);
        retry.disabled = false;
        return;
      }
      await refreshHorizon({ reset: true });
      startHorizonPolling();
    });
    actions.appendChild(retry);
  }
  if (node.state === "ready_undistilled" && node.summary_paused) {
    const again = elt("button", "btn node-summarise", t("horizon.summariseAgain", "Summarise again"));
    again.type = "button";
    again.addEventListener("click", async () => {
      again.disabled = true;
      let started;
      try {
        started = await api("/horizon/distil", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ limit: 1, node_ids: [node.id] }),
        });
      } catch (err) {
        // 409: a pass is running already, and this capture waits for the next press.
        if (err.status === 409) {
          notify(t("horizon.summaryBusy", "A summary pass is already running; try again once it ends."));
        } else {
          showCaptureError(err.message);
        }
        again.disabled = false;
        return;
      }
      if (started && started.started === false) {
        // Summarised or removed meanwhile (this card was drawn before): the list catches up.
        notify(t("horizon.summaryNothing", "This capture is no longer waiting for a summary."));
        await refreshHorizon({ reset: true });
        return;
      }
      startHorizonPolling();
    });
    actions.appendChild(again);
  }
  if (["ready", "ready_undistilled", "distilling"].includes(node.state)) {
    const read = elt("button", "btn", t("map.readInList", "Read it"));
    read.type = "button";
    read.addEventListener("click", () => void showNodeReader(node));
    actions.appendChild(read);
  }
  const remove = elt("button", "btn btn-quiet-danger node-danger", t("horizon.forget", "Forget"));
  remove.type = "button";
  remove.addEventListener("click", () => forgetNode(node));
  actions.appendChild(remove);
  return actions;
}

//: Removing a capture from the map. Filed into orbits, it asks which: from the Horizon only (the
//: orbits keep their copy, as the list's Remove does) or from every orbit as well. Filed nowhere,
//: it is one plain confirm.
async function removeCapture(nodeId, orbitNames) {
  let everywhere = false;
  if (orbitNames.length) {
    const names = orbitNames.join(t("list.sep", ", "));
    const answer = await chooseAction(
      t("map.removeWhere", `It is also in ${names}. Remove it from there too, or only from the Horizon? Removed from an orbit, any saved answer that cites it there can no longer be checked.`, { where: names }),
      { yes: t("map.removeEverywhere", "Remove from orbits too"), alt: t("map.removeHorizonOnly", "Horizon only") },
    );
    if (!answer) return;
    everywhere = answer === "yes";
  } else if (!(await confirmAction(t("map.removeConfirm", "Remove this capture? It is deleted, not just moved.")))) {
    return;
  }
  try {
    await api(`/horizon/${encodeURIComponent(nodeId)}${everywhere ? "?everywhere=true" : ""}`, { method: "DELETE" });
  } catch (err) {
    notify(t("horizon.forgetFailed", `Could not forget it: ${err.message}`, { message: err.message }));
    return;
  }
  dropCapturesHeld();
  closeMapFocus();
  renderFacets();
  await refreshHorizon({ reset: true });
  void renderStarMap();
}

async function forgetNode(node) {
  const ok = await confirmAction(
    t("horizon.forgetConfirm", "Forget this? Anything already filed into an orbit stays.")
  );
  if (!ok) return;
  try {
    await api(`/horizon/${encodeURIComponent(node.id)}`, { method: "DELETE" });
  } catch (err) {
    notify(t("horizon.forgetFailed", `Could not forget it: ${err.message}`, { message: err.message }));
    return;
  }
  await refreshHorizon({ reset: true });
}

// --- capture --------------------------------------------------------------------------------------

//: The send button reflects whether there is anything to send. A module function rather than a
//: closure inside `initHorizon`, because `captureValue` has to call it too - it clears the field, and
//: a clear that does not re-sync leaves a primary button promising an action on an empty field.
function syncCaptureSend() {
  const input = horizonEl("capture-input");
  const send = horizonEl("capture-send");
  if (input && send) send.disabled = !input.value.trim();
}

async function captureValue(raw) {
  const value = raw.trim();
  if (!value) return;
  // What you pasted decides what it is. One field, because deciding "is this a link or a note"
  // before you can save it is the friction this surface exists to remove.
  const looksLikeUrl = /^https?:\/\/\S+$/i.test(value);
  const payload = looksLikeUrl ? { urls: [value] } : { texts: [value] };
  const send = horizonEl("capture-send");
  send.disabled = true;
  let body;
  try {
    body = await api("/horizon", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    showCaptureError(err.message);
    // Through the SYNC, never a bare `false`. The button reflects whether there is anything to
    // send, and on the file path there never is - `captureFiles` is driven by a drop or the
    // picker, not by the textarea.
    syncCaptureSend();
    return;
  }
  showCaptureNote("");
  horizonEl("capture-input").value = "";
  // AFTER the field is cleared, and through the same sync the typing path uses. Setting
  // `disabled = false` before clearing left the button enabled over an empty field for the rest of
  // the session - a fully saturated primary that does nothing, which is the state the comment on
  // `syncSend` calls "a small lie told on first paint". The orbit's own composer gets this right
  // through `.ask-form.has-text`, so the two halves of the product disagreed.
  syncCaptureSend();
  autoGrowCapture();
  await refreshHorizon({ reset: true, newIds: new Set((body.nodes || []).map((n) => n.id)) });
  startHorizonPolling();
  askAfterCapture();
}

async function captureFiles(files) {
  const send = horizonEl("capture-send");
  send.disabled = true;
  const form = new FormData();
  for (const file of files) form.append("file", file);
  let body;
  try {
    body = await api("/horizon/upload", { method: "POST", body: form });
  } catch (err) {
    showCaptureError(err.message);
    // Through the SYNC, never a bare `false`. The button reflects whether there is anything to
    // send, and on the file path there never is - `captureFiles` is driven by a drop or the
    // picker, not by the textarea.
    syncCaptureSend();
    return;
  }
  // **The same defect the comment twelve lines above `captureValue` records as FIXED**, on the
  // other path. `captureFiles` set `disabled = false` over a textarea that is still empty, so after
  // any drop or file pick the send button sat fully saturated and enabled for the rest of the
  // session, doing nothing when pressed - "a small lie told on first paint", permanently.
  syncCaptureSend();
  startHorizonPolling();
  // A PARTIAL batch is the normal case for a drop: three files, one of them a `.docx` nobody has
  // taught this to read yet. The endpoint attempts every file and names the ones it refused; this
  // says so BY NAME, because "could not ingest that file" beside a stream that grew by two is a
  // sentence the reader cannot act on. It is a note, not a dialog - the successful files are
  // already on screen behind it.
  const refused = body.refused || [];
  if (refused.length) {
    showCaptureNote(
      t("horizon.someRefused", `Could not read ${refused.map((r) => r.filename).join(", ")}`, {
        names: refused.map((r) => r.filename).join("\u3001"),
      })
    );
  } else {
    showCaptureNote("");
  }
  await refreshHorizon({ reset: true, newIds: new Set((body.nodes || []).map((n) => n.id)) });
  askAfterCapture();
}

//: One place for "that did not work", under the capture field. `alert()` was the previous answer
//: and it is the wrong one here: a modal has to be dismissed before the reader can look at the
//: stream the message is about, and a drop that half-worked is exactly when they need to.
//: TWO functions, because two different things were being passed to one. This one takes a SENTENCE
//: this file composed (or `""` to clear) and displays it; `showCaptureError` below takes a raw
//: error and is the only thing that cleans.
function showCaptureNote(text) {
  const note = horizonEl("capture-note");
  note.textContent = text || "";
  note.hidden = !text;
}

//: **Clean, THEN wrap.** `readableError` was already being applied at the display boundary rather
//: than at each call site, which is the right place for it - but both call sites handed it
//: `收不進來：{message}`, a translated sentence with the raw error already inside. Every strip in
//: `readableError` was `^`-anchored, so cleaning the WRAPPER matched nothing at all and the note
//: printed `收不進來：422: could not ingest: PdfiumError: Failed to load document (PDFium: Data
//: format error).` The anchors are gone now, but the ordering was the actual fault: a string
//: something else has already wrapped is the wrong string to clean.
function showCaptureError(message) {
  const clean = readableError(message);
  showCaptureNote(
    clean ? t("horizon.captureFailed", `Could not capture that: ${clean}`, { message: clean }) : ""
  );
}

function autoGrowCapture() {
  const input = horizonEl("capture-input");
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
}

//: The facets. An orbit here is "one facet of yourself" (the pivot's own framing), so the rail
//: lists them by TITLE and by how much is in them. It is refreshed with the stream rather than on
//: its own timer: the only thing that changes a count is a promotion, and a promotion already
//: refreshes the stream.
//: A label has to be SHORT BY CONSTRUCTION, and a WHOLE SEGMENT is what makes it short. The rail
//: is thirteen rems wide, and `GET /orbits` offers `derived_title`, which is a whole sentence
//: cut from the first source at 60 characters. Two drafts were wrong before this one:
//:
//:   1. Rendering it raw cost the full width and told you nothing: "A note to myself about th...".
//:   2. Slicing the first three WORDS was worse, and the screenshot is why. It produced "A note to"
//:      and "Christopher Alexander, A" - labels that fit, carried no ellipsis, and so read as
//:      complete names that happened to be gibberish. An unsignalled cut is worse than a signalled
//:      one, and a cut that lands on a dangling article is worse again.
//:
//: So the cut is at the first CLAUSE boundary, which is a boundary the sentence already had:
//: "Christopher Alexander, A Pattern Language" becomes "Christopher Alexander", with no glyph and
//: nothing dangling. `fallback_title`'s own "(+2)" suffix is a boundary too, and drops out for
//: free. When the first clause is still too long there IS no boundary to use, and `.facet-name`'s
//: `text-overflow` takes it from there - an ellipsis on a DERIVED label is honest, because the
//: label is openly a fragment of something longer. The full value goes on `title=` so the fragment
//: is always resolvable without opening the orbit.
//:
//: The ladder is the title a person set, then the first clause of the derived sentence, then a
//: neutral placeholder. **The ID IS NOT ON IT**, even when a person chose it and it is short and
//: meaningful (`reading`, `work`) - which is exactly what an earlier version of this function did,
//: and what `test_the_orbit_id_never_appears_in_the_picker` caught. Invariant 37 is explicit:
//: the id is a HANDLE, and a handle is not a label. Hiding the id behind a helper would not have
//: made it a label, it would only have made the tripwire blind.
//:
//: The boundaries are a comma, a semicolon, a colon, a sentence-ending period, an em/en dash, a
//: pipe, an opening paren - and their full-width CJK counterparts, because a derived title follows
//: the source's language and a Chinese sentence breaks on U+FF0C, not on U+002C.
// Measured, not guessed: the rail is 13rem, `.facet` takes 0.55rem of padding on each side and the
// count is flex-basis auto beside it, which leaves about 26 columns of `--sans` at 0.82rem. COLUMNS
// rather than characters, because `"length"` is the wrong ruler for a label that follows the
// source's language: 24 Han characters are almost twice the width of 24 Latin ones and would sail
// past a character cap while overflowing the rail. A CJK / full-width codepoint counts as two.
const FACET_FITS = 26;
const FACET_WIDE = /[\u1100-\u115f\u2e80-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/u;

function facetWidth(text) {
  let width = 0;
  for (const ch of text) width += FACET_WIDE.test(ch) ? 2 : 1;
  return width;
}
const FACET_CLAUSE = /[,;:!?|(\u3001\uff0c\uff1b\uff1a\uff01\uff1f\uff08\u300c\u300e]|\s[\u2014\u2013]\s|\.(?:\s|$)|\u3002/u;

//: Split out of `facetLabel` because the HEADER needs the same cut without the rail's width cap.
//: The header had been rendering `derived_title` RAW - the server's 60-character slice - as the
//: largest label on the screen: "Christopher Alexander, A Pattern Language: each pattern desc",
//: ending on "desc", with no ellipsis, reading as a complete name. The comment beside it claimed it
//: used "the SAME fallback the picker row uses"; the picker row goes through `facetLabel` and shows
//: "Christopher Alexander". They disagreed, on one screen, about one orbit.
function firstClause(text) {
  return (text || "").trim().split(FACET_CLAUSE)[0].trim();
}

function facetLabel(book) {
  if (book.title) return book.title;
  const derived = (book.derived_title || "").trim();
  // A value that already fits is NOT cut. "Less, but better" is a whole title with a comma in it,
  // and cutting it to "Less" is the same unsignalled-fragment bug one size down. The clause split
  // is a remedy for not fitting, so it only runs when there is nothing to remedy otherwise.
  if (facetWidth(derived) <= FACET_FITS) return derived || t("app.untitled", "Untitled orbit");
  return firstClause(derived) || derived;
}

//: SHORTNESS is decided per orbit, above. DISTINGUISHABILITY can only be decided across the
//: whole SET, so it is a second pass, and this is the pass that was missing. The independent review
//: found three rail entries all reading "Christopher Alexander" - three orbits promoted from the
//: same book - and the picker beside them was the reason it mattered: a rail you cannot read is
//: annoying, a `<select>` you cannot read is a wrong filing.
//:
//: The rule is: as short as possible while still telling them apart. Each colliding GROUP is
//: lengthened, never the whole list, so one ambiguous pair does not make every other label longer.
//: The rungs are, in order: the clause, the whole derived sentence, then the source count, then the
//: date it last moved. Counts and dates are what the header picker already uses to separate
//: near-identical model-authored titles, so this is that answer applied one tier down.
//:
//: **The id is not a rung, and it never becomes one when the rungs run out.** Two orbits with
//: the same derived sentence, the same source count and the same modified date are indistinguishable
//: to a reader, and the honest response is to leave them indistinguishable rather than to print a
//: handle (invariant 37). `test_the_orbit_id_never_appears_in_the_picker` now slices this
//: function too.
function facetLabels(books) {
  const rungs = [
    (b) => facetLabel(b),
    (b) => (b.title ? b.title : (b.derived_title || "").trim()) || facetLabel(b),
    (b, label) =>
      `${label} · ${t("app.sourceCount", `${b.source_count} sources`, { count: b.source_count })}`,
    //: `relativeTime`, the SAME function the header picker's rows use, and not a bare
    //: `new Date(updated_at)`. Two faults in one line, and they compounded: `updated_at` is epoch
    //: SECONDS, so a `Date` built from it landed on 1970-01-22 for every orbit in the product,
    //: and a date is too coarse to separate orbits anyway - three promoted in the same minute
    //: share one. So the rung that exists BECAUSE the three above it tied printed a byte-identical
    //: false date and tied as well, which is the exact failure this ladder was written to prevent.
    //: `toLocaleDateString()` with no argument was the third: every sibling passes `uiLang()`.
    (b, label) => (b.updated_at ? `${label} · ${relativeTime(b.updated_at)}` : label),
    //: **THE TERMINAL RUNG, and the ladder needs one that cannot tie.** Every rung above reads a
    //: PROPERTY, and properties can be equal: three orbits promoted from one source in the same
    //: minute matched on all four and came out as three byte-identical rail entries - the exact
    //: failure this ladder exists to prevent, reached by running out of ladder. An ordinal is the
    //: only suffix guaranteed to differ, it is what a file manager does for the same reason, and it
    //: is not the orbit's id: invariant 37 keeps the handle off a label.
    (b, label, at) => `${label} (${at + 1})`,
  ];
  const out = new Map(books.map((b) => [b.id, rungs[0](b)]));
  for (let rung = 1; rung < rungs.length; rung += 1) {
    const groups = new Map();
    for (const b of books) {
      const key = out.get(b.id);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(b);
    }
    const tied = [...groups.values()].filter((g) => g.length > 1);
    if (!tied.length) break;
    for (const group of tied) {
      // The index WITHIN the tied group, so the terminal rung can number them 1..n. Every other
      // rung ignores it.
      group.forEach((b, at) => out.set(b.id, rungs[rung](b, out.get(b.id), at)));
    }
  }
  return out;
}

// **A workspace that was hidden is stale when it comes back.** In the desktop app the workspace is
// loaded once and then hidden and shown, not reloaded: everything captured through the island in
// between was in the Horizon and in the first orbit while this page still drew an empty stream. Its
// return (focus or visibility) is when it catches up, the Horizon and the orbit rail both.
function refreshWhenShown() {
  let last = 0;
  const catchUp = () => {
    if (document.visibilityState !== "visible" || Date.now() - last < 500) return;
    last = Date.now();
    const horizonView = document.getElementById("view-horizon");
    if (horizonView && !horizonView.hidden) refreshHorizon({ reset: false });
    renderFacets();
  };
  window.addEventListener("focus", catchUp);
  document.addEventListener("visibilitychange", catchUp);
}

refreshWhenShown();

//: The rail's filter and order, a convenience of this browser. It shows once there are enough
//: orbits to look for one: a filter by name and an order (latest first, by name, by size).
const FACET_TOOLS_AT = 6;
const facetView = { orbits: [], query: "", sort: readFacetSort() };

function readFacetSort() {
  try {
    const stored = localStorage.getItem("pn.facetSort");
    return ["recent", "name", "size"].includes(stored) ? stored : "recent";
  } catch {
    return "recent";
  }
}

async function renderFacets() {
  const list = horizonEl("facet-list");
  let data;
  try {
    data = await api("/orbits");
  } catch {
    if (!editingTitleIn(list)) list.textContent = "";
    return;
  }
  facetView.orbits = data.orbits || [];
  paintFacets();
}

function sortedFacets(orbits, labels) {
  const byName = (a, b) => labels.get(a.id).localeCompare(labels.get(b.id), uiLang());
  const order = {
    recent: (a, b) => (b.updated_at || 0) - (a.updated_at || 0) || byName(a, b),
    name: byName,
    size: (a, b) => (b.source_count || 0) - (a.source_count || 0) || byName(a, b),
  }[facetView.sort];
  return [...orbits].sort(order);
}

function paintFacets() {
  const list = horizonEl("facet-list");
  // Every repaint of the rail waits while a rename is open in it (`editingTitleIn`): the poll, the
  // sort menu and the filter would otherwise throw away what is being typed. The rename's own save
  // repaints it once it closes.
  if (editingTitleIn(list)) return;
  const orbits = facetView.orbits;
  const tools = horizonEl("facet-tools");
  tools.hidden = orbits.length < FACET_TOOLS_AT;
  const q = tools.hidden ? "" : facetView.query.trim().toLowerCase();
  list.textContent = "";
  const labels = facetLabels(orbits);
  const shown = sortedFacets(orbits, labels).filter((book) => !q || labels.get(book.id).toLowerCase().includes(q));
  if (!shown.length && orbits.length) list.appendChild(elt("p", "facet-empty", t("facets.none", "No orbit matches.")));
  for (const book of shown) {
    const item = elt("button", "facet");
    item.type = "button";
    // The handle, for `syncFacetCurrent` only — never rendered (invariant 37).
    item.dataset.orbitId = book.id;
    const label = labels.get(book.id);
    item.appendChild(elt("span", "facet-name", label));
    // A tooltip only where there is a fuller value to REVEAL. A native `title` is deliberate rather
    // than a styled one: invariant 54 is about a tooltip host that clips its own tooltip, and the
    // rail is exactly such a host (`overflow-y: auto`); the browser's own is not inside the
    // scroller.
    //
    // `book.title` only, never `derived_title`. A derived title is itself the server's 60-character
    // cut, so offering it as "the full name" showed a sentence broken mid-word ("...the reason I
    // cannot") to a reader who hovered precisely because the label looked shortened. A tooltip that
    // is also truncated is worse than none: it answers the question wrongly instead of not at all.
    // A tooltip where there is MORE to read, whether or not that more is itself complete. The rule
    // used to be "only a real title", to avoid presenting the server's 60-character cut as the full
    // name - and the result was a rail whose labels ellipsise at 154px against a 238px natural
    // width with no way to read them at all, in the one place an orbit's label IS its identity.
    // The honest middle: show whatever we have when it differs from what is drawn, and let the
    // clause cut and the ellipsis keep saying that it is a fragment.
    // MARKED if it is itself a cut. `fallback_title` caps at the same sixty characters
    // `ingest_pasted_text` does, so a derived title can be a fragment - which is why an earlier
    // rule banned it here outright, after a reviewer hovered a shortened label and got a tooltip
    // broken mid-word. Banning it left the rail's labels unreadable at 154px against a 238px
    // natural width, in the one place an orbit's label IS its identity. Show it AND say it is
    // cut: the same answer `pastedExcerpt` gives, for the same reason.
    const raw = book.title || book.derived_title || "";
    const fuller = !book.title && raw.length >= PASTED_SNIPPET_CAP - 1 ? `${raw}\u2026` : raw;
    if (fuller && fuller !== label) item.title = fuller;
    if (book.source_count) {
      item.appendChild(elt("span", "facet-count", book.source_count));
      // Unlabelled on screen is right - a column of bare integers beside a column of names reads as
      // a count without saying so. It is not right for a screen reader, which announced
      // "Christopher Alexander 2".
      item.setAttribute(
        "aria-label",
        `${label}, ${t("app.sourceCount", `${book.source_count} sources`, { count: book.source_count })}`
      );
    }
    item.addEventListener("click", async () => {
      await openOrbit(book.id);
    });
    // A row, so the rename can sit beside the orbit's button rather than inside it.
    const row = elt("div", "facet-row");
    row.appendChild(item);
    const rename = elt("button", "facet-rename", "\u270e\ufe0e");
    rename.type = "button";
    rename.title = t("app.rename", "Rename");
    rename.setAttribute("aria-label", t("rename.labelled", `Rename ${label}`, { name: label }));
    rename.addEventListener("click", (event) => {
      event.stopPropagation();
      row.textContent = "";
      row.classList.add("is-renaming");
      row.appendChild(titleEditor(book.id, book.title || "", () => afterRename(), book.slug || book.id));
    });
    row.appendChild(rename);
    list.appendChild(row);
  }
  syncFacetCurrent();
}

function horizonQuery() {
  const f = horizonState.filters;
  const params = new URLSearchParams();
  if (horizonState.query) params.set("q", horizonState.query);
  f.tags.forEach((tag) => params.append("tag", tag));
  if (f.tags.length > 1 && f.tagMode === "all") params.set("tag_mode", "all");
  f.orbits.forEach((orbit) => params.append("orbit", orbit));
  f.states.forEach((state) => params.append("states", state));
  const range = findDateRange(f);
  if (range.since !== null) params.set("since", String(range.since));
  if (range.until !== null) params.set("until", String(range.until));
  if (f.sort !== "newest") params.set("sort", f.sort);
  if (!f.added) params.set("added", "false");
  if (f.removed) params.set("removed", "true");
  const text = params.toString();
  return text ? `&${text}` : "";
}

//: A date choice as epoch seconds, `until` exclusive; the custom range is inclusive of its last day.
function findDateRange(f) {
  const day = 86400;
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const today = startOfToday.getTime() / 1000;
  if (f.date === "today") return { since: today, until: null };
  if (f.date === "week") return { since: today - 6 * day, until: null };
  if (f.date === "month") return { since: today - 29 * day, until: null };
  if (f.date === "custom") {
    // Local midnights, built from the day's own parts: the day after `to` is its next midnight,
    // which on a daylight-saving change is not 86400 seconds on.
    const at = (value, plus = 0) => {
      if (!value) return null;
      const [y, m, d] = value.split("-").map(Number);
      return new Date(y, m - 1, d + plus).getTime() / 1000;
    };
    return { since: at(f.from), until: at(f.to, 1) };
  }
  return { since: null, until: null };
}

//: How many conditions are on, for the Filter button's badge and the chips under the field.
function findActive() {
  const f = horizonState.filters;
  const chips = [];
  // A range with neither end chosen yet filters nothing, so it is not a condition yet either.
  if (f.date !== "all" && (f.date !== "custom" || f.from || f.to)) {
    chips.push({ key: "date", label: findDateLabel(f), kind: "date" });
  }
  f.tags.forEach((tag) => chips.push({ key: `tag:${tag}`, label: `#${tag}` }));
  if (f.tags.length > 1 && f.tagMode === "all") chips.push({ key: "tagMode", label: t("find.tagAll", "All of these tags") });
  f.orbits.forEach((orbit) => chips.push({ key: `orbit:${orbit}`, label: orbit === "__none__"
    ? t("find.noOrbit", "In no orbit") : orbitNameOrGone(orbit) }));
  f.states.forEach((state) => chips.push({ key: `state:${state}`, label: findStateLabel(state) }));
  if (!f.added) chips.push({ key: "added", label: t("find.onlyRemoved", "Removed only") });
  if (!f.removed) chips.push({ key: "removed", label: t("find.hideRemoved", "Removed hidden") });
  return chips;
}

function findDateLabel(f) {
  if (f.date === "today") return t("find.today", "Today");
  if (f.date === "week") return t("find.week", "Last 7 days");
  if (f.date === "month") return t("find.month", "Last 30 days");
  const from = f.from ? findDayWords(f.from) : "";
  const to = f.to ? findDayWords(f.to) : "";
  if (from && to) return f.from === f.to ? from : t("find.between", `${from} to ${to}`, { from, to });
  if (from) return t("find.since", `From ${from}`, { from });
  return t("find.until", `Until ${to}`, { to });
}

//: A day kept as "YYYY-MM-DD" (local time), in words in the interface's language: its month and
//: day, and its year only when it is not this year's.
function findDayWords(value) {
  const [y, m, d] = value.split("-").map(Number);
  const options = y === new Date().getFullYear()
    ? { month: "long", day: "numeric" } : { year: "numeric", month: "long", day: "numeric" };
  return new Date(y, m - 1, d).toLocaleDateString(uiLang(), options);
}

function isoDay(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

//: The range calendar's own state across the panel's repaints: the month it shows ("YYYY-MM") and
//: which end the next pressed day sets.
const findCal = { month: null, end: "from" };

//: Picking a range, drawn as the rest of the product is rather than by the system's date field,
//: whose empty value looked chosen (it showed today's date in grey) and filtered nothing. The two
//: ends sit on top, the one the next press sets lit; under them a month of days: the first press
//: sets the start, the second the end (swapped if it comes first), the days between are washed in
//: copper and the ends filled. Days after today cannot be chosen, since nothing was kept then.
function findCalendar(f) {
  const box = elt("div", "find-cal");
  const today = isoDay(new Date());
  const ends = elt("div", "find-cal-ends");
  [["from", t("find.from", "From")], ["to", t("find.to", "To")]].forEach(([key, word]) => {
    ends.appendChild(elt("span", "find-cal-word", word));
    const end = elt("button", `find-cal-end${f[key] ? "" : " is-empty"}`,
      f[key] ? findDayWords(f[key]) : t("find.pickDay", "Pick a day"));
    end.type = "button";
    end.dataset.key = `find:cal:end:${key}`;
    end.setAttribute("aria-pressed", findCal.end === key ? "true" : "false");
    end.setAttribute("aria-label", `${word} ${f[key] ? findDayWords(f[key]) : t("find.pickDay", "Pick a day")}`);
    end.addEventListener("click", () => {
      findCal.end = key;
      if (f[key]) findCal.month = f[key].slice(0, 7);
      void paintFindPanel();
    });
    ends.appendChild(end);
  });
  box.appendChild(ends);

  findCal.month = findCal.month || (f.from || f.to || today).slice(0, 7);
  const [year, month] = findCal.month.split("-").map(Number);
  const first = new Date(year, month - 1, 1);
  const head = elt("div", "find-cal-head");
  const step = (by, label, glyph) => {
    const nav = elt("button", "find-cal-nav", glyph);
    nav.type = "button";
    nav.dataset.key = `find:cal:nav:${by}`;
    nav.setAttribute("aria-label", label);
    nav.addEventListener("click", () => {
      findCal.month = isoDay(new Date(year, month - 1 + by, 1)).slice(0, 7);
      void paintFindPanel();
    });
    return nav;
  };
  const monthWords = first.toLocaleDateString(uiLang(), { year: "numeric", month: "long" });
  head.appendChild(step(-1, t("find.prevMonth", "Previous month"), "\u2039"));
  head.appendChild(elt("span", "find-cal-title", monthWords));
  const forward = step(1, t("find.nextMonth", "Next month"), "\u203a");
  // Nothing was kept in a month to come.
  forward.disabled = findCal.month >= today.slice(0, 7);
  head.appendChild(forward);
  box.appendChild(head);

  const grid = elt("div", "find-cal-grid");
  grid.setAttribute("role", "group");
  grid.setAttribute("aria-label", monthWords);
  // Weeks start on Sunday. 4 January 2026 was a Sunday, so the seven days from it name the columns.
  for (let i = 0; i < 7; i += 1) {
    const letter = elt("span", "find-cal-wd",
      new Date(2026, 0, 4 + i).toLocaleDateString(uiLang(), { weekday: "narrow" }));
    letter.setAttribute("aria-hidden", "true"); // each day's own label names it in full
    grid.appendChild(letter);
  }
  for (let i = 0; i < first.getDay(); i += 1) grid.appendChild(elt("span", "find-cal-pad"));
  const days = new Date(year, month, 0).getDate();
  const lo = f.from;
  const hi = f.to;
  for (let d = 1; d <= days; d += 1) {
    const iso = isoDay(new Date(year, month - 1, d));
    const classes = ["find-cal-day"];
    if (iso === today) classes.push("is-today");
    if (iso === lo) classes.push("is-from");
    if (iso === hi) classes.push("is-to");
    if (lo && hi && iso > lo && iso < hi) classes.push("in-range");
    // An end joins the band towards the other end, even when that end is in another month.
    if (lo && hi && lo < hi && iso === lo) classes.push("joins-next");
    if (lo && hi && lo < hi && iso === hi) classes.push("joins-prev");
    const day = elt("button", classes.join(" "), String(d));
    day.type = "button";
    day.dataset.key = `find:cal:${iso}`;
    day.dataset.day = iso;
    day.setAttribute("aria-label", findDayWords(iso));
    day.setAttribute("aria-pressed", iso === lo || iso === hi ? "true" : "false");
    day.disabled = iso > today;
    day.addEventListener("click", () => {
      if (findCal.end === "from") {
        f.from = iso;
        if (f.to && f.to < iso) f.to = "";
        findCal.end = "to";
      } else {
        if (f.from && iso < f.from) {
          f.to = f.from;
          f.from = iso;
        } else {
          f.to = iso;
        }
        findCal.end = "from";
      }
      findChanged();
    });
    grid.appendChild(day);
  }
  // The arrow keys walk the days, a week at a time up and down, into the next month and back.
  grid.addEventListener("keydown", (event) => {
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    const at = event.target.dataset && event.target.dataset.day;
    if (!by || !at) return;
    event.preventDefault();
    event.stopPropagation();
    const [y, m, d] = at.split("-").map(Number);
    const next = isoDay(new Date(y, m - 1, d + by));
    if (next > today) return;
    const move = () => horizonEl("find-panel").querySelector(`[data-day="${next}"]`)?.focus();
    if (next.slice(0, 7) !== findCal.month) {
      findCal.month = next.slice(0, 7);
      void paintFindPanel().then(move);
    } else {
      move();
    }
  });
  box.appendChild(grid);
  return box;
}

const FIND_STATES = [["ready", "find.stateReady", "Summarised"], ["ready_undistilled", "find.stateWaiting", "Not summarised yet"],
  ["failed", "find.stateFailed", "Could not be read"]];

function findStateLabel(state) {
  const found = FIND_STATES.find(([value]) => value === state);
  return found ? t(found[1], found[2]) : state;
}

//: Any change to a condition: repaint the chips and the panel, then reload the list once the
//: reader pauses.
function findChanged() {
  paintFindChips();
  if (!horizonEl("find-panel").hidden) paintFindPanel();
  clearTimeout(horizonState.findTimer);
  horizonState.findTimer = setTimeout(() => refreshHorizon({ reset: true }), 160);
}

function paintFindChips() {
  const chips = findActive();
  const findBadge = horizonEl("find-count");
  findBadge.hidden = !chips.length;
  findBadge.textContent = String(chips.length);
  const chipRow = horizonEl("find-chips");
  chipRow.textContent = "";
  chipRow.hidden = !chips.length;
  if (!chips.length) return;
  chips.forEach(({ key, label, kind }) => {
    // The date range has a display of its own: a calendar mark before the days it covers.
    const chip = elt("button", kind === "date" ? "find-chip find-chip-date" : "find-chip", label);
    chip.type = "button";
    chip.setAttribute("aria-label", t("find.removeChip", `Remove ${label}`, { label }));
    chip.appendChild(elt("span", "find-chip-x", "\u00d7"));
    chip.addEventListener("click", () => {
      clearFindCondition(key);
      findChanged();
    });
    chipRow.appendChild(chip);
  });
  const clear = elt("button", "find-chip-clear", t("find.clearAll", "Clear all"));
  clear.type = "button";
  clear.addEventListener("click", () => {
    resetFindFilters();
    findChanged();
  });
  chipRow.appendChild(clear);
}

function clearFindCondition(key) {
  const f = horizonState.filters;
  if (key === "date") {
    f.date = "all";
    f.from = "";
    f.to = "";
  }
  else if (key === "tagMode") f.tagMode = "any";
  else if (key === "added") f.added = true;
  else if (key === "removed") f.removed = true;
  else if (key.startsWith("tag:")) f.tags = f.tags.filter((tag) => tag !== key.slice(4));
  else if (key.startsWith("orbit:")) f.orbits = f.orbits.filter((orbit) => orbit !== key.slice(6));
  else if (key.startsWith("state:")) f.states = f.states.filter((state) => state !== key.slice(6));
}

function resetFindFilters() {
  const sort = horizonState.filters.sort;
  horizonState.filters = {
    tags: [], tagMode: "any", orbits: [], states: [], date: "all", from: "", to: "",
    sort, added: true, removed: true,
  };
}

//: One section of the filter panel: a heading and toggle chips (`aria-pressed`).
function findSection(panel, title, items, isOn, toggle) {
  const section = elt("section", "find-section");
  section.appendChild(elt("h3", "find-heading", title));
  const list = elt("div", "find-options");
  items.forEach(([value, label, count]) => {
    const chip = elt("button", "lens", label);
    chip.type = "button";
    if (count !== undefined) chip.appendChild(elt("span", "lens-count", String(count)));
    chip.setAttribute("aria-pressed", isOn(value) ? "true" : "false");
    chip.dataset.key = `find:${title}:${value}`;
    chip.addEventListener("click", () => {
      toggle(value);
      findChanged();
    });
    list.appendChild(chip);
  });
  section.appendChild(list);
  panel.appendChild(section);
  return section;
}

async function paintFindPanel() {
  const panel = horizonEl("find-panel");
  const f = horizonState.filters;
  // Whether the reader was last in the tag search field, so a rebuild after a pick puts them back in
  // it: a pressed chip takes no focus in WebKit, which left focus on <body> after every pick. Focus
  // that moved anywhere else in the panel (a chip reached by Tab, say) is the reader's choice.
  if (!panel.dataset.focusWatched) {
    panel.dataset.focusWatched = "1";
    panel.addEventListener("focusin", (event) => {
      horizonState.tagSearchFocused = event.target.classList.contains("lens-picker-search");
    });
  }
  if (horizonState.allTags === null) {
    horizonState.allTags = [];
    try {
      horizonState.allTags = (await api("/horizon/tags")).tags || [];
    } catch {
      // The panel works without tags; the section says there are none.
    }
  }
  const scroll = panel.scrollTop;
  // Every toggle rebuilds the panel; the pressed chip keeps focus, so Escape still reaches the panel.
  const keep = focusedKey(panel);
  panel.textContent = "";
  const toggleIn = (list, value) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);

  const date = findSection(panel, t("find.date", "When it was kept"),
    [["all", t("find.anyTime", "Any time")], ["today", t("find.today", "Today")], ["week", t("find.week", "Last 7 days")],
      ["month", t("find.month", "Last 30 days")], ["custom", t("find.custom", "Between dates")]],
    (value) => f.date === value, (value) => {
      // Choosing "Between dates" afresh asks for whichever end is still missing, in the month of
      // what is already chosen.
      if (value === "custom" && f.date !== "custom") {
        findCal.end = f.from ? "to" : "from";
        findCal.month = null;
      }
      f.date = value;
    });
  if (f.date === "custom") date.appendChild(findCalendar(f));

  const tagSection = elt("section", "find-section");
  const tagHead = elt("div", "find-heading-row");
  tagHead.appendChild(elt("h3", "find-heading", t("find.tags", "Tags")));
  const mode = elt("div", "find-mode");
  [["any", t("find.tagAny", "Any")], ["all", t("find.tagAllShort", "All")]].forEach(([value, label]) => {
    const button = elt("button", "find-mode-btn", label);
    button.type = "button";
    button.setAttribute("aria-pressed", f.tagMode === value ? "true" : "false");
    button.addEventListener("click", () => {
      f.tagMode = value;
      findChanged();
    });
    mode.appendChild(button);
  });
  tagHead.appendChild(mode);
  tagSection.appendChild(tagHead);
  const tagSearch = document.createElement("input");
  tagSearch.type = "search";
  tagSearch.className = "lens-picker-search";
  tagSearch.placeholder = t("lens.search", "Search tags");
  tagSearch.value = horizonState.tagQuery || "";
  const tagList = elt("div", "find-options find-tags");
  const paintTags = () => {
    const q = tagSearch.value.trim().toLowerCase();
    horizonState.tagQuery = tagSearch.value;
    tagList.textContent = "";
    const chosen = horizonState.allTags.filter((tag) => f.tags.includes(tag.name));
    const rest = horizonState.allTags.filter((tag) => !f.tags.includes(tag.name) && (!q || tag.name.toLowerCase().includes(q)));
    [...chosen, ...rest].slice(0, 80).forEach((tag) => {
      const chip = lensTag(tag.name);
      chip.type = "button";
      chip.appendChild(elt("span", "lens-count", String(tag.count)));
      chip.setAttribute("aria-pressed", f.tags.includes(tag.name) ? "true" : "false");
      chip.dataset.key = `find:tag:${tag.name}`;
      chip.addEventListener("click", () => {
        f.tags = toggleIn(f.tags, tag.name);
        findChanged();
      });
      tagList.appendChild(chip);
    });
    if (!tagList.children.length) tagList.appendChild(elt("p", "lens-picker-empty", t("lens.none", "No tag matches.")));
  };
  tagSearch.addEventListener("input", paintTags);
  tagSection.appendChild(tagSearch);
  tagSection.appendChild(tagList);
  paintTags();
  panel.appendChild(tagSection);

  // The rail's labels, so two orbits with the same name can be told apart here too.
  const orbitLabels = facetLabels(facetView.orbits);
  findSection(panel, t("find.orbits", "Orbits"),
    [["__none__", t("find.noOrbit", "In no orbit")], ...facetView.orbits.map((o) => [o.slug, orbitLabels.get(o.id)])],
    (value) => f.orbits.includes(value), (value) => { f.orbits = toggleIn(f.orbits, value); });
  findSection(panel, t("find.state", "State"), FIND_STATES.map(([value, key, fallback]) => [value, t(key, fallback)]),
    (value) => f.states.includes(value), (value) => { f.states = toggleIn(f.states, value); });
  // Removals have a moment, not a title or a length, so they are listed only in time order. In the
  // other orders the choice is shown switched off with the reason, rather than on and doing nothing.
  const timeOrder = findTimeOrder(f.sort);
  const showTitle = t("find.show", "Show");
  const show = findSection(panel, showTitle,
    [["added", t("find.showAdded", "Captures as they were added")], ["removed", t("find.showRemoved", "Captures that were removed")]],
    (value) => f[value] && (value !== "removed" || timeOrder), (value) => {
      if (value === "removed" && !timeOrder) return;
      f[value] = !f[value];
      // Showing nothing at all is never what was meant, and out of time order removals show nothing.
      if (!f.added && !(f.removed && timeOrder)) f.added = true;
    });
  if (!timeOrder) {
    const off = [...show.querySelectorAll("[data-key]")].find((el) => el.dataset.key === `find:${showTitle}:removed`);
    if (off) off.disabled = true;
    show.appendChild(elt("p", "find-note",
      t("find.removedNeedsTime", "Removals are listed only newest or oldest first.")));
  }

  const foot = elt("div", "find-foot");
  const clear = elt("button", "btn", t("find.clearAll", "Clear all"));
  clear.type = "button";
  clear.addEventListener("click", () => {
    resetFindFilters();
    findChanged();
  });
  const done = elt("button", "btn btn-primary", t("find.done", "Done"));
  done.type = "button";
  done.addEventListener("click", closeFindPanel);
  foot.appendChild(clear);
  foot.appendChild(done);
  panel.appendChild(foot);
  panel.scrollTop = scroll;
  // Only when focus is nowhere (a pressed chip) or still in the panel: never taken from elsewhere.
  const nowhere = document.activeElement === document.body || panel.contains(document.activeElement);
  if (!restoreFocus(panel, keep) && horizonState.tagSearchFocused && nowhere) {
    tagSearch.focus();
    tagSearch.setSelectionRange(tagSearch.value.length, tagSearch.value.length);
  }
}

function closeFindPanel() {
  horizonState.tagSearchFocused = false;
  horizonEl("find-panel").hidden = true;
  horizonEl("find-filter").setAttribute("aria-expanded", "false");
}

//: Whether the list is in time order, the only order removals can be placed in.
function findTimeOrder(sort) {
  return sort === "newest" || sort === "oldest";
}

const FIND_SORTS = [
  ["newest", () => t("find.sortNewest", "Newest first")],
  ["oldest", () => t("find.sortOldest", "Oldest first")],
  ["title", () => t("find.sortTitle", "By title")],
  ["longest", () => t("find.sortLongest", "Longest first")],
];

function initFindTools() {
  const filter = horizonEl("find-filter");
  const panel = horizonEl("find-panel");
  const sort = horizonEl("find-sort");
  const menu = horizonEl("find-sort-menu");
  filter.addEventListener("click", () => {
    if (!panel.hidden) {
      closeFindPanel();
      return;
    }
    panel.hidden = false;
    filter.setAttribute("aria-expanded", "true");
    horizonState.allTags = null; // a summary pass since the last open may have added tags
    void paintFindPanel();
  });
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      closeFindPanel();
      filter.focus();
    }
  });
  const closeMenu = () => {
    menu.hidden = true;
    sort.setAttribute("aria-expanded", "false");
  };
  sort.addEventListener("click", () => {
    if (!menu.hidden) {
      closeMenu();
      return;
    }
    menu.textContent = "";
    FIND_SORTS.forEach(([value, label]) => {
      const item = elt("button", "facet-sort-item", label());
      item.type = "button";
      item.setAttribute("role", "menuitemradio");
      item.setAttribute("aria-checked", horizonState.filters.sort === value ? "true" : "false");
      item.addEventListener("click", () => {
        horizonState.filters.sort = value;
        // "Removed only" in an order that cannot list removals would show nothing at all.
        if (!findTimeOrder(value)) horizonState.filters.added = true;
        closeMenu();
        sort.focus();
        findChanged();
      });
      menu.appendChild(item);
    });
    menu.hidden = false;
    sort.setAttribute("aria-expanded", "true");
    menu.querySelector('[aria-checked="true"]')?.focus();
  });
  menu.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      closeMenu();
      sort.focus();
    }
  });
  document.addEventListener("pointerdown", (event) => {
    if (!menu.hidden && !event.target.closest("#find-sort, #find-sort-menu")) closeMenu();
    if (!panel.hidden && !event.target.closest("#find-filter, #find-panel, .find-chips")) closeFindPanel();
  });
  // A pressed button takes no focus in WebKit, so after picking a day or a tag focus is on <body>,
  // where the panel's own Escape never hears it. With nothing else holding focus, Escape still
  // closes the open panel.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || panel.hidden || event.defaultPrevented) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    if (aModalIsOpen() || panel.closest("[hidden]")) return;
    event.preventDefault();
    event.stopPropagation();
    closeFindPanel();
    filter.focus();
  });
  // The conditions and an open panel speak the interface's language: its days are written out.
  window.addEventListener("ui-lang-changed", () => {
    paintFindChips();
    if (!panel.hidden) void paintFindPanel();
  });
  paintFindChips();
}

function setHorizonQuery(text) {
  horizonState.query = text;
  const field = horizonEl("stream-search");
  field.value = text;
  horizonEl("find-clear").hidden = !text;
  refreshHorizon({ reset: true });
  // The field is where a reader looks to change or clear what they just asked for, so put the
  // caret there rather than leaving them hunting for it after a tag click.
  field.focus();
}

const FACET_SORTS = [
  ["recent", () => t("facets.sortRecent", "Latest first")],
  ["name", () => t("facets.sortName", "By name")],
  ["size", () => t("facets.sortSize", "Most sources")],
];

function initFacetTools() {
  const filter = horizonEl("facet-filter");
  const sort = horizonEl("facet-sort");
  const menu = horizonEl("facet-sort-menu");
  const close = () => {
    menu.hidden = true;
    sort.setAttribute("aria-expanded", "false");
  };
  const open = () => {
    menu.textContent = "";
    FACET_SORTS.forEach(([value, label]) => {
      const item = elt("button", "facet-sort-item", label());
      item.type = "button";
      item.setAttribute("role", "menuitemradio");
      item.setAttribute("aria-checked", value === facetView.sort ? "true" : "false");
      item.addEventListener("click", () => {
        facetView.sort = value;
        try {
          localStorage.setItem("pn.facetSort", value);
        } catch {
          // Private window: the order still applies for this visit.
        }
        close();
        sort.focus();
        paintFacets();
      });
      menu.appendChild(item);
    });
    menu.hidden = false;
    sort.setAttribute("aria-expanded", "true");
    menu.querySelector('[aria-checked="true"]')?.focus();
  };
  sort.addEventListener("click", () => (menu.hidden ? open() : close()));
  menu.addEventListener("keydown", (event) => {
    const items = [...menu.querySelectorAll(".facet-sort-item")];
    const at = items.indexOf(document.activeElement);
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
      sort.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      items[(at + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
    }
  });
  document.addEventListener("pointerdown", (event) => {
    if (!menu.hidden && !event.target.closest("#facet-sort, #facet-sort-menu")) close();
  });
  filter.addEventListener("input", () => {
    facetView.query = filter.value;
    paintFacets();
  });
  filter.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && filter.value) {
      event.stopPropagation();
      filter.value = "";
      facetView.query = "";
      paintFacets();
    }
  });
}

function initHorizon() {
  const form = horizonEl("capture-form");
  const input = horizonEl("capture-input");

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    captureValue(input.value);
  });
  // The send button was never `disabled`: on an empty field it sat there as a fully saturated
  // copper block that did nothing when pressed. A control that looks primary and does nothing is a
  // small lie told on first paint, before the reader has done anything at all.
  const syncSend = syncCaptureSend;
  input.addEventListener("input", () => {
    autoGrowCapture();
    syncSend();
  });
  // Composition does not fire `input` on every platform, and a reader typing in an IME must not
  // watch the button stay dead while their sentence appears.
  input.addEventListener("compositionupdate", syncSend);
  input.addEventListener("compositionend", syncSend);
  syncSend();
  input.addEventListener("keydown", (event) => {
    // Enter captures; Shift+Enter is a newline. A capture surface whose primary key needs a
    // modifier is a surface you stop using.
    if (event.key !== "Enter" || event.shiftKey) return;
    // NEVER steal Enter mid-composition. An IME is still assembling a character, and Enter is how
    // you COMMIT a candidate - so without this, typing a thought in 注音 or 拼音 and pressing Enter
    // posts a half-formed node instead of finishing the word. This interface's own language is
    // zh-Hant, which makes it the default path rather than an edge case.
    //
    // The identical guard is at `initChatPanel`'s ask box, with the identical comment, and was
    // written for the identical reason. It did not reach here, which is the whole argument for
    // reading the code next door before writing a new surface.
    if (event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    captureValue(input.value);
  });

  // **A COUNTER, not a target check.** `dragleave` fires for every child the pointer crosses, so
  // `if (event.target === surface)` left `is-dropping` stuck whenever a drag left the window over a
  // node - which is most of the surface. The affordance is on the whole view now, because the
  // capture field is scrolled off-screen three rows into the river while the hint promises a file
  // can be dropped anywhere on the page.
  // The keyboard/touch route to the same place a drop goes. `multiple`, because the endpoint takes
  // a batch and names what it could not read (invariant 79 one layer up).
  const picker = horizonEl("capture-file");
  horizonEl("capture-pick").addEventListener("click", () => picker.click());
  picker.addEventListener("change", () => {
    if (picker.files?.length) captureFiles(picker.files);
    // Cleared so choosing the SAME file twice fires `change` both times.
    picker.value = "";
  });

  // **The WINDOW, not just the Horizon view.** The listeners were bound to `#view-horizon` only, so a
  // file dropped on the header - or anywhere in an orbit - was `defaultPrevented: false` and
  // Chrome did its default thing: replaced the app with the file, taking any unsent capture text
  // with it. The hint says "or drop one anywhere on this page" and it is now true of the page
  // rather than of one element. A drop outside the Horizon is REFUSED rather than captured: silently
  // filing something into a surface the reader is not looking at is its own surprise.
  window.addEventListener("dragover", (event) => event.preventDefault());
  window.addEventListener("drop", (event) => {
    event.preventDefault();
    // The Horizon's own handler takes a drop INSIDE `#view-horizon`. The header is a SIBLING of it, so
    // a file dropped there previously reached neither handler and did nothing at all - under a hint
    // that says "or drop one anywhere on this page". On the Horizon, anywhere means anywhere.
    if (document.body.dataset.view === "horizon") {
      if (event.target.closest("#view-horizon")) return; // already handled
      if (event.dataTransfer?.files?.length) captureFiles(event.dataTransfer.files);
      return;
    }
    //: **A drop on an open orbit means "add this source", which is what the panel 300px to the
    //: left does.** This refused and pointed the reader somewhere else — while the Sources panel's
    //: own File tab did exactly what the drop implied, through the same endpoint. Refusing an
    //: action the surface already offers is not a safety boundary, it is a dead end.
    //:
    //: One file, because `POST /orbits/{id}/sources/upload` takes one and refuses a batch with a
    //: 422 that names neither file (the Horizon's `/horizon/upload` is the batch surface). Saying so is
    //: better than sending several and reporting on one.
    if (event.dataTransfer?.files?.length) {
      void dropOntoOrbit(event.dataTransfer.files);
    }
  });

  async function dropOntoOrbit(files) {
    if (!state.orbitId) {
      notify(t("horizon.dropElsewhere", "Go to the Horizon to keep a file."), { tone: "info" });
      return;
    }
    if (files.length > 1) {
      notify(
        t("sources.oneFileOnly", "One file at a time here. Drop the rest on the Horizon."),
        { tone: "info" }
      );
      return;
    }
    const form = new FormData();
    form.append("file", files[0]);
    try {
      // No `headers`: the browser sets its own multipart boundary, which a manual Content-Type
      // would break. Same call the File tab makes.
      const orbit = await api(
        `/orbits/${encodeURIComponent(state.orbitId)}/sources/upload`,
        { method: "POST", body: form }
      );
      state.sources = orbit.sources;
      state.overview = orbit.overview || null;
      state.podcast = orbit.podcast || null;
      store.emit("sources:changed", { sources: state.sources });
    } catch (err) {
      notify(readableError(err.message), { tone: "error" });
    }
  }

  const surface = horizonEl("view-horizon");
  let dragDepth = 0;
  const setDropping = (on) => surface.classList.toggle("is-dropping", on);
  surface.addEventListener("dragenter", (event) => {
    event.preventDefault();
    dragDepth += 1;
    setDropping(true);
  });
  surface.addEventListener("dragover", (event) => {
    event.preventDefault();
    setDropping(true);
  });
  surface.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) setDropping(false);
  });
  surface.addEventListener("drop", (event) => {
    event.preventDefault();
    dragDepth = 0;
    setDropping(false);
    if (event.dataTransfer?.files?.length) captureFiles(event.dataTransfer.files);
  });

  const find = horizonEl("stream-search");
  find.addEventListener("input", () => {
    horizonEl("find-clear").hidden = !find.value;
    // Debounced, because every keystroke is a round trip and a SQL scan. 180ms is under the
    // threshold where typing feels laggy and well over the gap between two keys.
    clearTimeout(horizonState.findTimer);
    horizonState.findTimer = setTimeout(() => {
      horizonState.query = find.value.trim();
      refreshHorizon({ reset: true });
    }, 180);
  });
  find.addEventListener("keydown", (event) => {
    if (event.key === "Escape") setHorizonQuery("");
  });
  horizonEl("find-clear").addEventListener("click", () => setHorizonQuery(""));

  horizonEl("stream-more").addEventListener("click", () => refreshHorizon());
  horizonEl("distil-btn").addEventListener("click", async () => {
    // START it, then let the strip carry it. Awaiting fifty sequential model calls behind a
    // disabled button is not progress, and it left the one action that spends money with no way to
    // stop it (invariant 47).
    const button = horizonEl("distil-btn");
    // Pressed twice in the time the first request is in flight, this fired two passes; the second
    // came back 409 and the page ignored it. The guard is the button's own disabled state, cleared
    // in the `finally` - the STRIP takes over from there and the note hides itself while a pass is
    // running, so there is nothing left to press.
    if (button.disabled) return;
    button.disabled = true;
    try {
      const reply = await api("/horizon/distil", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limit: distilBatchSize() }),
      });
      // `started: false` is the server saying there was nothing to do. Ignoring it left the page
      // polling for a pass that never existed.
      if (reply && reply.started === false) {
        await refreshHorizon({ reset: true });
        return;
      }
    } catch (err) {
      // Inline, next to the action, on the same line the pass's own failures use. An `alert()` for
      // a failure the page has a place to show is a dialog the reader has to dismiss before they
      // can read the thing it is about.
      horizonState.distil = { running: false, done: 0, total: 0, failed: 1, error: err.message };
      renderDistilError();
      return;
    } finally {
      button.disabled = false;
    }
    startHorizonPolling();
    await pollIntake();
  });
  horizonEl("intake-stop").addEventListener("click", async () => {
    try {
      await api("/horizon/cancel", { method: "POST" });
    } catch {
      // Nothing to say: the strip's next poll reports whatever actually happened.
    }
    await pollIntake();
  });

  horizonEl("horizon-home").addEventListener("click", showHorizon);
  const exportBtn = document.getElementById("orbit-export");
  if (exportBtn) exportBtn.addEventListener("click", downloadOrbitMarkdown);
  horizonEl("facet-new").addEventListener("click", async () => {
    // The id is a HANDLE and the UI mints it (invariant 37): a reader is never asked to invent one
    // before they can start, which is the mistake the first version of this product made.
    await openOrbit(`orbit-${crypto.randomUUID().slice(0, 8)}`, { fresh: true });
  });
}

initHorizon();
initFacetTools();
initFindTools();

// --- Asking the Horizon ------------------------------------------------------------------------
//
// A question over everything kept, a tag or an entity, rather than inside one orbit. The server
// runs it under a reserved handle (`api.HORIZON_ASK_KEY`), so the ordinary run routes serve its
// ticker, Stop and trajectory with no second copy of any of them.
//
// It lives in the ask dock, which follows the reader: on the star map, the list and an orbit's
// knowledge graph, its scope chips are whatever is selected there. An ORBIT chip is different in
// kind: a question about one orbit is asked in that orbit's conversation, so pressing Ask with it
// opens the three columns and asks there.

const HORIZON_ASK_KEY = "horizon-ask";

const askH = {
  plan: null, // the last preview: what Ask will read
  running: false,
  generation: 0, // bumped by every new preview, so a late reply cannot overwrite a newer one
  chips: [{ id: "all", scope: { kind: "all" } }],
  chosen: "all",
  custom: null, // a tag or entity picked from the "other" list, kept as its own chip
};

function askHChipLabel(chip) {
  if (chip.orbit) return t("askH.chipOrbit", `Orbit: ${chip.orbit.title}`, { name: chip.orbit.title });
  const scope = chip.scope || { kind: "all" };
  // A tag or entity picked from the "other" list reads across every orbit, which is worth saying
  // beside an orbit-narrowed chip of the same name.
  if (chip.id === "custom" && scope.orbits) return askHScopeLabel(scope);
  if (chip.id === "custom") {
    return t("askH.chipEverywhere", `${askHScopeLabel(scope)} (everywhere)`, { name: askHScopeLabel(scope) });
  }
  // The orbit a chip is narrowed to is the one on screen, so the chip does not repeat it.
  if (scope.kind === "entity") return t("askH.chipEntity", `Mention: ${scope.value}`, { name: scope.value });
  return askHScopeLabel({ ...scope, orbit: null });
}

//: The scopes on offer, most specific last; the most specific is chosen, because the reader's
//: selection is the best evidence of what they mean to ask about.
//: `follow` is true when the READER changed the selection (picked a planet, an entity, a lens):
//: the dock then takes the most specific scope. A refresh redraws the same selection, so the
//: reader's own chip and any plan already on screen are kept; resetting them there turned the
//: free check button into a paid ask in a scope the reader had just deselected.
function setAskContext(chips, { follow = true } = {}) {
  const all = { id: "all", scope: { kind: "all" } };
  const previous = askH.chosen;
  askH.chips = [all, ...chips];
  if (askH.custom) askH.chips.push(askH.custom);
  const keep = !follow && askH.chips.some((chip) => chip.id === previous);
  askH.chosen = keep ? previous : askH.chips[askH.chips.length - 1].id;
  renderAskHChips();
  // Chips from different views can share an id while meaning different scopes (a `tag:` chip on
  // the map reads the whole Horizon, the same id on a graph reads one orbit), so a plan survives
  // only while it still describes exactly the scope on screen.
  const same = (a, b) => JSON.stringify([a.kind, a.value || null, a.orbit || null])
    === JSON.stringify([b.kind, b.value || null, b.orbit || null]);
  const chosen = askHChosen();
  const planStale = askH.plan && (chosen.orbit || !same(askH.plan.scope || {}, chosen.scope || {}));
  if (askH.chosen !== previous || planStale) dismissAskHPlan();
}

function askHChosen() {
  return askH.chips.find((chip) => chip.id === askH.chosen) || askH.chips[0];
}

function askHScope() {
  return askHChosen().scope || { kind: "all" };
}

function renderAskHChips() {
  const row = horizonEl("ask-h-chips");
  row.textContent = "";
  askH.chips.forEach((chip) => {
    const button = elt("button", "ask-h-chip", askHChipLabel(chip));
    button.type = "button";
    button.setAttribute("aria-pressed", chip.id === askH.chosen ? "true" : "false");
    button.addEventListener("click", () => {
      askH.chosen = chip.id;
      renderAskHChips();
      dismissAskHPlan();
    });
    row.appendChild(button);
  });
  const chosen = askHChosen();
  const check = horizonEl("ask-h-check");
  // An orbit chip asks straight into that orbit's conversation, where a question is one press as it
  // always has been; everything else checks first, for free. The round button is an arrow, so what
  // it will do is said in the line under the box and in its name, never left to guess.
  const does = chosen.orbit ? t("askH.askOrbit", "Ask in this orbit") : t("askH.check", "See what it reads");
  check.setAttribute("aria-label", does);
  check.title = does;
  // One word per key. What a preview is and what asking costs are said where they happen (the
  // preview itself names the spend), not repeated under every question. `/` is "commands": today it
  // only chooses what a question reads, and it is where more commands will live.
  paintAskHHint([
    ["\u23ce", chosen.orbit ? t("askH.keyAsk", "ask") : t("askH.keyPreview", "preview")],
    ["\u21e7\u23ce", t("askH.keyNewline", "new line")],
    ["/", t("askH.keyCommands", "commands")],
  ]);
}

//: The row under the box, in the composer's own keycap language: what each key does HERE. It is
//: where the dock says what Enter costs, since that differs by scope, and where the picker says
//: its keys while it is open.
function paintAskHHint(pairs) {
  const hint = horizonEl("ask-h-hint");
  hint.textContent = "";
  pairs.forEach(([key, label], i) => {
    if (i) hint.appendChild(elt("span", "ask-hint-sep", "\u00b7"));
    hint.appendChild(elt("kbd", "keycap", key));
    hint.appendChild(elt("span", "", label));
  });
}

function askHScopeLabel(scope) {
  if (!scope || scope.kind === "all") return t("askH.everything", "Everything");
  const base = scope.kind === "tag"
    ? (scope.values || [scope.value]).map((name) => `#${name}`).join(" + ")
    : scope.value || "";
  if (scope.orbits) {
    const names = scope.orbits.map((key) => orbitLabelForSlug(key) || t("suggest.anOrbit", "an orbit"));
    return `${base} \u00b7 ${names.join(" + ")}`;
  }
  const orbit = scope.orbit ? orbitLabelForSlug(scope.orbit) : "";
  return orbit ? `${base} · ${orbit}` : base;
}

//: Orbit titles by slug, for labelling a scope that was narrowed to one. Filled by the star map's
//: fetch of `/orbits`, which is the only place the client learns them in bulk.
const orbitTitles = new Map();

function orbitLabelForSlug(slug) {
  return orbitTitles.get(slug) || "";
}

// --- choosing what a question reads: the staged picker -------------------------------------------
//
// Opened by the + beside the chips or by typing "/" at the start of the question. The first level
// is the kinds (tags, entities, orbits) with how many of each; choosing one lists its names, and
// Escape goes back up one level. Typing searches every kind at once. The highlight moves without
// rebuilding the list, because rebuilding under a still pointer replaced the row between mousedown
// and mouseup, and the click never landed.

let syncAskHComposer = () => {};

const askPick = { open: false, fromSlash: false, drill: null, items: [], index: 0, data: { tags: [], entities: [] } };

async function loadAskHScopes() {
  try {
    askPick.data = await api("/horizon/concepts");
  } catch {
    return; // the narrower scopes are simply not offered
  }
  if (askPick.open) refreshAskPicker();
}

function askPickKinds() {
  const orbits = (starMap.orbits || []).map((o) => ({ name: o.title, count: o.sources || 0, orbit: o }));
  return {
    tag: { label: t("askH.tags", "Tags"), rows: askPick.data.tags || [] },
    entity: { label: t("askH.entities", "Mentions"), rows: askPick.data.entities || [] },
    orbit: { label: t("askH.orbits", "Orbits"), rows: orbits },
  };
}

function askPickRow(kind, row) {
  return {
    kind, name: row.name, orbit: row.orbit || null,
    title: kind === "tag" ? `#${row.name}` : row.name,
    fact: String(row.count),
  };
}

function askPickMatches(query) {
  const kinds = askPickKinds();
  let q = query.trim().toLowerCase();
  let drill = askPick.drill;
  // "#" searches tags, the way a tag is written everywhere else in the product.
  if (!drill && q.startsWith("#")) {
    drill = "tag";
    q = q.slice(1);
  }
  const hit = (row) => !q || row.name.toLowerCase().includes(q);
  if (drill) return kinds[drill].rows.filter(hit).map((row) => askPickRow(drill, row));
  if (!q) {
    return Object.entries(kinds)
      .filter(([, k]) => k.rows.length)
      .map(([kind, k]) => ({ kind: "open", drill: kind, title: k.label, fact: String(k.rows.length) }));
  }
  const found = [];
  for (const [kind, k] of Object.entries(kinds)) {
    k.rows.filter(hit).forEach((row) => found.push({ ...askPickRow(kind, row), badge: k.label }));
  }
  return found.sort((a, b) => Number(b.fact) - Number(a.fact)).slice(0, 50);
}

function askSlashQuery() {
  const value = horizonEl("ask-h-input").value;
  return value.startsWith("/") && !value.includes("\n") ? value.slice(1) : null;
}

function refreshAskPicker() {
  askPick.items = askPickMatches(askPick.fromSlash ? askSlashQuery() || "" : "");
  askPick.index = Math.min(askPick.index, Math.max(0, askPick.items.length - 1));
  renderAskPicker();
}

function highlightAskPick(i) {
  askPick.index = i;
  horizonEl("ask-h-picker").querySelectorAll(".ask-opt").forEach((opt, n) => {
    opt.classList.toggle("is-active", n === i);
  });
}

function renderAskPicker() {
  const box = horizonEl("ask-h-picker");
  box.textContent = "";
  if (askPick.drill) {
    const head = elt("p", "ask-opt-head");
    head.appendChild(elt("span", "ask-opt-head-where", askPickKinds()[askPick.drill].label));
    head.appendChild(elt("span", "ask-opt-head-back", t("askH.pickBack", "Esc to go back")));
    box.appendChild(head);
  }
  askPick.items.forEach((row, i) => {
    const opt = elt("button", `ask-opt${i === askPick.index ? " is-active" : ""}`);
    opt.type = "button";
    opt.appendChild(elt("span", "ask-opt-title", row.title));
    if (row.badge) opt.appendChild(elt("span", "ask-opt-badge", row.badge));
    opt.appendChild(elt("span", "ask-opt-fact", row.fact));
    if (row.kind === "open") opt.appendChild(elt("span", "ask-opt-more", "›"));
    opt.addEventListener("mousedown", (event) => {
      event.preventDefault(); // keep focus in the question
      // Choosing a kind rebuilds the list, which detaches this row; the event then reached the
      // document's close-on-outside-press handler, whose `closest` on a detached row found no
      // picker and closed it. A mouse could not open a kind, while Enter could.
      event.stopPropagation();
      chooseAskPick(i);
    });
    opt.addEventListener("mouseenter", () => highlightAskPick(i));
    box.appendChild(opt);
  });
  if (!askPick.items.length) {
    box.appendChild(elt("p", "ask-opt-empty", askPick.drill || askSlashQuery()
      ? t("askH.pickNone", "Nothing by that name.")
      : t("askH.pickNothing", "No tags, mentions or orbits yet. Summaries find tags and mentions.")));
  }
}

function openAskPicker({ fromSlash = false } = {}) {
  if (!askPick.open) askPick.drill = null;
  askPick.open = true;
  askPick.fromSlash = fromSlash;
  askPick.index = 0;
  horizonEl("ask-h-picker").hidden = false;
  horizonEl("ask-h-add").setAttribute("aria-expanded", "true");
  // While it is open, Enter chooses a row rather than checking the question; the row says so.
  paintAskHHint([["\u2191\u2193", t("askH.keyMove", "move")], ["\u23ce", t("askH.keyChoose", "choose")],
    ["Esc", t("askH.keyBack", "back")]]);
  refreshAskPicker();
  void loadAskHScopes(); // summaries land in the background; what is on offer follows them
  syncDock();
}

function closeAskPicker() {
  askPick.open = false;
  askPick.fromSlash = false;
  askPick.drill = null;
  horizonEl("ask-h-picker").hidden = true;
  horizonEl("ask-h-add").setAttribute("aria-expanded", "false");
  renderAskHChips(); // puts the question's own hint back
}

function chooseAskPick(i) {
  const row = askPick.items[i];
  if (!row) return;
  const input = horizonEl("ask-h-input");
  if (row.kind === "open") {
    askPick.drill = row.drill;
    askPick.index = 0;
    if (askPick.fromSlash) input.value = "/";
    syncAskHComposer();
    refreshAskPicker();
    input.focus();
    return;
  }
  askH.custom = row.kind === "orbit"
    ? { id: "custom", orbit: { id: row.orbit.id, slug: row.orbit.slug, title: row.orbit.title } }
    : { id: "custom", scope: { kind: row.kind, value: row.name } };
  askH.chips = askH.chips.filter((chip) => chip.id !== "custom");
  askH.chips.push(askH.custom);
  askH.chosen = "custom";
  if (askPick.fromSlash) input.value = "";
  syncAskHComposer();
  closeAskPicker();
  renderAskHChips();
  dismissAskHPlan();
  input.focus();
}

//: The keys that belong to the picker while it is open: arrows move, Enter chooses, Escape backs
//: out one level. Registered in the capture phase so Enter chooses a row instead of checking the
//: question.
function askPickerKeys(event) {
  if (!askPick.open) return;
  const n = askPick.items.length;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    if (n) {
      const next = (askPick.index + (event.key === "ArrowDown" ? 1 : n - 1)) % n;
      highlightAskPick(next);
      horizonEl("ask-h-picker").querySelectorAll(".ask-opt")[next]?.scrollIntoView({ block: "nearest" });
    }
  } else if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
    chooseAskPick(askPick.index);
  } else if (event.key === "Escape") {
    if (askPick.drill) {
      askPick.drill = null;
      askPick.index = 0;
      if (askPick.fromSlash) horizonEl("ask-h-input").value = "/"; syncAskHComposer();
      refreshAskPicker();
    } else {
      closeAskPicker();
    }
  } else {
    return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
}

function askHShowError(message) {
  const el = horizonEl("ask-h-error");
  el.textContent = message || "";
  el.hidden = !message;
  syncDock();
}

function askHPlanLine(plan) {
  if (!plan.count) {
    return plan.in_scope && (plan.too_large || []).length >= plan.in_scope
      ? t("askH.planTooLarge", "Everything in this scope is too large to read in one question.")
      : t("askH.planEmpty", "Nothing in this scope can be read yet.");
  }
  const parts = [
    plan.count === plan.in_scope
      ? t("askH.planAll", `This reads all ${plan.count} captures in this scope.`, { count: plan.count })
      : t("askH.plan", `This reads ${plan.count} of ${plan.in_scope} captures.`,
        { count: plan.count, total: plan.in_scope }),
  ];
  if (plan.strategy === "matched" && plan.count < plan.in_scope) {
    parts.push(t("askH.planMatched", "The ones your words found, best first."));
  } else if (plan.strategy === "recent" && (plan.too_large || []).length) {
    parts.push(t("askH.planRecentTooLarge", "What your words found is too large, so these are the newest."));
  } else if (plan.strategy === "recent") {
    parts.push(t("askH.planRecent", "Your words found nothing here, so these are the newest."));
  }
  if (plan.too_large && plan.too_large.length) {
    parts.push(t("askH.planSkipped", `${plan.too_large.length} too large to include.`,
      { n: plan.too_large.length }));
  }
  parts.push(t("askH.planCost", "Asking starts one paid model run."));
  // Chinese runs sentences together; a space between them reads as a stray gap.
  return parts.join(uiLang().startsWith("zh") ? "" : " ");
}

function renderAskHPlan(plan) {
  horizonEl("ask-h-plan-line").textContent = askHPlanLine(plan);
  const list = horizonEl("ask-h-plan-list");
  list.textContent = "";
  const SHOWN = 8;
  plan.items.slice(0, SHOWN).forEach((item) => list.appendChild(elt("li", "", item.title)));
  if (plan.items.length > SHOWN) {
    list.appendChild(elt("li", "ask-h-plan-more",
      t("askH.planMore", `and ${plan.items.length - SHOWN} more`, { n: plan.items.length - SHOWN })));
  }
  horizonEl("ask-h-send").disabled = !plan.count || askH.running;
  horizonEl("ask-h-plan").hidden = false;
  syncDock();
}

async function previewAskH() {
  const question = horizonEl("ask-h-input").value.trim();
  if (!question) {
    horizonEl("ask-h-input").focus();
    return;
  }
  askHShowError("");
  const chosen = askHChosen();
  if (chosen.orbit) {
    await askInOrbit(chosen.orbit, question);
    return;
  }
  const generation = ++askH.generation;
  const scope = askHScope();
  const check = horizonEl("ask-h-check");
  check.disabled = true;
  try {
    const plan = await api("/horizon/ask/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, scope }),
    });
    if (generation !== askH.generation) return;
    askH.plan = { ...plan, question, scope };
    renderAskHPlan(plan);
  } catch (err) {
    if (generation !== askH.generation) return;
    askH.plan = null;
    horizonEl("ask-h-plan").hidden = true;
    askHShowError(readableError(err.message));
  } finally {
    check.disabled = false;
  }
}

function dismissAskHPlan() {
  askH.plan = null;
  askH.generation += 1;
  horizonEl("ask-h-plan").hidden = true;
  syncDock();
}

//: Strokes through the sentences a citation backs, numbered by the capture they point at. The
//: orbit renderer numbers against its References panel, which a Horizon answer does not have, so
//: this one numbers against the answer's own source list below it.
function renderAskHAnswer(ask) {
  const article = horizonEl("ask-h-answer");
  article.textContent = "";
  article.appendChild(elt("p", "ask-h-question", ask.question));
  article.appendChild(elt("p", "ask-h-meta",
    `${askHScopeLabel(ask.scope)} · ${t("askH.readCount", `${ask.sources.length} captures`, { n: ask.sources.length })}`));

  const numberOf = new Map(ask.sources.map((source, i) => [source.source_id, i + 1]));
  const text = ask.text || "";
  const ranges = [];
  (ask.citations || []).forEach((citation) => {
    const needle = citation.answer_span;
    if (!needle) return;
    const at = text.indexOf(needle);
    if (at !== -1) ranges.push({ start: at, end: at + needle.length, citation });
  });
  ranges.sort((a, b) => a.start - b.start);
  const kept = [];
  ranges.forEach((range) => {
    if (kept.length && range.start < kept[kept.length - 1].end) return;
    kept.push(range);
  });
  const last = new Map();
  const emit = (parent, from, to) => {
    if (to <= from) return;
    let cursor = from;
    kept.forEach((range) => {
      if (range.end <= cursor || range.start >= to) return;
      const sliceFrom = Math.max(range.start, cursor);
      const sliceTo = Math.min(range.end, to);
      if (sliceFrom > cursor) parent.appendChild(document.createTextNode(text.slice(cursor, sliceFrom)));
      const stroke = elt("span", range.citation.verified ? "citation" : "citation is-unverified",
        text.slice(sliceFrom, sliceTo));
      stroke.title = range.citation.title || "";
      last.set(range, stroke);
      parent.appendChild(stroke);
      cursor = sliceTo;
    });
    if (cursor < to) parent.appendChild(document.createTextNode(text.slice(cursor, to)));
  };
  const prose = elt("div", "ask-h-prose");
  renderMarkdownInto(prose, text, emit);
  last.forEach((stroke, range) => {
    const n = numberOf.get(range.citation.source_id);
    if (n) stroke.dataset.reference = String(n);
  });
  article.appendChild(prose);
  if (!ask.citations?.length) {
    article.appendChild(elt("small", "evidence-note", t("cite.none", "No passages cited for this answer.")));
  }

  const cited = new Set((ask.citations || []).map((c) => c.source_id));
  const sources = elt("ol", "ask-h-sources");
  ask.sources.forEach((source) => {
    const row = elt("li", cited.has(source.source_id) ? "ask-h-source is-cited" : "ask-h-source");
    row.appendChild(elt("span", "", source.title));
    for (const c of ask.citations || []) {
      if (c.source_id !== source.source_id) continue;
      const detail = elt("details", "ask-h-evidence");
      const label = !c.verified ? t("cite.unverifiedShort", "unverified") : c.quote_match === false
        ? t("cite.quoteMissing", "Quote not found in passage")
        : c.claim_review ? claimReviewLabel(c.claim_review) : t("cite.passage", "Quoted passage");
      detail.appendChild(elt("summary", "", `${label} · ${c.locator}`));
      const quote = elt("blockquote", "", c.quote);
      quote.dir = "auto";
      detail.appendChild(quote);
      row.appendChild(detail);
    }
    if (source.origin && source.origin !== source.title) row.appendChild(elt("span", "ask-h-source-origin", source.origin));
    sources.appendChild(row);
  });
  article.appendChild(elt("p", "ask-h-sources-head", t("askH.sources", "Read")));
  article.appendChild(sources);

  if (ask.follow_ups && ask.follow_ups.length) {
    article.appendChild(elt("p", "ask-h-sources-head", t("chat.askNext", "Ask next")));
    const next = elt("div", "starter-questions");
    ask.follow_ups.forEach((question) => {
      const chip = elt("button", "starter-question", question);
      chip.type = "button";
      chip.addEventListener("click", () => {
        horizonEl("ask-h-input").value = question; syncAskHComposer();
        void previewAskH();
      });
      next.appendChild(chip);
    });
    article.appendChild(next);
  }
  const close = elt("button", "btn ask-h-close", t("askH.close", "Close"));
  close.type = "button";
  close.addEventListener("click", () => {
    article.hidden = true;
    syncDock();
  });
  article.appendChild(close);
  article.hidden = false;
  syncDock();
}

async function refreshAskHHistory() {
  let data;
  try {
    data = await api("/horizon/asks?limit=20");
  } catch {
    return;
  }
  const details = horizonEl("ask-h-history");
  const list = horizonEl("ask-h-history-list");
  list.textContent = "";
  (data.asks || []).forEach((ask) => {
    const row = elt("li", "ask-h-history-row");
    const open = elt("button", "ask-h-history-open", ask.question);
    open.type = "button";
    open.addEventListener("click", async () => {
      try {
        renderAskHAnswer(await api(`/horizon/asks/${encodeURIComponent(ask.id)}`));
        askHShowError("");
      } catch (err) {
        askHShowError(readableError(err.message));
      }
    });
    row.appendChild(open);
    row.appendChild(elt("span", "ask-h-history-when",
      `${askHScopeLabel(ask.scope)} · ${relativeTime(ask.created_at)}`));
    const remove = elt("button", "ask-h-history-remove", "×");
    remove.type = "button";
    remove.setAttribute("aria-label", t("askH.remove", "Remove this question"));
    remove.title = t("askH.remove", "Remove this question");
    remove.addEventListener("click", async () => {
      try {
        await api(`/horizon/asks/${encodeURIComponent(ask.id)}`, { method: "DELETE" });
      } catch (err) {
        askHShowError(readableError(err.message));
        return;
      }
      void refreshAskHHistory();
    });
    row.appendChild(remove);
    list.appendChild(row);
  });
  details.hidden = !(data.asks || []).length;
}

function askHSetRunning(running) {
  askH.running = running;
  syncDock();
  horizonEl("ask-h-check").disabled = running;
  horizonEl("ask-h-send").disabled = running || !(askH.plan && askH.plan.count);
}

async function sendAskH() {
  const plan = askH.plan;
  if (!plan || !plan.count || askH.running) return;
  askHShowError("");
  const token = crypto.randomUUID();
  const runId = `${HORIZON_ASK_KEY}-${token}`;
  let cancelled = false;
  const holder = horizonEl("ask-h-run");
  const status = runStatus({
    orbitId: HORIZON_ASK_KEY,
    runIds: [runId],
    label: t("chat.thinking", "Thinking…"),
    onCancel: () => {
      cancelled = true;
      holder.hidden = true;
      holder.textContent = "";
      askHSetRunning(false);
      askHShowError(t("askH.stopped", "Stopped. Nothing was kept."));
    },
  });
  holder.textContent = "";
  holder.appendChild(status.node);
  holder.hidden = false;
  horizonEl("ask-h-plan").hidden = true;
  askHSetRunning(true);
  openTicker(HORIZON_ASK_KEY, runId, (event) => status.onEvent(event));
  try {
    const ask = await api("/horizon/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question: plan.question,
        scope: plan.scope,
        node_ids: plan.items.map((item) => item.node_id),
        run_id: token,
      }),
    }).catch(async err => {
      if (!err.incompleteResponse || cancelled) throw err;
      const history = await api("/horizon/asks?limit=20");
      const saved = history.asks.find(row => row.run_id === runId);
      if (!saved) throw err;
      return api(`/horizon/asks/${encodeURIComponent(saved.id)}`);
    });
    status.finish();
    // A Stop pressed as the run finished reports success (a process already gone is stopped), yet
    // the server went on to keep the answer. Saying "Nothing was kept" over an answer that is now
    // in the history would be a status line claiming what did not happen (invariant 60).
    if (cancelled) askHShowError("");
    renderAskHAnswer(ask);
    askH.plan = null;
    void refreshAskHHistory();
  } catch (err) {
    status.finish();
    if (!cancelled) {
      if (askH.plan === plan) horizonEl("ask-h-plan").hidden = false;
      askHShowError(readableError(err.message));
    }
  } finally {
    closeTicker(runId);
    if (!cancelled) {
      holder.hidden = true;
      holder.textContent = "";
      askHSetRunning(false);
    }
  }
}

//: **A reload must not lose a question that is still billing** (invariant 47). The run outlives
//: the page, so the Horizon asks the server what is in flight under its handle and puts a status
//: row with a working Stop back until it ends.
async function reattachAskH() {
  let runs;
  try {
    runs = (await api(`/orbits/${HORIZON_ASK_KEY}/runs`)).runs || [];
  } catch {
    return;
  }
  if (!runs.length || askH.running) return;
  const holder = horizonEl("ask-h-run");
  let ended = false;
  const status = runStatus({
    orbitId: HORIZON_ASK_KEY,
    runIds: runs,
    label: t("askH.stillRunning", "A question is still running"),
    onCancel: () => {
      ended = true;
      holder.hidden = true;
      holder.textContent = "";
      askHSetRunning(false);
    },
  });
  holder.textContent = "";
  holder.appendChild(status.node);
  holder.hidden = false;
  askHSetRunning(true);
  runs.forEach((runId) => openTicker(HORIZON_ASK_KEY, runId, (event) => status.onEvent(event)));
  const poll = setInterval(async () => {
    if (ended) {
      clearInterval(poll);
      return;
    }
    let left;
    try {
      left = (await api(`/orbits/${HORIZON_ASK_KEY}/runs`)).runs || [];
    } catch {
      return;
    }
    if (left.some((runId) => runs.includes(runId))) return;
    clearInterval(poll);
    ended = true;
    status.finish();
    holder.hidden = true;
    holder.textContent = "";
    askHSetRunning(false);
    void refreshAskHHistory();
    // The server saves the answer a moment AFTER the run leaves its in-flight list, so a second
    // look catches an answer the first one arrived too early for.
    setTimeout(() => void refreshAskHHistory(), 3000);
  }, 2500);
}


//: A question about one orbit goes into that orbit's conversation, in the three columns, where
//: its answer joins the thread and later questions can follow it up.
async function askInOrbit(orbit, question) {
  // As in `studyOrbit`: the orbit on screen, not the last one opened, or a question about the orbit
  // just left from was asked out of sight.
  if (state.orbitId !== orbit.id || document.body.dataset.view !== "orbit") await openOrbit(orbit.id);
  if (state.orbitId !== orbit.id) return; // the orbit could not be opened; openOrbit said why
  orbitVisit.override = "cols";
  applyViewMode();
  const composer = document.getElementById("ask-input");
  // Asked of the SERVER, not only of `composerLocked()`: opening the orbit starts the recovery
  // check without waiting for it, so a run still in flight from before a reload or another tab is
  // not known here yet, and asking on top of it would buy a second worker (invariants 23, 47).
  let inFlight = [];
  try {
    inFlight = (await api(`/orbits/${encodeURIComponent(orbit.id)}/runs`)).runs || [];
  } catch {
    inFlight = ["unknown"]; // cannot tell, so do not spend
  }
  if (state.orbitId !== orbit.id) return;
  // Refused here, where the reason can be said, rather than dropped by the chat handler: the
  // question moves to the orbit's own composer so nothing typed is lost.
  if (!(state.sources || []).length || composerLocked() || inFlight.length) {
    if (composer) {
      composer.value = question;
      composer.focus();
    }
    horizonEl("ask-h-input").value = ""; syncAskHComposer();
    notify((state.sources || []).length
      ? t("askH.orbitBusy", "This orbit is still answering. Your question is in its composer for when it is done.")
      : t("askH.orbitEmpty", "This orbit has no sources yet. Your question is in its composer."),
    { tone: "info", timeout: 6000 });
    return;
  }
  horizonEl("ask-h-input").value = ""; syncAskHComposer();
  store.emit("chat:ask", { question });
}

// --- the ask dock ---------------------------------------------------------------------------------

const dock = { near: false, open: false };

//: Pinned open while it holds something the reader has to see or act on: a plan, a run, an answer,
//: an error, a half-typed question or focus. Otherwise it rests as a handle and opens when the
//: pointer comes near the bottom edge.
function dockPinned() {
  const root = horizonEl("ask-dock");
  return Boolean(
    askH.running
    || !horizonEl("ask-h-plan").hidden
    || !horizonEl("ask-h-answer").hidden
    || !horizonEl("ask-h-error").hidden
    || horizonEl("ask-h-input").value.trim()
    || root.contains(document.activeElement)
  );
}

function syncDock() {
  const dockEl = horizonEl("ask-dock");
  if (!dockEl) return;
  const view = document.body.dataset.view;
  // In an orbit the dock belongs to the graph, except while it holds a Horizon ask that is running
  // or an answer not yet read: that run's status and Stop live only here (invariant 47).
  const holding = askH.running || !horizonEl("ask-h-answer").hidden;
  const shown = view === "horizon" || (view === "orbit" && (!horizonEl("view-graph").hidden || holding));
  dockEl.hidden = !shown;
  dock.open = shown && (dock.near || dockPinned());
  dockEl.classList.toggle("is-open", dock.open);
  // The open dock sits over the foot of the map, where the legend and the summary note are.
  document.body.classList.toggle("dock-open", dock.open);
  horizonEl("ask-dock-handle").setAttribute("aria-expanded", dock.open ? "true" : "false");
}

function openDock() {
  horizonEl("ask-h-input").focus();
  syncDock();
}

// --- the capture drawer ----------------------------------------------------------------------------
//
// The ask dock's mirror at the top: open while the pointer is near the top edge or over it, while
// the field has focus or text, while it shows an error, and while a file is dragged over the page
// (a drop still lands anywhere). N opens it from anywhere that is not a text field; Escape in it
// closes it. The same on the map and the list, so capturing looks the same wherever it happens.

const captureDock = { near: false };

function syncCaptureDock() {
  const dockEl = horizonEl("capture-dock");
  if (!dockEl) return;
  const input = horizonEl("capture-input");
  const holding = dockEl.contains(document.activeElement)
    || input.value.trim().length > 0
    || !horizonEl("capture-note").hidden
    || document.getElementById("view-horizon").classList.contains("is-dropping");
  const open = captureDock.near || holding;
  dockEl.classList.toggle("is-open", open);
  horizonEl("capture-dock-handle").setAttribute("aria-expanded", String(open));
}

function openCaptureDock() {
  horizonEl("capture-input").focus();
  syncCaptureDock();
}

// A resting drawer opens only when the pointer comes to the grip bar itself, give or take a few
// pixels. A band the width of the window fired whenever the reader reached for a tag chip, the view
// switch or the legend, and a zone the size of the grip's button still caught the tag row that sits
// just under the top grip.
function nearGrip(event, grip) {
  const box = grip.getBoundingClientRect();
  if (!box.width) return false;
  return event.clientX >= box.left - 16 && event.clientX <= box.right + 16
    && event.clientY >= box.top - 10 && event.clientY <= box.bottom + 10;
}

// --- the mascot -------------------------------------------------------------------------------------
//
// Penny, the half-lit moon, is the brand in the header. A press goes home; a right click, or the
// context-menu key, lets her introduce herself the way a game character would: portrait, name plate
// and a few lines that appear as she says them. The whole line is in a live region for a screen
// reader, so the typing is decoration only, and with reduced motion each line appears at once.

function mascotLines() {
  return [
    t("mascot.line1", "Hi, I'm Penny. Half of me is lit and half is in shadow, and the soft edge between them is a penumbra. That's where the name comes from."),
    t("mascot.line2", "Whatever you throw in lands on the Horizon first. I go through it one piece at a time with this lantern, and what it lights up becomes a summary."),
    t("mascot.line3", "Things that seem related, I tie together with thread: point at a planet on the star map and its threads show. Once something has a home, it goes into an orbit."),
    t("mascot.line4", "Unless you change the setting, I only get to work when you press something, so I never spend your credits behind your back. Now, throw something in!"),
  ];
}

const npc = { index: 0, typing: null, opener: null };

function npcShowLine() {
  const lines = mascotLines();
  const line = lines[npc.index];
  const text = document.getElementById("npc-text");
  const next = document.getElementById("npc-next");
  document.getElementById("npc-full").textContent = line;
  document.getElementById("npc-step").textContent = `${npc.index + 1} / ${lines.length}`;
  next.textContent = npc.index === lines.length - 1 ? t("mascot.done", "Got it") : t("mascot.next", "Next");
  clearInterval(npc.typing);
  npc.typing = null;
  if (!motionAllowed()) {
    text.textContent = line;
    return;
  }
  const chars = Array.from(line);
  let shown = 0;
  text.textContent = "";
  npc.typing = setInterval(() => {
    shown += 1;
    text.textContent = chars.slice(0, shown).join("");
    if (shown >= chars.length) {
      clearInterval(npc.typing);
      npc.typing = null;
    }
  }, 28);
}

function npcAdvance() {
  if (npc.typing) {
    clearInterval(npc.typing);
    npc.typing = null;
    document.getElementById("npc-text").textContent = mascotLines()[npc.index];
    return;
  }
  if (npc.index >= mascotLines().length - 1) {
    closeNpc();
    return;
  }
  npc.index += 1;
  npcShowLine();
}

function openNpc() {
  const box = document.getElementById("npc");
  npc.index = 0;
  npc.opener = document.activeElement;
  box.hidden = false;
  document.getElementById("new-orbit").setAttribute("aria-expanded", "true");
  npcShowLine();
  document.getElementById("npc-next").focus();
}

function closeNpc() {
  const box = document.getElementById("npc");
  if (box.hidden) return;
  clearInterval(npc.typing);
  npc.typing = null;
  box.hidden = true;
  document.getElementById("new-orbit").setAttribute("aria-expanded", "false");
  npc.opener?.focus?.();
}

function initMascot() {
  const brand = document.getElementById("new-orbit");
  const box = document.getElementById("npc");
  brand.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    openNpc();
  });
  document.getElementById("npc-next").addEventListener("click", (event) => {
    event.stopPropagation();
    npcAdvance();
  });
  // A click anywhere on her speech moves it on, as it would in a game.
  box.addEventListener("click", npcAdvance);
  document.addEventListener("mousedown", (event) => {
    if (!box.hidden && !box.contains(event.target) && !brand.contains(event.target)) closeNpc();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !box.hidden) closeNpc();
  });
}

function initCaptureDock() {
  const root = horizonEl("capture-dock");
  document.addEventListener("mousemove", (event) => {
    if (document.body.dataset.view !== "horizon") return;
    const box = root.getBoundingClientRect();
    const near = nearGrip(event, root.querySelector(".capture-dock-grip"))
      || (root.classList.contains("is-open") && event.clientY <= box.bottom + 16
        && event.clientX >= box.left - 24 && event.clientX <= box.right + 24);
    if (near !== captureDock.near) {
      captureDock.near = near;
      syncCaptureDock();
    }
  });
  root.addEventListener("focusin", syncCaptureDock);
  root.addEventListener("focusout", () => queueMicrotask(syncCaptureDock));
  horizonEl("capture-input").addEventListener("input", syncCaptureDock);
  horizonEl("capture-input").addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    captureDock.near = false;
    event.target.blur();
    syncCaptureDock();
  });
  horizonEl("capture-dock-handle").addEventListener("click", () => {
    if (root.classList.contains("is-open")) {
      captureDock.near = false;
      document.activeElement?.blur?.();
      syncCaptureDock();
    } else {
      openCaptureDock();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "n" && event.key !== "N") return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
    if (document.body.dataset.view !== "horizon") return;
    if (event.target.closest("input, textarea, select, [contenteditable]")) return;
    event.preventDefault();
    openCaptureDock();
  });
  // A drag over the page and an error under the field both keep it open.
  new MutationObserver(syncCaptureDock).observe(document.getElementById("view-horizon"), { attributes: true, attributeFilter: ["class"] });
  new MutationObserver(syncCaptureDock).observe(horizonEl("capture-note"), { attributes: true, attributeFilter: ["hidden"] });
  syncCaptureDock();
}

function initDock() {
  const root = horizonEl("ask-dock");
  document.addEventListener("mousemove", (event) => {
    if (root.hidden) return;
    const box = root.getBoundingClientRect();
    const near = nearGrip(event, root.querySelector(".ask-dock-grip"))
      || (dock.open && event.clientY >= box.top - 12 && event.clientX >= box.left - 24 && event.clientX <= box.right + 24);
    if (near !== dock.near) {
      dock.near = near;
      syncDock();
    }
  });
  root.addEventListener("focusin", syncDock);
  root.addEventListener("focusout", () => queueMicrotask(syncDock));
  horizonEl("ask-dock-handle").addEventListener("click", () => {
    if (dock.open) {
      dock.near = false;
      document.activeElement?.blur?.();
      syncDock();
      return;
    }
    openDock();
  });
  horizonEl("ask-h-input").addEventListener("input", syncDock);
}

// --- view modes -----------------------------------------------------------------------------------
//
// The Horizon is drawn as a star map or a list, an orbit as its knowledge graph or the three
// columns. The choice is a per-browser preference, like the theme.

const MODE_KEYS = { horizon: "penumbra-horizon-mode", orbit: "penumbra-orbit-mode" };
const MODE_DEFAULTS = { horizon: "map", orbit: "graph" };
const MODE_CHOICES = {
  horizon: [["map", () => t("mode.map", "Star map")], ["list", () => t("mode.list", "List")]],
  orbit: [["graph", () => t("mode.graph", "Knowledge graph")], ["cols", () => t("mode.cols", "Study")]],
};

function viewMode(view) {
  let stored = null;
  try {
    stored = localStorage.getItem(MODE_KEYS[view]);
  } catch {
    /* storage blocked: the default is fine */
  }
  const allowed = MODE_CHOICES[view].map(([id]) => id);
  return allowed.includes(stored) ? stored : MODE_DEFAULTS[view];
}

function setViewMode(view, mode) {
  try {
    localStorage.setItem(MODE_KEYS[view], mode);
  } catch {
    /* the choice lasts for this page only */
  }
  applyViewMode();
}

//: How THIS visit to an orbit is drawn when it should not follow the stored preference: an orbit
//: with no sources opens in the columns where sources are added, one with a run in flight opens
//: where that run's status and Stop live, and asking into an orbit shows its conversation. None of
//: these changes the preference; pressing the toggle ends the override.
const orbitVisit = { override: null, userChose: false, orbitId: null };

function orbitHasRun() {
  return activeRuns.has(state.orbitId) || recoveredRuns.has(state.orbitId);
}

function beginOrbitVisit() {
  // Re-opening the orbit already on screen (Load the result, a rename) is the same visit: it keeps
  // how the reader was looking at it rather than jumping to the stored preference.
  if (orbitVisit.orbitId === state.orbitId) {
    if (!(state.sources || []).length || orbitHasRun()) orbitVisit.override = "cols";
    return;
  }
  orbitVisit.orbitId = state.orbitId;
  orbitVisit.userChose = false;
  orbitVisit.override = !(state.sources || []).length || orbitHasRun() ? "cols" : null;
}

function applyViewMode() {
  const view = document.body.dataset.view;
  if (view !== "horizon" && view !== "orbit") return;
  const empty = view === "orbit" && !(state.sources || []).length;
  const mode = view === "orbit" ? (empty ? "cols" : orbitVisit.override || viewMode("orbit")) : viewMode(view);
  MODE_CHOICES[view].forEach(([id, label], i) => {
    const button = horizonEl(i === 0 ? "mode-a" : "mode-b");
    button.textContent = label();
    button.dataset.mode = id;
    button.setAttribute("aria-pressed", id === mode ? "true" : "false");
    button.disabled = empty && id === "graph";
  });
  if (view === "horizon") {
    const map = mode === "map";
    horizonEl("view-horizon").classList.toggle("is-map", map);
    horizonEl("starmap").hidden = !map;
    // The details column belongs to whichever view is up: a capture chosen in the list is not the
    // map's card, and the map's card is not the list's.
    const listFocus = starMap.focus && starMap.focus.kind === "node";
    if (map && listFocus) starMap.focus = null;
    if (!map && starMap.focus && !listFocus) {
      starMap.focus = null;
      starMap.selected = null;
    }
    if (map) void renderStarMap();
    else {
      setAskContext([]);
      renderStarMapCard();
    }
  } else {
    const graph = mode === "graph";
    horizonEl("view-orbit").hidden = graph;
    horizonEl("view-graph").hidden = !graph;
    if (graph) void renderGraph();
  }
  syncDock();
  // Map and list change neither the view nor the theme, which is all `initFineSky` watches.
  syncFineSky();
}

function initViewModes() {
  ["mode-a", "mode-b"].forEach((id) => {
    horizonEl(id).addEventListener("click", (event) => {
      const view = document.body.dataset.view;
      if (view === "orbit") {
        orbitVisit.override = null;
        orbitVisit.userChose = true;
      }
      if (view === "horizon" || view === "orbit") setViewMode(view, event.currentTarget.dataset.mode);
    });
  });
  // A run found in flight AFTER the orbit opened (reload recovery mounts it a moment later) moves
  // the visit to the columns, where its status and Stop are, unless the reader has since chosen.
  store.on("runs:changed", () => {
    if (document.body.dataset.view !== "orbit" || orbitVisit.userChose || !orbitHasRun()) return;
    if (orbitVisit.override === "cols") return;
    orbitVisit.override = "cols";
    applyViewMode();
  });
  // The first source makes the graph a real choice; only the toggle is refreshed, the view stays.
  store.on("sources:changed", () => {
    if (document.body.dataset.view !== "orbit") return;
    horizonEl("mode-a").disabled = !(state.sources || []).length;
  });
}

// --- SVG helpers ----------------------------------------------------------------------------------

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}, className = "") {
  const node = document.createElementNS(SVG_NS, tag);
  Object.entries(attrs).forEach(([name, value]) => node.setAttribute(name, String(value)));
  if (className) node.setAttribute("class", className);
  return node;
}

function svgText(x, y, text, className) {
  const node = svgEl("text", { x, y }, className);
  node.textContent = text;
  return node;
}

function clearSvg(svg) {
  [...svg.childNodes].forEach((child) => {
    if (child.nodeName.toLowerCase() !== "title") child.remove();
  });
}

//: A small stable number from a string, so a layout that needs a little scatter draws the same
//: picture every time rather than jumping on each repaint.
function stableHash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  // FNV alone barely mixes the last character, so "sx1", "sx2", "sx3" landed a near-constant step
  // apart and the star field drew as dotted lines that read like the legend's bridges. This is
  // MurmurHash3's finaliser, which spreads one changed bit across the whole word.
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

function shortLabel(text, max = 18) {
  const chars = [...(text || "")];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
}

//: Tag lenses: pressing one lights up what carries that tag and dims the rest. One at a time.
//: Tags are lenses, and several can be on at once: a reader is often curious about more than one
//: thing. They combine as a union (any of them lights), because a lens answers "show me what is
//: about this", and adding a second interest should show more, not less. `onToggle(name)` flips one;
//: `onToggle(null)` clears them all.
//: The tag row is one line whatever the number of tags: the chosen ones first, then the most used,
//: as many as fit, and at the end a button that opens every tag with a search field. A row that
//: wrapped grew with every capture, and a tag past the first twelve could not be reached at all.
const lensPicker = { row: null, query: "" };
const LENS_ROW_MAX = 10;

//: **Nothing here is rebuilt under the reader's pointer.** The row and an open picker were thrown
//: away and rebuilt on every call, and calls come from more than the reader's own clicks: each
//: refresh of the map (the busy poll, the window coming back) repainted them. A press whose
//: `pointerdown` landed on a button that a repaint then replaced fired no `click`, so the press
//: did nothing but blur the search field, and the second press acted. So the row is left alone
//: when what it shows is unchanged, an open picker is updated in place (`lensSync`), and every
//: button asks the row for the current `onToggle` rather than keeping the one it was built with.
function renderLenses(lensRow, tags, active, onToggle) {
  lensRow.lensToggle = onToggle;
  // A row fitted at one width is fitted again at another. Putting the details panel away widened
  // the row and filled it; opening the panel again narrowed it, and the chips fitted to the wide row
  // ran on under the panel, cut off, until something else repainted it.
  if (!lensRow.lensWatch && typeof ResizeObserver === "function") {
    let width = lensRow.clientWidth;
    lensRow.lensWatch = new ResizeObserver(() => {
      if (lensRow.clientWidth === width) return;
      width = lensRow.clientWidth;
      if (lensRow.lensTags) renderLenses(lensRow, lensRow.lensTags, lensRow.lensActive, lensRow.lensToggle);
    });
    lensRow.lensWatch.observe(lensRow);
  }
  lensRow.hidden = !tags.length;
  if (!tags.length) {
    lensRow.textContent = "";
    lensRow.lensLayout = "";
    closeLensPicker();
    return;
  }
  const language = typeof uiLang === "function" ? uiLang() : "";
  lensRow.lensTags = tags;
  lensRow.lensActive = active;
  const chosen = tags.filter((tag) => active.has(tag.name));
  const rest = tags.filter((tag) => !active.has(tag.name)).slice(0, LENS_ROW_MAX);
  // Which buttons the row holds, in order, at this width and in this language. When that is unchanged
  // (nothing new, or only counts, as when a summary lands) the counts are written into the buttons
  // already there. Even putting the same node back fails, because WebKit sends no `click` for a
  // press whose button left the document between `pointerdown` and `pointerup`.
  const layout = JSON.stringify([[...chosen, ...rest].map((tag) => tag.name), [...active].sort(), lensRow.clientWidth,
    language, tags.length]);
  if (layout === lensRow.lensLayout && lensRow.children.length) {
    const counts = new Map(tags.map((tag) => [tag.name, tag.count]));
    lensRow.querySelectorAll(".lens").forEach((button) => {
      button.querySelector(".lens-count").textContent = String(counts.get(button.dataset.tag));
    });
    // A count that gained a digit can push the last buttons out of the one line; only then is the
    // row built and fitted again.
    if (!(lensRow.clientWidth > 0 && lensRow.scrollWidth > lensRow.clientWidth + 1)) {
      syncOpenLensPicker(lensRow, tags, active);
      return;
    }
  }
  lensRow.lensLayout = layout;
  lensRow.textContent = "";
  const lensChip = (tag) => {
    const button = lensTag(tag.name);
    button.type = "button";
    button.dataset.tag = tag.name;
    button.appendChild(elt("span", "lens-count", String(tag.count)));
    button.setAttribute("aria-pressed", active.has(tag.name) ? "true" : "false");
    button.addEventListener("click", () => lensRow.lensToggle(tag.name));
    return button;
  };
  chosen.forEach((tag) => lensRow.appendChild(lensChip(tag)));
  const optional = rest.map((tag) => lensRow.appendChild(lensChip(tag)));
  const more = elt("button", "lens-more", t("lens.all", `All tags · ${tags.length}`, { n: tags.length }));
  more.type = "button";
  more.setAttribute("aria-expanded", lensPicker.row === lensRow ? "true" : "false");
  more.addEventListener("click", () => {
    if (lensPicker.row === lensRow) closeLensPicker();
    else openLensPicker(lensRow, lensRow.lensTags, lensRow.lensActive, { focus: true });
  });
  lensRow.appendChild(more);
  if (active.size) {
    const clear = elt("button", "lens-clear", t("lens.clear", "Clear"));
    clear.type = "button";
    clear.addEventListener("click", () => lensRow.lensToggle(null));
    lensRow.appendChild(clear);
  }
  // One line: the least used of the optional chips give way until the row fits, then, with many
  // turned on, the chosen ones from the end, so "All tags" and "Clear" are always within reach;
  // "All tags" then says how many chosen ones it holds. A hidden row has no width to measure, so it
  // keeps them all and is fitted when it is drawn again.
  if (lensRow.clientWidth > 0) {
    const over = () => lensRow.scrollWidth > lensRow.clientWidth + 1;
    while (optional.length && over()) optional.pop().remove();
    // Folding one rewrites the "All tags" label longer, so the row is measured again after each.
    const shown = [...lensRow.querySelectorAll(".lens[aria-pressed=true]")];
    let folded = 0;
    while (shown.length && over()) {
      shown.pop().remove();
      folded += 1;
      more.textContent = t("lens.allFolded", `All tags \u00b7 ${tags.length}, ${folded} more on`,
        { n: tags.length, k: folded });
    }
  }
  syncOpenLensPicker(lensRow, tags, active);
}

//: An open picker follows the row's new tags in place (`lensSync`), never by being rebuilt.
function syncOpenLensPicker(lensRow, tags, active) {
  if (lensPicker.row !== lensRow) return;
  const panel = lensRow.parentElement?.querySelector(".lens-picker");
  if (panel && panel.lensSync) panel.lensSync(tags, active);
  else openLensPicker(lensRow, tags, active, { focus: false });
}

function closeLensPicker() {
  const row = lensPicker.row;
  lensPicker.row = null;
  if (!row) return;
  row.parentElement?.querySelector(".lens-picker")?.remove();
  const more = row.querySelector(".lens-more");
  if (more) more.setAttribute("aria-expanded", "false");
}

//: Every tag, searchable, under the row. Choosing one keeps it open, so several can be picked in a
//: row; Escape or a click elsewhere closes it.
function openLensPicker(lensRow, tags, active, { focus }) {
  const host = lensRow.parentElement;
  if (!host) return;
  host.querySelector(".lens-picker")?.remove();
  lensPicker.row = lensRow;
  const more = lensRow.querySelector(".lens-more");
  if (more) more.setAttribute("aria-expanded", "true");
  const panel = elt("div", "lens-picker");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", t("lens.all", `All tags · ${tags.length}`, { n: tags.length }));
  panel.style.top = `${lensRow.offsetTop + lensRow.offsetHeight + 4}px`;
  panel.style.left = `${lensRow.offsetLeft}px`;
  const search = document.createElement("input");
  search.type = "search";
  search.className = "lens-picker-search";
  search.placeholder = t("lens.search", "Search tags");
  search.setAttribute("aria-label", t("lens.search", "Search tags"));
  search.value = lensPicker.query;
  const list = elt("div", "lens-picker-list");
  const empty = elt("p", "lens-picker-empty", t("lens.none", "No tag matches."));
  const shown = { tags, active };
  const chip = (tag) => {
    const item = lensTag(tag.name);
    item.type = "button";
    item.dataset.tag = tag.name;
    item.appendChild(elt("span", "lens-count", ""));
    item.addEventListener("click", () => lensRow.lensToggle(tag.name));
    return item;
  };
  // The chips are rebuilt only when the tags matching the search change; a pick or a refresh that
  // changes counts or what is pressed updates the chips already there, so the one under the
  // pointer is still the one that receives the click.
  const paint = () => {
    const q = search.value.trim().toLowerCase();
    lensPicker.query = search.value;
    const found = shown.tags.filter((tag) => !q || tag.name.toLowerCase().includes(q));
    const present = [...list.children];
    if (present.length !== found.length || found.some((tag, i) => present[i].dataset.tag !== tag.name)) {
      list.textContent = "";
      found.forEach((tag) => list.appendChild(chip(tag)));
    }
    [...list.children].forEach((item, i) => {
      item.setAttribute("aria-pressed", shown.active.has(found[i].name) ? "true" : "false");
      item.querySelector(".lens-count").textContent = String(found[i].count);
    });
    empty.hidden = found.length > 0;
  };
  panel.lensSync = (nextTags, nextActive) => {
    shown.tags = nextTags;
    shown.active = nextActive;
    panel.setAttribute("aria-label", t("lens.all", `All tags · ${nextTags.length}`, { n: nextTags.length }));
    // The words a rebuild used to redo, in case the interface language changed while it was open.
    search.placeholder = t("lens.search", "Search tags");
    search.setAttribute("aria-label", t("lens.search", "Search tags"));
    empty.textContent = t("lens.none", "No tag matches.");
    paint();
    // A click on a chip drops focus to <body> in WebKit, which does not focus a pressed button; it
    // goes back to the search field so typing carries on. Focus the reader put elsewhere stays.
    if (document.activeElement === document.body) search.focus();
  };
  search.addEventListener("input", paint);
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    closeLensPicker();
    lensRow.querySelector(".lens-more")?.focus();
  });
  panel.appendChild(search);
  panel.appendChild(list);
  panel.appendChild(empty);
  paint();
  host.appendChild(panel);
  if (focus || document.activeElement === document.body) search.focus();
}

document.addEventListener("pointerdown", (event) => {
  if (!lensPicker.row) return;
  if (event.target.closest(".lens-picker, .lens-more, .lens")) return;
  closeLensPicker();
});

function toggledLenses(lenses, name) {
  if (name === null) return new Set();
  const next = new Set(lenses);
  if (next.has(name)) next.delete(name);
  else next.add(name);
  return next;
}

//: The ask scope a set of lenses means: one tag, or several read as a union.
function lensScope(lenses, orbit) {
  const names = [...lenses];
  const scope = names.length === 1 ? { kind: "tag", value: names[0] } : { kind: "tag", values: names };
  if (orbit) scope.orbit = orbit;
  return scope;
}

function lensChipId(lenses) {
  return `tag:${[...lenses].join("\u001f")}`;
}

// --- the star map ---------------------------------------------------------------------------------

//: `focus` is what the card shows when it is not a planet: the Horizon's unfiled list, or one capture.
const starMap = {
  data: null, orbits: [], selected: null, lenses: new Set(), generation: 0, focus: null, world: null, signature: "",
  // Where each planet sits (`GET /horizon/map`): `{slug: {ring, angle}}`, placed once by the server
  // and then the reader's. `dropShift` holds, for a planet dragged in this page's life, how far the
  // map had turned when it was dropped, so it stays where it was let go (the stored angle is its
  // place at the start of the turn, which is where a fresh page shows it).
  places: {}, dropShift: new Map(),
  // The map's settings (`mapstore.SETTING_BOUNDS`), from the server with the places.
  settings: null,
};

//: What the server answers before the reader has chosen anything (`mapstore.DEFAULT_SETTINGS`).
const MAP_SETTINGS_DEFAULT = {
  inner_ring: 260, ring_gap: 160, first_ring_slots: 3, slots_step: 3,
  events: { meteor: "normal", shower: "normal", comet: "normal", rock: "normal" },
};

const MAP_CENTRE = { x: 500, y: 330 };
//: One ring's shape and pace. Far enough apart that a planet with its moons and label on one ring
//: clears one on the next where the ellipses are closest (top and bottom); at 60 apart they collided
//: every time two passed. The inner ring clears the Horizon's name and count under the centre (to +110).
function ringGeometry(i) {
  // Sized by the reader's settings; the ellipse keeps the map's tilt (ry is about two thirds of rx).
  const { inner_ring: inner, ring_gap: gap } = starMap.settings || MAP_SETTINGS_DEFAULT;
  return { rx: inner + gap * i, ry: Math.round(inner * 0.673 + gap * 0.625 * i), period: 240 + 140 * i };
}

//: The outermost ring a planet sits on, or -1 with none.
function outermostRing() {
  return starMap.orbits.reduce((most, orbit) => Math.max(most, planetPlace(orbit).ring), -1);
}

//: Rings out to the outermost planet, and at least three, so a young map still reads as a system.
//: Each planet keeps the ring it was given (`mapstore.py`), so the map grows outward only when a
//: planet is placed or dragged further out.
function mapRings() {
  return Array.from({ length: Math.max(3, outermostRing() + 1) }, (_, i) => ringGeometry(i));
}

//: Where a planet sits: its place from the server, or the inner ring's top while a new orbit waits
//: for the next map fetch to give it one.
function planetPlace(orbit) {
  return starMap.places[orbit.slug] || { ring: 0, angle: -Math.PI / 2 };
}

//: The whole map in view: zoomed out just enough for the outermost ring.
function mapHome() {
  // Fitted to the outermost ring that holds a planet: at least three rings are drawn, and fitting
  // the empty third one left nine orbits small in the middle of the stage.
  const outer = ringGeometry(Math.max(0, outermostRing()));
  // Room for the label under a planet at the bottom of that ring, and its moons at the sides.
  return { x: 500, y: 340, k: Math.min(1.25, 480 / (outer.rx + 70), 300 / (outer.ry + 90)) };
}

//: `quiet` is the busy poll's call: when nothing the map draws has changed it leaves the scene
//: alone, because a redraw also drops what the pointer was lighting and rebuilds the tag row (and an
//: open tag picker) under the reader's click. Every other caller redraws. What it draws includes the
//: interface language, since a language switch reaches the map only through this poll's refresh. A
//: quiet call never takes a newer generation: it would cancel a full redraw still waiting on its
//: fetch and then, finding the data unchanged, draw nothing in its place.
async function renderStarMap({ quiet = false } = {}) {
  const generation = quiet ? starMap.generation : ++starMap.generation;
  const writes = mapServer.writes;
  starMap.lastRender = Date.now();
  watchDistil();
  let topo;
  let listed;
  let placed;
  try {
    [topo, listed, placed] = await Promise.all([api("/horizon/topology"), api("/orbits"), api("/horizon/map")]);
  } catch (err) {
    horizonEl("starmap-empty").textContent = readableError(err.message);
    horizonEl("starmap-empty").hidden = false;
    return;
  }
  if (generation !== starMap.generation) return;
  let concepts = { tags: [] };
  try {
    concepts = await api("/horizon/concepts");
  } catch {
    /* lenses are optional */
  }
  if (generation !== starMap.generation) return;
  // A read that overlapped a save of the map may hold the map from before it: adopting it would
  // draw an older place and make it the server's copy (`mapServer`) that the next saver starts
  // from. It is read again once no save is in flight (`mapSaver`), as strongly as it was asked for.
  if (mapServer.writes !== writes || mapServer.sending) {
    mapServer.reread = quiet && mapServer.reread !== "full" ? "quiet" : "full";
    if (!mapServer.sending) rereadMap();
    return;
  }
  const language = typeof uiLang === "function" ? uiLang() : "";
  const signature = JSON.stringify([topo, listed, placed, concepts.tags || [], language]);
  if (quiet && starMap.scene && signature === starMap.signature) return;
  starMap.signature = signature;
  const bySlug = new Map((topo.orbits || []).map((o) => [o.slug, o]));
  orbitTitles.clear();
  starMap.places = placed.planets || {};
  starMap.settings = placed.settings || MAP_SETTINGS_DEFAULT;
  mapServer.places = starMap.places;
  mapServer.settings = starMap.settings;
  dropIdleSavers();
  // In the order the planets were placed, which is the order the keyboard and the lists walk them.
  const placedAt = (o) => (starMap.places[o.slug] ? starMap.places[o.slug].placed_at : Infinity);
  starMap.orbits = (listed.orbits || []).map((o) => {
    const planet = starMapOrbit(o, bySlug.get(o.slug));
    orbitTitles.set(o.slug, planet.title);
    return planet;
  }).sort((a, b) => placedAt(a) - placedAt(b) || a.slug.localeCompare(b.slug));
  starMap.data = topo;
  // Fresh map data may come from a summary pass, a filing or an edit made elsewhere, none of which
  // the captures held for the card know about: only the one open now is kept, as it always was.
  keepOnlyFocusedCapture();
  starMap.tags = concepts.tags || [];
  paintStarMapLenses();
  drawStarMap();
  syncStarMapContext({ follow: false });
  // A planet can have been moved (dragged in another window), so a camera held on one follows it
  // to wherever it now is instead of staying on empty space.
  if (mapMotion.held && starMap.selected) focusCameraOn(starMap.selected);
}

//: The lens row is repainted with every pick, so `aria-pressed` and each button's idea of what
//: is active stay true and a second press turns the lens off.
function paintStarMapLenses() {
  renderLenses(horizonEl("starmap-lenses"), starMap.tags || [], starMap.lenses, (name) => {
    starMap.lenses = toggledLenses(starMap.lenses, name);
    // Pressing a tag asks what it lights, so the card answers that: the captures behind it.
    starMap.selected = null;
    starMap.focus = starMap.lenses.size ? { kind: "lens" } : null;
    if (starMap.lenses.size && mapPanelGrip && mapPanelGrip.isCollapsed()) {
      mapPanelGrip.setCollapsed(false, { persist: false });
    }
    paintStarMapLenses();
    drawStarMap();
    syncStarMapContext();
  });
}

//: Orbital motion. Each ring turns at its own pace, inner rings faster, as a star system does;
//: the periods are long enough that a planet can still be clicked while it moves. The clock only
//: advances while the map is on screen and no planet is under the pointer, and a reader who asks for
//: reduced motion gets the same map standing still.
//: `paused` is the pointer or focus resting on something; `held` is the camera focused on a planet,
//: which must stay where the camera went until the reader goes back to the whole map.
const mapMotion = { clock: 0, last: 0, paused: false, held: false, frame: 0, pointed: null };

function motionAllowed() {
  return !window.matchMedia || !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

//: How the reader made a planet look in its studio (`mapstore.DEFAULT_STYLE` until they did).
const PLANET_STYLE_DEFAULT = { kind: null, size: 1, orbit: "usual", spin: "usual", rings: "auto" };
//: A pace against the usual: how fast a planet orbits, and how fast its surface turns.
const PLANET_PACES = { still: 0, slow: 0.5, usual: 1, fast: 2 };

//: Change part of a planet's entry in `starMap.places` (its place or its style), keeping the rest.
function setPlace(orbit, change) {
  const before = starMap.places[orbit.slug] || planetPlace(orbit);
  starMap.places = { ...starMap.places, [orbit.slug]: { ...before, ...change } };
}

function planetStyle(orbit) {
  const place = starMap.places[orbit.slug];
  return { ...PLANET_STYLE_DEFAULT, ...((place && place.style) || {}) };
}

//: How fast a planet on `ring` goes round, at the pace its studio chose.
function planetOmega(ring, style) {
  return ((Math.PI * 2) / ringGeometry(ring).period) * (PLANET_PACES[style.orbit] ?? 1);
}

//: Every planet at its own place (`planetPlace`): nothing about one planet depends on another, so
//: filing a capture, a chat turn or a new orbit never moves the planets already there.
function planetLayout() {
  return starMap.orbits.map((orbit) => {
    const { ring, angle } = planetPlace(orbit);
    const { rx, ry } = ringGeometry(ring);
    const style = planetStyle(orbit);
    const size = Math.max(orbit.sources, orbit.captures);
    return {
      orbit, rx, ry, ring,
      base: angle - (starMap.dropShift.get(orbit.slug) || 0),
      omega: planetOmega(ring, style),
      r: Math.min(30, 11 + Math.sqrt(size) * 2.6) * style.size,
    };
  });
}

function planetAt(p) {
  const angle = p.base + mapMotion.clock * p.omega;
  return { x: MAP_CENTRE.x + p.rx * Math.cos(angle), y: MAP_CENTRE.y + p.ry * Math.sin(angle), angle };
}

//: A bridge bowed away from the centre, so it never runs through the Horizon.
function bridgeGeometry(a, b) {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  let ox = mx - MAP_CENTRE.x;
  let oy = my - MAP_CENTRE.y;
  let len = Math.hypot(ox, oy);
  if (len < 1) {
    ox = -(b.y - a.y);
    oy = b.x - a.x;
    len = Math.hypot(ox, oy) || 1;
  }
  const cx = mx + (ox / len) * 160;
  const cy = my + (oy / len) * 160;
  return { d: `M ${a.x} ${a.y} Q ${cx} ${cy} ${b.x} ${b.y}`, lx: (a.x + 2 * cx + b.x) / 4, ly: (a.y + 2 * cy + b.y) / 4 - 6 };
}

const placeScratch = new Map();

function placeStarMap() {
  const scene = starMap.scene;
  if (!scene) return;
  // Reused: this runs every frame (see `settleOverlaps`).
  const at = placeScratch;
  at.clear();
  scene.planets.forEach(({ p, group }) => {
    const pos = planetAt(p);
    at.set(p.orbit.slug, pos);
    group.setAttribute("transform", `translate(${pos.x.toFixed(2)} ${pos.y.toFixed(2)})`);
  });
  settleOverlaps(scene, at);
  scene.bridges.forEach(({ bridge, path, hit, label }) => {
    // A link that is not drawn is not moved: most are hidden at rest, and each costs three writes.
    const lit = path.classList.contains("is-lit");
    if (!lit && !path.classList.contains("is-rest")) return;
    const a = at.get(bridge.a);
    const b = at.get(bridge.b);
    if (!a || !b) return;
    const g = bridgeGeometry(a, b);
    path.setAttribute("d", g.d);
    if (!lit) return;
    hit.setAttribute("d", g.d);
    label.setAttribute("x", g.lx.toFixed(2));
    label.setAttribute("y", g.ly.toFixed(2));
  });
}

//: Planets on different rings turn at different speeds, so two will pass each other. Two drawn
//: over each other at full strength are both unreadable; one must win. The nearer one wins (lower
//: on the screen, which on these tilted orbits is the near side) and the one behind fades until
//: they part. The planet picked or pointed at always wins.
//:
//: The winner is NOT moved to the top of the drawing order. Re-appending planets whenever their
//: order changed happened every six seconds or so with nine orbits, and each move restarted the
//: moved planet's moon animation and cost WebKit a restyle of the map: the orbit hitched on that
//: beat. Faded to under a fifth, the one behind reads as behind wherever it is drawn.
//:
//: Only a real touch counts: a planet's body with its moons is a circle, and its name and count a
//: box under it, and two planets overlap when either part of one meets either part of the other.
//: A single box round body and label together faded planets that were still clear of each other.
//: Nothing is allocated per frame beyond what the positions need: this runs sixty times a second,
//: and garbage made at that rate is collected in pauses the orbit visibly stutters through.
const overlapScratch = { order: [], behind: new Set() };

//: From this many planets up no link is drawn at rest, only on demand.
const BRIDGE_REST_LIMIT = 15;

//: Which planet's links are lit by pointing, and the release waiting to put them out. One place, not
//: per scene: a redraw replaces the scene, and a timer left on the old one fired under the new one.
//: Letting go waits a moment so the pointer can travel from a planet onto one of its links; moving
//: to another planet, or redrawing, lets the waiting one go at once.
const planetHover = { slug: null, timer: 0 };

function releasePlanetNow() {
  clearTimeout(planetHover.timer);
  planetHover.timer = 0;
  const slug = planetHover.slug;
  planetHover.slug = null;
  if (!slug) return;
  mapMotion.paused = false;
  mapMotion.pointed = null;
  lightPlanetBridges(starMap.scene, slug, false);
}

function releasePlanetSoon(slug) {
  clearTimeout(planetHover.timer);
  planetHover.slug = slug;
  planetHover.timer = setTimeout(releasePlanetNow, 220);
}

function holdPlanet(slug) {
  if (planetHover.slug && planetHover.slug !== slug) releasePlanetNow();
  clearTimeout(planetHover.timer);
  planetHover.timer = 0;
  planetHover.slug = slug;
  mapMotion.paused = true;
  mapMotion.pointed = slug;
  lightPlanetBridges(starMap.scene, slug, true);
}

//: All of one planet's links, labelled and pointable, while it is pointed at or focused; the rest of
//: the map dims. A link pinned by a selection or a lens stays lit when the pointer leaves.
function lightPlanetBridges(scene, slug, on) {
  if (!scene || !scene.bridges) return;
  let any = false;
  scene.bridges.forEach(({ bridge, path, hit, label }) => {
    if (bridge.a !== slug && bridge.b !== slug) return;
    any = true;
    const lit = on || path.classList.contains("is-pinned");
    [path, hit, label].forEach((el) => el.classList.toggle("is-lit", lit));
    hit.setAttribute("tabindex", lit ? "0" : "-1");
  });
  if (!any) return;
  // Geometry for the links just lit: with motion off the frame loop is not running, and a link lit
  // now would otherwise sit at the origin.
  if (on) placeStarMap();
  horizonEl("starmap-svg").classList.toggle("has-lit", on);
  scene.planets.forEach(({ p, group }) => {
    const other = scene.bridges.some(({ bridge }) =>
      (bridge.a === slug && bridge.b === p.orbit.slug) || (bridge.b === slug && bridge.a === p.orbit.slug));
    group.classList.toggle("is-linked", on && (p.orbit.slug === slug || other));
  });
}

//: Written into the object the planet already carries, so a frame makes no new one.
function planetParts(p, pos, into) {
  const half = (p.labelW || 0) / 2 + 2;
  into.x = pos.x;
  into.y = pos.y;
  into.reach = p.r + 13;
  into.lx0 = pos.x - half;
  into.lx1 = pos.x + half;
  into.ly0 = pos.y + p.r + 18;
  into.ly1 = pos.y + p.r + 50;
  return into;
}

function circleMeetsBox(c, q) {
  const nx = Math.max(q.lx0, Math.min(c.x, q.lx1));
  const ny = Math.max(q.ly0, Math.min(c.y, q.ly1));
  return Math.hypot(c.x - nx, c.y - ny) < c.reach;
}

function partsTouch(a, b) {
  if (Math.hypot(a.x - b.x, a.y - b.y) < a.reach + b.reach) return true;
  if (a.lx0 < b.lx1 && b.lx0 < a.lx1 && a.ly0 < b.ly1 && b.ly0 < a.ly1) return true;
  return circleMeetsBox(a, b) || circleMeetsBox(b, a);
}

function settleOverlaps(scene, at) {
  const order = overlapScratch.order;
  order.length = 0;
  scene.planets.forEach((entry) => {
    entry.parts = planetParts(entry.p, at.get(entry.p.orbit.slug), entry.parts || {});
    entry.first = entry.p.orbit.slug === starMap.selected || entry.p.orbit.slug === mapMotion.pointed;
    order.push(entry);
  });
  order.sort((a, b) => (a.first - b.first) || (a.parts.y - b.parts.y));
  const behind = overlapScratch.behind;
  behind.clear();
  for (let i = 0; i < order.length; i += 1) {
    for (let j = i + 1; j < order.length; j += 1) {
      if (partsTouch(order[i].parts, order[j].parts)) behind.add(order[i]);
    }
  }
  order.forEach((entry) => {
    const hide = !entry.first && behind.has(entry);
    if (hide !== Boolean(entry.hidden)) {
      entry.hidden = hide;
      entry.group.classList.toggle("is-behind", hide);
    }
  });
}

function mapTick(now) {
  mapMotion.frame = 0;
  const onScreen = document.body.dataset.view === "horizon" && !horizonEl("starmap").hidden && !document.hidden;
  if (!onScreen || !motionAllowed()) {
    mapMotion.last = 0;
    return;
  }
  if (mapMotion.last && !mapMotion.paused && !mapMotion.held) mapMotion.clock += Math.min(0.1, (now - mapMotion.last) / 1000);
  mapMotion.last = now;
  stepSky(now);
  placeStarMap();
  mapMotion.frame = requestAnimationFrame(mapTick);
}

function startMapMotion() {
  if (!mapMotion.frame && motionAllowed()) mapMotion.frame = requestAnimationFrame(mapTick);
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) startMapMotion();
});

//: The shared paint for the map: gradients for a planet's body and shade, the Horizon's glow, and
//: the soft blur the accretion disk is drawn through, the same material as the notch's ring.
function starMapDefs() {
  const defs = svgEl("defs");
  const radial = (id, attrs, stops) => {
    const g = svgEl("radialGradient", { id, ...attrs });
    stops.forEach(([offset, cls]) => g.appendChild(svgEl("stop", { offset }, cls)));
    defs.appendChild(g);
  };
  radial("pn-planet", { cx: "0.38", cy: "0.34", r: "0.75" },
    [["0", "stop-planet-light"], ["0.55", "stop-planet-mid"], ["1", "stop-planet-dark"]]);
  radial("pn-shade", { cx: "0.32", cy: "0.3", r: "0.95" },
    [["0.5", "stop-clear"], ["1", "stop-shade"]]);
  // Each glow fades to its OWN colour at zero opacity. Fading to the near-black `stop-clear` mixed a
  // half-transparent dark brown on the way, invisible on the dark sky and a grey smudge round the
  // black hole on the light one. Only the planet's shade fades to black, as it should.
  radial("pn-halo", {}, [["0.55", "stop-halo"], ["1", "stop-halo-clear"]]);
  radial("pn-hole-glow", {}, [["0.3", "stop-hole-glow"], ["1", "stop-hole-glow-clear"]]);
  radial("pn-light", { cx: "0.34", cy: "0.28", r: "0.7" }, [["0", "stop-light"], ["1", "stop-light-clear"]]);
  ["violet", "teal", "rose"].forEach((tone) => radial(`pn-nebula-${tone}`, {},
    [["0", `stop-nebula-${tone}`], ["0.55", `stop-nebula-${tone}-mid`], ["1", `stop-nebula-${tone}-clear`]]));
  radial("pn-galaxy", {}, [["0", "stop-galaxy"], ["1", "stop-galaxy-clear"]]);
  const linear = (id, stops) => {
    const g = svgEl("linearGradient", { id, x1: "0", y1: "0", x2: "1", y2: "0" });
    stops.forEach(([offset, cls]) => g.appendChild(svgEl("stop", { offset }, cls)));
    defs.appendChild(g);
  };
  linear("pn-meteor", [["0", "stop-trail-clear"], ["1", "stop-trail"]]);
  linear("pn-comet-tail", [["0", "stop-trail-clear"], ["0.8", "stop-tail"], ["1", "stop-trail"]]);
  const blur = svgEl("filter", { id: "pn-soft", x: "-50%", y: "-50%", width: "200%", height: "200%" });
  blur.appendChild(svgEl("feGaussianBlur", { stdDeviation: "3.2" }));
  defs.appendChild(blur);
  return defs;
}

//: Which drawn element had focus, so a redraw can hand it back. `clearSvg` removes the focused
//: planet or entity, and without this a keyboard reader was dropped to <body> by their own Enter.
function focusedKey(svg) {
  const active = document.activeElement;
  return active && svg.contains(active) && active.dataset ? active.dataset.key || null : null;
}

function restoreFocus(svg, key) {
  if (!key) return;
  const again = [...svg.querySelectorAll("[data-key]")].find((el) => el.dataset.key === key);
  if (again) again.focus();
  return Boolean(again);
}

//: Where each turning thing on the map is in its loop, so a redraw can carry it over. `clearSvg`
//: throws the elements away and a looping CSS animation on a new element starts again from 0%: every
//: click snapped the moons back to their first angles and made the surfaces jump. Each element that
//: turns carries `data-phase`, a key that names the same thing across redraws (by orbit slug, never
//: by draw order), and its animations' clocks are read here before the redraw. Reading the clock,
//: rather than deriving a phase from the time, also keeps moons that were paused under the pointer.
function mapPhases(svg) {
  const phases = new Map();
  svg.querySelectorAll("[data-phase]").forEach((el) => {
    if (typeof el.getAnimations !== "function") return;
    phases.set(el.dataset.phase, el.getAnimations().map((anim) => anim.currentTime));
  });
  return phases;
}

function restorePhases(svg, phases) {
  if (!phases.size) return;
  svg.querySelectorAll("[data-phase]").forEach((el) => {
    const times = phases.get(el.dataset.phase);
    if (!times || typeof el.getAnimations !== "function") return;
    el.getAnimations().forEach((anim, i) => {
      if (typeof times[i] === "number") anim.currentTime = times[i];
    });
  });
}

// --- a sky worth looking at: planets, moons and weather, made from a seed ---------------------------
//
// Every planet is a world of its own kind, chosen and drawn from a seed of its orbit's name, so it
// is the same world each time the reader comes back and a different one from its neighbours: ocean
// and continents under drifting cloud, reef islands, dune seas, cracked lava, ice, banded giants,
// cratered rock, jungle, toxic haze. Moons are small irregular rocks, each its own shape, and keep
// their colour for what it means (copper summarised, grey not yet). Between them the sky has
// weather: meteors, now and then a shower, a comet crossing slowly, a rock tumbling past. All of it
// is SVG shapes and CSS motion; nothing is fetched and nothing costs more than a frame.

//: A small seeded generator (mulberry32): the same seed gives the same world.
function seededRandom(seed) {
  let a = Math.floor(seed * 4294967296) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PLANET_KINDS = {
  terran: { base: "#24537b", land: ["#4c7a3b", "#6b8b46", "#8a7b4c", "#3f6a33"], clouds: true, atmo: "#8fc4ff" },
  archipelago: { base: "#1e7c84", land: ["#dac99c", "#bba978"], reef: "#66c9be", clouds: true, atmo: "#9ee6ff" },
  desert: { base: "#c29056", land: ["#ddb67e", "#ad7e49", "#8e6236"] },
  lava: { base: "#2a1915", land: ["#3d2620", "#4a2d24"], glow: "#ff7b2f" },
  ice: { base: "#c5dbe8", land: ["#eef5f9", "#d9e8f1"], crack: "#85adc3", atmo: "#dff2ff" },
  gas: { base: "#c7a07a", bands: ["#a8795a", "#e1c6a0", "#8d5c43", "#d6b48c", "#b88a63"], storm: "#b0563a" },
  barren: { base: "#8a847f", crater: "#5d5853", rim: "#aba59f" },
  jungle: { base: "#2b5933", land: ["#3f7a3c", "#5a8f42", "#244a2a"], clouds: true, atmo: "#a8f0b0" },
  toxic: { base: "#8b993a", land: ["#b8c64a", "#a2b13b", "#6f7c2a"], atmo: "#e3ee76" },
  // The kinds exoplanet surveys name (NASA's planet types; The Planetary Society's field guide).
  ringed: { base: "#d8c399", bands: ["#c9ad7f", "#e6d4ae", "#b8996c", "#efe0bf"], rings: true },
  iceGiant: { base: "#3e6ec3", bands: ["#5886d6", "#33609e", "#4a7bcf"], storm: "#1d3777", atmo: "#8fb8ff" },
  hotJupiter: { base: "#d9663a", bands: ["#b8432a", "#f09a55", "#c9542f", "#e87f45"], atmo: "#ff9a55" },
  ocean: { base: "#1b4d8c", land: ["#2f6fb4", "#2a62a3"], clouds: true, atmo: "#8fc4ff" },
  eyeball: { base: "#dce9f1", land: ["#2d6ea8", "#6a8f4a", "#caa56b"], atmo: "#cfe6ff" },
  carbon: { base: "#1d1c21", land: ["#2b2a31", "#34323a"], glint: "#f4f7ff" },
  sulfur: { base: "#d8c048", land: ["#c6a738", "#e4d36a"], vent: "#5a1e12", halo: "#e0892f" },
  cloudy: { base: "#e1d0a4", bands: ["#cdb888", "#efe2c2", "#d8c496"], atmo: "#fff1c9" },
  red: { base: "#b25734", land: ["#7a3a24", "#94472c", "#c8764a"], crack: "#6a2c1a" },
  binary: { base: "#000000" },
};

function planetKind(seed) {
  const kinds = Object.keys(PLANET_KINDS);
  return kinds[Math.floor(seededRandom(seed)() * kinds.length)];
}

//: Each orbit's kind of world, varied across the map: orbits are taken in name order and one whose
//: seeded kind is already on the map takes the next unused one, so two neighbours are rarely the
//: same world while each stays the same world from visit to visit (for as long as the set of orbits
//: does not change).
function planetKinds(slugs) {
  const kinds = Object.keys(PLANET_KINDS);
  const used = new Set();
  const out = new Map();
  [...slugs].sort().forEach((slug) => {
    let at = kinds.indexOf(planetKind(stableHash(`planet:${slug}`)));
    for (let tries = 0; used.has(kinds[at]) && tries < kinds.length; tries += 1) at = (at + 1) % kinds.length;
    if (used.size >= kinds.length) used.clear();
    used.add(kinds[at]);
    out.set(slug, kinds[at]);
  });
  return out;
}

//: A closed, softly irregular outline around (cx, cy): a continent, an island, a rock.
function blobPath(cx, cy, radius, rnd, points = 9, rough = 0.45) {
  const pts = [];
  for (let i = 0; i < points; i += 1) {
    const a = (i / points) * Math.PI * 2;
    const r = radius * (1 - rough / 2 + rnd() * rough);
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  let d = `M ${mid(pts[pts.length - 1], pts[0]).map((v) => v.toFixed(2)).join(" ")}`;
  pts.forEach((p, i) => {
    const m = mid(p, pts[(i + 1) % pts.length]);
    d += ` Q ${p[0].toFixed(2)} ${p[1].toFixed(2)} ${m[0].toFixed(2)} ${m[1].toFixed(2)}`;
  });
  return `${d} Z`;
}

//: One period of a planet's surface, 2r wide, drawn three times side by side so sliding it by 2r
//: loops without a seam. Returns the sliding layer and, for cloudy worlds, a faster cloud layer.
function planetSurface(r, seed, chosen = null) {
  const kind = chosen || planetKind(seed);
  const paint = PLANET_KINDS[kind];
  const rnd = seededRandom(seed + 0.5);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const tile = [];
  const add = (tag, attrs) => tile.push([tag, attrs]);
  const x = () => -r + rnd() * 2 * r;
  const y = (spread = 0.8) => (rnd() * 2 - 1) * r * spread;
  if (kind === "terran" || kind === "jungle" || kind === "toxic") {
    const count = kind === "terran" ? 4 + Math.floor(rnd() * 3) : 6 + Math.floor(rnd() * 4);
    for (let i = 0; i < count; i += 1) {
      add("path", { d: blobPath(x(), y(0.7), r * (0.18 + rnd() * 0.32), rnd, 10, 0.6), fill: pick(paint.land) });
    }
    for (let i = 0; i < 5; i += 1) add("path", { d: blobPath(x(), y(0.8), r * (0.04 + rnd() * 0.07), rnd, 6), fill: pick(paint.land) });
  } else if (kind === "archipelago") {
    for (let i = 0; i < 12 + Math.floor(rnd() * 6); i += 1) {
      const cx = x();
      const cy = y(0.8);
      const size = r * (0.04 + rnd() * 0.1);
      add("path", { d: blobPath(cx, cy, size * 1.7, rnd, 8), fill: paint.reef, opacity: 0.55 });
      add("path", { d: blobPath(cx, cy, size, rnd, 8), fill: pick(paint.land) });
    }
  } else if (kind === "desert") {
    for (let i = 0; i < 7; i += 1) {
      const band = -r + ((i + rnd() * 0.5) / 7) * 2 * r;
      const amp = r * (0.03 + rnd() * 0.05);
      let d = `M ${-r} ${band.toFixed(2)}`;
      for (let k = 1; k <= 8; k += 1) {
        d += ` Q ${(-r + (k - 0.5) * r / 4).toFixed(2)} ${(band + (k % 2 ? amp : -amp)).toFixed(2)} ${(-r + k * r / 4).toFixed(2)} ${band.toFixed(2)}`;
      }
      add("path", { d, fill: "none", stroke: pick(paint.land), "stroke-width": (r * (0.05 + rnd() * 0.08)).toFixed(2), opacity: 0.7 });
    }
    for (let i = 0; i < 3; i += 1) add("path", { d: blobPath(x(), y(0.6), r * (0.08 + rnd() * 0.1), rnd), fill: paint.land[2], opacity: 0.6 });
  } else if (kind === "lava") {
    for (let i = 0; i < 6; i += 1) add("path", { d: blobPath(x(), y(0.8), r * (0.15 + rnd() * 0.25), rnd, 9, 0.6), fill: pick(paint.land) });
    for (let i = 0; i < 6; i += 1) {
      let px = x();
      let py = y(0.8);
      let d = `M ${px.toFixed(2)} ${py.toFixed(2)}`;
      for (let k = 0; k < 4; k += 1) {
        px += (rnd() - 0.3) * r * 0.35;
        py += (rnd() - 0.5) * r * 0.35;
        d += ` L ${px.toFixed(2)} ${py.toFixed(2)}`;
      }
      add("path", { d, fill: "none", stroke: paint.glow, "stroke-width": (r * 0.1).toFixed(2), opacity: 0.22, "stroke-linecap": "round" });
      add("path", { d, fill: "none", stroke: paint.glow, "stroke-width": (r * 0.03).toFixed(2), "stroke-linecap": "round" });
    }
  } else if (kind === "ice") {
    for (let i = 0; i < 6; i += 1) add("path", { d: blobPath(x(), y(0.8), r * (0.15 + rnd() * 0.25), rnd), fill: pick(paint.land), opacity: 0.8 });
    for (let i = 0; i < 7; i += 1) {
      const x1 = x();
      const y1 = y(0.8);
      add("path", { d: `M ${x1.toFixed(2)} ${y1.toFixed(2)} L ${(x1 + (rnd() - 0.5) * r).toFixed(2)} ${(y1 + (rnd() - 0.5) * r * 0.6).toFixed(2)}`,
        fill: "none", stroke: paint.crack, "stroke-width": (r * 0.025).toFixed(2), opacity: 0.8 });
    }
  } else if (kind === "gas") {
    let top = -r;
    while (top < r) {
      const h = r * (0.08 + rnd() * 0.22);
      add("rect", { x: -r, y: top.toFixed(2), width: 2 * r, height: h.toFixed(2), fill: pick(paint.bands), opacity: 0.85 });
      top += h;
    }
    add("ellipse", { cx: x().toFixed(2), cy: (y(0.5)).toFixed(2), rx: (r * 0.22).toFixed(2), ry: (r * 0.12).toFixed(2), fill: paint.storm, opacity: 0.85 });
  } else if (kind === "barren") {
    for (let i = 0; i < 9 + Math.floor(rnd() * 6); i += 1) {
      const size = r * (0.05 + rnd() * 0.16);
      add("circle", { cx: x().toFixed(2), cy: y(0.85).toFixed(2), r: size.toFixed(2), fill: paint.crater, stroke: paint.rim,
        "stroke-width": (size * 0.25).toFixed(2), opacity: 0.8 });
    }
  }
  if (kind === "ringed" || kind === "iceGiant" || kind === "hotJupiter" || kind === "cloudy") {
    let top = -r;
    const wavy = kind === "cloudy";
    while (top < r) {
      const h = r * (kind === "iceGiant" ? 0.18 + rnd() * 0.3 : 0.08 + rnd() * 0.2);
      if (wavy) {
        let d = `M ${-r} ${(top + h / 2).toFixed(2)}`;
        for (let k = 1; k <= 6; k += 1) {
          d += ` Q ${(-r + (k - 0.5) * r / 3).toFixed(2)} ${(top + h / 2 + (k % 2 ? h : -h) * 0.6).toFixed(2)} ${(-r + k * r / 3).toFixed(2)} ${(top + h / 2).toFixed(2)}`;
        }
        add("path", { d, fill: "none", stroke: pick(paint.bands), "stroke-width": (h * 0.9).toFixed(2), opacity: 0.7 });
      } else {
        add("rect", { x: -r, y: top.toFixed(2), width: 2 * r, height: h.toFixed(2), fill: pick(paint.bands),
          opacity: kind === "iceGiant" ? 0.5 : 0.85 });
      }
      top += h;
    }
    if (paint.storm) {
      add("ellipse", { cx: x().toFixed(2), cy: y(0.4).toFixed(2), rx: (r * 0.2).toFixed(2), ry: (r * 0.1).toFixed(2), fill: paint.storm, opacity: 0.8 });
    }
  } else if (kind === "ocean") {
    for (let i = 0; i < 8; i += 1) {
      const band = y(0.9);
      const amp = r * (0.05 + rnd() * 0.1);
      let d = `M ${-r} ${band.toFixed(2)}`;
      for (let k = 1; k <= 4; k += 1) {
        d += ` Q ${(-r + (k - 0.5) * r / 2).toFixed(2)} ${(band + (k % 2 ? amp : -amp)).toFixed(2)} ${(-r + k * r / 2).toFixed(2)} ${band.toFixed(2)}`;
      }
      add("path", { d, fill: "none", stroke: pick(paint.land), "stroke-width": (r * 0.04).toFixed(2), opacity: 0.8 });
    }
  } else if (kind === "carbon") {
    for (let i = 0; i < 6; i += 1) add("path", { d: blobPath(x(), y(0.8), r * (0.15 + rnd() * 0.25), rnd), fill: pick(paint.land) });
    for (let i = 0; i < 18; i += 1) {
      add("circle", { cx: x().toFixed(2), cy: y(0.9).toFixed(2), r: (r * (0.012 + rnd() * 0.02)).toFixed(2), fill: paint.glint,
        opacity: (0.5 + rnd() * 0.5).toFixed(2) });
    }
  } else if (kind === "sulfur") {
    for (let i = 0; i < 5; i += 1) add("path", { d: blobPath(x(), y(0.8), r * (0.15 + rnd() * 0.2), rnd), fill: pick(paint.land), opacity: 0.8 });
    for (let i = 0; i < 7; i += 1) {
      const cx = x();
      const cy = y(0.8);
      const size = r * (0.04 + rnd() * 0.08);
      add("circle", { cx: cx.toFixed(2), cy: cy.toFixed(2), r: (size * 2.2).toFixed(2), fill: paint.halo, opacity: 0.35 });
      add("circle", { cx: cx.toFixed(2), cy: cy.toFixed(2), r: size.toFixed(2), fill: paint.vent });
    }
  } else if (kind === "red") {
    for (let i = 0; i < 5; i += 1) add("path", { d: blobPath(x(), y(0.7), r * (0.12 + rnd() * 0.22), rnd, 9, 0.6), fill: pick(paint.land), opacity: 0.8 });
    const cy = y(0.3);
    add("path", { d: `M ${(-r * 0.6).toFixed(2)} ${cy.toFixed(2)} Q 0 ${(cy + r * 0.12).toFixed(2)} ${(r * 0.55).toFixed(2)} ${(cy - r * 0.05).toFixed(2)}`,
      fill: "none", stroke: paint.crack, "stroke-width": (r * 0.05).toFixed(2), opacity: 0.8, "stroke-linecap": "round" });
  }
  const layer = (items) => {
    const g = svgEl("g");
    [-2 * r, 0, 2 * r].forEach((shift) => {
      const copy = svgEl("g", { transform: `translate(${shift.toFixed(2)} 0)` });
      items.forEach(([tag, attrs]) => copy.appendChild(svgEl(tag, attrs)));
      g.appendChild(copy);
    });
    return g;
  };
  const surface = layer(tile);
  let clouds = null;
  if (paint.clouds) {
    const puffs = [];
    for (let i = 0; i < 6; i += 1) {
      puffs.push(["ellipse", { cx: x().toFixed(2), cy: y(0.75).toFixed(2), rx: (r * (0.2 + rnd() * 0.3)).toFixed(2),
        ry: (r * (0.05 + rnd() * 0.06)).toFixed(2), fill: "#ffffff", opacity: (0.25 + rnd() * 0.25).toFixed(2) }]);
    }
    clouds = layer(puffs);
  }
  // Rings: always on a ringed giant, often on the other giants, now and then on anything barren.
  const ringed = kind === "ringed" || ((kind === "gas" || kind === "iceGiant") && rnd() < 0.5)
    || ((kind === "barren" || kind === "ice") && rnd() < 0.15);
  return { kind, paint, surface, clouds, ringed, tilt: -12 - rnd() * 20, ringSeed: rnd(), spin: 40 + rnd() * 50 };
}

//: A tidally locked world: one face always to the light, a warm eye of sea and shore there and ice
//: everywhere else. It does not turn, so it is drawn still.
function eyeballFace(r, paint) {
  const g = svgEl("g");
  const cx = -r * 0.28;
  const cy = -r * 0.22;
  g.appendChild(svgEl("circle", { cx, cy, r: r * 0.62, fill: paint.land[2], opacity: 0.8 }));
  g.appendChild(svgEl("circle", { cx, cy, r: r * 0.5, fill: paint.land[1] }));
  g.appendChild(svgEl("circle", { cx, cy, r: r * 0.36, fill: paint.land[0] }));
  return g;
}

//: Rings round a planet, tilted: the far half is drawn behind the body and the near half over it,
//: so the planet sits inside them.
function planetRings(r, tilt, seed) {
  const rnd = seededRandom(seed);
  const bands = [];
  let inner = r * (1.3 + rnd() * 0.15);
  const count = 3 + Math.floor(rnd() * 3);
  for (let i = 0; i < count; i += 1) {
    const width = r * (0.08 + rnd() * 0.16);
    bands.push({ rx: inner + width / 2, width, opacity: 0.25 + rnd() * 0.45, tone: rnd() });
    inner += width + r * (rnd() < 0.3 ? 0.08 : 0.015);
  }
  const make = (half) => {
    const g = svgEl("g", { transform: `rotate(${tilt.toFixed(1)})` }, `map-ring-half is-${half}`);
    bands.forEach((band) => {
      const ry = band.rx * 0.26;
      // The near half is the arc below the centre line, the far half the arc above it.
      const sweep = half === "near" ? 0 : 1;
      g.appendChild(svgEl("path", {
        d: `M ${(-band.rx).toFixed(2)} 0 A ${band.rx.toFixed(2)} ${ry.toFixed(2)} 0 0 ${sweep} ${band.rx.toFixed(2)} 0`,
        fill: "none", "stroke-width": (band.width * 0.9).toFixed(2), opacity: band.opacity.toFixed(2),
      }, band.tone < 0.5 ? "map-planet-ring" : "map-planet-ring is-light"));
    });
    return g;
  };
  return { far: make("far"), near: make("near") };
}

//: A moon: a small irregular rock, its own shape from its own seed.
function moonBody(x, y, seed, cls) {
  const rnd = seededRandom(seed);
  return svgEl("path", { d: blobPath(x, y, 2 + rnd() * 0.9, rnd, 7, 0.5) }, cls);
}

// --- weather on the map ------------------------------------------------------------------------------

const skyWeather = { timer: 0, lastShower: 0, lastComet: 0, lastRock: 0 };

function skyLayer() {
  const layer = starMap.world && starMap.world.querySelector(".map-sky");
  return layer && layer.isConnected ? layer : null;
}

function skyOnScreen() {
  return document.body.dataset.view === "horizon" && !horizonEl("starmap").hidden && !document.hidden && motionAllowed();
}

//: One sky event, travelling from where it starts by (dx, dy) over `seconds`, then removed. Moved
//: by the map's own frame loop (`stepSky`), not by a CSS animation: a keyframe animation started on
//: an SVG element, with its travel in custom properties, cost WebKit a style pass over the whole map
//: each time a meteor appeared, and the orbit hitched every ten seconds or so, as often as meteors.
const skyActive = [];

function skyTraveller(cls, x, y, angle, dx, dy, seconds, build) {
  const layer = skyLayer();
  if (!layer) return;
  const outer = svgEl("g", { opacity: "0" }, cls);
  build(outer);
  layer.appendChild(outer);
  skyActive.push({
    outer, x, y, angle, dx, dy, t0: performance.now(), ms: seconds * 1000,
    streak: cls === "map-meteor", spin: outer.querySelector(".map-rock-spin"), kind: cls,
    // What the fine sky needs to draw it: a meteor's length, a rock's size and seed.
    len: Number(outer.querySelector("rect")?.getAttribute("width")) || 0, seed: Math.random(),
  });
}

function stepSky(now) {
  for (let i = skyActive.length - 1; i >= 0; i -= 1) {
    const item = skyActive[i];
    const u = Math.min(1, (now - item.t0) / item.ms);
    if (!item.outer.isConnected || u >= 1) {
      item.outer.remove();
      skyActive.splice(i, 1);
      continue;
    }
    // A meteor rushes and fades out; a comet or a rock drifts in, crosses and fades out.
    const e = item.streak ? 1 - (1 - u) * (1 - u) : u;
    const fade = item.streak
      ? (u < 0.15 ? u / 0.15 : 1 - (u - 0.15) / 0.85)
      : (u < 0.08 ? u / 0.08 : u > 0.92 ? (1 - u) / 0.08 : 1);
    item.cx = item.x + item.dx * e;
    item.cy = item.y + item.dy * e;
    item.fade = fade;
    item.outer.setAttribute("transform",
      `translate(${item.cx.toFixed(1)} ${item.cy.toFixed(1)}) rotate(${item.angle.toFixed(1)})`);
    item.outer.setAttribute("opacity", fade.toFixed(2));
    if (item.spin) item.spin.setAttribute("transform", `rotate(${((now - item.t0) / 25) % 360})`);
  }
}

function skyMeteor(from) {
  const angle = from ? from.angle + (Math.random() - 0.5) * 14 : 150 + Math.random() * 40;
  const rad = (angle * Math.PI) / 180;
  const len = 50 + Math.random() * 70;
  const travel = 160 + Math.random() * 160;
  const x = from ? from.x + (Math.random() - 0.5) * 120 : 100 + Math.random() * 800;
  const y = from ? from.y + (Math.random() - 0.5) * 80 : 40 + Math.random() * 300;
  skyTraveller("map-meteor", x, y, angle, Math.cos(rad) * travel, Math.sin(rad) * travel, 0.7 + Math.random() * 0.6,
    (g) => g.appendChild(svgEl("rect", { x: -len, y: -0.7, width: len, height: 1.4, rx: 0.7, fill: "url(#pn-meteor)" })));
}

function skyShower() {
  const radiant = { x: 150 + Math.random() * 700, y: 30 + Math.random() * 160, angle: 140 + Math.random() * 60 };
  const count = 6 + Math.floor(Math.random() * 7);
  for (let i = 0; i < count; i += 1) setTimeout(() => skyMeteor(radiant), i * (150 + Math.random() * 350));
}

function skyComet() {
  const fromLeft = Math.random() < 0.5;
  const x = fromLeft ? -80 : 1080;
  const y = 60 + Math.random() * 400;
  const dx = (fromLeft ? 1 : -1) * (1100 + Math.random() * 200);
  const dy = (Math.random() - 0.5) * 300;
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  skyTraveller("map-comet", x, y, angle, dx, dy, 28 + Math.random() * 18, (g) => {
    g.appendChild(svgEl("rect", { x: -140, y: -2.2, width: 140, height: 4.4, rx: 2.2, fill: "url(#pn-comet-tail)" }));
    g.appendChild(svgEl("circle", { r: 6 }, "map-comet-glow"));
    g.appendChild(svgEl("circle", { r: 2.4 }, "map-comet-head"));
  });
}

function skyRock() {
  const fromLeft = Math.random() < 0.5;
  const x = fromLeft ? -20 : 1020;
  const y = 40 + Math.random() * 560;
  const dx = (fromLeft ? 1 : -1) * 1060;
  const dy = (Math.random() - 0.5) * 200;
  const rnd = seededRandom(Math.random());
  skyTraveller("map-rock", x, y, 0, dx, dy, 40 + Math.random() * 25, (g) => {
    const spin = svgEl("g", {}, "map-rock-spin");
    spin.appendChild(svgEl("path", { d: blobPath(0, 0, 2.5 + rnd() * 2.5, rnd, 7, 0.7) }, "map-rock-body"));
    g.appendChild(spin);
  });
}

//: How often things happen: rare while the reader works, often while the map is resting.
function skyTempo() {
  return ambient.on
    ? { meteor: [2500, 6000], shower: 60000, comet: 90000, rock: 45000 }
    : { meteor: [7000, 18000], shower: 240000, comet: 300000, rock: 150000 };
}

//: How often each kind of sky event comes, from the map's settings: a rate against the usual pace,
//: 0 for never.
const SKY_LEVELS = { off: 0, rare: 0.4, normal: 1, often: 2.5 };

function skyRate(kind) {
  const level = ((starMap.settings || MAP_SETTINGS_DEFAULT).events || {})[kind];
  return SKY_LEVELS[level] ?? 1;
}

function skyTick() {
  const tempo = skyTempo();
  if (skyOnScreen() && skyLayer()) {
    const now = Date.now();
    if (skyRate("meteor") > 0) skyMeteor();
    const due = (kind, last) => skyRate(kind) > 0
      && now - last > (tempo[kind] / skyRate(kind)) * (0.7 + Math.random() * 0.6);
    if (due("shower", skyWeather.lastShower)) {
      skyWeather.lastShower = now;
      skyShower();
    }
    if (due("comet", skyWeather.lastComet)) {
      skyWeather.lastComet = now;
      skyComet();
    }
    if (due("rock", skyWeather.lastRock)) {
      skyWeather.lastRock = now;
      skyRock();
    }
  }
  // The meteors set the tick's pace; with them off the tick keeps the usual pace for the others.
  const [lo, hi] = tempo.meteor;
  skyWeather.timer = setTimeout(skyTick, (lo + Math.random() * (hi - lo)) / (skyRate("meteor") || 1));
}

function initSkyWeather() {
  const start = Date.now();
  // The first comet and rock come a little while in, not on the first frame.
  skyWeather.lastShower = start;
  skyWeather.lastComet = start - 200000;
  skyWeather.lastRock = start - 100000;
  skyWeather.timer = setTimeout(skyTick, 4000);
}

// --- resting: the map as a living wallpaper -----------------------------------------------------------
//
// After a while untouched on the star map, the interface steps aside: the map fills the window,
// the camera drifts slowly between wide views, the weather comes more often, and a quiet clock
// sits in a corner. Any movement or key brings everything back. It never starts by itself while
// something is running, because resting hides the Stop that run's reader may need (invariant 47);
// the Rest button can still start it. With reduced motion it is a still sky and a clock.

const ambient = { on: false, lastInput: Date.now(), tour: 0, enteredAt: null, still: 0, since: 0, full: null,
  clock: 0, notes: [], noteAt: 0, noteTimer: 0 };

//: The one kind of request the workspace may make of the desktop shell: its own window's frame
//: (capabilities/workspace-drag.json). In a browser there is no shell and this returns null.
function shellWindow(command, args = {}) {
  const ipc = window.__TAURI_INTERNALS__;
  if (!isDesktopShell() || !ipc || typeof ipc.invoke !== "function") return null;
  return Promise.resolve(ipc.invoke(`plugin:window|${command}`, args)).catch(() => null);
}

//: Resting fills the screen, and leaving puts the window back as it was. In the desktop app that
//: is macOS's simple full screen: no new Space and no slide, so the map just grows to the edges,
//: and the frame is restored on the way out. A browser only allows full screen from a press, so an
//: idle rest there stays inside the window; the Rest button still takes the whole screen.
function restFillScreen(fromPress) {
  const shell = shellWindow("set_simple_fullscreen", { value: true });
  if (shell) {
    ambient.full = "shell";
    return;
  }
  const root = document.documentElement;
  if (fromPress && root.requestFullscreen && !document.fullscreenElement) {
    root.requestFullscreen().then(() => { ambient.full = "browser"; }).catch(() => {});
  }
}

function restLeaveScreen() {
  if (ambient.full === "shell") shellWindow("set_simple_fullscreen", { value: false });
  if (ambient.full === "browser" && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  ambient.full = null;
}
const AMBIENT_IDLE_KEY = "penumbra-rest-minutes";

function restMinutes() {
  const stored = Number(readStored(AMBIENT_IDLE_KEY));
  return Number.isFinite(stored) && stored >= 0 && readStored(AMBIENT_IDLE_KEY) !== null ? stored : 5;
}

//: Whether the idle rest should start now. Only while this window is the one the reader is using:
//: `document.hidden` stays false for a window behind another app, and time spent working in that
//: other app counted as idle here, so after the rest delay the map went full screen and the shell,
//: giving the resting window the keyboard, pulled Penumbra in front of whatever the reader was doing.
function restDue(now = Date.now()) {
  const minutes = restMinutes();
  if (ambient.on || !minutes || document.hidden || !document.hasFocus() || somethingRunning()) return false;
  return now - ambient.lastInput >= minutes * 60000;
}

function somethingRunning() {
  const distil = distilWatch.status && distilWatch.status.running;
  return activeRuns.size > 0 || Boolean(distil) || document.querySelector(".intake-strip:not([hidden])") !== null;
}


function paintAmbientClock() {
  const box = document.getElementById("ambient-clock");
  if (!box) return;
  const now = new Date();
  box.querySelector(".ambient-time").textContent = now.toLocaleTimeString(uiLang(), { hour: "2-digit", minute: "2-digit", hour12: false });
  box.querySelector(".ambient-date").textContent = now.toLocaleDateString(uiLang(), { month: "long", day: "numeric", weekday: "long" });
}

//: A summary cut into pages that each fit the note's column (about eight lines), at sentence
//: boundaries, measured in width with a CJK character counting as two. Most summaries are one page;
//: a long one is read a page at a time rather than cut short.
const REST_PAGE_UNITS = 440;

function textUnits(text) {
  let units = 0;
  for (const ch of text) units += /[\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(ch) ? 2 : 1;
  return units;
}

function notePages(summary) {
  const text = String(summary || "").replace(/\s+/g, " ").trim();
  if (!text) return [];
  const sentences = text.match(/[^\u3002\uff01\uff1f.!?]+[\u3002\uff01\uff1f.!?]*\s*/g) || [text];
  const pages = [];
  let page = "";
  sentences.forEach((sentence) => {
    if (page && textUnits(page + sentence) > REST_PAGE_UNITS) {
      pages.push(page.trim());
      page = "";
    }
    page += sentence;
  });
  if (page.trim()) pages.push(page.trim());
  return pages;
}

//: How long a page stays: long enough to read it at an easy pace (about 6 CJK characters or 4
//: words a second, plus a little), never under 8 seconds or over 30. A slower pace held a long
//: note on screen for most of a minute, which felt stuck.
function pageDwell(page) {
  const cjk = (page.match(/[\u2e80-\u9fff\uac00-\ud7af]/g) || []).length;
  const words = page.replace(/[\u2e80-\u9fff\uac00-\ud7af]/g, " ").split(/\s+/).filter(Boolean).length;
  const seconds = (cjk / 6 + words / 4) * 1.15;
  return Math.min(30000, Math.max(8000, seconds * 1000));
}

//: Something the reader kept, brought back while the map rests: a capture picked at random from
//: those already summarised, read in two layers. At a glance, whether it is new or old, where it
//: lives and its title; for a reader who stays, its whole summary and what it talks about, a page
//: at a time, each page held for as long as it takes to read. Read from the index; no model call.
function showAmbientNote() {
  const box = document.getElementById("ambient-note");
  if (!box || !ambient.notes.length || !ambient.on) return;
  const node = ambient.notes[ambient.noteAt % ambient.notes.length];
  ambient.noteAt += 1;
  const pages = notePages(node.summary);
  const fresh = Date.now() / 1000 - (node.created_at || 0) < 7 * 86400;
  const orbit = (node.orbits || [])[0];
  const where = orbit ? orbitTitles.get(orbit.orbit_id) || "" : "";
  const kicker = [fresh ? t("rest.new", "New to you") : t("rest.old", "From your past"),
    where ? t("rest.from", `from ${where}`, { name: where }) : "", relativeTime(node.created_at)]
    .filter(Boolean).join(" \u00b7 ");
  const names = (node.entities || []).slice(0, 4);
  const paint = (index) => {
    if (!ambient.on) return;
    box.classList.remove("is-shown");
    setTimeout(() => {
      const body = [elt("div", "ambient-note-kicker", kicker), elt("div", "ambient-note-title", node.title || ""),
        elt("p", "ambient-note-body", pages[index] || "")];
      // What it talks about, as copper chips that wrap to a second line rather than run off the
      // column: the colour says what they are, so no label is needed.
      if (names.length) {
        const row = elt("div", "ambient-note-names");
        names.forEach((name) => row.appendChild(elt("span", "ambient-note-name", name)));
        body.push(row);
      }
      if (pages.length > 1) {
        const dots = elt("div", "ambient-note-pages");
        pages.forEach((_, n) => dots.appendChild(elt("span", n === index ? "ambient-note-dot is-now" : "ambient-note-dot")));
        body.push(dots);
      }
      box.replaceChildren(...body);
      box.classList.add("is-shown");
    }, motionAllowed() ? 700 : 0);
    ambient.noteTimer = setTimeout(() => (index + 1 < pages.length ? paint(index + 1) : showAmbientNote()),
      pageDwell(pages[index] || "") + 700);
  };
  paint(0);
}

async function loadAmbientNotes() {
  let got;
  try {
    got = await api("/horizon?limit=200&state=ready");
  } catch {
    return;
  }
  const kept = (got.nodes || []).filter((n) => n.summary && n.title);
  for (let i = kept.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [kept[i], kept[j]] = [kept[j], kept[i]];
  }
  ambient.notes = kept;
  ambient.noteAt = 0;
  if (ambient.on) showAmbientNote();
}

function ambientTourStep() {
  if (!ambient.on || !motionAllowed()) return;
  const home = mapHome();
  const wide = Math.random() < 0.45;
  const target = wide
    ? { ...home, k: home.k * (0.95 + Math.random() * 0.15) }
    : { x: 250 + Math.random() * 500, y: 160 + Math.random() * 320, k: home.k * (1.3 + Math.random() * 0.8) };
  mapCamera.home = false;
  animateCamera(target, 9000);
  ambient.tour = setTimeout(ambientTourStep, 16000 + Math.random() * 8000);
}

function enterAmbient({ fromPress = false } = {}) {
  if (ambient.on || document.body.dataset.view !== "horizon" || viewMode("horizon") !== "map") return;
  ambient.on = true;
  ambient.enteredAt = null;
  ambient.since = Date.now();
  restFillScreen(fromPress);
  closeMapFocus();
  // The sky, the time, and something kept: no labels, no controls, no instructions.
  document.body.classList.add("is-ambient");
  const clock = elt("div", "ambient-clock");
  clock.id = "ambient-clock";
  clock.setAttribute("aria-hidden", "true");
  clock.appendChild(elt("div", "ambient-time", ""));
  clock.appendChild(elt("div", "ambient-date", ""));
  document.body.appendChild(clock);
  // The note sits opposite the clock, bottom right, so the middle of the sky stays clear; a faint
  // floor of shade under both keeps them readable when a comet or a nebula passes behind.
  const scrim = elt("div", "ambient-scrim");
  scrim.id = "ambient-scrim";
  const note = elt("div", "ambient-note");
  note.id = "ambient-note";
  note.setAttribute("aria-hidden", "true");
  document.body.appendChild(scrim);
  document.body.appendChild(note);
  paintAmbientClock();
  ambient.clock = setInterval(paintAmbientClock, 15000);
  void loadAmbientNotes();
  ambient.still = setTimeout(() => document.body.classList.add("is-ambient-still"), 3000);
  clearTimeout(skyWeather.timer);
  skyWeather.timer = setTimeout(skyTick, 1500);
  ambient.tour = setTimeout(ambientTourStep, 2500);
}

function exitAmbient() {
  if (!ambient.on) return;
  ambient.on = false;
  clearTimeout(ambient.tour);
  clearTimeout(ambient.still);
  clearInterval(ambient.clock);
  clearTimeout(ambient.noteTimer);
  ["ambient-clock", "ambient-note", "ambient-scrim"].forEach((id) => document.getElementById(id)?.remove());
  document.body.classList.remove("is-ambient", "is-ambient-still");
  restLeaveScreen();
  cameraHome();
}

function initAmbient() {
  // The desktop shell calls this when the pointer moves while the map rests full screen: the
  // borderless window gets no pointer events of its own there.
  window.penumbraWake = () => {
    ambient.lastInput = Date.now();
    if (ambient.on && Date.now() - ambient.since > 600) exitAmbient();
  };
  const woke = (event) => {
    ambient.lastInput = Date.now();
    if (!ambient.on) return;
    // The window growing to the screen moves the pointer within it for a moment; that is not
    // someone coming back. Anything after that, even a small nudge, is: resting that took a
    // determined push to leave felt stuck.
    if (event.type === "pointermove" && Date.now() - ambient.since < 600) {
      ambient.enteredAt = { x: event.clientX, y: event.clientY };
      return;
    }
    if (event.type === "pointermove" && ambient.enteredAt
      && Math.hypot(event.clientX - ambient.enteredAt.x, event.clientY - ambient.enteredAt.y) < 3) return;
    event.preventDefault?.();
    exitAmbient();
  };
  ["pointermove", "pointerdown", "keydown", "wheel"].forEach((type) =>
    document.addEventListener(type, woke, { capture: true, passive: type !== "keydown" && type !== "pointerdown" }));
  setInterval(() => {
    if (restDue()) enterAmbient();
  }, 10000);
  // Coming back to the window is input too: the idle clock starts from the return, not from the
  // last key pressed before the reader went to another app.
  window.addEventListener("focus", () => { ambient.lastInput = Date.now(); });
  horizonEl("map-rest").addEventListener("click", (event) => {
    event.stopPropagation();
    ambient.lastInput = Date.now();
    enterAmbient({ fromPress: true });
  });
  // Leaving the browser's full screen (Escape) is leaving the rest too.
  document.addEventListener("fullscreenchange", () => {
    if (ambient.on && ambient.full === "browser" && !document.fullscreenElement) {
      ambient.full = null;
      exitAmbient();
    }
  });
}

//: The deep sky behind everything: soft nebulae, a far galaxy or two and a few double stars, fixed
//: per position like the star field. Gradients only, no blur filter, so the camera can move over
//: them every frame without re-rasterising anything.
function deepSky() {
  const deep = svgEl("g", { "aria-hidden": "true" }, "map-deep");
  const tones = ["violet", "teal", "rose"];
  for (let i = 0; i < 4; i += 1) {
    const h = (key) => stableHash(`neb${key}${i}`);
    deep.appendChild(svgEl("ellipse", {
      cx: (h("x") * 1000).toFixed(1), cy: (h("y") * 640).toFixed(1),
      rx: (140 + h("w") * 180).toFixed(1), ry: (70 + h("h") * 110).toFixed(1),
      transform: `rotate(${(h("a") * 180).toFixed(1)} ${(h("x") * 1000).toFixed(1)} ${(h("y") * 640).toFixed(1)})`,
      fill: `url(#pn-nebula-${tones[Math.floor(h("tone") * tones.length)]})`,
    }, "map-nebula"));
  }
  for (let i = 0; i < 2; i += 1) {
    const h = (key) => stableHash(`gal${key}${i}`);
    const cx = (80 + h("x") * 840).toFixed(1);
    const cy = (50 + h("y") * 540).toFixed(1);
    const galaxy = svgEl("g", { transform: `translate(${cx} ${cy}) rotate(${(h("a") * 180).toFixed(1)})` }, "map-galaxy");
    galaxy.appendChild(svgEl("ellipse", { rx: 22 + h("w") * 14, ry: 5 + h("h") * 4, fill: "url(#pn-galaxy)" }));
    galaxy.appendChild(svgEl("circle", { r: 1.3 }, "map-galaxy-core"));
    deep.appendChild(galaxy);
  }
  for (let i = 0; i < 6; i += 1) {
    const h = (key) => stableHash(`dbl${key}${i}`);
    const x = h("x") * 1000;
    const y = h("y") * 640;
    const a = h("a") * Math.PI * 2;
    const pair = svgEl("g", {}, "map-double");
    pair.dataset.phase = `double:${i}`;
    pair.style.animationDelay = `${(h("d") * 5).toFixed(2)}s`;
    pair.appendChild(svgEl("circle", { cx: x.toFixed(1), cy: y.toFixed(1), r: 1.3 }, "map-double-star"));
    pair.appendChild(svgEl("circle", { cx: (x + Math.cos(a) * 3.4).toFixed(1), cy: (y + Math.sin(a) * 3.4).toFixed(1), r: 0.9 },
      "map-double-star is-companion"));
    deep.appendChild(pair);
  }
  return deep;
}

//: One world into `parent`, centred on its origin: its atmosphere, body, turning surface and cloud,
//: caps, light and shade, and, if it has them, rings split round it.
//: `phaseKey` names this world across redraws, so its turning surface keeps its place (`mapPhases`).
function drawWorld(host, r, terrain, clipId, phaseKey = "") {
  // Everything drawn for the world sits in one group, which the fine sky hides: there the world is
  // drawn as a lit sphere instead (`skyWorlds`), and only its label, selection and targets stay.
  const parent = svgEl("g", {}, "map-world-art");
  host.appendChild(parent);
  const rings = terrain.ringed ? planetRings(r, terrain.tilt, terrain.ringSeed) : null;
  if (rings) parent.appendChild(rings.far);
  const clip = svgEl("clipPath", { id: clipId });
  clip.appendChild(svgEl("circle", { r }));
  parent.appendChild(clip);
  if (terrain.paint.atmo) {
    parent.appendChild(svgEl("circle", { r: r + 1.6, fill: "none", stroke: terrain.paint.atmo }, "map-planet-atmo"));
  }
  parent.appendChild(svgEl("circle", { r, fill: terrain.paint.base }, "map-planet-body"));
  const surface = svgEl("g", { "clip-path": `url(#${clipId})` });
  if (terrain.kind === "eyeball") {
    surface.appendChild(eyeballFace(r, terrain.paint));
  } else {
    terrain.surface.setAttribute("class", "map-planet-spin");
    terrain.surface.style.setProperty("--spin", `${(-2 * r).toFixed(2)}px`);
    terrain.surface.style.animationDuration = `${terrain.spin.toFixed(1)}s`;
    if (phaseKey) terrain.surface.dataset.phase = `${phaseKey}:ground`;
    surface.appendChild(terrain.surface);
  }
  if (terrain.clouds) {
    terrain.clouds.setAttribute("class", "map-planet-spin");
    terrain.clouds.style.setProperty("--spin", `${(-2 * r).toFixed(2)}px`);
    terrain.clouds.style.animationDuration = `${(terrain.spin * 0.6).toFixed(1)}s`;
    if (phaseKey) terrain.clouds.dataset.phase = `${phaseKey}:clouds`;
    surface.appendChild(terrain.clouds);
  }
  // Polar caps on a temperate, icy or dusty world: still while the surface turns under them.
  if (["terran", "ice", "jungle", "red"].includes(terrain.kind)) {
    surface.appendChild(svgEl("ellipse", { cx: 0, cy: -r, rx: r * 0.7, ry: r * (terrain.kind === "red" ? 0.14 : 0.22) }, "map-planet-cap"));
    surface.appendChild(svgEl("ellipse", { cx: 0, cy: r, rx: r * 0.6, ry: r * (terrain.kind === "red" ? 0.1 : 0.18) }, "map-planet-cap"));
  }
  parent.appendChild(surface);
  parent.appendChild(svgEl("circle", { r, fill: "url(#pn-light)" }, "map-planet-light"));
  parent.appendChild(svgEl("circle", { r, fill: "url(#pn-shade)" }, "map-planet-shade"));
  if (rings) parent.appendChild(rings.near);
}

function drawStarMap() {
  // A repaint mid-drag would remove the element holding the pointer and strand the drag; it waits
  // for the drop instead.
  if (mapDrag.id !== null) { // carrying, or putting a carried capture down
    mapDrag.redraw = true;
    return;
  }
  const svg = horizonEl("starmap-svg");
  const keepFocus = focusedKey(svg);
  const phases = mapPhases(svg);
  clearSvg(svg);
  starMap.scene = null;
  // The links a pointed planet lit belong to the scene being thrown away.
  clearTimeout(planetHover.timer);
  planetHover.timer = 0;
  planetHover.slug = null;
  svg.classList.remove("has-lit");
  mapMotion.paused = false; // the planet under the pointer is rebuilt; it holds again on the next move
  mapMotion.pointed = null;
  // The element a tooltip belongs to is about to be removed, and a removed element sends no
  // pointerleave, so the tip would stay on screen naming something that is gone.
  hideMapTip();
  const topo = starMap.data;
  if (!topo) return;
  const empty = !starMap.orbits.length && !topo.total.count;
  horizonEl("starmap-empty").textContent = t("map.empty", "Capture something and the map starts to grow.");
  horizonEl("starmap-empty").hidden = !empty;
  syncEmptyScene(horizonEl("starmap-empty-scene"), empty);
  svg.appendChild(starMapDefs());
  // Everything drawn lives in one group the camera moves (`applyCamera`), so zooming and panning
  // are one transform and nothing below needs to know about them.
  const world = svgEl("g", {}, "map-world");
  svg.appendChild(world);
  starMap.world = world;

  // A faint field of stars, fixed per position so it does not reshuffle on every redraw.
  const field = svgEl("g", { "aria-hidden": "true" }, "map-field");
  for (let i = 0; i < 70; i += 1) {
    const star = svgEl("circle", {
      cx: (stableHash(`sx${i}`) * 1000).toFixed(1), cy: (stableHash(`sy${i}`) * 640).toFixed(1),
      r: (0.5 + stableHash(`sr${i}`) * 0.9).toFixed(2),
    }, "map-star");
    star.style.animationDelay = `${(stableHash(`sd${i}`) * 6).toFixed(2)}s`;
    star.dataset.phase = `star:${i}`;
    field.appendChild(star);
  }
  world.appendChild(field);
  world.insertBefore(deepSky(), field);
  world.appendChild(svgEl("g", { "aria-hidden": "true" }, "map-sky"));

  const rings = mapRings();
  rings.forEach(({ rx, ry }, ring) => {
    world.appendChild(svgEl("ellipse", { cx: MAP_CENTRE.x, cy: MAP_CENTRE.y, rx, ry }, `map-ring ring-${ring}`));
  });

  const planets = planetLayout();
  const kinds = planetKinds(planets.map((pl) => pl.orbit.slug));
  const scene = { planets: [], bridges: [] };
  // Planets have a layer of their own, above the rings, bridges and weather.
  const planetLayer = svgEl("g", {}, "map-planets");
  // Every source reaches the Horizon now, so a hollow moon is rare (a CLI addition the server has
  // not recorded yet); its legend entry shows only while one is drawn.
  horizonEl("legend-local").hidden = !starMap.orbits.some((o) => (o.sources || 0) > o.captures);

  // Links are details on demand (`BRIDGE_REST_LIMIT`, `lightPlanetBridges`). At rest each planet
  // shows only its strongest link, as a faint hairline with no label, so there are never more lines
  // than planets; pointing at or picking a planet brings out all of its links, labelled; with many
  // planets none is drawn at rest. Curves swept across a moving map by every shared name, dashed and
  // labelled, would tangle as orbits grow.
  const drawnBridges = (topo.bridges || []).filter((bridge) =>
    planets.some((p) => p.orbit.slug === bridge.a) && planets.some((p) => p.orbit.slug === bridge.b));
  const strongest = new Map();
  drawnBridges.forEach((bridge) => [bridge.a, bridge.b].forEach((end) => {
    if (!strongest.has(end) || strongest.get(end).weight < bridge.weight) strongest.set(end, bridge);
  }));
  const quiet = planets.length >= BRIDGE_REST_LIMIT || starMap.lenses.size > 0;
  const atRest = quiet ? new Set() : new Set(strongest.values());
  scene.linked = new Set(drawnBridges.flatMap((bridge) => [bridge.a, bridge.b]));
  drawnBridges.forEach((bridge) => {
    // Under a lens only the links between two planets the lens lit are drawn, at full strength.
    const ends = [bridge.a, bridge.b].map((key) => planets.find((p) => p.orbit.slug === key).orbit);
    const bridgeDim = ends.some((o) => dimmedByLens(o, starMap.lenses));
    const pinned = starMap.selected === bridge.a || starMap.selected === bridge.b
      || (starMap.lenses.size > 0 && !bridgeDim)
      || (starMap.focus && starMap.focus.kind === "bridge" && starMap.focus.a === bridge.a && starMap.focus.b === bridge.b);
    const state = `${atRest.has(bridge) ? " is-rest" : ""}${pinned ? " is-lit is-pinned" : ""}`;
    const path = svgEl("path", { d: "M 0 0" }, `map-bridge${state}`);
    path.style.setProperty("--w", `${(1 + Math.min(bridge.weight || 1, 5) * 0.35).toFixed(2)}px`);
    const hit = svgEl("path", { d: "M 0 0", tabindex: pinned ? 0 : -1, role: "button" }, `map-bridge-hit${state}`);
    const extra = bridge.weight > 1 ? ` +${bridge.weight - 1}` : "";
    const label = svgText(0, 0, `${shortLabel(bridge.shared[0], 14)}${extra}`, `map-bridge-label${state}`);
    const titleA = orbitTitles.get(bridge.a) || bridge.a;
    const titleB = orbitTitles.get(bridge.b) || bridge.b;
    hit.setAttribute("aria-label", t("map.bridgeLabel", `${titleA} and ${titleB} both name ${bridge.shared.join(", ")}`,
      { a: titleA, b: titleB, names: bridge.shared.join(t("list.sep", ", ")) }));
    const light = (on) => {
      // A link its pointed planet lit stays lit when the pointer leaves the link itself.
      const held = planetHover.slug === bridge.a || planetHover.slug === bridge.b;
      horizonEl("starmap-svg").classList.toggle("has-lit", on || held);
      path.classList.toggle("is-lit", on || held || path.classList.contains("is-pinned"));
      label.classList.toggle("is-lit", on || held || label.classList.contains("is-pinned"));
      if (held && !on) {
        // Back to the pointed planet's own lighting, its neighbours included, until it is let go.
        lightPlanetBridges(scene, planetHover.slug, true);
      } else {
        scene.planets.forEach(({ p, group }) => {
          group.classList.toggle("is-linked", on && (p.orbit.slug === bridge.a || p.orbit.slug === bridge.b));
        });
      }
      mapMotion.paused = on || held;
      if (on) {
        showMapTip(hit, `${titleA} \u2194 ${titleB}`, bridge.shared.join(t("list.sep", ", ")));
      } else {
        hideMapTip();
      }
    };
    const open = () => openMapFocus({ kind: "bridge", a: bridge.a, b: bridge.b });
    const fromPlanet = () => planetHover.slug === bridge.a || planetHover.slug === bridge.b;
    [hit, label].forEach((el) => {
      el.addEventListener("pointerenter", () => {
        // Reached from its own planet, that planet stays lit; reached otherwise, any planet still
        // waiting to be let go is let go first.
        if (fromPlanet()) clearTimeout(planetHover.timer);
        else releasePlanetNow();
        light(true);
      });
      el.addEventListener("pointerleave", () => {
        light(false);
        if (fromPlanet()) releasePlanetSoon(planetHover.slug);
      });
      el.addEventListener("click", (event) => {
        event.stopPropagation();
        light(false);
        open();
      });
    });
    hit.addEventListener("focus", () => light(true));
    hit.addEventListener("blur", () => light(false));
    hit.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        open();
      }
    });
    world.appendChild(path);
    world.appendChild(hit);
    world.appendChild(label);
    scene.bridges.push({ bridge, path, hit, label });
  });

  // The Horizon: a black hole whose accretion disk is two blurred copper arcs turning around a black
  // core, the notch's own ring at a larger size; the captures filed nowhere circle it slowly.
  const hole = svgEl("g", { transform: `translate(${MAP_CENTRE.x} ${MAP_CENTRE.y})` }, "map-hole");
  // Paints are attributes, not stylesheet `url()`s: the stylesheet names no reference of any kind.
  hole.appendChild(svgEl("circle", { r: 78, fill: "url(#pn-hole-glow)" }, "map-hole-glow"));
  const disk = svgEl("g", { filter: "url(#pn-soft)" }, "map-disk");
  disk.dataset.phase = "disk";
  disk.appendChild(svgEl("circle", { r: 42 }, "map-disk-a"));
  disk.appendChild(svgEl("circle", { r: 42 }, "map-disk-b"));
  hole.appendChild(disk);
  hole.appendChild(svgEl("circle", { r: 29 }, "map-hole-rim"));
  hole.appendChild(svgEl("circle", { r: 27 }, "map-hole-core"));
  // The Horizon itself is a button: it opens the list of what is filed nowhere, each with a way to
  // file it. That list is also the keyboard's way to do what dragging a dot onto a planet does.
  const loose = topo.loose || { count: 0, undistilled: 0, busy: 0, items: [] };
  const holeHit = svgEl("circle", {
    r: 48, tabindex: 0, role: "button",
    "aria-label": t("map.holeLabel", `Horizon: ${loose.count} not in an orbit`, { n: loose.count }),
  }, "map-hole-hit");
  holeHit.dataset.key = "horizon";
  holeHit.addEventListener("click", () => openMapFocus({ kind: "horizon" }));
  holeHit.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openMapFocus({ kind: "horizon" });
    }
  });
  hole.appendChild(holeHit);
  const looseRing = svgEl("g", {}, "map-loose");
  looseRing.dataset.phase = "loose";
  const looseLooks = [];
  scene.loose = { ring: looseRing, items: looseLooks };
  const items = loose.items || [];
  const shown = Math.min(loose.count, items.length || loose.count, 28);
  for (let i = 0; i < shown; i += 1) {
    const angle = (i / Math.max(shown, 1)) * Math.PI * 2 + 0.4;
    const d = 62 + (i % 3) * 7;
    const item = items[i];
    const x = d * Math.cos(angle);
    const y = d * Math.sin(angle);
    looseRing.appendChild(moonBody(x, y, stableHash(`moon:${item ? item.former_id || item.id : i}`),
      moonClass(item) + moonLensClass(item, starMap.lenses)));
    if (item) looseRing.appendChild(moonHit(x, y, { kind: "capture", ...item }));
    const lensMark = item ? moonLensClass(item, starMap.lenses) : "";
    looseLooks.push({ x, y, state: skyMoonState(item ? { kind: "capture", ...item } : null),
      seed: stableHash(`moon:${item ? item.former_id || item.id : i}`), faded: lensMark.includes("is-faded"),
      lensed: lensMark.includes("is-lensed") });
    if (item && isFocusedMoon(item)) looseRing.appendChild(moonMark(x, y));
  }
  hole.appendChild(looseRing);
  if (starMap.focus && starMap.focus.kind === "horizon") hole.classList.add("is-selected");
  world.appendChild(hole);
  // Close under the loose ring and drawn with a halo, so a planet passing on the inner ring never
  // runs through the words. The count reads as the Horizon's action when there is something to file.
  world.appendChild(svgText(MAP_CENTRE.x, MAP_CENTRE.y + 94, t("horizon.home", "Horizon"), "map-hole-label"));
  const sub = svgText(MAP_CENTRE.x, MAP_CENTRE.y + 110,
    t("map.loose", `${loose.count} not in an orbit`, { n: loose.count }),
    loose.count ? "map-hole-sub is-action" : "map-hole-sub");
  if (loose.count) sub.addEventListener("click", () => openMapFocus({ kind: "horizon" }));
  world.appendChild(sub);

  planets.forEach((p, index) => {
    const { orbit } = p;
    const dimmed = dimmedByLens(orbit, starMap.lenses);
    const group = svgEl("g", { tabindex: 0, role: "button", "aria-label":
      t("map.planetLabel", `${orbit.title}, ${orbit.sources} sources`, { name: orbit.title, n: orbit.sources }) },
    `map-planet${planetMark(orbit.slug)}${dimmed ? " is-dim" : ""}`);
    group.appendChild(svgEl("circle", { r: p.r + 14, fill: "url(#pn-halo)" }, "map-planet-halo"));
    // The planet's own target, unseen, as wide as its halo: under the fine sky the drawn world and
    // its halo are hidden, and a press on the sphere itself then landed on nothing.
    group.appendChild(svgEl("circle", { r: p.r + 14 }, "map-planet-hit"));
    // Moons: one per source, so they agree with the "N sources" under the planet. Each capture
    // filed from the Horizon is its own moon, copper once summarised and grey before, and can be
    // pointed at and opened; a source added inside the orbit is hollow, because no summary pass
    // reads it. Drawing captures alone left an orbit built in place with "1 source" and no moon.
    const captured = (orbit.moons || []).slice(0, 12);
    const local = Math.max(0, Math.min(12 - captured.length, (orbit.sources || 0) - orbit.captures));
    const moonItems = [...captured.map((item) => ({ kind: "capture", ...item })),
      ...Array.from({ length: local }, () => ({ kind: "local", orbit: orbit.slug, title: orbit.title }))];
    const moonRing = svgEl("g", {}, "map-moons");
    moonRing.dataset.phase = `moons:${orbit.slug}`;
    const moonLooks = [];
    // From the orbit, not its place in the draw order: a redraw carries the moons' clock over by
    // slug (`mapPhases`), and a period that changed with the order made them jump when it did.
    moonRing.style.animationDuration = `${16 + Math.floor(stableHash(`moons:${orbit.slug}`) * 5) * 3}s`;
    moonItems.forEach((item, i) => {
      const angle = (i / moonItems.length) * Math.PI * 2;
      const d = p.r + 8 + (i % 2) * 5;
      const x = d * Math.cos(angle);
      const y = d * Math.sin(angle);
      moonRing.appendChild(moonBody(x, y, stableHash("moon:" + (item.former_id || item.id || orbit.slug + ":" + i)),
        moonClass(item) + moonLensClass(item, starMap.lenses)));
      const lensMark = moonLensClass(item, starMap.lenses);
      moonLooks.push({ x, y, state: skyMoonState(item), seed: stableHash("moon:" + (item.former_id || item.id || orbit.slug + ":" + i)),
        faded: lensMark.includes("is-faded"), lensed: lensMark.includes("is-lensed") });
      moonRing.appendChild(moonHit(x, y, { ...item, orbit: orbit.slug }));
      if (isFocusedMoon(item)) moonRing.appendChild(moonMark(x, y));
    });
    group.appendChild(moonRing);
    // Its world, from the orbit's name: the same planet every visit, unlike its neighbours. A
    // double planet is two worlds turning round each other in the planet's place.
    const style = planetStyle(orbit);
    const kindHere = style.kind || kinds.get(orbit.slug);
    const seed = stableHash(`planet:${orbit.slug}`);
    // The studio's rings and turning pace, applied to the world its kind draws.
    const styled = (terrain) => {
      if (style.rings !== "auto") terrain.ringed = style.rings === "on";
      terrain.spin /= PLANET_PACES[style.spin] || 1;
      return terrain;
    };
    // What the fine sky draws for this planet (`skyWorlds`): each world's kind, seed and terrain, and
    // a double planet's turning pair.
    const worldLooks = [];
    let pairEl = null;
    if (kindHere === "binary") {
      // Both worlds sit inside the planet's circle with a gap between them, so the moons, which
      // circle just outside it, never cross a body, and the pair reads as two worlds, not one
      // planet with a second one stuck to its side. The single-planet rim is left off (CSS).
      group.classList.add("is-binary");
      const pair = svgEl("g", {}, "map-binary");
      pair.dataset.phase = `binary:${orbit.slug}`;
      pair.style.animationDuration = `${30 + Math.floor(stableHash(`binary:${orbit.slug}`) * 4) * 8}s`;
      const kindsA = Object.keys(PLANET_KINDS).filter((k) => !["binary", "ringed"].includes(k));
      const rnd = seededRandom(seed + 0.25);
      [[-0.45, 0.5], [0.6, 0.35]].forEach(([at, size], n) => {
        const place = svgEl("g", { transform: `translate(${(at * p.r).toFixed(2)} 0)` });
        const counter = svgEl("g", {}, "map-binary-body");
        counter.dataset.phase = `binary:${orbit.slug}:${n}`;
        counter.style.animationDuration = pair.style.animationDuration;
        const kindN = kindsA[Math.floor(rnd() * kindsA.length)];
        const terrainN = styled(planetSurface(p.r * size, seed + n * 0.37, kindN));
        worldLooks.push({ at, size, kind: kindN, seed: seed + n * 0.37, terrain: terrainN });
        drawWorld(counter, p.r * size, terrainN, `pn-clip-${index}-${n}`, `world:${orbit.slug}:${n}`);
        place.appendChild(counter);
        pair.appendChild(place);
      });
      group.appendChild(pair);
      pairEl = pair;
    } else {
      const terrain = styled(planetSurface(p.r, seed, kindHere));
      worldLooks.push({ at: 0, size: 1, kind: kindHere, seed, terrain });
      drawWorld(group, p.r, terrain, `pn-clip-${index}`, `world:${orbit.slug}`);
    }
    // A surface told to stand still holds where it is.
    if (style.spin === "still") {
      group.querySelectorAll(".map-planet-spin").forEach((el) => { el.style.animationPlayState = "paused"; });
    }
    group.appendChild(svgEl("circle", { r: p.r }, "map-planet-rim"));
    // With many planets no link is drawn at rest; a small mark says this one has some to show.
    if (quiet && scene.linked.has(orbit.slug)) {
      group.appendChild(svgEl("circle", { cx: (p.r * 0.78).toFixed(2), cy: (-p.r * 0.78).toFixed(2), r: 2.6 }, "map-planet-linkmark"));
    }
    group.appendChild(svgText(0, p.r + 30, shortLabel(orbit.title), "map-planet-label"));
    group.appendChild(svgText(0, p.r + 46, t("map.planetCount", `${orbit.sources} sources`, { n: orbit.sources }),
      "map-planet-sub"));
    // No <title>: the planet's own label names it, and the native tooltip drew the same name a
    // second time in a system box beside it.
    group.dataset.key = `orbit:${orbit.slug}`;
    const pick = () => {
      // The click that ends a drag is the drop, not a pick.
      if (planetDrag.dropped) return;
      if (starMap.selected === orbit.slug && !starMap.focus) {
        void enterOrbit(orbit);
        return;
      }
      starMap.selected = orbit.slug;
      starMap.focus = null;
      drawStarMap();
      syncStarMapContext();
      focusCameraOn(orbit.slug);
    };
    group.addEventListener("click", pick);
    group.addEventListener("pointerdown", (event) => startPlanetDrag(event, p, group));
    group.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        pick();
      }
    });
    // A planet holds still while it is pointed at or focused, so it can be read and clicked.
    const hold = () => holdPlanet(orbit.slug);
    const release = () => releasePlanetSoon(orbit.slug);
    group.addEventListener("pointerenter", hold);
    group.addEventListener("pointerleave", release);
    group.addEventListener("focus", hold);
    group.addEventListener("blur", release);
    planetLayer.appendChild(group);
    p.labelW = graphLabelWidth(shortLabel(orbit.title), 13.5);
    scene.planets.push({ p, group, looks: worldLooks, pair: pairEl, moonRing, moons: moonLooks,
      still: style.spin === "still" });
  });
  world.appendChild(planetLayer);
  starMap.scene = scene;
  placeStarMap();
  if (mapCamera.home && !mapCamera.anim) Object.assign(mapCamera, mapHome());
  applyCamera();
  startMapMotion();
  restorePhases(svg, phases);
  restoreFocus(svg, keepFocus);
  renderStarMapCard();
}

//: One planet from an orbit in `/orbits` and its entry in `/horizon/topology`. Every field the map
//: reads has to be carried here: this copied `tags` (the top few, for display) and not `all_tags`,
//: so the lens fix on the server changed nothing on screen and pressing a tag still dimmed the
//: planet that held it.
function starMapOrbit(o, topo) {
  const filed = topo || { captures: 0, undistilled: 0, last_filed_at: 0, entities: [], tags: [], all_tags: [] };
  return {
    id: o.id, slug: o.slug,
    title: o.title || o.derived_title || t("app.untitled", "Untitled orbit"),
    // The name the reader or the model gave it, without the derived stand-in: what a rename starts from.
    storedTitle: o.title || "",
    sources: o.source_count,
    captures: filed.captures,
    undistilled: filed.undistilled,
    entities: filed.entities,
    tags: filed.tags,
    allTags: filed.all_tags || filed.tags || [],
    moons: filed.moons || [],
  };
}

//: Lenses dim the planets none of whose captures carry any of the tags, matched against every tag
//: the orbit holds, not only the few it shows.
function dimmedByLens(planet, lenses) {
  return lenses.size > 0 && !(planet.allTags || []).some((tag) => lenses.has(tag));
}

//: The same question one level down: which moon lit the planet. A moon carrying a lensed tag is
//: marked, every other moon fades, so the reader sees which capture the tag came from.
function moonLensClass(item, lenses) {
  if (!lenses.size) return "";
  if (item && item.kind !== "local" && (item.tags || []).some((tag) => lenses.has(tag))) return " is-lensed";
  return " is-faded";
}

async function enterOrbit(orbit) {
  await openOrbit(orbit.id);
}

//: Going in to study an orbit: it opens in the study view (sources, conversation, Studio), where
//: the AI reads all of it and answers with citations, whatever view the orbit was last shown in.
//: Deleting an orbit from its planet's card. With captures filed from the Horizon it asks whether
//: they go too: the ones filed only here leave the Horizon with it (`?captures=true`), and one also
//: filed into another orbit stays, since that orbit still holds it. Without any, one plain confirm.
async function deleteOrbitFromMap(orbit) {
  const name = orbit.title;
  let whole = false;
  if (orbit.captures) {
    const answer = await chooseAction(
      t("map.deleteOrbitWhole", `Delete \u201c${name}\u201d? Its sources and conversation go with it. Delete the captures filed here from the Horizon too? Any also filed into another orbit stay.`, { name }),
      { yes: t("map.deleteOrbitWithCaptures", "Delete with its captures"), alt: t("map.deleteOrbitOnly", "Only the orbit") },
    );
    if (!answer) return;
    whole = answer === "yes";
  } else if (!(await confirmAction(t("app.deleteOrbitAsk",
    `Delete \u201c${name}\u201d? Its sources and conversation go with it. Anything you captured stays in the Horizon.`,
    { name })))) {
    return;
  }
  let got;
  try {
    got = await api(`/orbits/${encodeURIComponent(orbit.id)}${whole ? "?captures=true" : ""}`, { method: "DELETE" });
  } catch (err) {
    // 409 while a run is in flight is the one a reader meets, and the server's sentence says so.
    notify(readableError(err.message), { tone: "error" });
    return;
  }
  if (got && got.captures_kept) {
    notify(t("map.deleteOrbitKept", `${got.captures_kept} captures stayed in the Horizon: filed into another orbit meanwhile, or they could not be removed.`,
      { n: got.captures_kept }));
  }
  if (orbit.id === state.orbitId) closeOrbitMenu();
  dropCapturesHeld();
  closeMapFocus();
  void refreshOrbitList();
  void renderFacets();
  if (whole) await refreshHorizon({ reset: true });
  void renderStarMap();
}

async function studyOrbit(orbit) {
  // Opened unless it is the orbit ON SCREEN, not merely the last one opened: going home keeps
  // `state.orbitId`, and a guard on the id alone skipped `openOrbit` (the only way to the orbit's
  // view), so studying the orbit just left from did nothing.
  if (state.orbitId !== orbit.id || document.body.dataset.view !== "orbit") await openOrbit(orbit.id);
  if (state.orbitId !== orbit.id) return;
  orbitVisit.override = "cols";
  applyViewMode();
}

function syncStarMapContext({ follow = true } = {}) {
  // A map fetch that lands after the reader has gone into an orbit must not take the dock's scope
  // from the graph they are now looking at.
  if (document.body.dataset.view !== "horizon" || viewMode("horizon") !== "map") return;
  const chips = [];
  const orbit = starMap.orbits.find((o) => o.slug === starMap.selected);
  if (orbit) chips.push({ id: `orbit:${orbit.slug}`, orbit: { id: orbit.id, slug: orbit.slug, title: orbit.title } });
  if (starMap.lenses.size) chips.push({ id: lensChipId(starMap.lenses), scope: lensScope(starMap.lenses) });
  setAskContext(chips, { follow });
}

// --- pointing at, opening and filing what the map draws -------------------------------------------
//
// Every moon and every dot around the Horizon is one capture. Pointing at one names it, clicking
// opens it in the card, and (next) dragging it onto a planet files it there. A hollow moon is a
// source added inside its orbit: it can be pointed at and opens its orbit, but it is not a capture.

//: A moon that is open in the card is marked on the moon itself, not on its planet. Its planet is
//: only the host: a faint dashed ring says where the moon lives, while the halo and the copper rim
//: stay the planet's own selection, so the two can never be mistaken for each other.
function isFocusedMoon(item) {
  return item.kind !== "local" && starMap.focus?.kind === "capture" && starMap.focus.id === item.id;
}

function planetMark(slug) {
  if (starMap.selected !== slug) return "";
  return starMap.focus?.kind === "capture" ? " is-host" : " is-selected";
}

function moonMark(x, y) {
  const mark = svgEl("g", { transform: `translate(${x} ${y})` }, "map-moon-mark");
  mark.appendChild(svgEl("circle", { r: 4 }, "map-moon-ping"));
  mark.appendChild(svgEl("circle", { r: 3.6 }, "map-moon-core"));
  return mark;
}

function moonClass(item) {
  if (!item) return "map-dot";
  if (item.kind === "local") return "map-dot is-local";
  if (item.state === "ready") return "map-dot is-done";
  if (item.state === "failed") return "map-dot is-failed";
  if (["queued", "parsing", "stored_unindexed", "distilling"].includes(item.state)) return "map-dot is-busy";
  return "map-dot";
}

function moonStateLabel(item) {
  if (item.kind === "local") return t("map.moonLocal", "Not in the Horizon yet");
  if (item.state === "ready") return t("map.legendDone", "Summarised");
  if (item.state === "failed") return t("map.moonFailed", "Could not be read");
  if (["queued", "parsing", "stored_unindexed"].includes(item.state)) return t("map.moonReading", "Being read");
  if (item.state === "distilling") return t("map.moonSummarising", "Being summarised");
  return t("map.legendPending", "Not summarised yet");
}

//: A dot is 2.2 units across, far too small to point at, so each gets an invisible target around it.
function moonHit(x, y, item) {
  const hit = svgEl("circle", { cx: x, cy: y, r: 7 }, "map-hit");
  const owner = () => hit.closest(".map-planet, .map-hole");
  hit.addEventListener("pointerenter", () => {
    mapMotion.paused = true;
    const held = owner();
    if (held) held.classList.add("is-holding");
    hit.classList.add("is-pointed");
    showMapTip(hit, item.title || "", moonStateLabel(item));
  });
  hit.addEventListener("pointerleave", () => {
    const held = owner();
    // Moving from a moon onto its own planet stays inside the planet, which fires no new enter.
    const stillOnPlanet = held && held.matches(".map-planet:hover");
    if (!stillOnPlanet) mapMotion.paused = false;
    if (held && !stillOnPlanet) held.classList.remove("is-holding");
    hit.classList.remove("is-pointed");
    hideMapTip();
  });
  hit.addEventListener("click", (event) => {
    event.stopPropagation();
    hideMapTip();
    // The click that ends a drag (of this moon, or of its planet by a hollow moon) is not an open.
    if (mapDrag.moved || planetDrag.dropped) return;
    if (item.kind === "local") {
      openMapFocus({ kind: "planet", orbit: item.orbit });
    } else {
      openMapFocus({ kind: "capture", id: item.id, title: item.title, state: item.state, orbit: item.orbit || null });
    }
  });
  hit.addEventListener("pointerdown", (event) => startMoonDrag(event, item, hit));
  return hit;
}

//: Dragging a capture onto a planet files it there. Planets it can go to light up while it is
//: carried, and everything holds still so the target stays put. A drag that ends anywhere else
//: files nothing. A hollow moon is not a capture and cannot be carried.
const mapDrag = { item: null, id: null, start: null, moved: false, ghost: null, over: null, redraw: false };

function worldAt(clientX, clientY) {
  const v = clientToView(horizonEl("starmap-svg"), clientX, clientY);
  return {
    x: mapCamera.x + (v.x - MAP_VIEW_CENTRE.x) / mapCamera.k,
    y: mapCamera.y + (v.y - MAP_VIEW_CENTRE.y) / mapCamera.k,
  };
}

//: Where on which ring a point of the map falls: the ring whose ellipse it is nearest, out to one
//: ring beyond the outermost drawn (so a planet can be taken further out), and its angle there in
//: the terms `planetAt` uses (x = rx cos a, y = ry sin a).
function ringNear(point, rings) {
  const dx = point.x - MAP_CENTRE.x;
  const dy = point.y - MAP_CENTRE.y;
  let best = 0;
  let bestGap = Infinity;
  for (let ring = 0; ring <= Math.min(rings, MAP_MAX_RING); ring += 1) {
    const { rx, ry } = ringGeometry(ring);
    const gap = Math.abs(Math.hypot(dx / rx, dy / ry) - 1) * Math.min(rx, ry);
    if (gap < bestGap) {
      best = ring;
      bestGap = gap;
    }
  }
  const { rx, ry } = ringGeometry(best);
  return { ring: best, angle: Math.atan2(dy / ry, dx / rx) };
}

//: The server's bound on a ring (`mapstore.MAX_RING`).
const MAP_MAX_RING = 40;
const planetDrag = { dropped: false, savers: new Map() };

//: Dragging a planet puts it somewhere else: it follows the pointer along the nearest ring and
//: stays where it is let go (`PUT /horizon/map/planets/{orbit}`), turning on from there. A press
//: that moves less than 5px is a click, which picks the planet as before. Moons have their own
//: drag (`startMoonDrag`), which stops the press before it reaches the planet.
function startPlanetDrag(event, p, group) {
  if (event.button !== 0 || mapDrag.id !== null) return;
  event.preventDefault(); // a move, not a text selection; the click still fires
  const start = { x: event.clientX, y: event.clientY };
  const id = event.pointerId;
  let moving = false;
  let landing = null;
  const rings = mapRings().length;
  const ringEls = () => [...starMap.world.querySelectorAll(".map-ring")];
  const move = (e) => {
    if (e.pointerId !== id) return;
    if (!moving) {
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < 5) return;
      moving = true;
      mapDrag.id = id; // a repaint waits for the drop (`drawStarMap`)
      mapMotion.paused = true;
      hideMapTip();
      group.classList.add("is-moving");
      // The ring one beyond the outermost is offered while dragging, drawn faint, so taking a planet
      // further out has somewhere to land that the reader can see.
      if (rings <= MAP_MAX_RING) {
        const { rx, ry } = ringGeometry(rings);
        const beyond = svgEl("ellipse", { cx: MAP_CENTRE.x, cy: MAP_CENTRE.y, rx, ry },
          `map-ring ring-${rings} is-beyond`);
        const last = ringEls().pop();
        if (last) last.after(beyond);
      }
    }
    landing = ringNear(worldAt(e.clientX, e.clientY), rings);
    const { rx, ry } = ringGeometry(landing.ring);
    p.rx = rx;
    p.ry = ry;
    p.base = landing.angle - mapMotion.clock * p.omega;
    ringEls().forEach((el, i) => el.classList.toggle("is-landing", i === landing.ring));
    placeStarMap();
  };
  const end = async (e) => {
    if (e.pointerId !== id) return;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    if (!moving) return;
    group.classList.remove("is-moving");
    ringEls().forEach((el) => el.classList.remove("is-landing"));
    starMap.world.querySelector(".map-ring.is-beyond")?.remove();
    mapMotion.paused = false;
    planetDrag.dropped = true;
    setTimeout(() => { planetDrag.dropped = false; }, 0);
    const slug = p.orbit.slug;
    if (e.type === "pointerup" && landing) {
      const shiftWas = starMap.dropShift.get(slug);
      setPlace(p.orbit, landing);
      starMap.dropShift.set(slug, mapMotion.clock * planetOmega(landing.ring, planetStyle(p.orbit)));
      // Through a `mapSaver`, like every other write the map makes; a failed move puts back the
      // last place the server confirmed, with the drop shift that went with it.
      if (!planetDrag.savers.has(slug)) {
        const server = mapServer.places[slug] || landing;
        planetDrag.savers.set(slug, mapSaver((value) => api(
          `/horizon/map/planets/${encodeURIComponent(p.orbit.id)}`,
          { method: "PUT", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ring: value.ring, angle: value.angle }) },
        ), {
          confirmed: { ring: server.ring, angle: server.angle, shift: shiftWas },
          failed: (err, confirmed) => {
            setPlace(p.orbit, { ring: confirmed.ring, angle: confirmed.angle });
            restoreShift(slug, confirmed.shift);
            drawStarMap();
            notify(t("err.placePlanet", `Could not move the planet: ${err.message}`,
              { message: err.message }));
          },
        }));
      }
      planetDrag.savers.get(slug).save({ ...landing, shift: starMap.dropShift.get(slug) });
    }
    mapDrag.id = null;
    mapDrag.redraw = false;
    drawStarMap();
    // The camera held on this planet goes with it, rather than staying on where it was.
    if (mapMotion.held && starMap.selected === slug) focusCameraOn(slug);
  };
  // On the window, not the planet: a small planet is left behind by the first few pixels of a drag,
  // before the 5px threshold, and a listener on it would hear nothing more.
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
}

function planetUnder(point, exclude = []) {
  const scene = starMap.scene;
  if (!scene) return null;
  let best = null;
  scene.planets.forEach((entry) => {
    if (exclude.includes(entry.p.orbit.slug)) return;
    const pos = planetAt(entry.p);
    const d = Math.hypot(point.x - pos.x, point.y - pos.y);
    if (d <= entry.p.r + 16 && (!best || d < best.d)) best = { entry, d };
  });
  return best && best.entry;
}

//: A short tween on the animation frame, resolving when done; instant under reduced motion.
function mapTween(ms, step, ease = (u) => u) {
  if (!motionAllowed()) {
    step(1);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const start = performance.now();
    const frame = (now) => {
      const u = Math.min(1, (now - start) / ms);
      step(ease(u));
      if (u < 1) requestAnimationFrame(frame);
      else resolve();
    };
    requestAnimationFrame(frame);
  });
}

const easeIn = (u) => u * u * u;
const easeOutBack = (u) => 1 + 2.2 * Math.pow(u - 1, 3) + 1.2 * Math.pow(u - 1, 2);

//: Carrying a capture, drawn like a pin being pulled off a map: on pickup the dot lifts (it grows,
//: and a shadow drops away beneath it), it trails the pointer with a little lag and stretches along
//: the way it is moving, and it leans toward a planet it may land on. Dropped on one it falls in
//: and the planet ripples; dropped anywhere else it springs back to where it was lifted from.
function startMoonDrag(event, item, hit) {
  if (event.button !== 0 || item.kind !== "capture") return;
  event.stopPropagation();
  event.preventDefault(); // a carry, not a text selection
  mapDrag.item = item;
  mapDrag.id = event.pointerId;
  mapDrag.start = { x: event.clientX, y: event.clientY };
  mapDrag.moved = false;
  // Every orbit it is already in: none of them is somewhere to put it.
  const already = [...(item.orbits || []), item.orbit].filter(Boolean);
  const dot = hit.previousElementSibling;
  const box = hit.getBoundingClientRect();
  const home = worldAt(box.left + box.width / 2, box.top + box.height / 2);
  const carry = { pos: { ...home }, target: { ...home }, frame: 0, group: null, body: null };
  hit.setPointerCapture(event.pointerId);

  const follow = () => {
    const dx = carry.target.x - carry.pos.x;
    const dy = carry.target.y - carry.pos.y;
    carry.pos.x += dx * 0.35;
    carry.pos.y += dy * 0.35;
    const speed = Math.min(0.45, Math.hypot(dx, dy) / 40);
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    carry.group.setAttribute("transform", `translate(${carry.pos.x.toFixed(1)} ${carry.pos.y.toFixed(1)})`);
    carry.body.setAttribute("transform",
      `rotate(${angle.toFixed(1)}) scale(${(1 + speed).toFixed(3)} ${(1 - speed * 0.5).toFixed(3)})`);
    carry.frame = requestAnimationFrame(follow);
  };

  const move = (e) => {
    if (e.pointerId !== mapDrag.id) return;
    if (!mapDrag.moved) {
      if (Math.hypot(e.clientX - mapDrag.start.x, e.clientY - mapDrag.start.y) < 5) return;
      mapDrag.moved = true;
      mapMotion.paused = true;
      hideMapTip();
      horizonEl("starmap-svg").classList.add("is-carrying");
      if (dot) dot.classList.add("is-lifted");
      starMap.scene.planets.forEach(({ p, group }) => {
        if (!already.includes(p.orbit.slug)) group.classList.add("is-drop-target");
      });
      carry.group = svgEl("g", {}, "map-carry");
      carry.group.appendChild(svgEl("ellipse", { cx: 0, cy: 9, rx: 5, ry: 1.8 }, "map-carry-shadow"));
      const lift = svgEl("g", {}, "map-carry-lift");
      carry.body = svgEl("g", {});
      carry.body.appendChild(svgEl("circle", { r: 4 }, `map-carry-body ${moonClass(item).replace("map-dot", "")}`));
      lift.appendChild(carry.body);
      carry.group.appendChild(lift);
      starMap.world.appendChild(carry.group);
      carry.frame = requestAnimationFrame(follow);
    }
    const at = worldAt(e.clientX, e.clientY);
    const under = planetUnder(at, already);
    if (mapDrag.over && mapDrag.over !== under) mapDrag.over.group.classList.remove("is-drop-hover");
    mapDrag.over = under;
    if (under) {
      under.group.classList.add("is-drop-hover");
      // Lean toward the planet it would land on, a third of the way.
      const c = planetAt(under.p);
      carry.target = { x: at.x + (c.x - at.x) * 0.35, y: at.y + (c.y - at.y) * 0.35 };
    } else {
      carry.target = at;
    }
  };

  const settle = () => {
    horizonEl("starmap-svg").classList.remove("is-carrying");
    if (starMap.scene) {
      starMap.scene.planets.forEach(({ group }) => group.classList.remove("is-drop-target", "is-drop-hover"));
    }
    mapMotion.paused = false;
    mapDrag.id = null;
    mapDrag.over = null;
    setTimeout(() => { mapDrag.moved = false; }, 0);
    if (mapDrag.redraw) {
      mapDrag.redraw = false;
      drawStarMap();
    }
  };

  const end = async (e) => {
    if (e.pointerId !== mapDrag.id) return;
    hit.removeEventListener("pointermove", move);
    hit.removeEventListener("pointerup", end);
    hit.removeEventListener("pointercancel", end);
    hit.removeEventListener("lostpointercapture", end);
    const target = e.type === "pointerup" ? mapDrag.over : null;
    mapDrag.id = -1; // still busy animating: a repaint waits until the carry is put down
    cancelAnimationFrame(carry.frame);
    if (carry.group) {
      const from = { ...carry.pos };
      if (target) {
        const c = planetAt(target.p);
        await mapTween(260, (u) => {
          carry.group.setAttribute("transform",
            `translate(${(from.x + (c.x - from.x) * u).toFixed(1)} ${(from.y + (c.y - from.y) * u).toFixed(1)}) scale(${(1 - 0.7 * u).toFixed(3)})`);
        }, easeIn);
        carry.group.remove();
        const ripple = svgEl("circle", { cx: c.x, cy: c.y, r: target.p.r }, "map-ripple");
        starMap.world.appendChild(ripple);
        setTimeout(() => ripple.remove(), 700);
      } else {
        await mapTween(340, (u) => {
          carry.group.setAttribute("transform",
            `translate(${(from.x + (home.x - from.x) * u).toFixed(1)} ${(from.y + (home.y - from.y) * u).toFixed(1)})`);
        }, easeOutBack);
        carry.group.remove();
      }
    }
    if (dot) dot.classList.remove("is-lifted");
    settle();
    if (!target) return;
    // From a planet it is a move; from around the Horizon it is filing.
    if (item.orbit) void moveCapture(item, target.p.orbit);
    else void fileCapture(item.id, target.p.orbit.id);
  };
  hit.addEventListener("pointermove", move);
  hit.addEventListener("pointerup", end);
  hit.addEventListener("pointercancel", end);
  // Losing the pointer (the window lost focus, the element went away) ends the carry, filing nothing.
  hit.addEventListener("lostpointercapture", end);
}

//: Moves a capture from the planet it was carried off to another. When saved citations in the
//: orbit it leaves point at it, the reader is told how many before anything changes: those
//: citations go unverified once its source is gone (its id is never reused).
async function moveCapture(item, to, { confirm = false } = {}) {
  const fromTitle = orbitTitles.get(item.orbit) || t("suggest.anOrbit", "an orbit");
  let moved;
  try {
    moved = await api(`/horizon/${encodeURIComponent(item.id)}/move`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ from_orbit: item.orbit, to_orbit: to.id, confirm }),
    });
  } catch (err) {
    if (err.status === 409 && !confirm) {
      const n = Number((String(err.message).match(/(\d+) saved citations/) || [])[1] || 0);
      const ok = await confirmAction(t("map.moveCited",
        `${n} saved citations in ${fromTitle} point at this. Moving it out leaves them unverified. Move it anyway?`,
        { n, from: fromTitle }));
      if (ok) await moveCapture(item, to, { confirm: true });
      return;
    }
    notify(readableError(err.message));
    return;
  }
  dropCapturesHeld();
  notify(t("map.moved", `Moved to ${to.title}.`, { name: to.title }), {
    tone: "good",
    timeout: 8000,
    action: moved.removed ? {
      label: t("map.undo", "Undo"),
      run: () => void moveCapture({ ...item, orbit: to.slug }, { id: item.orbit, slug: item.orbit, title: fromTitle },
        { confirm: true }),
    } : null,
  });
  if (!moved.removed) {
    notify(t("map.moveKept", `It was added to ${to.title} but could not be taken out of ${fromTitle}.`,
      { name: to.title, from: fromTitle }));
  }
  void refreshHorizon().then(() => renderStarMapCard());
  void renderStarMap();
}

function showMapTip(target, title, sub) {
  const tip = horizonEl("starmap-tip");
  const host = horizonEl("starmap").getBoundingClientRect();
  const box = target.getBoundingClientRect();
  tip.textContent = "";
  tip.appendChild(elt("span", "map-tip-title", shortLabel(title, 60)));
  tip.appendChild(elt("span", "map-tip-sub", sub));
  tip.hidden = false;
  const x = box.left + box.width / 2 - host.left;
  const y = box.top - host.top;
  tip.style.left = `${Math.round(x)}px`;
  tip.style.top = `${Math.round(y)}px`;
}

function hideMapTip() {
  const tip = horizonEl("starmap-tip");
  if (tip) tip.hidden = true;
}

//: What the map is showing in its card, and where the camera goes for it. A planet or a capture
//: filed in one brings the camera to that planet; the Horizon brings it home.
function openMapFocus(focus) {
  // Moving between a chosen planet and its own moons (by key or by pointer, either way) keeps the
  // camera where it is: it is already there, and gliding back would undo a zoom or pan the reader
  // made around that planet. Choosing the planet again from its own card still brings it back.
  const fromMoon = focus.kind === "capture" || starMap.focus?.kind === "capture";
  const sameHost = Boolean(starMap.selected) && fromMoon && focus.orbit === starMap.selected;
  if (focus.kind === "planet") {
    starMap.selected = focus.orbit;
    starMap.focus = null;
  } else {
    starMap.selected = focus.kind === "capture" ? focus.orbit : null;
    starMap.focus = focus;
  }
  if (mapPanelGrip && mapPanelGrip.isCollapsed()) mapPanelGrip.setCollapsed(false, { persist: false });
  drawStarMap();
  syncStarMapContext();
  if (sameHost) return;
  if (starMap.selected) focusCameraOn(starMap.selected);
  else cameraHome();
}

function closeMapFocus() {
  starMap.selected = null;
  // Closing a capture opened from the lens card goes back to that card while the lenses are on.
  starMap.focus = starMap.lenses.size ? { kind: "lens" } : null;
  // The list draws no map, so its column and its selected row are repainted here.
  if (viewMode("horizon") === "list") {
    document.querySelectorAll(".node.is-selected").forEach((el) => {
      el.classList.remove("is-selected");
      el.querySelector(".node-open")?.setAttribute("aria-pressed", "false");
    });
    renderStarMapCard();
    return;
  }
  drawStarMap();
  syncStarMapContext();
  cameraHome();
}

// --- the camera ------------------------------------------------------------------------------------
//
// One transform on the world group: the world point at the centre of the view, and a zoom. Moving
// to a planet is a short eased glide rather than a jump, so the reader keeps their bearings; with
// reduced motion it is a jump.

const MAP_VIEW_CENTRE = { x: 500, y: 320 };
const MAP_ZOOM = { min: 0.3, max: 4, planet: 1.8 };
//: `home` is true while the camera shows the whole map and nobody has moved it; a map that grows a
//: ring then stays wholly in view without taking a camera the reader placed.
const mapCamera = { x: 500, y: 320, k: 1, anim: 0, home: true };

function applyCamera() {
  const world = starMap.world;
  if (!world) return;
  const { x, y, k } = mapCamera;
  world.setAttribute("transform",
    `translate(${MAP_VIEW_CENTRE.x} ${MAP_VIEW_CENTRE.y}) scale(${k.toFixed(4)}) translate(${(-x).toFixed(2)} ${(-y).toFixed(2)})`);
  const h = mapHome();
  const home = Math.abs(k - h.k) < 0.01 && Math.abs(x - h.x) < 1 && Math.abs(y - h.y) < 1;
  const reset = horizonEl("map-zoom-home");
  if (reset) reset.disabled = home;
}

function clampCamera(c) {
  const k = Math.min(MAP_ZOOM.max, Math.max(MAP_ZOOM.min, c.k));
  const outer = mapRings().at(-1);
  return {
    k,
    x: Math.min(MAP_CENTRE.x + outer.rx, Math.max(MAP_CENTRE.x - outer.rx, c.x)),
    y: Math.min(MAP_CENTRE.y + outer.ry + 60, Math.max(MAP_CENTRE.y - outer.ry, c.y)),
  };
}

function setCamera(c) {
  hideMapTip();
  cancelAnimationFrame(mapCamera.anim);
  mapCamera.anim = 0;
  Object.assign(mapCamera, clampCamera(c));
  applyCamera();
}

function animateCamera(target, ms = 620) {
  const to = clampCamera(target);
  cancelAnimationFrame(mapCamera.anim);
  if (!motionAllowed()) {
    setCamera(to);
    return;
  }
  const from = { x: mapCamera.x, y: mapCamera.y, k: mapCamera.k };
  const started = performance.now();
  const ease = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
  const step = (now) => {
    const u = Math.min(1, (now - started) / ms);
    const e = ease(u);
    mapCamera.x = from.x + (to.x - from.x) * e;
    mapCamera.y = from.y + (to.y - from.y) * e;
    // Zoom is interpolated in log space, so doubling feels the same speed at any scale.
    mapCamera.k = Math.exp(Math.log(from.k) + (Math.log(to.k) - Math.log(from.k)) * e);
    applyCamera();
    mapCamera.anim = u < 1 ? requestAnimationFrame(step) : 0;
  };
  mapCamera.anim = requestAnimationFrame(step);
}

function cameraHome() {
  mapMotion.held = false;
  mapCamera.home = true;
  animateCamera(mapHome());
}

//: The planet stops where it is while the camera is on it (`held`), centred: the details are in a
//: column of their own now, so nothing covers the middle of the map.
function focusCameraOn(slug) {
  const entry = starMap.scene && starMap.scene.planets.find(({ p }) => p.orbit.slug === slug);
  if (!entry) return;
  mapMotion.held = true;
  mapCamera.home = false;
  const pos = planetAt(entry.p);
  animateCamera({ x: pos.x, y: pos.y, k: MAP_ZOOM.planet });
}

function zoomBy(factor, around) {
  mapCamera.home = false;
  const k = Math.min(MAP_ZOOM.max, Math.max(MAP_ZOOM.min, mapCamera.k * factor));
  const v = around || MAP_VIEW_CENTRE;
  // Keep the world point under `around` where it is on screen.
  const wx = mapCamera.x + (v.x - MAP_VIEW_CENTRE.x) / mapCamera.k;
  const wy = mapCamera.y + (v.y - MAP_VIEW_CENTRE.y) / mapCamera.k;
  setCamera({ k, x: wx - (v.x - MAP_VIEW_CENTRE.x) / k, y: wy - (v.y - MAP_VIEW_CENTRE.y) / k });
}

//: A pointer position in the SVG's own units (its viewBox), whatever size it is drawn at.
function clientToView(svg, clientX, clientY) {
  const ctm = svg.getScreenCTM();
  if (!ctm) return { ...MAP_VIEW_CENTRE };
  const point = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
  return { x: point.x, y: point.y };
}

const mapPan = { id: null, start: null, moved: false };

//: In the desktop app the webview's own context menu offered Reload and Back, which belong to a
//: browser: Back landed on the shell's splash page. It is kept where it does something for the
//: reader (a text field, selected text, a link) and dropped everywhere else. A browser tab keeps it.
//: The desktop app draws no title bar on macOS, so the header makes room for the traffic lights
//: at its left end. A browser tab, and the app elsewhere, keep their own chrome and need none.
function initWindowChrome() {
  const mac = /Mac/.test(navigator.platform || navigator.userAgent || "");
  document.documentElement.classList.toggle("has-traffic-lights", isDesktopShell() && mac);
}

function initDesktopContextMenu() {
  document.addEventListener("contextmenu", (event) => {
    if (!isDesktopShell()) return;
    if (event.target.closest("input, textarea, [contenteditable], a[href]")) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    event.preventDefault();
  });
}

// --- the map's own settings -----------------------------------------------------------------------
//
// After Rest in the corner: how big the rings are and how far apart, how many planets each ring
// holds (which is also how far apart they sit), and how often each kind of sky event comes. Kept on
// the server (`PUT /horizon/map/settings`) with the planets' places. A change to how many a ring
// holds rearranges every planet in the order the orbits began, the ones the reader dragged included,
// and the panel says so beside those controls.

//: **One save in flight per thing saved, and the newest value wins.** Each save carries the whole
//: object, so the order the server receives them in decides what it keeps; with two in flight an
//: older one could land last and the server keep a value the screen no longer showed. A saver sends
//: one request at a time and, when it comes back, the newest value asked for meanwhile (every value
//: between is skipped). A failure puts back the last value the server confirmed, so the screen never
//: shows what was not saved. `confirmed` starts as the value before the first change.
function latestSaver(send, { confirmed, done, failed }) {
  let inflight = false;
  let pending;
  let waiting = false;
  const pump = async () => {
    if (inflight || !waiting) return;
    const value = pending;
    waiting = false;
    inflight = true;
    try {
      const reply = await send(value);
      confirmed = value;
      if (!waiting && done) done(reply, value);
    } catch (err) {
      if (!waiting && failed) failed(err, confirmed);
    } finally {
      inflight = false;
      void pump();
    }
  };
  return {
    save(value) {
      pending = value;
      waiting = true;
      void pump();
    },
    //: Nothing in flight and nothing waiting: the saver can be dropped and made afresh from what the
    //: server last sent, so its `confirmed` is never older than the server.
    idle: () => !inflight && !waiting,
  };
}

//: What the server last sent for the map (`GET /horizon/map`), the starting point of every saver's
//: `confirmed`: the screen's own state may already hold a value not yet saved, or one the server
//: has since changed (a rearrangement, a reset, another window). Each read of the map drops the
//: savers that are idle, so the next change makes a new one from the newer copy.
//: `writes` counts each save's start and end and `sending` how many are in flight, so a read can
//: tell that it overlapped one; `reread` is the read owed once they have settled.
const mapServer = { places: {}, settings: null, writes: 0, sending: 0, reread: null };

//: A `latestSaver` for the map, counted in `mapServer` so a read overlapping it is read again.
function mapSaver(send, hooks) {
  return latestSaver(async (value) => {
    mapServer.writes += 1;
    mapServer.sending += 1;
    try {
      return await send(value);
    } finally {
      mapServer.sending -= 1;
      mapServer.writes += 1;
      if (!mapServer.sending) rereadMap();
    }
  }, hooks);
}

function rereadMap() {
  const owed = mapServer.reread;
  mapServer.reread = null;
  if (owed) void renderStarMap({ quiet: owed === "quiet" });
}

function dropIdleSavers() {
  for (const savers of [planetCard.savers, planetDrag.savers]) {
    for (const [slug, saver] of savers) if (saver.idle()) savers.delete(slug);
  }
  if (mapSettingsUi.saver && mapSettingsUi.saver.idle()) mapSettingsUi.saver = null;
}

const mapSettingsUi = { saveTimer: 0, saver: null, rearranged: false };

//: The map's settings, saved through one `mapSaver`. A change becomes the map's settings at once
//: (so a later change builds on it) and cancels a size save still waiting out its pause.
function saveMapSettings(next) {
  clearTimeout(mapSettingsUi.saveTimer);
  if (!mapSettingsUi.saver) {
    mapSettingsUi.saver = mapSaver(async (value) => {
      const got = await api("/horizon/map/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(value),
      });
      // Any save in a run that rearranged the planets means new places, even if the last did not.
      mapSettingsUi.rearranged = mapSettingsUi.rearranged || got.rearranged;
      return got;
    }, {
      confirmed: mapServer.settings || MAP_SETTINGS_DEFAULT,
      // The screen already shows the newest value; overwriting it with the reply could undo a size
      // still waiting out its pause. The reply becomes the server's copy.
      done: (got) => {
        mapServer.settings = got.settings;
        if (mapSettingsUi.rearranged) {
          mapSettingsUi.rearranged = false;
          starMap.dropShift.clear();
          void renderStarMap();
        }
      },
      failed: (err, confirmed) => {
        starMap.settings = confirmed;
        const panel = horizonEl("map-settings");
        if (!panel.hidden) paintMapSettings(panel);
        drawStarMap();
        if (mapSettingsUi.rearranged) {
          mapSettingsUi.rearranged = false;
          void renderStarMap();
        }
        notify(t("err.mapSettings", `Could not save the map settings: ${err.message}`, { message: err.message }));
      },
    });
  }
  starMap.settings = next;
  mapSettingsUi.saver.save(next);
}

function paintMapSettings(panel) {
  panel.textContent = "";
  const current = () => starMap.settings || MAP_SETTINGS_DEFAULT;
  panel.appendChild(elt("h3", "map-settings-title", t("mapSettings.open", "Map settings")));
  const range = (key, label, min, max, step, { live }) => {
    const row = elt("label", "map-settings-row");
    const name = elt("span", "map-settings-name", label);
    const value = elt("span", "map-settings-value", String(current()[key]));
    const input = document.createElement("input");
    input.type = "range";
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(current()[key]);
    input.addEventListener("input", () => {
      value.textContent = input.value;
      if (!live) return;
      // Sizes are drawn as they change and saved once the reader pauses.
      starMap.settings = { ...current(), [key]: Number(input.value) };
      drawStarMap();
      clearTimeout(mapSettingsUi.saveTimer);
      mapSettingsUi.saveTimer = setTimeout(() => void saveMapSettings(current()), 400);
    });
    // A count rearranges the planets, so it is saved once, when the reader lets go.
    if (!live) input.addEventListener("change", () => void saveMapSettings({ ...current(), [key]: Number(input.value) }));
    row.append(name, value, input);
    return row;
  };
  panel.appendChild(elt("h4", "map-settings-section", t("mapSettings.rings", "Rings")));
  panel.appendChild(range("inner_ring", t("mapSettings.innerRing", "Inner ring size"), 180, 480, 10, { live: true }));
  panel.appendChild(range("ring_gap", t("mapSettings.ringGap", "Space between rings"), 80, 320, 10, { live: true }));
  panel.appendChild(elt("h4", "map-settings-section", t("mapSettings.planets", "Planets per ring")));
  panel.appendChild(range("first_ring_slots", t("mapSettings.firstRing", "On the inner ring"), 1, 12, 1, { live: false }));
  panel.appendChild(range("slots_step", t("mapSettings.slotsStep", "More on each ring outward"), 0, 8, 1, { live: false }));
  panel.appendChild(elt("p", "map-settings-note", t("mapSettings.rearrangeNote",
    "Fewer places on a ring set its planets further apart. Changing these rearranges every planet in the order its orbit began, including ones you dragged.")));
  panel.appendChild(elt("h4", "map-settings-section", t("mapSettings.sky", "Sky events")));
  const kinds = [
    ["meteor", t("mapSettings.meteor", "Meteors")], ["shower", t("mapSettings.shower", "Meteor showers")],
    ["comet", t("mapSettings.comet", "Comets")], ["rock", t("mapSettings.rock", "Passing rocks")],
  ];
  const levels = [
    ["off", t("mapSettings.off", "Off")], ["rare", t("mapSettings.rare", "Rare")],
    ["normal", t("mapSettings.normal", "Usual")], ["often", t("mapSettings.often", "Often")],
  ];
  kinds.forEach(([kind, label]) => {
    const row = elt("label", "map-settings-row");
    const select = document.createElement("select");
    levels.forEach(([level, word]) => {
      const option = document.createElement("option");
      option.value = level;
      option.textContent = word;
      select.appendChild(option);
    });
    select.value = current().events[kind];
    select.addEventListener("change", () => {
      void saveMapSettings({ ...current(), events: { ...current().events, [kind]: select.value } });
    });
    row.append(elt("span", "map-settings-name", label), select);
    panel.appendChild(row);
  });
  mapSkySettings(panel);
  const reset = elt("button", "btn map-settings-reset", t("mapSettings.reset", "Back to the defaults"));
  reset.type = "button";
  reset.addEventListener("click", async () => {
    await saveMapSettings(MAP_SETTINGS_DEFAULT);
    paintMapSettings(panel);
    drawStarMap();
  });
  panel.appendChild(reset);
}

//: Penny keeps an empty map company: one scene, chosen when the map becomes empty and kept while it
//: stays so (a redraw does not swap her for another), and a new one the next time it empties.
function syncEmptyScene(sceneBox, empty) {
  if (empty && sceneBox.hidden && window.PennyScenes) {
    const lang = typeof uiLang === "function" && uiLang().startsWith("zh") ? "zh" : "en";
    window.PennyScenes.mount(sceneBox, { lang });
  }
  sceneBox.hidden = !empty;
}

//: Penny's caption on an empty map follows the interface language: the same scene, mounted again.
window.addEventListener("ui-lang-changed", () => {
  const box = document.getElementById("starmap-empty-scene");
  const showing = box && !box.hidden && box.querySelector(".penny-scene");
  if (!showing || !window.PennyScenes) return;
  const lang = typeof uiLang === "function" && uiLang().startsWith("zh") ? "zh" : "en";
  window.PennyScenes.mount(box, { name: showing.dataset.scene, lang });
});

// --- the fine sky -----------------------------------------------------------------------------------
//
// In the dark theme, on a machine that can afford it, the Horizon is drawn as a black hole whose light
// is bent (`sky-gl.js`), on a canvas behind the map. The SVG keeps everything else: planets, rings,
// labels and every control, so the reader presses and reads exactly what they did before. Only the
// SVG's own black hole, star field and nebulae step aside. The light theme never gets it: a window
// of deep space in a paper page tears the page in two.
//
// Whether a machine can afford it is found out here, where the GPU is: the server cannot see it, and
// in the desktop app the page and the server share one machine anyway. A browser without WebGL2, or
// whose GPU is software, is never offered it. Otherwise a short benchmark the first time picks the
// quality, remembered for that GPU in this browser, and a sky that later stutters steps itself down
// and, in Auto, gives way to the ordinary map with a word about why.

//: Schwarzschild radii per map unit's worth of the hole: the SVG's core is 27 units across in radius,
//: and a black hole's shadow is about 2.6 Schwarzschild radii, so one radius is about 10.4 units.
const SKY_RS_UNITS = 10.4;
const SKY_PREF_KEY = "penumbra-map-quality";
const SKY_BENCH_KEY = "penumbra-map-bench";

//: The reader's choice (auto, fine, off), what the machine allowed (`probe`), the canvas's sky, why
//: it is off when it is (`failed`), and the settings note that says so (`note`, while it is shown).
const fineSky = { pref: "auto", probe: null, sky: null, failed: "", quality: "", note: null, ready: false };

function skyPref() {
  try {
    const stored = localStorage.getItem(SKY_PREF_KEY);
    return ["auto", "fine", "off"].includes(stored) ? stored : "auto";
  } catch {
    return "auto";
  }
}

function themeIsDark() {
  const set = document.documentElement.getAttribute("data-theme");
  if (set) return set === "dark";
  return Boolean(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
}

//: The canvas's area in CSS pixels, by which a remembered benchmark is matched: a frame measured in a
//: small window says little about a full screen.
function skyArea() {
  const svg = horizonEl("starmap-svg");
  return svg ? Math.round(svg.clientWidth * svg.clientHeight) : 0;
}

//: A remembered benchmark for this GPU at about this size, in this browser: a convenience, so the map
//: does not pause to measure at every launch. Any failure to read it just measures again.
function rememberedBench(renderer) {
  try {
    const got = JSON.parse(localStorage.getItem(SKY_BENCH_KEY) || "null");
    const area = skyArea();
    const near = got && got.area > 0 && area > 0 && Math.max(area / got.area, got.area / area) <= 1.5;
    return got && got.renderer === renderer && near && got.ms > 0 ? got.ms : 0;
  } catch {
    return 0;
  }
}

function rememberBench(renderer, ms) {
  try {
    localStorage.setItem(SKY_BENCH_KEY, JSON.stringify({ renderer, ms, area: skyArea() }));
  } catch {
    // Unremembered: it measures again next time.
  }
}

//: Where the hole is on the canvas, from the SVG's own transform, so the sky follows every pan, zoom
//: and resize exactly. The canvas is laid over the SVG's box first, measured from both boxes: an
//: `<svg>` has no `offsetLeft`, so its position inside the map is the difference of the two rects.
function skyView() {
  const map = horizonEl("starmap");
  const svg = horizonEl("starmap-svg");
  const canvas = horizonEl("starmap-sky");
  const world = starMap.world;
  if (!map || !svg || !canvas || !world || !world.isConnected) return null;
  const box = svg.getBoundingClientRect();
  const frame = map.getBoundingClientRect();
  canvas.style.left = `${box.left - frame.left - map.clientLeft}px`;
  canvas.style.top = `${box.top - frame.top - map.clientTop}px`;
  canvas.style.width = `${box.width}px`;
  canvas.style.height = `${box.height}px`;
  const m = world.getScreenCTM();
  if (!m) return null;
  const hole = {
    x: m.a * MAP_CENTRE.x + m.c * MAP_CENTRE.y + m.e - box.left,
    y: m.b * MAP_CENTRE.x + m.d * MAP_CENTRE.y + m.f - box.top,
  };
  return { cx: hole.x, cy: hole.y, pxPerRs: Math.hypot(m.a, m.b) * SKY_RS_UNITS, ...(skyWorlds(m, box, hole) || {}) };
}

//: A moon's state as the fine sky draws it, the colour of its edge: 1 summarised (gold), 2 not yet
//: (blue-grey), 3 added inside its orbit (an edge only), 5 could not be read (red), 6 being read or
//: summarised (dim copper). (4 is a passing rock's neutral edge.)
function skyMoonState(item) {
  if (!item) return 2;
  if (item.kind === "local") return 3;
  if (item.state === "ready") return 1;
  if (item.state === "failed") return 5;
  if (["queued", "parsing", "stored_unindexed", "distilling"].includes(item.state)) return 6;
  return 2;
}

//: Each kind of world as the fine sky draws it: a family (0 continents, 1 bands, 2 lava, 3 ice,
//: 4 craters) and three colours from its palette (`PLANET_KINDS`), linear, for the shader.
const SKY_FAMILY = {
  terran: 0, archipelago: 0, desert: 0, jungle: 0, toxic: 0, ocean: 0, eyeball: 0, red: 0, sulfur: 0,
  gas: 1, ringed: 1, iceGiant: 1, hotJupiter: 1, cloudy: 1, lava: 2, ice: 3, barren: 4, carbon: 4,
};
const skyPalettes = new Map();
function skyPalette(kind) {
  if (skyPalettes.has(kind)) return skyPalettes.get(kind);
  const paint = PLANET_KINDS[kind] || PLANET_KINDS.barren;
  const linear = (hex) => {
    const n = parseInt((hex || "#000000").slice(1), 16);
    return [n >> 16, (n >> 8) & 255, n & 255].map((c) => Math.pow(c / 255, 2.2));
  };
  const second = (paint.land && paint.land[0]) || (paint.bands && paint.bands[0]) || paint.crater || paint.glow || paint.base;
  const air = paint.atmo || (kind === "lava" ? null : null);
  const look = {
    family: SKY_FAMILY[kind] ?? 4, base: linear(paint.base), second: linear(second),
    atmo: air ? linear(air).map((c) => c * 0.9) : [0, 0, 0], emissive: kind === "lava" ? 1 : 0,
  };
  skyPalettes.set(kind, look);
  return look;
}

//: How far an animated group has turned, from its CSS animation's clock, in radians clockwise (as
//: SVG rotates), so a moon or a double planet in the fine sky stands where the SVG would draw it.
function skySpin(el) {
  const anim = el && typeof el.getAnimations === "function" ? el.getAnimations()[0] : null;
  if (!anim || !anim.effect) return 0;
  const timing = anim.effect.getTiming();
  const dur = Number(timing.duration) || 1;
  const turn = (((Number(anim.currentTime) || 0) % dur) / dur) * Math.PI * 2;
  return timing.direction === "reverse" ? -turn : turn;
}

//: The planets, moons, dots round the Horizon and the sky's travellers, as the fine sky's instance
//: data: positions and sizes in the canvas's CSS pixels, each lit from the hole's place on screen.
function skyWorlds(m, box, hole) {
  const scene = starMap.scene;
  if (!scene) return null;
  const k = Math.hypot(m.a, m.b);
  const px = (x, y) => [m.a * x + m.c * y + m.e - box.left, m.b * x + m.d * y + m.f - box.top];
  const now = performance.now() / 1000;
  // Under reduced motion nothing turns, and the frame is drawn only when the view moves.
  const moving = motionAllowed();
  const bodies = [];
  const streaks = [];
  const light = (x, y) => {
    const dx = hole.x - x;
    const dy = hole.y - y;
    const len = Math.hypot(dx, dy) || 1;
    return [dx / len, -dy / len];
  };
  const body = (x, y, r, family, seed, spin, alpha, ringed, state, tilt, look, irregular = 0) => {
    const [lx, ly] = light(x, y);
    bodies.push(x, y, r, family, seed, spin, alpha, ringed ? 1 : 0, lx, ly, state, tilt,
      ...look.base, look.emissive || 0, ...look.second, irregular, ...look.atmo, 0);
  };
  const rock = { base: [0.16, 0.15, 0.14], second: [0.07, 0.065, 0.06], atmo: [0, 0, 0], emissive: 0 };
  const turnAt = (x, y, a) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
  // A moon lit by a tag lens is larger and edged in gold, as the drawn map marks it.
  const drawMoon = (moon, x, y, alpha) => body(x, y, (moon.lensed ? 4 : 2.5) * k, 5, moon.seed,
    moving ? now * 0.2 : 0, moon.faded ? 0.15 : alpha, false, moon.lensed ? 1 : moon.state, 0, rock, 1);
  // Behind ones first, so a planet the map keeps in front (chosen, pointed at) is drawn over a
  // planet it passes; each takes the opacity its SVG group has (dimmed by a lens, faded behind).
  const order = [...scene.planets].sort((a, b) =>
    Number(b.group.classList.contains("is-behind")) - Number(a.group.classList.contains("is-behind")));
  order.forEach((entry) => {
    const pos = planetAt(entry.p);
    const faded = Number(getComputedStyle(entry.group).opacity) || 0;
    const pairTurn = entry.pair ? skySpin(entry.pair) : 0;
    (entry.looks || []).forEach((look) => {
      const [ox, oy] = turnAt(look.at * entry.p.r, 0, pairTurn);
      const [x, y] = px(pos.x + ox, pos.y + oy);
      const palette = skyPalette(look.kind);
      const spin = entry.still || !moving ? 0 : (now / Math.max(look.terrain.spin || 60, 1)) * Math.PI * 2;
      body(x, y, entry.p.r * look.size * k, palette.family, (look.seed * 97.31) % 1, spin, faded,
        look.terrain.ringed, 0, ((look.terrain.tilt || -20) * Math.PI) / 180, palette);
    });
    const ringTurn = skySpin(entry.moonRing);
    (entry.moons || []).forEach((moon) => {
      const [ox, oy] = turnAt(moon.x, moon.y, ringTurn);
      const [x, y] = px(pos.x + ox, pos.y + oy);
      drawMoon(moon, x, y, faded);
    });
  });
  if (scene.loose) {
    const looseTurn = skySpin(scene.loose.ring);
    scene.loose.items.forEach((moon) => {
      const [ox, oy] = turnAt(moon.x, moon.y, looseTurn);
      const [x, y] = px(MAP_CENTRE.x + ox, MAP_CENTRE.y + oy);
      drawMoon(moon, x, y, 1);
    });
  }
  skyActive.forEach((item) => {
    if (item.cx === undefined || !item.fade) return;
    const [x, y] = px(item.cx, item.cy);
    const rad = (item.angle * Math.PI) / 180;
    const dir = [Math.cos(rad), Math.sin(rad)];
    if (item.kind === "map-meteor") {
      streaks.push(x, y, dir[0], dir[1], Math.max(item.len, 30) * k, 0.9 * k + 0.4, item.fade, 0);
    } else if (item.kind === "map-comet") {
      // The tails stream away from the hole, whichever way the comet travels.
      const away = [x - hole.x, y - hole.y];
      const len = Math.hypot(away[0], away[1]) || 1;
      const tail = [-away[0] / len, -away[1] / len];
      streaks.push(x, y, tail[0], tail[1], 90 * k, 1.4 * k + 0.5, item.fade, 1);
      streaks.push(x, y, tail[0] * 0.9 + dir[0] * 0.1, tail[1] * 0.9 + dir[1] * 0.1, 70 * k, 2.6 * k + 0.6, item.fade, 2);
      body(x, y, 5 * k, 6, 0, 0, item.fade, false, 0, 0, { base: [0.85, 0.95, 1.0], second: [0, 0, 0], atmo: [0, 0, 0] });
    } else if (item.kind === "map-rock") {
      body(x, y, 5 * k, 5, item.seed, (now - item.t0 / 1000) * 0.9, item.fade, false, 4, 0, rock, 1);
    }
  });
  return {
    bodies: new Float32Array(bodies), bodyCount: bodies.length / 24,
    streaks: new Float32Array(streaks), streakCount: streaks.length / 8,
    // Moving, every frame differs anyway; still, only what is drawn decides whether to draw again.
    worldsKey: moving ? `${Math.round(now * 60)}` : `${bodies.length}|${streaks.length}|${bodies.slice(0, 240).join(",")}`,
  };
}

function setFineSkyShown(on) {
  const map = horizonEl("starmap");
  const canvas = horizonEl("starmap-sky");
  if (!map || !canvas) return;
  map.classList.toggle("is-fine", on);
  canvas.hidden = !on;
  starMap.fine = on;
}

//: What the settings note says, worked out from the state every time rather than set along the way,
//: so it can never describe a sky the page is not drawing (invariant 60).
function skyStatus() {
  if (!themeIsDark()) return t("sky.statusLight", "Only in the dark theme.");
  if (fineSky.pref === "off") return t("sky.statusOff", "Off: the ordinary map.");
  const why = {
    software: t("sky.statusSoftware", "Not on this computer: its graphics are drawn by the processor."),
    "no-webgl2": t("sky.statusNoGl", "Not on this computer: it has no WebGL2."),
    error: t("sky.statusError", "Not on this computer: the sky could not be drawn."),
    slow: t("sky.statusSlow", "Turned off: this computer could not keep it smooth."),
    lost: t("sky.statusLost", "Turned off: the graphics stopped responding."),
  }[fineSky.failed];
  if (why) return why;
  if (fineSky.sky) return skyStatusFor(fineSky.quality);
  return t("sky.statusWaiting", "On when the star map is shown.");
}

function paintSkyNote() {
  fineSky.status = skyStatus();
  if (fineSky.note && fineSky.note.isConnected) fineSky.note.textContent = fineSky.status;
}

//: A context that was lost, or given up, cannot draw again: a retry gets a new canvas in its place.
function freshSkyCanvas() {
  const old = horizonEl("starmap-sky");
  if (!old) return;
  const fresh = document.createElement("canvas");
  fresh.className = old.className;
  fresh.id = old.id;
  fresh.setAttribute("aria-hidden", "true");
  fresh.hidden = true;
  old.replaceWith(fresh);
}

//: Gives the sky up: torn down (its own context loss is not news), its reason kept for the note.
function dropSky(reason, { tell = false } = {}) {
  if (fineSky.sky) fineSky.sky.destroy();
  fineSky.sky = null;
  fineSky.failed = reason;
  setFineSkyShown(false);
  paintSkyNote();
  if (tell) notify(fineSky.status);
}

//: Brings the sky in line with everything it depends on: the reader's choice, the theme, which view
//: is up, whether the window is seen, and what the machine allowed. Called whenever any of them moves.
function syncFineSky() {
  if (!fineSky.ready) return;
  const sky = window.PenumbraSky;
  fineSky.pref = skyPref();
  const onMap = viewIsHorizon() && viewMode("horizon") === "map" && !document.hidden;
  const wanted = Boolean(sky) && fineSky.pref !== "off" && themeIsDark() && !fineSky.failed;
  if (!wanted || !onMap) {
    if (fineSky.sky) fineSky.sky.stop();
    setFineSkyShown(false);
    paintSkyNote();
    return;
  }
  if (!fineSky.probe) fineSky.probe = sky.probe();
  if (!fineSky.probe.ok) {
    fineSky.failed = fineSky.probe.reason === "software" ? "software" : "no-webgl2";
    setFineSkyShown(false);
    paintSkyNote();
    return;
  }
  if (!fineSky.sky) {
    const canvas = horizonEl("starmap-sky");
    // Laid out (and hidden behind the map's SVG while measuring) before anything is drawn.
    setFineSkyShown(true);
    skyView();
    let made = null;
    try {
      made = sky.create(canvas, {
        quality: "medium",
        view: skyView,
        still: !motionAllowed(),
        onSlow: (down) => {
          if (down) {
            fineSky.quality = down;
            paintSkyNote();
          } else if (fineSky.pref === "auto") {
            dropSky("slow", { tell: true });
          }
        },
        onLost: () => {
          fineSky.sky = null;
          dropSky("lost", { tell: true });
        },
      });
    } catch (err) {
      made = null;
      console.warn(err);
    }
    if (!made) {
      dropSky("error");
      return;
    }
    fineSky.sky = made;
    const renderer = fineSky.probe.renderer;
    let ms = rememberedBench(renderer);
    if (!ms) {
      ms = made.benchmark();
      rememberBench(renderer, ms);
    }
    const chosen = sky.chooseQuality(ms);
    if (!chosen && fineSky.pref === "auto") {
      dropSky("slow", { tell: true });
      return;
    }
    fineSky.quality = chosen || "low";
    made.setQuality(fineSky.quality);
  }
  setFineSkyShown(true);
  fineSky.sky.start();
  paintSkyNote();
}

function skyStatusFor(quality) {
  const word = {
    high: t("sky.qualityHigh", "high"), medium: t("sky.qualityMedium", "medium"), low: t("sky.qualityLow", "low"),
  }[quality] || quality;
  return t("sky.statusOn", `On, at ${word} quality.`, { quality: word });
}

function initFineSky() {
  fineSky.ready = true;
  // The theme and the view each change in several places; watching the attributes they set catches
  // every one of them. Switching the Horizon between list and map changes neither, so
  // `applyViewMode` calls `syncFineSky` itself.
  const watch = new MutationObserver(() => syncFineSky());
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  watch.observe(document.body, { attributes: true, attributeFilter: ["data-view"] });
  if (window.matchMedia) {
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => syncFineSky());
  }
  document.addEventListener("visibilitychange", () => syncFineSky());
  window.addEventListener("ui-lang-changed", () => paintSkyNote());
  syncFineSky();
}

//: The map settings' sky section: the choice, and a line saying what it does on this computer.
function mapSkySettings(panel) {
  panel.appendChild(elt("h4", "map-settings-section", t("sky.section", "Sky quality")));
  const row = elt("label", "map-settings-row");
  const select = document.createElement("select");
  [["auto", t("sky.auto", "Auto")], ["fine", t("sky.fine", "Fine")], ["off", t("sky.off", "Power saving")]]
    .forEach(([value, word]) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = word;
      select.appendChild(option);
    });
  select.value = skyPref();
  const note = elt("p", "map-settings-note", skyStatus());
  fineSky.note = note;
  select.addEventListener("change", () => {
    try {
      localStorage.setItem(SKY_PREF_KEY, select.value);
    } catch {
      // Kept for this page only.
    }
    // Asking again is a fresh chance: a sky given up for being slow, or whose graphics stopped,
    // may be asked for by name, on a new canvas since the old one's context is gone.
    if (select.value === "fine" && (fineSky.failed === "slow" || fineSky.failed === "lost")) {
      fineSky.failed = "";
      freshSkyCanvas();
    }
    syncFineSky();
    paintSkyNote();
  });
  row.append(elt("span", "map-settings-name", t("sky.label", "Black hole and stars")), select);
  panel.appendChild(row);
  panel.appendChild(note);
  panel.appendChild(elt("p", "map-settings-note", t("sky.help",
    "Fine draws the Horizon as a black hole whose light is bent, in the dark theme only. Auto turns it on when this computer can keep it smooth. Kept in this browser.")));
}

function initMapSettings() {
  const open = horizonEl("map-settings-open");
  const panel = horizonEl("map-settings");
  const close = () => {
    panel.hidden = true;
    open.setAttribute("aria-expanded", "false");
  };
  open.addEventListener("click", () => {
    if (!panel.hidden) {
      close();
      return;
    }
    paintMapSettings(panel);
    panel.hidden = false;
    open.setAttribute("aria-expanded", "true");
    panel.querySelector("input, select")?.focus();
  });
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    close();
    open.focus();
  });
  document.addEventListener("pointerdown", (event) => {
    if (panel.hidden || panel.contains(event.target) || open.contains(event.target)) return;
    close();
  });
  // Escape closes it from anywhere, not only with focus inside it, unless a dialog is open above it.
  // In the capture phase, so it wins over the map's own Escape (which would close the planet card).
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || aModalIsOpen()) return;
    // Only while it is on screen, and never taking Escape from a field, menu, picker or other dialog
    // that has focus (they close on it themselves); from inside the panel it is the panel's.
    if (panel.hidden || panel.closest("[hidden]")) return;
    if (!viewIsHorizon() || viewMode("horizon") !== "map") return;
    if (!panel.contains(event.target) && arrowsTakenElsewhere(event)) return;
    event.preventDefault();
    event.stopPropagation();
    close();
    open.focus();
  }, true);
}

// --- walking the map with the arrow keys ---------------------------------------------------------
//
// Left and Right step from planet to planet, clockwise as they stand on screen (`planetsOnScreen`). Down
// goes into the chosen planet's moons, where Left and Right step from moon to moon, and Up comes back
// to the planet. Pointing at a small moving planet is hard; these keys make every one reachable.

//: Where an arrow key goes from here, as an `openMapFocus` argument, or null when it goes nowhere.
//: Pure, so the walk itself is tested without a map (`tests/test_web_behaviour.py`).
function mapKeyMove(key, orbits, selected, focus) {
  if (!orbits.length) return null;
  const at = orbits.findIndex((orbit) => orbit.slug === selected);
  const step = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
  const moonFocus = (moon, slug) => ({
    kind: "capture", id: moon.id, title: moon.title, state: moon.state, orbit: slug,
  });
  if (at >= 0 && focus && focus.kind === "capture") {
    if (key === "ArrowUp") return { kind: "planet", orbit: selected };
    const moons = orbits[at].moons || [];
    if (!step || !moons.length) return null;
    const here = moons.findIndex((moon) => moon.id === focus.id);
    const next = here < 0 ? (step > 0 ? 0 : moons.length - 1) : (here + step + moons.length) % moons.length;
    return moonFocus(moons[next], selected);
  }
  if (step) {
    const next = at < 0 ? (step > 0 ? 0 : orbits.length - 1) : (at + step + orbits.length) % orbits.length;
    return { kind: "planet", orbit: orbits[next].slug };
  }
  if (key === "ArrowDown" && at >= 0 && !focus) {
    const moons = orbits[at].moons || [];
    return moons.length ? moonFocus(moons[0], selected) : null;
  }
  return null;
}

//: Whether an arrow key belongs to something else on the page: a field, a control that moves with
//: arrows of its own (tabs, menus, the panel grips), a picker or an open dialog.
function arrowsTakenElsewhere(event) {
  const target = event.target;
  const owners = [
    "input", "textarea", "select", "[contenteditable='']", "[contenteditable='true']", "[role='tab']",
    "[role='separator']", "[role='menu']", "[role='menuitem']", "[role='listbox']", "[role='option']",
    "[role='slider']", "[role='dialog']", "[role='alertdialog']", ".lens-picker",
  ].join(", ");
  if (target && target.closest && target.closest(owners)) return true;
  return aModalIsOpen();
}

//: Whether any dialog that takes the whole page (`aria-modal`) is open.
function aModalIsOpen() {
  return [...document.querySelectorAll("[aria-modal='true']")].some((dialog) => !dialog.closest("[hidden]"));
}

//: Whether a key press is the map's to take: on the map's screen, with no modifier but Shift, not
//: mid-composition, not already taken, and not owned by a field, menu, picker or dialog.
function mapKeyFree(event) {
  if (event.defaultPrevented || event.isComposing) return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  return viewIsHorizon() && viewMode("horizon") === "map" && !arrowsTakenElsewhere(event);
}

//: When the arrow keys last moved, so a held key steps at a walking pace instead of redrawing the
//: map and refetching a card for every auto-repeat.
const mapKeyPace = { at: 0 };

//: The planets in the order they stand on screen: clockwise by angle round the Horizon, starting at
//: the top, as the map turns now. Right is the next one clockwise, so the keys go where the eye goes
//: rather than in the order the planets were placed.
function planetsOnScreen() {
  if (!starMap.scene) return starMap.orbits;
  const angle = new Map(starMap.scene.planets.map(({ p }) => {
    const at = planetAt(p);
    const turn = Math.atan2(at.y - MAP_CENTRE.y, at.x - MAP_CENTRE.x) + Math.PI / 2;
    return [p.orbit.slug, ((turn % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)];
  }));
  return [...starMap.orbits].sort((a, b) => (angle.get(a.slug) ?? 0) - (angle.get(b.slug) ?? 0));
}

//: A few words for a screen reader about where the keys went. The card, which a step rebuilds, is
//: kept quiet while the keys walk (its own `aria-live` would read all of it at every step) and
//: speaks again once the pointer is back on the map.
function announceMapStep(move) {
  const card = horizonEl("starmap-card");
  card.setAttribute("aria-live", "off");
  const orbit = starMap.orbits.find((o) => o.slug === move.orbit);
  if (!orbit) return;
  let words;
  if (move.kind === "capture") {
    const moons = orbit.moons || [];
    const at = moons.findIndex((moon) => moon.id === move.id) + 1;
    words = t("map.announceMoon", `${captureName(move.title)}, ${at} of ${moons.length} in ${orbit.title}`,
      { name: captureName(move.title), n: at, total: moons.length, orbit: orbit.title });
  } else {
    const ring = planetPlace(orbit).ring + 1;
    words = t("map.announcePlanet", `${orbit.title}, ring ${ring}`, { name: orbit.title, n: ring });
  }
  // Emptied first, so the same words twice (Up back to the planet just left) are still read.
  const say = horizonEl("map-announce");
  say.textContent = "";
  requestAnimationFrame(() => { say.textContent = words; });
}

const MAP_ZOOM_KEYS = { "+": 1.25, "=": 1.25, "-": 0.8, "_": 0.8 };

function initMapKeys() {
  // Coming back from another window or app, where a capture may have been edited, filed or
  // summarised: the moons read ahead are read again when they are next stepped to.
  window.addEventListener("focus", () => keepOnlyFocusedCapture());
  // The card speaks again as soon as the reader does anything but walk: a pointer anywhere, or any
  // key other than the arrows (a keyboard reader who walked once would otherwise never hear it).
  const voice = () => horizonEl("starmap-card").setAttribute("aria-live", "polite");
  document.addEventListener("pointerdown", voice, true);
  // A bare modifier is not the reader doing something else (a screen reader's own keys pass through
  // here), and an autofill keydown can come without a key at all.
  const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);
  document.addEventListener("keydown", (event) => {
    const key = event.key || "";
    if (!key.startsWith("Arrow") && !MODIFIERS.has(key)) voice();
  }, true);
  document.addEventListener("keydown", (event) => {
    // Zoom from anywhere on the map's screen, not only with focus inside the map: + and - (with or
    // without Shift, as keyboards place them) and 0 for the whole view.
    const zoom = MAP_ZOOM_KEYS[event.key];
    if ((zoom || event.key === "0") && mapKeyFree(event)) {
      event.preventDefault();
      if (zoom) zoomBy(zoom);
      else cameraHome();
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    if (event.shiftKey || !mapKeyFree(event)) return;
    const move = mapKeyMove(event.key, planetsOnScreen(), starMap.selected, starMap.focus);
    if (!move) return;
    event.preventDefault();
    if (event.repeat && performance.now() - mapKeyPace.at < 120) return;
    mapKeyPace.at = performance.now();
    announceMapStep(move);
    openMapFocus(move);
    // Focus follows to the planet, so a screen reader names where the keys went and the planet holds
    // still while it is read.
    const key = `orbit:${move.orbit}`;
    [...horizonEl("starmap-svg").querySelectorAll("[data-key]")].find((el) => el.dataset.key === key)
      ?.focus({ preventScroll: true });
  });
}

function initStarMapCamera() {
  const svg = horizonEl("starmap-svg");
  if (!svg || svg.dataset.camera) return;
  svg.dataset.camera = "on";
  svg.addEventListener("wheel", (event) => {
    event.preventDefault();
    const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0015));
    zoomBy(factor, clientToView(svg, event.clientX, event.clientY));
  }, { passive: false });
  svg.addEventListener("pointerdown", (event) => {
    if (event.button !== 0
      || event.target.closest(".map-planet, .map-hit, .map-hole-hit, .map-hole-sub, .map-bridge-hit, .map-bridge-label")) return;
    event.preventDefault(); // no text selection starting under a pan
    mapPan.id = event.pointerId;
    mapPan.start = { cx: event.clientX, cy: event.clientY, x: mapCamera.x, y: mapCamera.y };
    mapPan.moved = false;
  });
  svg.addEventListener("pointermove", (event) => {
    if (mapPan.id !== event.pointerId || !mapPan.start) return;
    const dx = event.clientX - mapPan.start.cx;
    const dy = event.clientY - mapPan.start.cy;
    if (!mapPan.moved && Math.hypot(dx, dy) < 4) return;
    if (!mapPan.moved) {
      mapPan.moved = true;
      mapCamera.home = false;
      svg.setPointerCapture(event.pointerId);
      svg.classList.add("is-panning");
    }
    const scale = (svg.getScreenCTM() || { a: 1 }).a || 1;
    setCamera({ k: mapCamera.k, x: mapPan.start.x - dx / scale / mapCamera.k, y: mapPan.start.y - dy / scale / mapCamera.k });
  });
  const endPan = (event) => {
    if (mapPan.id !== event.pointerId) return;
    const wasPan = mapPan.moved;
    mapPan.id = null;
    mapPan.start = null;
    svg.classList.remove("is-panning");
    // A click on empty space, not the end of a pan, closes the card.
    if (!wasPan && event.type === "pointerup" && (starMap.selected || starMap.focus)) closeMapFocus();
  };
  svg.addEventListener("pointerup", endPan);
  svg.addEventListener("pointercancel", endPan);
  horizonEl("starmap").addEventListener("keydown", (event) => {
    if (event.target.closest("input, select, textarea")) return;
    if (event.key === "+" || event.key === "=") zoomBy(1.25);
    else if (event.key === "-" || event.key === "_") zoomBy(0.8);
    else if (event.key === "0") cameraHome();
    else if (event.key === "Escape" && (starMap.selected || starMap.focus || mapCamera.k !== 1)) closeMapFocus();
    else return;
    event.preventDefault();
  });
  horizonEl("map-zoom-in").addEventListener("click", () => zoomBy(1.25));
  horizonEl("map-zoom-out").addEventListener("click", () => zoomBy(0.8));
  horizonEl("map-zoom-home").addEventListener("click", () => closeMapFocus());
}

// --- the card for the Horizon and for one capture ---------------------------------------------------

function mapCardClose(card) {
  const close = elt("button", "card-close", "×");
  close.type = "button";
  close.setAttribute("aria-label", t("map.closeCard", "Close"));
  close.title = t("map.closeCard", "Close");
  close.addEventListener("click", closeMapFocus);
  card.appendChild(close);
}

//: "File into…" for one capture. Only orbits it is not already in are offered.
//: Which capture's orbit menu was open, so the rebuild that follows each filing (the card and the
//: list repaint on refresh) opens it again and the reader can keep choosing.
//: `at` is when a filing from it began: only a repaint soon after that reopens it, so a picker that
//: went away with its row does not spring open the next time that capture is shown.
const orbitPickOpen = { nodeId: null, wrap: null, close: null, at: 0 };

//: One listener for every picker, not one per picker: the list repaints often, and each repaint
//: would otherwise leave another listener on the document for a wrap that no longer exists.
document.addEventListener("pointerdown", (event) => {
  const { wrap, close } = orbitPickOpen;
  // A confirm the filing raised (saved citations) is part of the filing, not a click away from it.
  if (event.target.closest && event.target.closest(".modal-overlay")) return;
  if (close && !(wrap && wrap.contains(event.target))) close();
});

//: The orbits a capture is in, as one control: a box that says where it is (in no orbit, in one by
//: name, or in several) and opens a list of every orbit with a tick on those it is in. Pressing an
//: orbit files it there or takes it out, and the list stays open so several can be chosen. It
//: replaces a native select, which could only do one thing at a time and could not show a capture
//: being in several orbits at once.
function orbitPicker(nodeId, memberships = []) {
  //: The rail's own labels (`facetLabels`): never the handle, and two alike orbits told apart.
  //: Sorted by name rather than in the rail's order, which follows counts: filing a capture changes
  //: a count, and the row just pressed would jump under the pointer.
  const known = facetView.orbits.length ? facetView.orbits : starMap.orbits;
  const labels = facetLabels(known);
  //: Keys only: `has` is the one question asked of it.
  const selected = new Map();
  for (const m of memberships || []) selected.set(m.orbit_id);
  //: A membership in an orbit the lists have not loaded yet (one "New orbit…" just opened, before
  //: the rail refreshes) is still shown and counted. Its name is asked of the server below, which
  //: also tells a new orbit from one deleted since, so neither is called the other.
  const unknown = [...selected.keys()].filter((key) => !known.some((o) => (o.slug || o.id) === key));
  const gone = new Set();
  const nameOf = (o) => labels.get(o.id) || orbitTitles.get(o.slug)
    || (gone.has(o.slug) ? t("horizon.filedInGone", "a deleted orbit") : t("app.untitled", "Untitled orbit"));
  const orbits = [...known, ...unknown.map((key) => ({ id: key, slug: key }))]
    .sort((a, b) => nameOf(a).localeCompare(nameOf(b), uiLang()));
  // Drawn as marks, as a capture's tags are: each orbit it is in as a copper mark with a remove,
  // then "+ Orbit", which opens the list. The list still files into several at once and ticks
  // where it already is; the marks say the same thing without opening it.
  const wrap = elt("div", "orbit-pick marks");
  const marks = elt("span", "marks");
  const trigger = elt("button", "orbit-pick-trigger mark mark-add");
  trigger.type = "button";
  trigger.setAttribute("aria-haspopup", "true");
  trigger.setAttribute("aria-expanded", "false");
  const label = elt("span", "orbit-pick-label", t("pick.add", "+ Orbit"));
  trigger.appendChild(label);
  // Where it is, in words, as the button's description: its name stays the "+ Orbit" it shows.
  const said = elt("span", "sr-only");
  said.id = `orbit-pick-said-${(orbitPicker.count = (orbitPicker.count || 0) + 1)}`;
  trigger.setAttribute("aria-describedby", said.id);
  let paintMenu = () => {};
  const paintLabel = () => {
    const chosen = orbits.filter((o) => selected.has(o.slug || o.id));
    said.textContent = !chosen.length
      ? t("pick.none", "In no orbit yet")
      : chosen.length === 1
        ? t("pick.one", `In \u201c${nameOf(chosen[0])}\u201d`, { name: nameOf(chosen[0]) })
        : t("pick.many", `In ${chosen.length} orbits`, { n: chosen.length });
    marks.textContent = "";
    // An empty row of marks would still take a gap before "+ Orbit".
    marks.hidden = !chosen.length;
    chosen.forEach((o) => {
      const key = o.slug || o.id;
      const mark = elt("span", "mark mark-orbit");
      // Its name goes to the orbit, as an orbit's chip in the list does.
      const go = elt("button", "mark-go", nameOf(o));
      go.type = "button";
      go.addEventListener("click", (event) => {
        event.stopPropagation();
        const orbit = starMap.orbits.find((one) => one.slug === key);
        if (orbit) void enterOrbit(orbit);
      });
      mark.appendChild(go);
      const out = elt("button", "mark-x", "\u00d7");
      out.type = "button";
      out.setAttribute("aria-label", t("pick.takeOut", `Take it out of ${nameOf(o)}`, { name: nameOf(o) }));
      out.title = out.getAttribute("aria-label");
      out.addEventListener("click", async (event) => {
        event.stopPropagation();
        out.disabled = true;
        const ok = await unfileCapture(nodeId, key, { label: nameOf(o), orbitId: o.id });
        out.disabled = false;
        if (ok === false) return;
        selected.delete(key);
        paintLabel();
        if (!menu.hidden) paintMenu();
        // The pressed × is gone with its mark; focus stays in the control rather than on <body>,
        // where the map's keys no longer reach.
        trigger.focus();
      });
      mark.appendChild(out);
      marks.appendChild(mark);
    });
  };
  paintLabel();
  if (unknown.length) {
    void api("/orbits").then((listed) => {
      const live = new Map((listed.orbits || []).map((o) => [o.slug || o.id, o]));
      unknown.forEach((key) => {
        const o = live.get(key);
        // Only the orbit's own words go into the shared cache, never a localised placeholder.
        if (o && (o.title || o.derived_title)) orbitTitles.set(key, o.title || o.derived_title);
        else if (!o) gone.add(key);
      });
      if (!wrap.isConnected) return;
      orbits.sort((a, b) => nameOf(a).localeCompare(nameOf(b), uiLang()));
      paintLabel();
      if (!menu.hidden) paintMenu();
    }).catch(() => {});
  }
  wrap.appendChild(marks);
  wrap.appendChild(trigger);
  wrap.appendChild(said);
  const menu = elt("div", "orbit-pick-menu");
  menu.setAttribute("role", "group");
  menu.hidden = true;
  wrap.appendChild(menu);
  let query = "";
  paintMenu = () => {
    menu.textContent = "";
    if (orbits.length > 6) {
      const search = document.createElement("input");
      search.type = "search";
      search.className = "orbit-pick-search";
      search.placeholder = t("pick.search", "Find an orbit");
      search.value = query;
      search.addEventListener("input", () => {
        query = search.value;
        paintItems();
      });
      menu.appendChild(search);
    }
    const list = elt("div", "orbit-pick-list");
    menu.appendChild(list);
    const paintItems = () => {
      list.textContent = "";
      const q = query.trim().toLowerCase();
      orbits.filter((o) => !q || nameOf(o).toLowerCase().includes(q)).forEach((o) => {
        const key = o.slug || o.id;
        const item = elt("button", "orbit-pick-item", nameOf(o));
        item.type = "button";
        item.setAttribute("aria-pressed", selected.has(key) ? "true" : "false");
        item.addEventListener("click", async () => {
          Object.assign(orbitPickOpen, { nodeId, at: performance.now() });
          item.disabled = true;
          const was = selected.has(key);
          const ok = was ? await unfileCapture(nodeId, key, { label: nameOf(o), orbitId: o.id }) : await fileCapture(nodeId, o.id, null, { label: nameOf(o) });
          item.disabled = false;
          orbitPickOpen.at = performance.now(); // a citation confirm may have held it open a while
          if (ok === false) return;
          if (was) selected.delete(key);
          else selected.set(key);
          item.setAttribute("aria-pressed", selected.has(key) ? "true" : "false");
          paintLabel();
        });
        list.appendChild(item);
      });
      // A new orbit is named here, or left for the model to name when the field is empty. The id is
      // still minted (invariant 37); the name is only its title.
      const fresh = document.createElement("input");
      fresh.type = "text";
      fresh.className = "orbit-pick-new";
      fresh.maxLength = 120;
      fresh.placeholder = t("pick.newPlaceholder", "New orbit: type a name, Enter");
      fresh.setAttribute("aria-label", t("horizon.newOrbit", "New orbit\u2026"));
      fresh.addEventListener("keydown", async (event) => {
        // Escape still closes the picker; other keys stay in the field.
        if (event.key === "Escape") return;
        event.stopPropagation();
        if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        const name = fresh.value.trim();
        const id = `orbit-${crypto.randomUUID().slice(0, 8)}`;
        fresh.disabled = true;
        Object.assign(orbitPickOpen, { nodeId, at: performance.now() });
        const ok = await fileCapture(nodeId, id, null, { create: true, label: name });
        if (ok !== false && name) {
          try {
            await api(`/orbits/${encodeURIComponent(id)}/title`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ title: name }),
            });
            orbitTitles.set(id, name);
          } catch (err) {
            notify(t("err.rename", `Could not rename: ${err.message}`, { message: err.message }));
          }
          afterRename();
        }
        fresh.disabled = false;
      });
      list.appendChild(fresh);
    };
    paintItems();
  };
  const open = () => {
    paintMenu();
    menu.hidden = false;
    // Upwards when the space below cannot hold it: the picker often sits at the foot of a panel.
    // Measured a frame later, because a picker reopened after a repaint is not on the page yet.
    wrap.classList.remove("opens-up");
    requestAnimationFrame(() => {
      const room = menu.getBoundingClientRect();
      if (room.bottom > window.innerHeight - 8 && wrap.getBoundingClientRect().top > room.height + 8) {
        wrap.classList.add("opens-up");
      }
    });
    trigger.setAttribute("aria-expanded", "true");
    if (orbitPickOpen.close && orbitPickOpen.wrap !== wrap) orbitPickOpen.close();
    Object.assign(orbitPickOpen, { nodeId, wrap, close });
  };
  const close = () => {
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    if (orbitPickOpen.wrap === wrap) Object.assign(orbitPickOpen, { nodeId: null, wrap: null, close: null });
    // The list held changes back while this was open (`patchChangedNodes`): they land now.
    if (horizonState.patchHeld) {
      horizonState.patchHeld = false;
      void patchChangedNodes();
    }
    // So did the map's details card (`renderStarMapCard`).
    if (starMap.cardHeld) renderStarMapCard();
  };
  trigger.addEventListener("click", () => (menu.hidden ? open() : close()));
  wrap.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !menu.hidden) {
      event.stopPropagation();
      close();
      trigger.focus();
    }
  });
  // Rebuilt after a filing: open again where the reader left it.
  if (orbitPickOpen.nodeId === nodeId && performance.now() - orbitPickOpen.at < 5000) queueMicrotask(open);
  return wrap;
}

//: Out of one orbit, back to the Horizon if it is in no other. Saved citations of it would be left
//: unverified, so the server asks first when there are any, as a move does.
async function unfileCapture(nodeId, orbitKey, { confirm = false, label = "", orbitId = "" } = {}) {
  const name = label || orbitTitles.get(orbitKey) || t("suggest.anOrbit", "an orbit");
  try {
    await api(`/horizon/${encodeURIComponent(nodeId)}/unfile`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orbit: orbitKey, confirm }),
    });
  } catch (err) {
    if (err.status === 409 && !confirm) {
      const n = Number((String(err.message).match(/(\d+) saved citations/) || [])[1] || 0);
      const ok = await confirmAction(t("map.unfileCited",
        `${n} saved citations in ${name} point at this. Taking it out leaves them unverified. Take it out anyway?`,
        { n, from: name }));
      return ok ? unfileCapture(nodeId, orbitKey, { confirm: true, label, orbitId }) : false;
    }
    notify(readableError(err.message));
    return false;
  }
  dropCapturesHeld();
  const orbit = starMap.orbits.find((o) => o.slug === orbitKey);
  const backTo = orbitId || (orbit && orbit.id);
  notify(t("map.unfiled", `Taken out of ${name}.`, { name }), {
    tone: "good",
    timeout: 8000,
    action: backTo
      ? { label: t("map.undo", "Undo"), run: () => void fileCapture(nodeId, backTo, null, { label }) }
      : null,
  });
  void refreshHorizon().then(() => renderStarMapCard());
  void renderStarMap();
  return true;
}

async function fileCapture(nodeId, orbitId, control, { create = false, label = "" } = {}) {
  if (control) control.disabled = true;
  let filed;
  try {
    filed = await api(`/horizon/${encodeURIComponent(nodeId)}/promote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orbit_id: orbitId, create }),
    });
  } catch (err) {
    if (control) control.disabled = false;
    notify(readableError(err.message));
    return false;
  }
  // The caller's label first: the list view has not drawn the map, so `starMap.orbits` can be empty.
  const orbit = starMap.orbits.find((o) => o.id === orbitId);
  const name = label || (orbit && orbit.title) || t("suggest.anOrbit", "an orbit");
  // Undo only for a source THIS filing added: promotion returns the one already there when the
  // capture was filed in that orbit or the orbit holds the same text, and deleting that one would
  // remove a source that may be cited.
  const sourceId = filed && filed.appended && filed.membership && filed.membership.source_id;
  dropCapturesHeld();
  notify(t("map.filed", `Filed into ${name}.`, { name }), {
    tone: "good",
    timeout: 8000,
    // Undo takes the source out of the orbit again, which also drops the filing (and keeps it
    // from being suggested straight back).
    action: sourceId ? {
      label: t("map.undo", "Undo"),
      run: async () => {
        try {
          await api(`/orbits/${encodeURIComponent(orbitId)}/sources/${encodeURIComponent(sourceId)}`, { method: "DELETE" });
        } catch (err) {
          notify(readableError(err.message));
        }
        dropCapturesHeld();
        void refreshHorizon();
        void renderStarMap();
      },
    } : null,
  });
  // Straight to the map, not through `refreshHorizon`'s three-second throttle: a second filing or
  // an Undo inside that window left the moon where it was and the capture still listed as loose.
  void refreshHorizon();
  void renderStarMap();
  return true;
}

//: What is waiting on the reader in the Horizon: captures in no orbit, filing suggestions, and
//: captures not summarised yet. The standing card lists all three; the details column is open
//: only while one of them is non-zero.
function horizonTodoCount() {
  const loose = (starMap.data && starMap.data.loose && starMap.data.loose.count) || 0;
  const running = Boolean(horizonState.distil && horizonState.distil.running);
  return loose + suggest.items.length + (running ? 0 : horizonState.undistilled || 0) + (distilTrouble() ? 1 : 0);
}

function renderHorizonCard(card, { standing = false } = {}) {
  const loose = (starMap.data && starMap.data.loose) || { count: 0, items: [] };
  // The standing summary has nothing to close back to.
  if (!standing) mapCardClose(card);
  card.appendChild(elt("p", "card-kicker", t("horizon.home", "Horizon")));
  if (standing) {
    renderHorizonTodo(card, loose);
    return;
  }
  card.appendChild(elt("h2", "card-title", t("map.loose", `${loose.count} not in an orbit`, { n: loose.count })));
  if (!loose.count) {
    card.appendChild(elt("p", "card-note", t("map.looseNone", "Everything you kept is in an orbit.")));
    return;
  }
  card.appendChild(elt("p", "card-note", t("map.looseHelp", "File each into an orbit here, or drag its dot onto a planet.")));
  const list = elt("ul", "card-list");
  (loose.items || []).forEach((item) => {
    const row = elt("li", "card-row is-filing");
    const name = elt("button", "card-row-title", captureName(item.title));
    name.type = "button";
    name.addEventListener("click", () => openMapFocus({ kind: "capture", ...item, orbit: null }));
    row.appendChild(name);
    row.appendChild(orbitPicker(item.id));
    list.appendChild(row);
  });
  card.appendChild(list);
  if (loose.count > (loose.items || []).length) {
    card.appendChild(elt("p", "card-note", t("map.looseMore", `The newest ${(loose.items || []).length} are shown; the list view has them all.`,
      { n: (loose.items || []).length })));
  }
}

//: The standing card: each kind of to-do as its own section with its count, the actions beside
//: what they act on. This used to be two lines under the map, a sentence and a link, with the
//: suggestions opening under them and pushing the legend about.
//: How many rows each section of the waiting card names before it says how many more there are.
const TODO_SHOWN = 8;

function renderHorizonTodo(card, loose) {
  const running = Boolean(horizonState.distil && horizonState.distil.running);
  const pending = running ? 0 : horizonState.undistilled || 0;
  if (!horizonTodoCount()) {
    card.appendChild(elt("h2", "card-title", t("map.todoNone", "Nothing waiting")));
    card.appendChild(elt("p", "card-note", t("map.looseNone", "Everything you kept is in an orbit.")));
    return;
  }
  card.appendChild(elt("h2", "card-title", t("map.todoTitle", "Waiting for you")));
  const section = (title, count) => {
    const head = elt("h3", "card-section todo-head", title);
    head.appendChild(elt("span", "todo-count", String(count)));
    card.appendChild(head);
  };
  if (loose.count) {
    section(t("map.todoLoose", "Not in an orbit"), loose.count);
    card.appendChild(elt("p", "card-note", t("map.looseHelp", "File each into an orbit here, or drag its dot onto a planet.")));
    const shown = (loose.items || []).slice(0, TODO_SHOWN);
    // Automatic filing looked at these and left them: without saying so, a capture that stays put
    // under automatic filing looks like one it forgot.
    if (shown.some((item) => suggest.left.has(item.id))) {
      card.appendChild(elt("p", "card-note todo-why", t("map.todoLeftWhy",
        "Automatic filing has looked at the ones marked \u201cwaiting for a second\u201d: no orbit fits them and nothing else here shares their subject yet. The orbit opens when a second capture on the subject arrives, or file one yourself now.")));
    }
    const list = elt("ul", "card-list");
    shown.forEach((item) => {
      const row = elt("li", "card-row is-filing");
      const name = elt("button", "card-row-title", captureName(item.title));
      name.type = "button";
      name.addEventListener("click", () => openMapFocus({ kind: "capture", ...item, orbit: null }));
      if (suggest.left.has(item.id)) name.appendChild(elt("span", "todo-tag", t("map.todoLeftTag", "waiting for a second")));
      row.appendChild(name);
      row.appendChild(orbitPicker(item.id));
      list.appendChild(row);
    });
    card.appendChild(list);
    const moreLoose = loose.count - shown.length;
    if (moreLoose > 0) card.appendChild(elt("p", "card-note", t("map.todoMore", `and ${moreLoose} more`, { n: moreLoose })));
  }
  if (suggest.items.length) {
    section(t("map.todoSuggest", "Could go in an orbit"), suggest.items.length);
    const list = elt("ol", "suggest-list todo-suggest");
    suggest.items.forEach((item) => list.appendChild(suggestionRow(item)));
    card.appendChild(list);
  }
  if (pending) {
    section(t("map.todoSummarise", "Not summarised yet"), pending);
    // The heading already carries the count, so only what the list's note adds past it (the
    // long captures and the matching run, invariant 80) is repeated here.
    const base = t("horizon.pendingSummaries", `${pending} not summarised yet`, { n: pending });
    const full = horizonEl("pending-count").textContent || "";
    const extra = full.startsWith(base) ? full.slice(base.length).replace(/^[\u3002. ]+/, "") : "";
    if (extra) card.appendChild(elt("p", "card-note", extra));
    // Which ones, by name, so the count is not an empty heading. From the list already loaded,
    // so a capture past its first page is counted but not named, and the remainder says so.
    const waiting = horizonState.nodes.filter((n) => n.state === "ready_undistilled");
    if (waiting.length) {
      const list = elt("ul", "card-list");
      waiting.slice(0, TODO_SHOWN).forEach((node) => {
        const row = elt("li", "card-row");
        const name = elt("button", "card-row-title",
          nodeHeadline(node) || nodeProse(node) || t("horizon.openNode", "Open this item"));
        name.type = "button";
        name.addEventListener("click", () => openMapFocus({ kind: "node", node }));
        row.appendChild(name);
        list.appendChild(row);
      });
      card.appendChild(list);
      const more = pending - Math.min(waiting.length, TODO_SHOWN);
      if (more > 0) card.appendChild(elt("p", "card-note", t("map.todoMore", `and ${more} more`, { n: more })));
    }
    // The same button the list shows, pressed through, so the spend it names and the pass it
    // starts are one code path (invariant 80).
    const run = elt("button", "btn todo-run", horizonEl("distil-btn").textContent
      || t("horizon.distil", `Summarise ${distilBatchSize()}`, { n: distilBatchSize() }));
    run.type = "button";
    run.addEventListener("click", () => horizonEl("distil-btn").click());
    card.appendChild(run);
  }
  if (distilTrouble()) {
    section(t("map.todoFailed", "Did not work"), Number((horizonState.distil || {}).failed || 0) || 1);
    const box = elt("div", "distil-error in-card");
    fillDistilError(box);
    card.appendChild(box);
  }
}

//: The link between two planets: what they both name, and side by side, the captures on each side
//: that name the entity in focus. The question it offers is the reason to open it: how do these two
//: orbits each talk about this, asked over just the captures that name it on both sides.
function renderBridgeCard(card, focus) {
  mapCardClose(card);
  const titleA = orbitTitles.get(focus.a) || t("suggest.anOrbit", "an orbit");
  const titleB = orbitTitles.get(focus.b) || t("suggest.anOrbit", "an orbit");
  card.appendChild(elt("p", "card-kicker", t("map.bridgeKicker", "What two orbits share")));
  card.appendChild(elt("h2", "card-title", `${titleA} \u2194 ${titleB}`));
  const detail = elt("div", "card-detail");
  detail.appendChild(elt("p", "card-note", t("map.loading", "Loading\u2026")));
  card.appendChild(detail);
  const token = (renderBridgeCard.token = (renderBridgeCard.token || 0) + 1);
  void (async () => {
    let got;
    try {
      got = await api(`/horizon/bridge?a=${encodeURIComponent(focus.a)}&b=${encodeURIComponent(focus.b)}`);
    } catch (err) {
      if (token === renderBridgeCard.token) detail.replaceChildren(elt("p", "card-note", readableError(err.message)));
      return;
    }
    if (token !== renderBridgeCard.token || !detail.isConnected) return;
    const shared = got.shared || [];
    if (!shared.length) {
      detail.replaceChildren(elt("p", "card-note", t("map.bridgeNone", "They no longer name anything in common.")));
      return;
    }
    const chosen = shared.find((s) => s.name === focus.entity) || shared[0];
    detail.textContent = "";
    detail.appendChild(elt("h3", "card-section", t("map.bridgeShared", "Both name")));
    const chips = elt("div", "card-chips");
    shared.forEach((s) => {
      const chip = mentionMark(s.name, "button");
      chip.type = "button";
      chip.setAttribute("aria-pressed", String(s === chosen));
      chip.addEventListener("click", () => {
        starMap.focus = { ...focus, entity: s.name };
        renderStarMapCard();
      });
      chips.appendChild(chip);
    });
    detail.appendChild(chips);
    const sides = elt("div", "bridge-sides");
    [[titleA, focus.a, chosen.a], [titleB, focus.b, chosen.b]].forEach(([title, slugKey, items]) => {
      const side = elt("div", "bridge-side");
      side.appendChild(elt("h3", "card-section", title));
      const list = elt("ul", "card-list");
      items.forEach((item) => {
        const row = elt("li", "card-row");
        const name = elt("button", "card-row-title", captureName(item.title));
        name.type = "button";
        name.addEventListener("click", () => openMapFocus({ kind: "capture", id: item.id, title: item.title, state: "ready", orbit: slugKey }));
        row.appendChild(name);
        list.appendChild(row);
      });
      side.appendChild(list);
      sides.appendChild(side);
    });
    detail.appendChild(sides);
    const ask = elt("button", "btn btn-primary card-enter",
      t("map.bridgeAsk", `Ask how both talk about ${chosen.name}`, { name: chosen.name }));
    ask.type = "button";
    ask.addEventListener("click", () => askAcrossBridge(focus, chosen.name, titleA, titleB));
    detail.appendChild(ask);
  })();
}

//: What the lenses light, answered without opening anything: every capture carrying one of the
//: tags, with its summary, which of the tags it carries and the orbits it is in. This is the point
//: of the product: the reader sees why a planet lit, and what each capture says, at a glance.
function renderLensCard(card) {
  const close = elt("button", "card-close", "×");
  close.type = "button";
  close.setAttribute("aria-label", t("lens.clearAll", "Clear the tags"));
  close.title = t("lens.clearAll", "Clear the tags");
  close.addEventListener("click", () => {
    starMap.lenses = new Set();
    starMap.focus = null;
    paintStarMapLenses();
    drawStarMap();
    syncStarMapContext();
  });
  card.appendChild(close);
  const names = [...starMap.lenses];
  card.appendChild(elt("p", "card-kicker", names.length > 1
    ? t("lens.kickerMany", "What these tags light")
    : t("lens.kickerOne", "What this tag lights")));
  const heading = elt("div", "lens-heading");
  names.forEach((name) => {
    const chip = elt("button", "lens-chosen", `#${name}`);
    chip.type = "button";
    chip.setAttribute("aria-label", t("lens.remove", `Remove #${name}`, { name }));
    chip.appendChild(elt("span", "lens-chosen-x", "×"));
    chip.addEventListener("click", () => {
      starMap.lenses = toggledLenses(starMap.lenses, name);
      starMap.focus = starMap.lenses.size ? { kind: "lens" } : null;
      paintStarMapLenses();
      drawStarMap();
      syncStarMapContext();
    });
    heading.appendChild(chip);
  });
  card.appendChild(heading);
  const detail = elt("div", "card-detail");
  detail.appendChild(elt("p", "card-note", t("map.loading", "Loading\u2026")));
  card.appendChild(detail);
  const token = (renderLensCard.token = (renderLensCard.token || 0) + 1);
  void (async () => {
    let got;
    try {
      got = await api(`/horizon/lens?${names.map((n) => `tag=${encodeURIComponent(n)}`).join("&")}`);
    } catch (err) {
      if (token === renderLensCard.token) detail.replaceChildren(elt("p", "card-note", readableError(err.message)));
      return;
    }
    if (token !== renderLensCard.token || !detail.isConnected) return;
    detail.textContent = "";
    detail.appendChild(elt("p", "card-meta", names.length > 1
      ? t("lens.countMany", `${got.total} captures carry at least one of them`, { n: got.total })
      : t("lens.countOne", `${got.total} captures carry it`, { n: got.total })));
    const list = elt("ul", "lens-list");
    (got.captures || []).forEach((item) => {
      const row = elt("li", "lens-item");
      const title = elt("button", "lens-item-title", item.title);
      title.type = "button";
      title.addEventListener("click", () => openMapFocus({
        kind: "capture", id: item.id, title: item.title, state: item.state, orbit: item.orbits[0] || null,
      }));
      row.appendChild(title);
      row.appendChild(elt("p", "lens-item-summary", item.summary
        || t("lens.noSummary", "Not summarised yet, so only its tags are known.")));
      const meta = elt("div", "lens-item-meta");
      if (names.length > 1) item.matched.forEach((name) => meta.appendChild(elt("span", "lens-item-tag", `#${name}`)));
      item.orbits.forEach((key) => meta.appendChild(elt("span", "lens-item-orbit",
        orbitTitles.get(key) || t("suggest.anOrbit", "an orbit"))));
      if (!item.orbits.length) meta.appendChild(elt("span", "lens-item-orbit is-loose", t("lens.loose", "Not in an orbit")));
      row.appendChild(meta);
      list.appendChild(row);
    });
    detail.appendChild(list);
    if (got.total > (got.captures || []).length) {
      detail.appendChild(elt("p", "card-note", t("lens.more", `And ${got.total - got.captures.length} more.`,
        { n: got.total - got.captures.length })));
    }
    const homes = new Set((got.captures || []).flatMap((item) => item.orbits));
    const home = homes.size === 1 && got.total === (got.captures || []).length
      ? starMap.orbits.find((o) => o.slug === [...homes][0]) : null;
    if (home) {
      const study = elt("button", "btn card-enter lens-study",
        t("lens.study", `Study ${home.title}`, { name: home.title }));
      study.type = "button";
      study.addEventListener("click", () => void studyOrbit(home));
      detail.appendChild(study);
    }
    if (got.total) {
      const ask = elt("button", "btn btn-primary card-enter", names.length > 1
        ? t("lens.askMany", "Ask about everything these tags light")
        : t("lens.askOne", "Ask about everything this tag lights"));
      ask.type = "button";
      ask.addEventListener("click", () => {
        askH.custom = { id: "custom", scope: lensScope(starMap.lenses) };
        askH.chips = askH.chips.filter((chip) => chip.id !== "custom");
        askH.chips.push(askH.custom);
        askH.chosen = "custom";
        renderAskHChips();
        dismissAskHPlan();
        syncAskHComposer();
        openDock();
        horizonEl("ask-h-input").focus();
      });
      detail.appendChild(ask);
    }
  })();
}

//: Sets the dock to the entity across both orbits, writes the question, and opens it. Nothing is
//: spent: Enter still previews what it would read, free, first (invariant 47).
function askAcrossBridge(focus, name, titleA, titleB) {
  askH.custom = { id: "custom", scope: { kind: "entity", value: name, orbits: [focus.a, focus.b] } };
  askH.chips = askH.chips.filter((chip) => chip.id !== "custom");
  askH.chips.push(askH.custom);
  askH.chosen = "custom";
  renderAskHChips();
  dismissAskHPlan();
  const input = horizonEl("ask-h-input");
  input.value = t("map.bridgeQuestion", `How do ${titleA} and ${titleB} each talk about ${name}, and where do they differ?`,
    { a: titleA, b: titleB, name });
  syncAskHComposer();
  openDock();
}

//: The captures whose cards were fetched lately, by id, so a redraw repaints from memory instead of
//: flashing "Loading" over an open picker, and walking back and forth between moons is instant.
//: They live only as long as the map data they were read beside: fresh map data keeps the open one
//: alone (`keepOnlyFocusedCapture`), anything that changes a capture's orbits drops them all
//: (`dropCapturesHeld`), and one whose state no longer matches the map is read again
//: (`heldCapture`). `generation` stops a read already in flight from putting back what was dropped.
const capturesHeld = { byId: new Map(), generation: 0, limit: 24 };

function heldCapture(focus) {
  const held = capturesHeld.byId.get(focus.id);
  if (!held) return null;
  // A summary that landed since: the map says "summarised" and the held node has no summary yet.
  if (focus.state && held.node && held.node.state && held.node.state !== focus.state) return null;
  return held;
}

function keepOnlyFocusedCapture() {
  const id = starMap.focus && starMap.focus.kind === "capture" ? starMap.focus.id : null;
  const kept = id && capturesHeld.byId.get(id);
  dropCapturesHeld();
  if (kept) capturesHeld.byId.set(id, kept);
}

function holdCapture(id, got) {
  capturesHeld.byId.delete(id);
  capturesHeld.byId.set(id, got);
  while (capturesHeld.byId.size > capturesHeld.limit) {
    capturesHeld.byId.delete(capturesHeld.byId.keys().next().value);
  }
}

function dropCapturesHeld() {
  capturesHeld.byId.clear();
  capturesHeld.generation += 1;
}

//: The moons either side of a capture on its planet, in the order the arrow keys walk them, fetched
//: quietly so the next step finds its card in memory. Two small local reads, never a model call.
function prefetchMoonsBeside(focus) {
  const orbit = focus.orbit && starMap.orbits.find((o) => o.slug === focus.orbit);
  const moons = (orbit && orbit.moons) || [];
  const at = moons.findIndex((moon) => moon.id === focus.id);
  if (at < 0 || moons.length < 2) return;
  const generation = capturesHeld.generation;
  [moons[(at + 1) % moons.length], moons[(at - 1 + moons.length) % moons.length]].forEach((moon) => {
    if (capturesHeld.byId.has(moon.id)) return;
    api(`/horizon/${encodeURIComponent(moon.id)}`).then((got) => {
      if (generation === capturesHeld.generation && !capturesHeld.byId.has(moon.id)) holdCapture(moon.id, got);
    }, () => {}); // the step itself fetches again, and says what went wrong
  });
}

//: A capture's card fills in after one fetch; the part known from the map is drawn at once.
function renderCaptureCard(card, focus, before = 0) {
  mapCardClose(card);
  card.appendChild(cardStateLine(focus.state));
  const heading = elt("div", "card-title-row");
  heading.appendChild(elt("h2", "card-title", focus.title || ""));
  card.appendChild(heading);
  const detail = elt("div", "card-detail");
  card.appendChild(detail);
  const token = (renderCaptureCard.token = (renderCaptureCard.token || 0) + 1);
  // The map redraws for many reasons; the capture it shows only changes when the focus does.
  const cached = heldCapture(focus);
  const generation = capturesHeld.generation;
  // Not in memory: the card keeps its height, and says "Loading" only if the read is slow enough
  // to notice, so a quick read swaps the details in without the column jumping in between.
  const release = () => { card.style.minHeight = ""; };
  if (!cached) {
    if (before) card.style.minHeight = `${before}px`;
    setTimeout(() => {
      if (token === renderCaptureCard.token && detail.isConnected && !detail.firstChild) {
        detail.appendChild(elt("p", "card-note", t("map.loading", "Loading…")));
      }
    }, 250);
  }
  void (async () => {
    let got = cached;
    if (!got) {
      try {
        got = await api(`/horizon/${encodeURIComponent(focus.id)}`);
      } catch (err) {
        if (token === renderCaptureCard.token) {
          release();
          detail.replaceChildren(elt("p", "card-note", readableError(err.message)));
        }
        return;
      }
      if (generation === capturesHeld.generation) holdCapture(focus.id, got);
    }
    if (token !== renderCaptureCard.token || !detail.isConnected) {
      // The card moved on before this read landed; the height it held is not this card's to keep.
      if (token === renderCaptureCard.token) release();
      return;
    }
    release();
    prefetchMoonsBeside(focus);
    const node = got.node || {};
    detail.textContent = "";
    // The heading gains its rename once the capture itself has arrived.
    heading.replaceWith(captureTitleRow({ ...node, id: focus.id }, focus.title || nodeHeadline(node)));
    // The capture card's one order, the same in the list and on the graph: summary, tags (what it
    // is about, editable), mentions (the names it mentions), the orbits it is in, then the actions.
    if (node.summary) detail.appendChild(elt("p", "card-summary", node.summary));
    detail.appendChild(captureTagEditor({ ...node, id: focus.id }));
    if ((node.entities || []).length) {
      detail.appendChild(cardSection(t("map.sectionNames", "Mentions")));
      const chips = elt("div", "card-chips");
      node.entities.slice(0, 10).forEach((name) => chips.appendChild(mentionMark(name)));
      detail.appendChild(chips);
    }
    // Memberships name an orbit by its key, which is only ever looked up: into its label for the
    // remove confirm, and into the marks the picker draws (invariant 37).
    const memberships = got.orbits || [];
    const where = memberships.map((m) => orbitTitles.get(m.orbit_id) || t("suggest.anOrbit", "an orbit"));
    detail.appendChild(cardSection(t("map.sectionFiled", "In orbits")));
    detail.appendChild(orbitPicker(focus.id, memberships));
    const actions = elt("div", "card-actions card-foot");
    const read = elt("button", "btn", t("map.readInList", "Read it in full"));
    read.type = "button";
    read.addEventListener("click", () => void showNodeReader({ ...node, id: focus.id }));
    actions.appendChild(read);
    const remove = elt("button", "btn btn-quiet-danger", t("map.removeCapture", "Remove\u2026"));
    remove.type = "button";
    remove.addEventListener("click", () => void removeCapture(focus.id, where));
    actions.appendChild(remove);
    detail.appendChild(actions);
  })();
}


function renderStarMapCard() {
  const mapCard = horizonEl("starmap-card");
  if (editingTitleIn(mapCard) || studioHolds(mapCard)) return;
  // An orbit menu open in the card (the waiting card's rows, a capture's card) would go with the
  // card: during a summary pass the map refreshes every poll, which closed it again and again
  // under the reader. The card waits, and repaints once the menu closes (`orbitPicker`'s close).
  if (orbitPickOpen.wrap && mapCard.contains(orbitPickOpen.wrap)) {
    starMap.cardHeld = true;
    return;
  }
  starMap.cardHeld = false;
  // A button in the card that rebuilt the card took keyboard focus with it to <body>, where the
  // map's keys no longer reach. Focus goes back into the new card instead.
  const hadFocus = mapCard.contains(document.activeElement);
  paintStarMapCard(mapCard);
  pinCardHead(mapCard);
  if (hadFocus && !mapCard.hidden) {
    const into = mapCard.querySelector(".card-close");
    if (into) into.focus();
  }
}

//: What heads a card: its close, its kicker, its title and the planet's tabs, in the order every
//: card begins with them. Not a lens card's chosen tags: up to fifty chips, pinned, grew taller
//: than the column and hid the card under them.
const CARD_HEAD = ["card-close", "card-kicker", "card-title-row", "card-title", "planet-card-tabs"];

//: A card's head stays at the top of its column while the rest scrolls under it (`.card-head`), so
//: a long card never scrolls away the name of what it shows, its close or its tabs. The leading run
//: of head pieces each card begins with moves into one wrapper, which is what can stick; every card
//: builder stays as it is.
function pinCardHead(card) {
  const first = card.firstElementChild;
  if (!first || first.classList.contains("card-head")) return;
  const head = elt("div", "card-head");
  while (card.firstElementChild && CARD_HEAD.some((name) => card.firstElementChild.classList.contains(name))) {
    head.appendChild(card.firstElementChild);
  }
  if (head.childElementCount) card.prepend(head);
}

//: The line under a stuck head shows only once something has scrolled under it.
function watchPanelScroll(scroller) {
  const mark = () => scroller.classList.toggle("is-scrolled", scroller.scrollTop > 0);
  scroller.addEventListener("scroll", mark, { passive: true });
  mark();
}

//: With nothing chosen and nothing left to file, the details column has nothing to say ("0 not in
//: an orbit"), so it puts itself away and the map takes the width; it comes back when something is
//: waiting to be filed, or when the reader chooses anything. Put away this way it is not the
//: reader's preference and is not remembered. A reader who opens it again keeps it open.
function settleIdlePanel() {
  if (!mapPanelGrip || viewMode("horizon") !== "map") return;
  const waiting = horizonTodoCount();
  const before = starMap.lastWaiting;
  starMap.lastWaiting = waiting;
  if (waiting) {
    // Something waiting needs the column, whatever was remembered about it: it opens on first
    // paint and whenever the count rises. A reader who puts it away while the same things wait is
    // left alone until something new arrives.
    if (mapPanelGrip.isCollapsed() && (before === undefined || waiting > before || starMap.autoCollapsed)) {
      mapPanelGrip.setCollapsed(false, { persist: false });
    }
    starMap.autoCollapsed = false;
    starMap.keepPanel = false;
    return;
  }
  if (!starMap.keepPanel && !mapPanelGrip.isCollapsed()) {
    mapPanelGrip.setCollapsed(true, { persist: false });
    starMap.autoCollapsed = true;
  }
}

//: The list's rule: with nothing chosen the column puts itself away, unless the reader opened it
//: by hand (`keepPanel`, cleared again when a capture is chosen).
function settleListPanel() {
  if (mapPanelGrip && !starMap.keepPanel && !mapPanelGrip.isCollapsed()) {
    mapPanelGrip.setCollapsed(true, { persist: false });
    starMap.autoCollapsed = true;
  }
}

function paintStarMapCard(mapCard) {
  // A capture whose details are not in hand yet holds the card at the height it had, so stepping
  // from moon to moon does not collapse the column to "Loading" and grow it back on every step.
  const before = mapCard.hidden ? 0 : mapCard.offsetHeight;
  mapCard.style.minHeight = ""; // a capture card still waiting for its read held it; this one starts over
  mapCard.textContent = "";
  if (starMap.focus && starMap.focus.kind === "horizon") {
    renderHorizonCard(mapCard);
    mapCard.hidden = false;
    return;
  }
  if (starMap.focus && starMap.focus.kind === "capture") {
    renderCaptureCard(mapCard, starMap.focus, before);
    mapCard.hidden = false;
    return;
  }
  if (starMap.focus && starMap.focus.kind === "node") {
    renderNodeCard(mapCard, starMap.focus.node);
    mapCard.hidden = false;
    return;
  }
  // In the list, with nothing chosen, the column puts itself away and the list takes the width;
  // choosing a capture opens it again (`selectNode`). Opened by hand, it stays and says what it is
  // for.
  if (viewMode("horizon") === "list" && !starMap.focus) {
    mapCard.appendChild(elt("p", "card-note node-panel-empty", t("horizon.pickOne", "Choose a capture to read it here.")));
    mapCard.hidden = false;
    settleListPanel();
    return;
  }
  if (starMap.focus && starMap.focus.kind === "lens" && starMap.lenses.size) {
    renderLensCard(mapCard);
    mapCard.hidden = false;
    return;
  }
  if (starMap.focus && starMap.focus.kind === "bridge") {
    renderBridgeCard(mapCard, starMap.focus);
    mapCard.hidden = false;
    return;
  }
  const orbit = starMap.orbits.find((o) => o.slug === starMap.selected);
  if (!orbit) {
    // Nothing chosen: the panel shows the Horizon itself, which is where filing starts.
    renderHorizonCard(mapCard, { standing: true });
    mapCard.hidden = false;
    settleIdlePanel();
    return;
  }
  // Choosing something opens a panel the reader had put away: that is what the click asked to see.
  if (mapPanelGrip && mapPanelGrip.isCollapsed()) mapPanelGrip.setCollapsed(false, { persist: false });
  mapCardClose(mapCard);
  mapCard.appendChild(elt("p", "card-kicker", t("map.ringKicker", `Ring ${planetPlace(orbit).ring + 1}`,
    { n: planetPlace(orbit).ring + 1 })));
  const heading = elt("div", "card-title-row");
  heading.appendChild(elt("h2", "card-title", orbit.title));
  const rename = elt("button", "card-rename", "\u270e\ufe0e");
  rename.type = "button";
  rename.title = t("app.rename", "Rename");
  rename.setAttribute("aria-label", t("rename.labelled", `Rename ${orbit.title}`, { name: orbit.title }));
  rename.addEventListener("click", () => {
    heading.textContent = "";
    heading.appendChild(titleEditor(orbit.id, orbit.storedTitle || "", () => afterRename(), orbit.slug || orbit.id));
  });
  heading.appendChild(rename);
  mapCard.appendChild(heading);
  // What follows is the Info tab; the Studio tab is built beside it at the end (`planetCardTabs`).
  const infoFrom = mapCard.children.length;
  mapCard.appendChild(elt("p", "card-meta", orbit.captures
    ? t("map.cardCounts", `${orbit.sources} sources, ${orbit.captures} filed from the Horizon`,
      { n: orbit.sources, m: orbit.captures })
    : t("map.planetCount", `${orbit.sources} sources`, { n: orbit.sources })));
  // Two sections with headings. Without them the entity names (styled as chips) and the captures
  // (a list) read as one undifferentiated column of things to click, and a reader could not tell
  // what either was.
  if (orbit.entities.length) {
    mapCard.appendChild(elt("h3", "card-section", t("map.sectionNames", "Mentions")));
    const chips = elt("div", "card-chips");
    orbit.entities.forEach((name) => chips.appendChild(mentionMark(name)));
    mapCard.appendChild(chips);
  } else {
    //: Entities come only from summaries of captures filed from the Horizon. A source added inside
    //: the orbit is not a capture, and "nothing has been summarised yet" over it promised something
    //: no summary pass would ever deliver.
    let why;
    if (!orbit.captures) {
      why = t("map.noCaptures", "No mentions: its sources were added in the orbit, and mentions come from summaries of captures filed from the Horizon.");
    } else if (orbit.undistilled) {
      why = t("map.noEntitiesWaiting", `No mentions yet: ${orbit.undistilled} filed here still wait for a summary.`,
        { n: orbit.undistilled });
    } else {
      why = t("map.noEntitiesNamed", "No mentions: the summaries here did not name anything.");
    }
    mapCard.appendChild(elt("p", "card-note", why));
  }
  // What it shares with other orbits, as a list: the lines on the map show only on demand, and a
  // list stays readable however many orbits there are, and works from the keyboard.
  const shares = ((starMap.data && starMap.data.bridges) || [])
    .filter((bridge) => bridge.a === orbit.slug || bridge.b === orbit.slug)
    .sort((x, y) => y.weight - x.weight);
  // Each one is a group: the other orbit heads it, and the names both mention hang under it on a
  // guide line. Laid out in one row, orbit and names read as three things side by side, and a
  // reader took the names to be the other orbit's own.
  if (shares.length) {
    mapCard.appendChild(cardSection(t("map.sectionShares", "Orbits that mention the same names")));
    const list = elt("div", "map-shares");
    shares.forEach((bridge) => {
      const other = bridge.a === orbit.slug ? bridge.b : bridge.a;
      const group = elt("div", "share-group");
      const head = elt("div", "share-head");
      const name = elt("button", "mark mark-orbit", orbitTitles.get(other) || t("suggest.anOrbit", "an orbit"));
      name.type = "button";
      name.addEventListener("click", () => openMapFocus({ kind: "bridge", a: bridge.a, b: bridge.b }));
      head.appendChild(name);
      // `shared` names at most five (topology.py); `weight` counts them all.
      const n = bridge.weight || bridge.shared.length;
      head.appendChild(elt("span", "share-count", t("map.shareCount", `Both mention ${plural(n, "name")}`, { n })));
      group.appendChild(head);
      const names = elt("div", "share-names marks");
      bridge.shared.forEach((entity) => names.appendChild(mentionMark(entity)));
      group.appendChild(names);
      list.appendChild(group);
    });
    mapCard.appendChild(list);
  }
  // Its captures by name, the keyboard's way to what pointing at a moon does.
  if ((orbit.moons || []).length) {
    mapCard.appendChild(elt("h3", "card-section", t("map.sectionCaptures", "Captures")));
    const list = elt("ul", "card-list");
    orbit.moons.forEach((item) => {
      const row = elt("li", "card-row");
      row.appendChild(elt("span", moonClass({ kind: "capture", ...item }).replace("map-dot", "legend-dot"), ""));
      const name = elt("button", "card-row-title", captureName(item.title));
      name.type = "button";
      name.addEventListener("click", () => openMapFocus({ kind: "capture", ...item, orbit: orbit.slug }));
      row.appendChild(name);
      list.appendChild(row);
    });
    mapCard.appendChild(list);
  }
  // A source added inside the orbit is a hollow moon. What that is, and why it has no summary, is
  // said here rather than left to a legend entry nobody could decode.
  const local = Math.max(0, (orbit.sources || 0) - orbit.captures);
  if (local) {
    mapCard.appendChild(elt("h3", "card-section", t("map.sectionLocal", "Not in the Horizon yet")));
    mapCard.appendChild(elt("p", "card-note", t("map.localHelp",
      `${local} not recorded in the Horizon yet, usually because they were added from the command line. They are drawn hollow until the server next starts, which records them.`,
      { n: local })));
  }
  if (orbit.undistilled) {
    mapCard.appendChild(distilOrbitControl(orbit.slug, orbit.undistilled));
  }
  // The card's one primary action, in the last row every card ends with (`.card-foot`).
  const foot = elt("div", "card-foot");
  const enter = elt("button", "btn btn-primary card-enter", t("map.study", "Study it"));
  enter.type = "button";
  enter.dataset.tip = t("map.studyTip", "Open it to read with the AI: it reads every source here and answers with citations.");
  enter.addEventListener("click", () => void studyOrbit(orbit));
  foot.appendChild(enter);
  const remove = elt("button", "btn btn-quiet-danger", t("map.deleteOrbit", "Delete orbit\u2026"));
  remove.type = "button";
  remove.addEventListener("click", () => void deleteOrbitFromMap(orbit));
  foot.appendChild(remove);
  mapCard.appendChild(foot);
  planetCardTabs(mapCard, orbit, infoFrom);
  mapCard.hidden = false;
}

// --- a planet's studio ------------------------------------------------------------------------------
//
// The planet's card has two tabs: what it is (Info) and how it looks (Studio), where the reader picks
// its kind of world, its size, how fast it orbits and turns, and its rings, like making a character
// in a game. Each choice is drawn at once and kept on the server with the planet's place
// (`PUT /horizon/map/planets/{orbit}/style`).

//: Which tab the planet card shows; kept while the reader moves from planet to planet.
const planetCard = { tab: "info", saveTimer: 0, savers: new Map() };

//: Whether the card belongs to the planet's studio right now, which the map's redraws must leave
//: alone: they rebuild the card, and a rebuilt studio drops the slider under the reader's pointer.
function studioHolds(mapCard) {
  if (planetCard.tab !== "studio" || starMap.focus || !starMap.selected) return false;
  // Not once the planet is gone (its orbit deleted), and not after a rename in the heading has
  // finished, which needs the card rebuilt to show the new name.
  if (!starMap.orbits.some((orbit) => orbit.slug === starMap.selected)) return false;
  if (mapCard.querySelector(".title-editor[data-done]")) return false;
  const studio = mapCard.querySelector(".planet-studio");
  return Boolean(studio && studio.dataset.slug === starMap.selected);
}

function planetCardTabs(mapCard, orbit, infoFrom) {
  const info = elt("div", "planet-card-body");
  info.dataset.tab = "info";
  [...mapCard.children].slice(infoFrom).forEach((child) => info.appendChild(child));
  const studio = planetStudio(orbit);
  const strip = elt("div", "planet-card-tabs");
  strip.setAttribute("role", "tablist");
  strip.setAttribute("aria-label", orbit.title);
  const labels = [["info", t("planet.tabInfo", "Info")], ["studio", t("planet.tabStudio", "Studio")]];
  const tabs = labels.map(([key, label]) => {
    const tab = elt("button", "planet-card-tab", label);
    tab.type = "button";
    tab.dataset.tab = key;
    tab.setAttribute("role", "tab");
    return tab;
  });
  const show = (key) => {
    planetCard.tab = key;
    tabs.forEach((tab) => {
      const on = tab.dataset.tab === key;
      tab.setAttribute("aria-selected", on ? "true" : "false");
      tab.tabIndex = on ? 0 : -1;
    });
    info.hidden = key !== "info";
    studio.hidden = key !== "studio";
  };
  tabs.forEach((tab, i) => {
    // Back to Info rebuilds the card, so what it says is current after a while in the studio.
    tab.addEventListener("click", () => {
      if (tab.dataset.tab === "info" && planetCard.tab === "studio") {
        planetCard.tab = "info";
        renderStarMapCard();
        return;
      }
      show(tab.dataset.tab);
    });
    tab.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const next = tabs[(i + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
      const key = next.dataset.tab;
      next.click();
      // Going back to Info rebuilds the card, so the tab to focus is the new card's.
      const fresh = [...horizonEl("starmap-card").querySelectorAll(".planet-card-tab")];
      fresh.find((el) => el.dataset.tab === key)?.focus();
    });
    strip.appendChild(tab);
  });
  mapCard.append(strip, info, studio);
  show(planetCard.tab);
}

//: Save a planet's style: the newest wins, as with the map's settings (`saveMapSettings`).
function savePlanetStyle(orbit, next) {
  clearTimeout(planetCard.saveTimer);
  // A new orbital pace keeps the planet where it is now: its position is base + clock × pace, so the
  // shift grows by how far the new pace would otherwise have carried it.
  const before = planetStyle(orbit);
  const shiftBefore = starMap.dropShift.get(orbit.slug);
  if (before.orbit !== next.orbit) {
    const { ring } = planetPlace(orbit);
    const gained = mapMotion.clock * (planetOmega(ring, next) - planetOmega(ring, before));
    starMap.dropShift.set(orbit.slug, (starMap.dropShift.get(orbit.slug) || 0) + gained);
  }
  // The value saved carries the planet's drop shift too, so a failure that puts back the old pace
  // puts back the shift that went with it, and the planet does not jump along its ring.
  if (!planetCard.savers.has(orbit.slug)) {
    const server = mapServer.places[orbit.slug] || {};
    planetCard.savers.set(orbit.slug, mapSaver((value) => api(
      `/horizon/map/planets/${encodeURIComponent(orbit.id)}/style`,
      { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value.style) },
    ), {
      confirmed: { style: { ...PLANET_STYLE_DEFAULT, ...(server.style || {}) }, shift: shiftBefore },
      failed: (err, confirmed) => {
        setPlace(orbit, { style: confirmed.style });
        restoreShift(orbit.slug, confirmed.shift);
        drawStarMap();
        notify(t("err.planetStyle", `Could not save how the planet looks: ${err.message}`,
          { message: err.message }));
      },
    }));
  }
  setPlace(orbit, { style: next });
  drawStarMap();
  planetCard.savers.get(orbit.slug).save({ style: next, shift: starMap.dropShift.get(orbit.slug) });
}

function restoreShift(slug, shift) {
  if (shift === undefined) starMap.dropShift.delete(slug);
  else starMap.dropShift.set(slug, shift);
}

function planetStudio(orbit) {
  const box = elt("div", "planet-studio");
  box.dataset.slug = orbit.slug;
  box.setAttribute("role", "tabpanel");
  const style = () => planetStyle(orbit);
  const choice = (label, key, options) => {
    const row = elt("label", "map-settings-row");
    const select = document.createElement("select");
    options.forEach(([value, word]) => {
      const option = document.createElement("option");
      option.value = value === null ? "" : value;
      option.textContent = word;
      select.appendChild(option);
    });
    select.value = style()[key] === null ? "" : style()[key];
    select.addEventListener("change", () => {
      void savePlanetStyle(orbit, { ...style(), [key]: select.value === "" ? null : select.value });
    });
    row.append(elt("span", "map-settings-name", label), select);
    return row;
  };
  const kindNames = {
    terran: t("planet.kind.terran", "Earth-like"), archipelago: t("planet.kind.archipelago", "Archipelago"),
    desert: t("planet.kind.desert", "Desert"), lava: t("planet.kind.lava", "Lava"),
    ice: t("planet.kind.ice", "Ice"),
    gas: t("planet.kind.gas", "Gas giant"), barren: t("planet.kind.barren", "Barren rock"),
    jungle: t("planet.kind.jungle", "Jungle"), toxic: t("planet.kind.toxic", "Toxic haze"),
    ringed: t("planet.kind.ringed", "Ringed giant"), iceGiant: t("planet.kind.iceGiant", "Ice giant"),
    hotJupiter: t("planet.kind.hotJupiter", "Hot Jupiter"), ocean: t("planet.kind.ocean", "Ocean"),
    eyeball: t("planet.kind.eyeball", "Eyeball world"), carbon: t("planet.kind.carbon", "Carbon"),
    sulfur: t("planet.kind.sulfur", "Sulfur"), cloudy: t("planet.kind.cloudy", "Cloudy"),
    red: t("planet.kind.red", "Red"),
    binary: t("planet.kind.binary", "Double planet"),
  };
  const paces = [
    ["still", t("planet.pace.still", "Still")], ["slow", t("planet.pace.slow", "Slow")],
    ["usual", t("planet.pace.usual", "Usual")], ["fast", t("planet.pace.fast", "Fast")],
  ];
  const kinds = Object.keys(PLANET_KINDS).map((kind) => [kind, kindNames[kind] || kind]);
  box.appendChild(choice(t("planet.kind", "Kind of world"), "kind",
    [[null, t("planet.kindAuto", "From its name")], ...kinds]));
  const sizeRow = elt("label", "map-settings-row");
  const sizeValue = elt("span", "map-settings-value", `${style().size.toFixed(1)}×`);
  const size = document.createElement("input");
  size.type = "range";
  size.min = "0.5";
  size.max = "2";
  size.step = "0.1";
  size.value = String(style().size);
  size.addEventListener("input", () => {
    sizeValue.textContent = `${Number(size.value).toFixed(1)}×`;
    // Drawn as it changes; saved once the reader pauses.
    setPlace(orbit, { style: { ...style(), size: Number(size.value) } });
    drawStarMap();
    clearTimeout(planetCard.saveTimer);
    planetCard.saveTimer = setTimeout(() => void savePlanetStyle(orbit, style()), 400);
  });
  sizeRow.append(elt("span", "map-settings-name", t("planet.size", "Size")), sizeValue, size);
  box.appendChild(sizeRow);
  box.appendChild(choice(t("planet.orbit", "Orbit"), "orbit", paces));
  box.appendChild(choice(t("planet.spin", "Turning"), "spin", paces));
  box.appendChild(choice(t("planet.rings", "Rings"), "rings", [
    ["auto", t("planet.ringsAuto", "As its kind has them")], ["on", t("planet.ringsOn", "Always")],
    ["off", t("planet.ringsOff", "Never")],
  ]));
  const reset = elt("button", "btn map-settings-reset", t("planet.reset", "Back to how it was"));
  reset.type = "button";
  reset.addEventListener("click", async () => {
    await savePlanetStyle(orbit, { ...PLANET_STYLE_DEFAULT });
    box.replaceWith(planetStudio(orbit));
  });
  box.appendChild(reset);
  return box;
}

// --- summarising one orbit's captures -------------------------------------------------------------
//
// The same summary pass as the Horizon's button, narrowed to one orbit. It spends money, so it says
// how many calls before the press, shows its progress and offers Stop while it runs (47, 80).

//: The summary pass's state, kept OUTSIDE the drawn controls. The controls are rebuilt on every
//: redraw of the map or the graph, and a running pass's progress and Stop used to live inside one:
//: selecting an entity mid-pass put the spend button back with no Stop while the pass kept billing.
//: Every control paints from this, and one poll keeps it current.
//: `gen` counts presses of Summarise. A status poll already in flight when the reader presses can
//: answer `running: false` from before the pass began, and taking it cleared `slug`, so the orbit's
//: own count gave way to the generic line. A reply from an earlier `gen` is dropped and re-asked.
const distilWatch = {
  status: null, polling: false, failures: 0, stopping: false, slug: null, aligning: false, gen: 0,
};

function watchDistil() {
  if (distilWatch.polling) return;
  distilWatch.polling = true;
  void pollDistilWatch();
}

async function pollDistilWatch() {
  let reply;
  const gen = distilWatch.gen;
  try {
    reply = await api("/horizon/status");
    if (gen !== distilWatch.gen) {
      setTimeout(pollDistilWatch, 300);
      return;
    }
    distilWatch.failures = 0;
  } catch {
    // One failed poll is not the end of the pass; keep asking, and say so only if it persists.
    distilWatch.failures += 1;
    paintDistilControls();
    setTimeout(pollDistilWatch, 3000);
    return;
  }
  const wasRunning = Boolean(distilWatch.status && distilWatch.status.running);
  distilWatch.status = reply.distil || { running: false };
  distilWatch.aligning = Boolean(reply.align && reply.align.running);
  if (!distilWatch.status.running) distilWatch.stopping = false;
  paintDistilControls();
  if (distilWatch.status.running) {
    setTimeout(pollDistilWatch, 1500);
    return;
  }
  distilWatch.polling = false;
  distilWatch.slug = null;
  if (wasRunning) {
    // Failures are shown once, on the Horizon's failure card with their names and a retry; a toast
    // repeating the same sentence under it was the second copy.
    horizonState.distil = distilWatch.status;
    horizonState.align = reply.align || horizonState.align;
    horizonState.organize = reply.organize || horizonState.organize;
    renderDistilError();
    refreshTopologyViews();
    void refreshSuggestions({ force: true });
  }
}

function paintDistilControls() {
  document.querySelectorAll(".distil-orbit").forEach((control) => {
    if (control.paintDistil) control.paintDistil();
  });
}

function refreshTopologyViews() {
  if (document.body.dataset.view === "horizon" && viewMode("horizon") === "map") void renderStarMap();
  if (document.body.dataset.view === "orbit" && !horizonEl("view-graph").hidden) void renderGraph();
}

function distilOrbitControl(slug, count) {
  const control = elt("div", "distil-orbit");
  const n = Math.min(count, DISTIL_BATCH_CAP);
  control.paintDistil = () => {
    control.textContent = "";
    const status = distilWatch.status;
    if (status && status.running) {
      // Progress is claimed only for a pass THIS orbit started; any other pass (the Horizon's own
      // button, the automatic one, another orbit's, or one found after a reload) is named as such,
      // because a count here would say this orbit's captures are being summarised (invariant 60).
      const ours = distilWatch.slug === slug;
      control.appendChild(elt("span", "distil-orbit-cost", distilWatch.failures >= 3
        ? t("map.distilLost", "Cannot reach the server to check progress. Still trying.")
        : distilWatch.aligning
          // The stage that is actually running (invariant 60): the summaries are done and saved,
          // and the pass is now deciding which new names are the same entity.
          ? t("map.aligning", "Matching new mentions to known names")
          : ours
            ? t("map.distilling", `Summarising ${status.done || 0} of ${status.total || 0}`,
              { done: status.done || 0, total: status.total || 0 })
            : t("map.distilElsewhere", "A summary pass is running.")));
      const stop = elt("button", "btn run-stop", distilWatch.stopping
        ? t("run.stopping", "Stopping\u2026") : t("run.stop", "\u23f9 Stop"));
      stop.type = "button";
      stop.disabled = distilWatch.stopping;
      stop.addEventListener("click", async () => {
        distilWatch.stopping = true;
        paintDistilControls();
        try {
          // The summary pass only: the capture queue is not on this screen and must not be dropped.
          await api("/horizon/distil/cancel", { method: "POST" });
        } catch (err) {
          distilWatch.stopping = false;
          notify(readableError(err.message));
          paintDistilControls();
        }
      });
      control.appendChild(stop);
      return;
    }
    const go = elt("button", "btn", t("map.distil", `Summarise ${n}`, { n }));
    go.type = "button";
    const cost = elt("span", "distil-orbit-cost", t("map.distilCost", `Runs the model ${n} times.`, { n }));
    // Corrected from the server's count once it arrives: a long capture takes several calls.
    // Replaced by the server's bound once it arrives: long documents take several calls, and every
    // pass may end with one concept-alignment run, so the honest figure is a range (invariant 80).
    void distilEstimate(slug).then((est) => {
      if (!est || !cost.isConnected) return;
      cost.textContent = n === est.count
        ? t("map.distilCostRange",
          `Runs the model ${est.calls_min} to at most ${est.calls_max} times, matching new mentions included.`,
          { min: est.calls_min, max: est.calls_max })
        : t("map.distilCostLong",
          `At least ${n} model calls; long documents and matching new mentions take more.`, { n });
    });
    go.addEventListener("click", async () => {
      go.disabled = true;
      let reply;
      try {
        reply = await api("/horizon/distil", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ limit: n, orbit_id: slug }),
        });
      } catch (err) {
        go.disabled = false;
        cost.textContent = readableError(err.message);
        return;
      }
      if (!reply || reply.started === false) {
        refreshTopologyViews();
        return;
      }
      distilWatch.gen += 1;
      distilWatch.slug = slug;
      distilWatch.status = { running: true, done: 0, total: n };
      paintDistilControls();
      watchDistil();
    });
    control.appendChild(go);
    control.appendChild(cost);
  };
  control.paintDistil();
  return control;
}

// --- filing suggestions ---------------------------------------------------------------------------

//: `autoSeq` is the last automatic filing already announced; null until the first answer sets it.
const suggest = { items: [], open: false, lastFetch: 0, inFlight: false, again: false, autoSeq: null, left: new Set() };

async function ensureOrbitTitles() {
  if (orbitTitles.size) return;
  try {
    const listed = await api("/orbits");
    (listed.orbits || []).forEach((o) => {
      orbitTitles.set(o.slug, o.title || o.derived_title || t("app.untitled", "Untitled orbit"));
    });
  } catch {
    /* rows fall back to a neutral label */
  }
}

async function refreshSuggestions({ force = false } = {}) {
  // One request at a time: a slow answer must not be asked for again while it is still coming. A
  // forced refresh (after Add or Not this) that arrives meanwhile runs once that one lands, since
  // the answer in flight may predate the action.
  if (suggest.inFlight) {
    if (force) suggest.again = true;
    return;
  }
  if (!force && Date.now() - suggest.lastFetch < 5000) return;
  suggest.lastFetch = Date.now();
  suggest.inFlight = true;
  let data;
  try {
    data = await api(`/horizon/suggestions?since=${suggest.autoSeq || 0}`);
  } catch {
    return;
  } finally {
    suggest.inFlight = false;
    if (suggest.again) {
      suggest.again = false;
      void refreshSuggestions({ force: true });
    }
  }
  await ensureOrbitTitles();
  suggest.items = data.suggestions || [];
  suggest.left = new Set(data.organize_left || []);
  renderSuggestions();
  announceAutoFiled(data);
}

//: A capture's embedding lands a few seconds after it is read, and automatic filing by similarity
//: happens then, with no request from this page to notice it. Asked twice, while it is likely.
function askAfterCapture() {
  [8000, 25000].forEach((delay) => setTimeout(() => void refreshSuggestions({ force: true }), delay));
}

//: Automatic filings since the last look, each announced once. The first answer after the page
//: loads only sets the mark: what was filed before the reader was looking is already on the map.
//: One filing gets a notice that can take it back out; several at once get one notice with the
//: count, since a single button could not say which to undo.
function announceAutoFiled(data) {
  const seq = Number(data.auto_seq || 0);
  if (suggest.autoSeq === null) {
    suggest.autoSeq = seq;
    return;
  }
  const fresh = (data.auto_filed || []).filter((entry) => entry.seq > suggest.autoSeq);
  suggest.autoSeq = Math.max(suggest.autoSeq, seq);
  if (!fresh.length) return;
  const opened = new Set(fresh.filter((entry) => entry.new_orbit).map((entry) => entry.orbit)).size;
  if (fresh.length > 1 && opened) {
    notify(t("suggest.autoFiledNew", `Filed ${fresh.length} automatically, opening ${opened} new orbits`,
      { n: fresh.length, m: opened }), { tone: "ok", timeout: 8000 });
  } else if (fresh.length > 1) {
    notify(t("suggest.autoFiledMany", `Filed ${fresh.length} automatically`, { n: fresh.length }),
      { tone: "ok", timeout: 6000 });
  } else {
    const entry = fresh[0];
    const title = captureName(entry.title);
    notify(t("suggest.autoFiled", `Filed automatically into ${entry.orbit_title}: ${title}`,
      { orbit: entry.orbit_title, title }), {
      tone: "ok",
      timeout: 6000,
      action: { label: t("suggest.autoUndo", "Take out"), run: () => void undoAutoFiled(entry) },
    });
  }
  renderFacets();
  if (viewIsHorizon() && viewMode("horizon") === "map") void renderStarMap();
}

//: Taking an automatic filing back out is removing that source from the orbit, which the server
//: also records as "not this orbit", so it is not filed straight back.
async function undoAutoFiled(entry) {
  try {
    await api(`/orbits/${encodeURIComponent(entry.orbit)}/sources/${encodeURIComponent(entry.source_id)}`,
      { method: "DELETE" });
  } catch (err) {
    notify(t("suggest.autoUndoFailed", `Could not take it out: ${err.message}`, { message: err.message }));
    return;
  }
  const title = captureName(entry.title);
  notify(t("suggest.autoUndone", `Back in the Horizon: ${title}`, { title }),
    { tone: "ok", timeout: 4000 });
  renderFacets();
  void refreshHorizon({ reset: false });
  void refreshSuggestions({ force: true });
}

function renderSuggestions() {
  const suggestBox = horizonEl("suggest");
  const head = horizonEl("suggest-head");
  const suggestList = horizonEl("suggest-list");
  const n = suggest.items.length;
  suggestBox.hidden = !n;
  if (!n) {
    suggest.open = false;
    return;
  }
  head.textContent = t("suggest.head", `${n} could be filed into an orbit`, { n });
  head.setAttribute("aria-expanded", suggest.open ? "true" : "false");
  suggestList.hidden = !suggest.open;
  suggestList.textContent = "";
  suggest.items.forEach((item) => suggestList.appendChild(suggestionRow(item)));
  refreshHorizonTodo();
}

//: One filing suggestion with its Add and Not this, the same row in the list's strip and in the
//: star map's details column.
function suggestionRow(item) {
  {
    const where = orbitLabelForSlug(item.orbit) || t("suggest.anOrbit", "an orbit");
    const row = elt("li", "suggest-row");
    row.appendChild(elt("span", "suggest-title", captureName(item.title)));
    const why = [...item.shared, ...item.tags.map((tag) => `#${tag}`)].join(t("list.sep", ", "));
    row.appendChild(elt("span", "suggest-why", item.like
      ? t("suggest.like", `Into ${where}: its content is like ${item.like}`, { where, like: item.like })
      : t("suggest.why", `Into ${where}: both name ${why}`, { where, why })));
    const add = elt("button", "btn", t("suggest.add", "Add"));
    add.type = "button";
    add.addEventListener("click", async () => {
      add.disabled = true;
      try {
        await api(`/horizon/${encodeURIComponent(item.node_id)}/promote`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orbit_id: item.orbit, create: false }),
        });
      } catch (err) {
        add.disabled = false;
        notify(readableError(err.message));
        return;
      }
      await refreshSuggestions({ force: true });
      void refreshHorizon();
    });
    const no = elt("button", "btn", t("suggest.no", "Not this"));
    no.type = "button";
    no.addEventListener("click", async () => {
      no.disabled = true;
      try {
        await api("/horizon/suggestions/dismiss", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ node_id: item.node_id, orbit: item.orbit }),
        });
      } catch (err) {
        no.disabled = false;
        notify(readableError(err.message));
        return;
      }
      await refreshSuggestions({ force: true });
    });
    const actions = elt("span", "suggest-actions");
    actions.appendChild(add);
    actions.appendChild(no);
    row.appendChild(actions);
    return row;
  }
}

//: The map's details column shows the Horizon's to-dos when nothing is chosen; it repaints when
//: they change, and only then.
function refreshHorizonTodo() {
  if (document.body.dataset.view === "horizon" && viewMode("horizon") === "map" && !starMap.focus && !starMap.selected) {
    renderStarMapCard();
  }
}

function initSuggestions() {
  horizonEl("suggest-head").addEventListener("click", () => {
    suggest.open = !suggest.open;
    renderSuggestions();
  });
}

// --- the knowledge graph --------------------------------------------------------------------------

//: `capture` is the node id of a capture pressed on the graph; like `selected` (an entity) and `lenses`
//: (tags), it is one of three ways to focus the graph, and setting one clears the other two.
const graphState = { data: null, slug: null, selected: null, capture: null, lenses: new Set(), generation: 0, layout: null };

async function renderGraph() {
  const slug = state.orbitSlug || state.orbitId;
  if (!slug) return;
  watchDistil();
  const generation = ++graphState.generation;
  let data;
  try {
    data = await api(`/horizon/graph?orbit=${encodeURIComponent(slug)}`);
  } catch (err) {
    showGraphEmpty(readableError(err.message));
    return;
  }
  if (generation !== graphState.generation) return;
  if (graphState.slug !== slug) {
    graphState.selected = null;
    graphState.capture = null;
    graphState.lenses = new Set();
  }
  const sameOrbit = graphState.slug === slug;
  graphState.slug = slug;
  graphState.data = data;
  const before = graphState.layout;
  graphState.layout = layoutGraph(data);
  if (sameOrbit && graphState.moved && before) {
    // Where the reader dragged things stays where they put it when the data refreshes.
    before.pos.forEach((point, key) => {
      if (graphState.layout.pos.has(key)) graphState.layout.pos.set(key, { ...point });
    });
  } else if (!sameOrbit) {
    graphState.moved = false;
    resetGraphCamera();
  }
  graphState.follow = !sameOrbit;
  paintGraphLenses();
  drawGraph();
  graphState.follow = true;
}

function paintGraphLenses() {
  const data = graphState.data || { tags: [] };
  renderLenses(horizonEl("graph-lenses"), data.tags || [], graphState.lenses, (name) => {
    graphState.lenses = toggledLenses(graphState.lenses, name);
    graphState.selected = null;
    graphState.capture = null;
    paintGraphLenses();
    drawGraph();
  });
}

function showGraphEmpty(text) {
  const emptyNote = horizonEl("graph-empty");
  emptyNote.textContent = text;
  emptyNote.hidden = !text;
  // A graph with nothing drawn has no marks to explain.
  if (text) horizonEl("graph-legend").hidden = true;
}

//: A small force layout, run to rest before anything is drawn, so the graph appears still rather
//: than settling in front of the reader. Deterministic: the same orbit draws the same picture.
//: The graph is a map of what connects, and each thing drawn means one thing. A dot is a capture. A
//: pill is an entity two or more captures name, joined by a line to each of them; an entity only
//: one capture names adds no connection, so it is listed when that capture is pointed at instead. A
//: dashed line joins captures whose text is alike. A tinted region is a tag: exactly the captures
//: filed under it here, named and counted the way the tag row above counts it. An earlier version
//: drew entities as circles like the captures and named regions found by similarity after their
//: commonest tag, so a region called #睡眠 held six captures while the tag held three, and a larger
//: circle read as a bigger capture rather than as a name.
const GRAPH_HUB_MIN = 2;
const GRAPH_CAPTURE_R = 6;
//: One hue per group, so which group a capture is in reads at a glance without a line to its name:
//: copper first (the product's own), then hues far enough apart to tell on a dark ground.
const GRAPH_HUES = [55, 190, 300, 12, 125, 250, 90, 340];
const GRAPH_REGION_PAD = 30;

function graphHubRadius(name, count) {
  // For spacing: about half a pill's width, so pills repel like the circles they replaced.
  return Math.min(40, graphPillSize(name, count).w / 2);
}

//: The regions: each capture goes to one tag, the one most captures here share (ties by name), among
//: the tags at least two of them carry. A tag every capture carries separates nothing and is not a
//: region. What a tag keeps after that is its region, so a region's name and count are always a
//: tag's own; a capture whose tags all went elsewhere or are its alone is drawn outside any region.
function graphGroups(captures) {
  const count = new Map();
  captures.forEach((c) => new Set(c.tags).forEach((tag) => count.set(tag, (count.get(tag) || 0) + 1)));
  const usable = (tag) => count.get(tag) >= 2 && !(captures.length > 2 && count.get(tag) === captures.length);
  const byTag = new Map();
  const alone = [];
  [...captures].sort((a, b) => (a.node_id < b.node_id ? -1 : 1)).forEach((c) => {
    const best = [...new Set(c.tags)].filter(usable)
      .sort((a, b) => count.get(b) - count.get(a) || (a < b ? -1 : 1))[0];
    if (!best) {
      alone.push(c.node_id);
      return;
    }
    if (!byTag.has(best)) byTag.set(best, []);
    byTag.get(best).push(c.node_id);
  });
  const groups = [];
  [...byTag].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1)).forEach(([tag, ids]) => {
    if (ids.length >= 2) groups.push({ ids, name: tag });
    else alone.push(...ids);
  });
  alone.sort().forEach((id) => groups.push({ ids: [id], name: "" }));
  return groups;
}

//: A pill's size: the entity's name set in 12px, padded, with its count beside it.
function graphPillSize(name, count) {
  return { w: graphLabelWidth(shortLabel(name, 20), 12) + graphLabelWidth(String(count), 11) + 26, h: 24 };
}

function layoutGraph(data) {
  const W = 1000;
  const H = 700;
  const count = new Map(data.entities.map((e) => [e.name, e.count]));
  const hubs = new Set(data.entities.filter((e) => e.count >= GRAPH_HUB_MIN).map((e) => e.name));
  const captures = data.captures.map((c) => ({ ...c, hubs: c.entities.filter((n) => hubs.has(n)) }));
  const groups = graphGroups(captures);
  const groupOf = new Map();
  groups.forEach((g, i) => g.ids.forEach((id) => groupOf.set(`c:${id}`, i)));
  const r = new Map();
  const pos = new Map();
  // Seeds: each group on its own spot round the middle, its captures around it; a hub between the
  // captures that name it. The forces below do the rest.
  const big = groups.filter((g) => g.ids.length > 1).length || 1;
  let slot = 0;
  groups.forEach((g, i) => {
    const alone = g.ids.length === 1;
    const angle = ((alone ? slot + 0.5 : slot) / big) * Math.PI * 2 + stableHash(`g${i}`) * 0.4;
    if (!alone) slot += 1;
    const reach = groups.length > 1 ? (alone ? 330 : 230) : 0;
    const cx = W / 2 + reach * Math.cos(angle);
    const cy = H / 2 + reach * 0.72 * Math.sin(angle);
    g.ids.forEach((id) => {
      const b = stableHash(id) * Math.PI * 2;
      const d = 20 + stableHash(`${id}r`) * 50;
      pos.set(`c:${id}`, { x: cx + d * Math.cos(b), y: cy + d * Math.sin(b) });
      r.set(`c:${id}`, GRAPH_CAPTURE_R);
    });
  });
  const edges = [];
  const hubOwner = new Map();
  captures.forEach((c) => c.hubs.forEach((name) => edges.push({ a: `c:${c.node_id}`, b: `e:${name}`, weight: 1 })));
  hubs.forEach((name) => {
    const around = edges.filter((e) => e.b === `e:${name}`).map((e) => pos.get(e.a));
    const jitter = stableHash(`h${name}`) * Math.PI * 2;
    const x = around.reduce((s, p) => s + p.x, 0) / Math.max(around.length, 1) + 12 * Math.cos(jitter);
    const y = around.reduce((s, p) => s + p.y, 0) / Math.max(around.length, 1) + 12 * Math.sin(jitter);
    pos.set(`e:${name}`, around.length ? { x, y } : { x: W / 2, y: H / 2 });
    r.set(`e:${name}`, graphHubRadius(name, count.get(name) || 1));
    // A hub belongs to the group most of its captures are in.
    const votes = new Map();
    edges.filter((e) => e.b === `e:${name}`).forEach((e) => {
      const g = groupOf.get(e.a);
      votes.set(g, (votes.get(g) || 0) + 1);
    });
    const best = [...votes].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
    if (best && best[1] > 1) groupOf.set(`e:${name}`, best[0]);
    // A hub shared between groups belongs to the one that names it most, and only that group's
    // region takes it in: counted in both, it stretched each region across to the other.
    if (best) hubOwner.set(name, best[0]);
  });
  const similar = (data.similar || [])
    .filter((p) => pos.has(`c:${p.a}`) && pos.has(`c:${p.b}`))
    .map((p) => ({ a: `c:${p.a}`, b: `c:${p.b}` }));
  const keys = [...pos.keys()];
  for (let step = 0; step < 320; step += 1) {
    const cool = 1 - step / 320;
    const force = new Map(keys.map((k) => [k, { x: 0, y: 0 }]));
    const centre = new Map();
    keys.forEach((k) => {
      const g = groupOf.get(k);
      if (g === undefined) return;
      const c = centre.get(g) || { x: 0, y: 0, n: 0 };
      c.x += pos.get(k).x;
      c.y += pos.get(k).y;
      c.n += 1;
      centre.set(g, c);
    });
    for (let i = 0; i < keys.length; i += 1) {
      for (let j = i + 1; j < keys.length; j += 1) {
        const a = pos.get(keys[i]);
        const b = pos.get(keys[j]);
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        const d2 = Math.max(dx * dx + dy * dy, 25);
        const same = groupOf.get(keys[i]) !== undefined && groupOf.get(keys[i]) === groupOf.get(keys[j]);
        const push = (same ? 2600 : 5200) * (1 + (r.get(keys[i]) + r.get(keys[j])) / 24) / d2;
        const d = Math.sqrt(d2);
        dx /= d;
        dy /= d;
        force.get(keys[i]).x += dx * push;
        force.get(keys[i]).y += dy * push;
        force.get(keys[j]).x -= dx * push;
        force.get(keys[j]).y -= dy * push;
      }
    }
    const spring = (e, rest, k) => {
      const a = pos.get(e.a);
      const b = pos.get(e.b);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.max(Math.hypot(dx, dy), 1);
      const pull = (d - rest) * k;
      force.get(e.a).x += (dx / d) * pull;
      force.get(e.a).y += (dy / d) * pull;
      force.get(e.b).x -= (dx / d) * pull;
      force.get(e.b).y -= (dy / d) * pull;
    };
    edges.forEach((e) => spring(e, 70, 0.035));
    similar.forEach((e) => spring(e, 90, 0.015));
    keys.forEach((k) => {
      const p = pos.get(k);
      const f = force.get(k);
      const c = centre.get(groupOf.get(k));
      if (c && c.n > 1) {
        f.x += (c.x / c.n - p.x) * 0.03;
        f.y += (c.y / c.n - p.y) * 0.03;
      }
      f.x += (W / 2 - p.x) * 0.008;
      f.y += (H / 2 - p.y) * 0.008;
      const len = Math.hypot(f.x, f.y);
      const cap = 22 * cool + 0.8;
      const scale = len > cap ? cap / len : 1;
      p.x += f.x * scale;
      p.y += f.y * scale;
    });
  }
  graphUntangle(pos, r, captures, hubs);
  graphSeparateGroups({ pos, r, captures, hubs, groups, hubOwner });
  // Framed to what was drawn, so a small graph fills the stage instead of sitting in its middle;
  // never tighter than a minimum, so two nodes are not blown up to fill a screen.
  const points = [...pos.values()];
  let box = { x: 0, y: 0, w: W, h: H };
  if (points.length) {
    const pad = 90;
    let x0 = Math.min(...points.map((p) => p.x)) - pad;
    let x1 = Math.max(...points.map((p) => p.x)) + pad;
    let y0 = Math.min(...points.map((p) => p.y)) - pad;
    let y1 = Math.max(...points.map((p) => p.y)) + pad + 20;
    if (x1 - x0 < 900) {
      const grow = (900 - (x1 - x0)) / 2;
      x0 -= grow;
      x1 += grow;
    }
    if (y1 - y0 < 640) {
      const grow = (640 - (y1 - y0)) / 2;
      y0 -= grow;
      y1 += grow;
    }
    box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  return { pos, r, edges, similar, captures, hubs, groups, hubOwner, box };
}

//: The width a label takes, roughly: a CJK character is about as wide as the font size, a Latin one
//: a little over half of it.
function graphLabelWidth(text, size) {
  return [...text].reduce((w, ch) => w + (/[\u2E80-\uFFEF]/.test(ch) ? size : size * 0.58), 0);
}

//: Forces keep nodes apart but know nothing of the labels under them, and two names drawn over each
//: other cannot be read. Each node with its label is a box; overlapping boxes are pushed apart along
//: the axis that needs the least travel, a few dozen times.
function graphUntangle(pos, r, captures, hubs) {
  const boxes = [];
  captures.forEach((c) => boxes.push({ key: `c:${c.node_id}`, w: Math.max(14, graphLabelWidth(shortLabel(c.title, 18), 11)) + 10,
    top: GRAPH_CAPTURE_R + 4, bottom: GRAPH_CAPTURE_R + 20 }));
  hubs.forEach((name) => {
    const pill = graphPillSize(name, captures.filter((c) => c.hubs.includes(name)).length);
    boxes.push({ key: `e:${name}`, w: pill.w + 8, top: pill.h / 2 + 4, bottom: pill.h / 2 + 4 });
  });
  for (let round = 0; round < 60; round += 1) {
    let moved = false;
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = pos.get(boxes[i].key);
        const b = pos.get(boxes[j].key);
        const ox = (boxes[i].w + boxes[j].w) / 2 - Math.abs(a.x - b.x);
        const oy = (b.y >= a.y ? boxes[i].bottom + boxes[j].top : boxes[j].bottom + boxes[i].top) - Math.abs(a.y - b.y);
        if (ox <= 0 || oy <= 0) continue;
        moved = true;
        if (ox < oy) {
          const shift = (ox / 2 + 0.5) * (a.x <= b.x ? 1 : -1);
          a.x -= shift;
          b.x += shift;
        } else {
          const shift = (oy / 2 + 0.5) * (a.y <= b.y ? 1 : -1);
          a.y -= shift;
          b.y += shift;
        }
      }
    }
    if (!moved) break;
  }
}

//: Two groups' regions must not overlap, or a capture seems to belong to both: overlapping regions
//: are moved apart whole, every node in each moving together, so nothing inside is rearranged.
function graphSeparateGroups(layout) {
  const drawn = layout.groups.filter((g) => g.ids.length > 1);
  const members = drawn.map((g) => graphGroupKeys(g, layout));
  for (let round = 0; round < 40; round += 1) {
    let moved = false;
    const shapes = drawn.map((g) => graphGroupCircle(g, layout));
    for (let i = 0; i < drawn.length; i += 1) {
      for (let j = i + 1; j < drawn.length; j += 1) {
        const a = shapes[i];
        const b = shapes[j];
        const dx = b.cx - a.cx;
        const dy = b.cy - a.cy;
        const d = Math.hypot(dx, dy) || 0.01;
        // Room for each region's caption under it as well.
        const overlap = Math.min(60, a.radius + b.radius + 24 - d);
        if (overlap <= 0) continue;
        moved = true;
        const ux = dx / d;
        const uy = dy / d;
        members[i].forEach((k) => {
          const p = layout.pos.get(k);
          layout.pos.set(k, { x: p.x - ux * overlap / 2, y: p.y - uy * overlap / 2 });
        });
        members[j].forEach((k) => {
          const p = layout.pos.get(k);
          layout.pos.set(k, { x: p.x + ux * overlap / 2, y: p.y + uy * overlap / 2 });
        });
      }
    }
    if (!moved) break;
  }
}

//: The nodes a group's region covers: its captures.
function graphGroupKeys(group) {
  // A region is a tag's captures and nothing else: an entity they name may be named elsewhere too.
  return group.ids.map((id) => `c:${id}`);
}

//: The convex hull of a group's nodes as a closed path (Andrew's monotone chain). Two nodes give a
//: line and one a point; the wide round stroke turns either into a capsule or a disc.
function graphRegionPath(group, layout) {
  const pts = graphGroupKeys(group, layout).map((k) => layout.pos.get(k)).filter(Boolean)
    .map((p) => [p.x, p.y]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  pts.forEach((p) => {
    while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), p) <= 0) lower.pop();
    lower.push(p);
  });
  const upper = [];
  [...pts].reverse().forEach((p) => {
    while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), p) <= 0) upper.pop();
    upper.push(p);
  });
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)];
  if (!hull.length) return "M 0 0";
  return `M ${hull.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(" L ")} Z`;
}

//: Where a group's name sits: a caption centred under its region, clear of its lowest node's label.
function graphRegionCentre(group, layout) {
  const keys = graphGroupKeys(group, layout);
  const pts = keys.map((k) => layout.pos.get(k)).filter(Boolean);
  const bottom = Math.max(...keys.map((k) => {
    const p = layout.pos.get(k);
    return p ? p.y + (layout.r.get(k) || 6) + 20 : -Infinity;
  }));
  const x = pts.reduce((s2, p) => s2 + p.x, 0) / pts.length;
  return { x, y: Math.max(bottom, Math.max(...pts.map((p) => p.y)) + GRAPH_REGION_PAD) + 16 };
}

//: The faint region behind a group: a circle round its captures and hubs, with room for labels.
function graphGroupCircle(group, layout) {
  const keys = graphGroupKeys(group, layout);
  const points = keys.map((k) => layout.pos.get(k)).filter(Boolean);
  const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  const radius = Math.max(...keys.map((k) => {
    const p = layout.pos.get(k);
    return p ? Math.hypot(p.x - cx, p.y - cy) + (layout.r.get(k) || 6) : 0;
  })) + GRAPH_REGION_PAD + 20;
  return { cx, cy, radius };
}

function showGraphTip(target, title, sub) {
  const tip = horizonEl("graph-tip");
  const host = target.closest(".graph-stage").getBoundingClientRect();
  const box = target.getBoundingClientRect();
  tip.textContent = "";
  tip.appendChild(elt("span", "map-tip-title", shortLabel(title, 80)));
  if (sub) tip.appendChild(elt("span", "map-tip-sub", sub));
  tip.hidden = false;
  tip.style.left = `${Math.round(box.left + box.width / 2 - host.left)}px`;
  tip.style.top = `${Math.round(box.top - host.top)}px`;
}

function hideGraphTip() {
  const tip = horizonEl("graph-tip");
  if (tip) tip.hidden = true;
}

function drawGraph() {
  const svg = horizonEl("graph-svg");
  const keepFocus = focusedKey(svg);
  clearSvg(svg);
  hideGraphTip();
  const data = graphState.data;
  const layout = graphState.layout;
  horizonEl("graph-legend").hidden = !data || !layout;
  if (!data || !layout) return;
  // The legend names only the marks this drawing has: no pill when no name is mentioned by two
  // captures, no tag region when no tag groups two captures here, no dashed line when nothing is
  // alike.
  horizonEl("graph-legend-mention").hidden = !layout.hubs.size;
  horizonEl("graph-legend-similar").hidden = !(data.similar || []).length;
  horizonEl("graph-legend-tag").hidden = !layout.groups.some((group) => group.ids.length > 1);
  svg.setAttribute("viewBox", `${layout.box.x} ${layout.box.y} ${layout.box.w} ${layout.box.h}`);
  // Everything drawn sits in one group the camera moves; `refs` keep each shape so a drag can move
  // them without rebuilding the drawing.
  const world = svgEl("g", {}, "graph-world");
  svg.appendChild(world);
  graphState.world = world;
  const refs = { nodes: new Map(), links: [], similar: [], groups: [] };
  graphState.refs = refs;
  const count = new Map(data.entities.map((e) => [e.name, e.count]));
  const lenses = graphState.lenses;
  const selected = graphState.selected;

  // What is lit: a lens lights its captures and the hubs they name; an entity lights itself and the
  // captures that name it (a chip can pick one that is not a hub, and its captures still light).
  const litCaptures = new Set();
  const litEntities = new Set();
  if (lenses.size) {
    layout.captures.forEach((c) => {
      if (c.tags.some((tag) => lenses.has(tag))) {
        litCaptures.add(c.node_id);
        c.entities.forEach((n) => litEntities.add(n));
      }
    });
  } else if (selected) {
    litEntities.add(selected);
    layout.captures.forEach((c) => {
      if (c.entities.includes(selected)) litCaptures.add(c.node_id);
    });
  }
  // A pressed capture lights itself, what it names, and every capture naming any of those.
  const chosen = !lenses.size && !selected && graphState.capture
    ? layout.captures.find((c) => c.node_id === graphState.capture) || null
    : null;
  if (chosen) {
    litCaptures.add(chosen.node_id);
    chosen.entities.forEach((n) => litEntities.add(n));
    layout.captures.forEach((c) => {
      if (c.entities.some((n) => litEntities.has(n))) litCaptures.add(c.node_id);
    });
    // And those alike in content, which the panel lists as related too.
    layout.similar.forEach((e) => {
      if (e.a === `c:${chosen.node_id}`) litCaptures.add(e.b.slice(2));
      if (e.b === `c:${chosen.node_id}`) litCaptures.add(e.a.slice(2));
    });
  }
  const focus = Boolean(lenses.size || selected || chosen);
  const keyLit = (key) => (key.startsWith("c:") ? litCaptures.has(key.slice(2)) : litEntities.has(key.slice(2)));

  // Each group is a soft region shaped round its own nodes (the convex hull, padded and rounded by
  // a wide round-joined stroke), tinted with the group's hue, with its name as a caption under it in
  // the same hue. A name on the rim of a circle read as a tag stuck to a bubble, one set large in the
  // middle ran into the captures' own labels, and circles round loose groups overlapped each other.
  const hueOf = new Map();
  const groupLayer = svgEl("g", {}, "graph-groups");
  let hueIndex = 0;
  layout.groups.forEach((group) => {
    if (group.ids.length < 2) return;
    const hue = GRAPH_HUES[hueIndex % GRAPH_HUES.length];
    hueIndex += 1;
    group.ids.forEach((id) => hueOf.set(id, hue));
    const lit = !focus || group.ids.some((id) => litCaptures.has(id));
    const region = svgEl("g", { "aria-hidden": "true" }, `graph-region${lit ? "" : " is-dim"}`);
    region.style.setProperty("--hue", String(hue));
    const shape = svgEl("path", { d: graphRegionPath(group, layout) }, "graph-region-shape");
    shape.style.strokeWidth = String(GRAPH_REGION_PAD * 2);
    region.appendChild(shape);
    groupLayer.appendChild(region);
    const centre = graphRegionCentre(group, layout);
    const on = lenses.size === 1 && lenses.has(group.name);
    const label = svgText(centre.x, centre.y,
      t("graph.regionName", `#${shortLabel(group.name, 18)} · ${group.ids.length}`,
        { name: shortLabel(group.name, 18), n: group.ids.length }),
      `graph-region-label${lit ? "" : " is-dim"}${on ? " is-on" : ""}`);
    label.style.setProperty("--hue", String(hue));
    // The name is the region's handle: pressing it is pressing the tag, which lights these
    // captures, lists them in the panel and scopes an ask to them. Pressed again, it lets go.
    label.setAttribute("tabindex", "0");
    label.setAttribute("role", "button");
    label.setAttribute("aria-pressed", on ? "true" : "false");
    label.setAttribute("aria-label", t("graph.regionTip", `${group.ids.length} captures here are filed under #${group.name}.`,
      { name: group.name, n: group.ids.length }));
    const tip = () => showGraphTip(label, `#${group.name}`,
      t("graph.regionTip", `${group.ids.length} captures here are filed under #${group.name}.`,
        { name: group.name, n: group.ids.length }));
    const press = () => {
      graphState.lenses = on ? new Set() : new Set([group.name]);
      graphState.selected = null;
      graphState.capture = null;
      paintGraphLenses();
      drawGraph();
    };
    label.addEventListener("pointerenter", tip);
    label.addEventListener("focus", tip);
    label.addEventListener("pointerleave", hideGraphTip);
    label.addEventListener("blur", hideGraphTip);
    label.addEventListener("click", press);
    label.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        press();
      }
    });
    groupLayer.appendChild(label);
    refs.groups.push({ shape, label, group });
  });
  world.appendChild(groupLayer);

  const edgeLayer = svgEl("g", {}, "graph-edges");
  layout.edges.forEach((e) => {
    const a = layout.pos.get(e.a);
    const b = layout.pos.get(e.b);
    const lit = focus && keyLit(e.a) && keyLit(e.b);
    const line = svgEl("line", { x1: a.x, y1: a.y, x2: b.x, y2: b.y },
      `graph-link${lit ? " is-lit" : ""}${focus && !lit ? " is-dim" : ""}`);
    refs.links.push({ line, a: e.a, b: e.b });
    edgeLayer.appendChild(line);
  });
  // Local relations: a dashed line between two captures whose text is alike.
  layout.similar.forEach((e) => {
    const a = layout.pos.get(e.a);
    const b = layout.pos.get(e.b);
    const touches = chosen && (e.a === `c:${chosen.node_id}` || e.b === `c:${chosen.node_id}`);
    const line = svgEl("line", { x1: a.x, y1: a.y, x2: b.x, y2: b.y }, `graph-similar${focus && !touches ? " is-dim" : ""}`);
    refs.similar.push({ line, a: e.a, b: e.b });
    edgeLayer.appendChild(line);
  });
  world.appendChild(edgeLayer);

  layout.captures.forEach((c) => {
    const key = `c:${c.node_id}`;
    const p = layout.pos.get(key);
    const lit = !focus || litCaptures.has(c.node_id);
    const waiting = c.state === "ready_undistilled";
    const isChosen = chosen === c;
    const group = svgEl("g", { tabindex: 0, role: "button", "aria-label": c.title, "aria-pressed": isChosen ? "true" : "false" },
      `graph-cap${waiting ? " is-waiting" : ""}${isChosen ? " is-selected" : ""}${lit ? "" : " is-dim"}`);
    if (hueOf.has(c.node_id)) group.style.setProperty("--hue", String(hueOf.get(c.node_id)));
    const body = svgEl("circle", { cx: p.x, cy: p.y, r: GRAPH_CAPTURE_R }, "graph-cap-body");
    const label = svgText(p.x, p.y + GRAPH_CAPTURE_R + 14, shortLabel(c.title, 18), "graph-cap-label");
    group.appendChild(body);
    group.appendChild(label);
    group.dataset.key = `capture:${c.node_id}`;
    const tip = () => showGraphTip(body, c.title, waiting
      ? t("graph.notSummarised", "Not summarised yet")
      : c.entities.length
        ? t("graph.names", `Mentions ${c.entities.slice(0, 6).join(", ")}`,
          { names: c.entities.slice(0, 6).join(t("list.sep", ", ")) })
        : "");
    group.addEventListener("pointerenter", tip);
    group.addEventListener("focus", tip);
    group.addEventListener("pointerleave", hideGraphTip);
    group.addEventListener("blur", hideGraphTip);
    // Pressing a capture opens it in the panel: its summary, what it names, what it relates to.
    const press = () => {
      if (graphDrag.suppress) return; // the click that ends a drag
      pickGraphCapture(graphState.capture === c.node_id ? null : c.node_id);
    };
    group.addEventListener("click", press);
    group.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        press();
      }
    });
    refs.nodes.set(key, { body, label, r: GRAPH_CAPTURE_R });
    world.appendChild(group);
  });

  data.entities.forEach((entity) => {
    if (!layout.hubs.has(entity.name)) return;
    const key = `e:${entity.name}`;
    const p = layout.pos.get(key);
    const n = count.get(entity.name) || 0;
    const size = graphPillSize(entity.name, n);
    const lit = !focus || litEntities.has(entity.name);
    const group = svgEl("g", { tabindex: 0, role: "button", "aria-pressed": entity.name === selected ? "true" : "false",
      transform: `translate(${p.x} ${p.y})`,
      "aria-label": t("graph.entityLabel", `${entity.name}, in ${entity.count} captures`, { name: entity.name, n: entity.count }) },
    `graph-entity${entity.name === selected ? " is-selected" : ""}${lit ? "" : " is-dim"}`);
    const body = svgEl("rect", { x: -size.w / 2, y: -size.h / 2, width: size.w, height: size.h, rx: 5 },
      "graph-entity-body");
    const name = svgText(-size.w / 2 + 12, 0, shortLabel(entity.name, 20), "graph-entity-label");
    const tally = svgText(size.w / 2 - 10, 0, String(n), "graph-entity-count");
    group.appendChild(body);
    group.appendChild(name);
    group.appendChild(tally);
    world.appendChild(group);
    // Sized to the text as drawn, which an estimate from character counts gets wrong for capitals
    // and mixed scripts; the estimate only spaced the layout.
    try {
      const nameW = name.getComputedTextLength();
      const tallyW = tally.getComputedTextLength();
      if (nameW > 0) {
        const w = nameW + tallyW + 30;
        body.setAttribute("x", String(-w / 2));
        body.setAttribute("width", String(w));
        name.setAttribute("x", String(-w / 2 + 12));
        tally.setAttribute("x", String(w / 2 - 10));
      }
    } catch {
      // No layout engine (a test's fake DOM): keep the estimate.
    }
    refs.nodes.set(key, { group, pill: true });
    group.dataset.key = `entity:${entity.name}`;
    const tip = () => showGraphTip(body, entity.name,
      t("graph.entityCount", `Named by ${n} captures here`, { n }));
    group.addEventListener("pointerenter", tip);
    group.addEventListener("focus", tip);
    group.addEventListener("pointerleave", hideGraphTip);
    group.addEventListener("blur", hideGraphTip);
    const pick = () => {
      // The click that ends a drag is not a pick.
      if (graphDrag.suppress) return;
      graphState.selected = graphState.selected === entity.name ? null : entity.name;
      graphState.capture = null;
      graphState.lenses = new Set();
      paintGraphLenses();
      drawGraph();
    };
    group.addEventListener("click", pick);
    group.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        pick();
      }
    });
    world.appendChild(group);
  });
  applyGraphCamera();

  if (!data.entities.length && !layout.captures.length) {
    showGraphEmpty(data.undistilled.length
      ? t("graph.noEntities", "Nothing here mentions a name yet. Summarising is what finds them.")
      : t("graph.nothingFiled", "Nothing in this orbit came through the Horizon, so there is nothing to draw yet. The columns have its sources."));
  } else {
    showGraphEmpty("");
  }
  restoreFocus(svg, keepFocus);
  renderGraphPending();
  renderGraphPanel(litCaptures);
  syncGraphContext();
}

// --- handling the graph: a camera, and nodes that can be pulled --------------------------------------
//
// The same gestures as the star map: scroll or pinch zooms around the pointer, dragging empty space
// pans, and + - and return sit in the corner (with + - 0 from the keyboard). A node can be dragged:
// the entities linked to it follow with a little lag and keep their shape, the captures between them
// follow their entities, and on release the neighbours settle. Return puts the camera and every
// node back where the layout placed them.

const graphCam = { x: 500, y: 350, k: 1 };
const GRAPH_ZOOM = { min: 0.4, max: 4 };
const graphDrag = { id: null, name: null, start: null, moved: false, from: null, weights: null, suppress: false };

function graphCentre() {
  const box = graphState.layout ? graphState.layout.box : { x: 0, y: 0, w: 1000, h: 700 };
  return { x: box.x + box.w / 2, y: box.y + box.h / 2 };
}

function resetGraphCamera() {
  const centre = graphCentre();
  Object.assign(graphCam, { x: centre.x, y: centre.y, k: 1 });
}

function applyGraphCamera() {
  if (!graphState.world) return;
  const centre = graphCentre();
  graphState.world.setAttribute("transform",
    `translate(${centre.x} ${centre.y}) scale(${graphCam.k}) translate(${-graphCam.x} ${-graphCam.y})`);
  const atHome = graphCam.k === 1 && graphCam.x === centre.x && graphCam.y === centre.y && !graphState.moved;
  horizonEl("graph-zoom-home").disabled = atHome;
}

function zoomGraph(factor, around) {
  const centre = graphCentre();
  const at = around || centre;
  const k = Math.min(GRAPH_ZOOM.max, Math.max(GRAPH_ZOOM.min, graphCam.k * factor));
  // The world point under the pointer stays under it.
  const wx = graphCam.x + (at.x - centre.x) / graphCam.k;
  const wy = graphCam.y + (at.y - centre.y) / graphCam.k;
  Object.assign(graphCam, { k, x: wx - (at.x - centre.x) / k, y: wy - (at.y - centre.y) / k });
  applyGraphCamera();
}

function graphWorldAt(clientX, clientY) {
  const view = clientToView(horizonEl("graph-svg"), clientX, clientY);
  const centre = graphCentre();
  return { x: graphCam.x + (view.x - centre.x) / graphCam.k, y: graphCam.y + (view.y - centre.y) / graphCam.k };
}

function graphHome() {
  if (graphState.moved && graphState.data) {
    graphState.layout = layoutGraph(graphState.data);
    graphState.moved = false;
  }
  resetGraphCamera();
  drawGraph();
}

function paintGraphGeometry() {
  const refs = graphState.refs;
  const layout = graphState.layout;
  if (!refs) return;
  const pos = layout.pos;
  refs.nodes.forEach(({ body, label, r, group, pill }, key) => {
    const p = pos.get(key);
    if (pill) {
      group.setAttribute("transform", `translate(${p.x} ${p.y})`);
      return;
    }
    body.setAttribute("cx", p.x);
    body.setAttribute("cy", p.y);
    label.setAttribute("x", p.x);
    label.setAttribute("y", p.y + r + (key.startsWith("c:") ? 14 : 16));
  });
  const line = (el, a, b) => {
    el.setAttribute("x1", a.x);
    el.setAttribute("y1", a.y);
    el.setAttribute("x2", b.x);
    el.setAttribute("y2", b.y);
  };
  refs.links.forEach(({ line: el, a, b }) => line(el, pos.get(a), pos.get(b)));
  refs.similar.forEach(({ line: el, a, b }) => line(el, pos.get(a), pos.get(b)));
  refs.groups.forEach(({ shape, label, group }) => {
    shape.setAttribute("d", graphRegionPath(group, layout));
    const centre = graphRegionCentre(group, layout);
    label.setAttribute("x", centre.x);
    label.setAttribute("y", centre.y);
  });
}

//: One step of the pull. Every node has a target: where it was when the drag began, moved by the
//: dragged node's travel times its weight (0.6 one link away, 0.3 two links away, nothing further).
//: Each step closes part of the gap, so the cluster follows with a little lag and keeps its shape.
//: Keeping only each neighbour's distance to the dragged node made them all swing to the same side
//: and pile onto one another.
function relaxNeighbours(ease) {
  const { name, from, weights } = graphDrag;
  const pos = graphState.layout.pos;
  const at = pos.get(name);
  const origin = from.get(name);
  const travel = { x: at.x - origin.x, y: at.y - origin.y };
  let moving = 0;
  weights.forEach((weight, other) => {
    const start = from.get(other);
    const p = pos.get(other);
    const tx = start.x + travel.x * weight;
    const ty = start.y + travel.y * weight;
    const step = { x: (tx - p.x) * ease, y: (ty - p.y) * ease };
    moving = Math.max(moving, Math.hypot(step.x, step.y));
    pos.set(other, { x: p.x + step.x, y: p.y + step.y });
  });
  moving = Math.max(moving, separateNodes(name));
  return moving;
}

//: No node may be dropped on top of another: two closer than their radii plus room for a label are pushed
//: apart, and the one being dragged never moves for it.
function separateNodes(held) {
  const pos = graphState.layout.pos;
  const radius = (key) => graphState.layout.r.get(key) || 8;
  const keys = [...pos.keys()];
  let pushed = 0;
  for (let i = 0; i < keys.length; i += 1) {
    for (let j = i + 1; j < keys.length; j += 1) {
      const a = pos.get(keys[i]);
      const b = pos.get(keys[j]);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.hypot(dx, dy) || 0.01;
      // 28px beyond the two radii leaves room for the label drawn under each node.
      const gap = radius(keys[i]) + radius(keys[j]) + 28 - d;
      if (gap <= 0) continue;
      const ux = dx / d;
      const uy = dy / d;
      const aHeld = keys[i] === held;
      const bHeld = keys[j] === held;
      // Against the held node the other one moves the whole gap; otherwise each moves half. Its
      // target moves with it, or the pull would drag it straight back on the next step.
      const share = aHeld || bHeld ? 1 : 0.5;
      const push = (key, point, sign) => {
        const shift = { x: sign * ux * gap * share, y: sign * uy * gap * share };
        pos.set(key, { x: point.x + shift.x, y: point.y + shift.y });
        const origin = graphDrag.from && graphDrag.from.get(key);
        if (origin && graphDrag.weights && graphDrag.weights.has(key)) {
          graphDrag.from.set(key, { x: origin.x + shift.x, y: origin.y + shift.y });
        }
      };
      if (!aHeld) push(keys[i], a, -1);
      if (!bHeld) push(keys[j], b, 1);
      pushed = Math.max(pushed, gap * share);
    }
  }
  return pushed;
}

//: How strongly each node follows a drag of `name`: by how many links away it is.
function dragWeights(name, edges) {
  const near = new Map();
  edges.forEach((e) => {
    if (e.a === name) near.set(e.b, 0.6);
    if (e.b === name) near.set(e.a, 0.6);
  });
  const second = new Map();
  edges.forEach((e) => {
    [[e.a, e.b], [e.b, e.a]].forEach(([one, two]) => {
      if (near.has(one) && two !== name && !near.has(two)) second.set(two, 0.3);
    });
  });
  return new Map([...second, ...near]);
}

function initGraphCamera() {
  const svg = horizonEl("graph-svg");
  svg.addEventListener("wheel", (event) => {
    event.preventDefault();
    const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0015));
    zoomGraph(factor, clientToView(svg, event.clientX, event.clientY));
  }, { passive: false });
  svg.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !graphState.layout) return;
    event.preventDefault();
    const node = event.target.closest(".graph-entity, .graph-cap");
    graphDrag.id = event.pointerId;
    graphDrag.start = { cx: event.clientX, cy: event.clientY, x: graphCam.x, y: graphCam.y };
    graphDrag.moved = false;
    // The layout keys nodes as `e:<entity>` and `c:<capture id>`; the element's key names which.
    graphDrag.name = node
      ? (node.dataset.key.startsWith("entity:") ? `e:${node.dataset.key.slice(7)}` : `c:${node.dataset.key.slice(8)}`)
      : null;
  });
  svg.addEventListener("pointermove", (event) => {
    if (graphDrag.id !== event.pointerId || !graphDrag.start) return;
    const dx = event.clientX - graphDrag.start.cx;
    const dy = event.clientY - graphDrag.start.cy;
    if (!graphDrag.moved && Math.hypot(dx, dy) < 4) return;
    if (!graphDrag.moved) {
      graphDrag.moved = true;
      svg.setPointerCapture(event.pointerId);
      svg.classList.add(graphDrag.name ? "is-dragging" : "is-panning");
      if (graphDrag.name) {
        graphDrag.from = new Map([...graphState.layout.pos].map(([key, p]) => [key, { ...p }]));
        graphDrag.weights = dragWeights(graphDrag.name, graphState.layout.edges);
        hideGraphTip();
      }
    }
    if (graphDrag.name) {
      graphState.layout.pos.set(graphDrag.name, graphWorldAt(event.clientX, event.clientY));
      relaxNeighbours(0.22);
      graphState.moved = true;
      paintGraphGeometry();
      applyGraphCamera();
    } else {
      const scale = (svg.getScreenCTM() || { a: 1 }).a || 1;
      graphCam.x = graphDrag.start.x - dx / scale / graphCam.k;
      graphCam.y = graphDrag.start.y - dy / scale / graphCam.k;
      applyGraphCamera();
    }
  });
  const end = (event) => {
    if (graphDrag.id !== event.pointerId) return;
    const dragged = graphDrag.moved && graphDrag.name;
    graphDrag.id = null;
    graphDrag.start = null;
    svg.classList.remove("is-dragging", "is-panning");
    if (!graphDrag.moved) {
      // A click on empty space, not the end of a pan, lets go of the entity or tags picked, the
      // way a click on the star map's empty space closes its card.
      if (event.type === "pointerup" && !graphDrag.name && !event.target.closest(".graph-entity, .graph-cap, .graph-region-label")
        && (graphState.selected || graphState.capture || graphState.lenses.size)) {
        graphState.selected = null;
        graphState.capture = null;
        graphState.lenses = new Set();
        paintGraphLenses();
        drawGraph();
      }
      return;
    }
    graphDrag.suppress = true;
    setTimeout(() => { graphDrag.suppress = false; }, 0);
    if (!dragged) return;
    // Released: the neighbours finish settling on their springs, briefly, unless motion is off.
    if (!motionAllowed()) {
      for (let i = 0; i < 60 && relaxNeighbours(0.5) > 0.05; i += 1);
      paintGraphGeometry();
      return;
    }
    const settle = () => {
      if (graphDrag.id !== null || !graphState.refs) return;
      const moving = relaxNeighbours(0.14);
      paintGraphGeometry();
      if (moving > 0.05) requestAnimationFrame(settle);
    };
    requestAnimationFrame(settle);
  };
  svg.addEventListener("pointerup", end);
  svg.addEventListener("pointercancel", end);
  horizonEl("view-graph").addEventListener("keydown", (event) => {
    if (event.target.closest("input, select, textarea, button")) return;
    if (event.key === "+" || event.key === "=") zoomGraph(1.25);
    else if (event.key === "-" || event.key === "_") zoomGraph(0.8);
    else if (event.key === "0") graphHome();
    else return;
    event.preventDefault();
  });
  horizonEl("graph-zoom-in").addEventListener("click", () => zoomGraph(1.25));
  horizonEl("graph-zoom-out").addEventListener("click", () => zoomGraph(0.8));
  horizonEl("graph-zoom-home").addEventListener("click", graphHome);
}

function renderGraphPending() {
  const data = graphState.data;
  const pendingBox = horizonEl("graph-pending");
  const pending = data.undistilled || [];
  pendingBox.hidden = !pending.length;
  if (!pending.length) return;
  horizonEl("graph-pending-line").textContent = t("graph.pending",
    `${pending.length} not summarised yet, so they link to nothing.`, { n: pending.length });
  const actions = pendingBox.querySelector(".graph-pending-actions");
  actions.textContent = "";
  actions.appendChild(distilOrbitControl(graphState.slug, pending.length));
}

function renderGraphPanel(litCaptures) {
  paintGraphPanel(litCaptures);
  pinCardHead(horizonEl("graph-panel"));
}

function paintGraphPanel(litCaptures) {
  const panel = horizonEl("graph-panel");
  const keepFocus = focusedKey(panel);
  panel.textContent = "";
  const data = graphState.data;
  const layout = graphState.layout;
  let kicker;
  let heading;
  let near = [];
  let items;
  const chosen = !graphState.lenses.size && !graphState.selected && graphState.capture
    ? layout.captures.find((c) => c.node_id === graphState.capture) || null
    : null;
  if (chosen) {
    renderGraphCapturePanel(panel, chosen);
    if (keepFocus) restoreFocus(panel, keepFocus);
    return;
  }
  if (graphState.lenses.size) {
    kicker = graphState.lenses.size > 1 ? t("graph.tags", "Tags") : t("graph.tag", "Tag");
    heading = [...graphState.lenses].map((name) => `#${name}`).join(" + ");
    items = layout.captures.filter((c) => litCaptures.has(c.node_id));
    near = [...new Set(items.flatMap((c) => c.entities))];
  } else if (graphState.selected) {
    kicker = t("graph.entity", "Mention");
    heading = graphState.selected;
    items = layout.captures.filter((c) => c.entities.includes(graphState.selected));
    near = data.edges.filter((e) => e.a === heading || e.b === heading)
      .sort((x, y) => y.weight - x.weight)
      .map((e) => (e.a === heading ? e.b : e.a));
  } else {
    kicker = t("graph.orbit", "Orbit");
    heading = openOrbitTitle();
    items = layout.captures;
    near = data.entities.slice(0, 8).map((e) => e.name);
  }
  panel.appendChild(elt("p", "card-kicker", kicker));
  panel.appendChild(elt("h2", "card-title", heading));
  const entry = graphState.selected ? data.entities.find((e) => e.name === graphState.selected) : null;
  if (entry && entry.aliases && entry.aliases.length) {
    // Names concept alignment folded into this one, each one press from being itself again.
    panel.appendChild(cardSection(t("graph.aliases", "Also written as")));
    const merged = elt("div", "card-chips");
    entry.aliases.forEach((alias) => {
      const chip = mentionMark(alias);
      const undo = elt("button", "alias-undo", t("graph.unmerge", "Separate"));
      undo.type = "button";
      undo.setAttribute("aria-label", t("graph.unmergeLabel", `Separate ${alias}`, { name: alias }));
      undo.addEventListener("click", async () => {
        undo.disabled = true;
        try {
          await api("/horizon/aliases/remove", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ alias }),
          });
        } catch (err) {
          undo.disabled = false;
          notify(readableError(err.message));
          return;
        }
        void renderGraph();
      });
      chip.appendChild(undo);
      merged.appendChild(chip);
    });
    panel.appendChild(merged);
  }
  panel.appendChild(elt("p", "card-meta", t("graph.inCaptures", `${items.length} captures`, { n: items.length })));
  if (!graphState.lenses.size && !graphState.selected) {
    panel.appendChild(elt("p", "card-note", t("graph.regionsNote",
      "A tinted region is a tag two or more captures here share, each capture in the region of its most shared tag; a capture whose tags are its own is in none. Press a region's name to see just those captures and ask about them.")));
    if ((data.similar || []).length) {
      panel.appendChild(elt("p", "card-note", t("graph.similarNote",
        "Dashed lines join captures with similar content, compared on this computer. Hollow dots are not summarised yet.")));
    }
    const left = data.entities.length - layout.hubs.size + ((data.omitted && data.omitted.entities) || 0);
    if (left > 0) {
      panel.appendChild(elt("p", "card-note", t("graph.omitted",
        `${left} names mentioned by only one capture are not drawn; pointing at a capture lists them.`, { n: left })));
    }
  }
  if (near.length) {
    panel.appendChild(cardSection(graphState.lenses.size || !graphState.selected
      ? t("graph.entitiesHere", "Mentions here")
      : t("graph.together", "Often named together")));
    const chips = elt("div", "card-chips");
    near.slice(0, 10).forEach((name) => {
      const chip = mentionMark(name, "button");
      chip.type = "button";
      chip.dataset.key = `chip:${name}`;
      chip.addEventListener("click", () => {
        graphState.selected = name;
        graphState.capture = null;
        graphState.lenses = new Set();
        paintGraphLenses();
        drawGraph();
      });
      chips.appendChild(chip);
    });
    panel.appendChild(chips);
  }
  panel.appendChild(graphItemList(items.slice(0, 40)));
  if (graphState.selected || graphState.lenses.size) {
    const ask = elt("button", "btn btn-primary graph-ask", t("graph.ask", "Ask about this"));
    ask.type = "button";
    ask.addEventListener("click", openDock);
    panel.appendChild(ask);
  }
  // A chip rebuilds this panel; the entity it names is where focus belongs next.
  // The graph may not draw it (`omitted`, or dimmed out by a lens), and focus then fell to <body>;
  // the rebuilt chip itself is the next best place.
  if (keepFocus && keepFocus.startsWith("chip:")
      && !restoreFocus(horizonEl("graph-svg"), `entity:${keepFocus.slice(5)}`)) {
    restoreFocus(panel, keepFocus);
  }
}

//: Focus the graph on one capture (or on nothing), from a dot or from a row in the panel.
function pickGraphCapture(nodeId) {
  graphState.capture = nodeId;
  graphState.selected = null;
  graphState.lenses = new Set();
  paintGraphLenses();
  drawGraph();
}

//: Captures as rows that open: each one presses that capture, as its dot does.
function graphItemList(captures) {
  const list = elt("ol", "graph-items");
  captures.forEach((c) => {
    const row = elt("li", "graph-item");
    const open = elt("button", "graph-item-open");
    open.type = "button";
    open.dataset.key = `item:${c.node_id}`;
    open.appendChild(elt("span", "graph-item-title", c.title));
    open.appendChild(elt("span", "graph-item-origin", c.origin));
    open.addEventListener("click", () => pickGraphCapture(c.node_id));
    row.appendChild(open);
    list.appendChild(row);
  });
  return list;
}

//: The panel for one pressed capture: what it is, what it names (each a way to that entity), the
//: captures it relates to (sharing an entity, or alike in content), and its full text a press away.
//: The summary is fetched, because the graph carries only names.
function renderGraphCapturePanel(panel, chosen) {
  const data = graphState.data;
  const layout = graphState.layout;
  // The same card as the map's and the list's (`renderCaptureCard`): summary, Tags, Mentions, In
  // orbits, then what relates to it here, and the last row. Tags and orbits come with the capture
  // itself, so their sections fill in where they belong once it arrives.
  panel.appendChild(cardStateLine(chosen.state));
  panel.appendChild(elt("h2", "card-title", chosen.title));
  const summary = elt("p", "card-summary", chosen.state === "ready_undistilled"
    ? t("graph.notSummarised", "Not summarised yet") : t("cite.loading", "Loading…"));
  panel.appendChild(summary);
  const tagsSlot = elt("div", "graph-card-slot");
  panel.appendChild(tagsSlot);
  const generation = graphState.generation;
  const wanted = chosen.node_id;
  let node = { id: chosen.node_id, title: chosen.title, origin: chosen.origin };
  let where = [];
  const orbitsSlot = elt("div", "graph-card-slot");
  void api(`/horizon/${encodeURIComponent(chosen.node_id)}`).then((got) => {
    if (graphState.generation !== generation || graphState.capture !== wanted || !summary.isConnected) return;
    node = got.node || node;
    if (node.summary) summary.textContent = node.summary;
    else if (chosen.state !== "ready_undistilled") summary.remove();
    tagsSlot.replaceWith(captureTagEditor({ ...node, id: chosen.node_id }));
    const memberships = got.orbits || [];
    where = memberships.map((m) => orbitTitles.get(m.orbit_id) || t("suggest.anOrbit", "an orbit"));
    orbitsSlot.replaceChildren(cardSection(t("map.sectionFiled", "In orbits")), orbitPicker(chosen.node_id, memberships));
  }).catch(() => {
    if (summary.isConnected && chosen.state !== "ready_undistilled") summary.remove();
    tagsSlot.remove();
  });

  if (chosen.entities.length) {
    panel.appendChild(cardSection(t("map.sectionNames", "Mentions")));
    const chips = elt("div", "card-chips");
    chosen.entities.forEach((name) => {
      const chip = mentionMark(name, "button");
      chip.type = "button";
      chip.dataset.key = `chip:${name}`;
      chip.addEventListener("click", () => {
        graphState.selected = name;
        graphState.capture = null;
        graphState.lenses = new Set();
        paintGraphLenses();
        drawGraph();
      });
      chips.appendChild(chip);
    });
    panel.appendChild(chips);
  }

  panel.appendChild(orbitsSlot);

  // Related: most entities in common first, then those alike in content.
  const mine = new Set(chosen.entities);
  const alike = new Set((data.similar || [])
    .filter((e) => e.a === `c:${chosen.node_id}` || e.b === `c:${chosen.node_id}`)
    .map((e) => (e.a === `c:${chosen.node_id}` ? e.b : e.a).slice(2)));
  const related = layout.captures
    .filter((c) => c !== chosen)
    .map((c) => ({ c, shared: c.entities.filter((n) => mine.has(n)).length, alike: alike.has(c.node_id) }))
    .filter((r) => r.shared || r.alike)
    .sort((x, y) => y.shared - x.shared || Number(y.alike) - Number(x.alike))
    .slice(0, 12)
    .map((r) => r.c);
  panel.appendChild(cardSection(t("graph.related", "Related here")));
  if (related.length) panel.appendChild(graphItemList(related));
  else panel.appendChild(elt("p", "card-note", t("graph.noRelated", "Nothing else in this orbit names what it names.")));

  const actions = elt("div", "card-actions card-foot");
  const read = elt("button", "btn", t("map.readInList", "Read it in full"));
  read.type = "button";
  read.addEventListener("click", () => void showNodeReader(node));
  actions.appendChild(read);
  const remove = elt("button", "btn btn-quiet-danger", t("map.removeCapture", "Remove\u2026"));
  remove.type = "button";
  remove.addEventListener("click", async () => {
    await removeCapture(chosen.node_id, where);
    graphState.capture = null;
    void renderGraph();
  });
  actions.appendChild(remove);
  panel.appendChild(actions);
}

//: What the header shows for the open orbit: its title, or the label derived for it.
function openOrbitTitle() {
  return state.title || document.getElementById("orbit-title")?.textContent || "";
}

function syncGraphContext() {
  if (document.body.dataset.view !== "orbit") return;
  const slug = graphState.slug;
  const chips = [];
  if (state.orbitId) {
    chips.push({ id: `orbit:${slug}`, orbit: { id: state.orbitId, slug, title: openOrbitTitle() } });
  }
  if (graphState.selected) {
    chips.push({ id: `entity:${graphState.selected}`, scope: { kind: "entity", value: graphState.selected, orbit: slug } });
  } else if (graphState.lenses.size) {
    chips.push({ id: lensChipId(graphState.lenses), scope: lensScope(graphState.lenses, slug) });
  }
  setAskContext(chips, { follow: graphState.follow !== false });
}

function initAskH() {
  horizonEl("ask-h-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void previewAskH();
  });
  const input = horizonEl("ask-h-input");
  input.addEventListener("keydown", (event) => {
    // Enter checks, Shift+Enter breaks the line; never while an IME is composing a character.
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      void previewAskH();
    }
  });
  // A preview is for ONE question in ONE scope; changing either means it no longer describes Ask.
  input.addEventListener("input", dismissAskHPlan);
  // The same send state and growth as the orbit composer: the round button fills once there is text.
  const form = horizonEl("ask-h-form");
  const grow = () => {
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight}px`;
    form.classList.toggle("has-text", input.value.trim().length > 0 && askSlashQuery() === null);
  };
  input.addEventListener("input", grow);
  syncAskHComposer = grow;
  input.addEventListener("keydown", askPickerKeys, true);
  input.addEventListener("input", () => {
    const q = askSlashQuery();
    if (q === null) {
      if (askPick.fromSlash) closeAskPicker();
      return;
    }
    if (!askPick.open || !askPick.fromSlash) openAskPicker({ fromSlash: true });
    else refreshAskPicker();
  });
  horizonEl("ask-h-add").addEventListener("click", () => {
    if (askPick.open) closeAskPicker();
    else openAskPicker();
    input.focus();
  });
  document.addEventListener("mousedown", (event) => {
    if (!askPick.open) return;
    if (event.target.closest("#ask-h-picker, #ask-h-add, #ask-h-input")) return;
    closeAskPicker();
  });
  horizonEl("ask-h-send").addEventListener("click", () => void sendAskH());
  horizonEl("ask-h-dismiss").addEventListener("click", dismissAskHPlan);
  renderAskHChips();
  void loadAskHScopes();
  void refreshAskHHistory();
  void reattachAskH();
}

initAskH();
initDock();
initCaptureDock();
initMascot();
initGraphCamera();
initSkyWeather();
initAmbient();
initPanels();
initStarMapCamera();
initMapKeys();
initListKeys();
initMapSettings();
initFineSky();
initDesktopContextMenu();
initWindowChrome();
initViewModes();
initSuggestions();

//: The address bar decides the first screen, so a reload lands where the reader was and a link to a
//: orbit opens that orbit. `replace: true` on the way in: the first entry is this one, not a
//: second one stacked on top of it.
(async () => {
  restoreTypedText();
  installShortcuts();
  installTokenGate();
  installPrintReferences();
  installColumnSwitch();
  //: Before the first request, not only after one fails: with no token at all there is nothing to
  //: try, and a rail full of dead controls is a worse answer than asking for the thing that is
  //: missing.
  if (!apiToken()) showTokenGate("");
  let wanted = "";
  try {
    wanted = new URL(window.location.href).searchParams.get("orb") || "";
  } catch {
    // no URL here; the Horizon is the right default anyway
  }
  if (wanted) {
    //: No existence PROBE any more. This used to fetch the orbit itself, throw the result away,
    //: and fetch it again through `openOrbit` — because `openOrbit` would invent a placeholder
    //: for any id it could not load, which is right for an id the reader just minted and wrong for a
    //: bookmark. `openOrbit` now distinguishes those cases itself (`fresh`), so the probe is one
    //: request doing nothing, and it was ALSO the thing that turned invariant 27's 409 — "this file
    //: is not a valid orbit, fix or remove it by hand" — into "that orbit is not here any
    //: more", telling a reader their orbit was deleted when the server had just said it was
    //: broken and how to repair it.
    if (await openOrbit(wanted, { push: false })) {
      syncAddressBar(wanted, { replace: true });
      return;
    }
  }
  showHorizon({ push: false });
  syncAddressBar("", { replace: true });
})();
