"""Render the English guide in WebKit against a disposable local server with fictional field notes."""

import os
import secrets
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx
from playwright.sync_api import sync_playwright

from penumbra import horizon, memory_store
from penumbra.orbit import mutate_orbit
from penumbra.schema import Answer, ChatTurn, Citation

ROOT = Path(__file__).resolve().parents[1]
NOTES = [
    "North pier survey\nAt low tide we counted 18 nests on the north pier. The west bank was underwater.",
    "West bank survey\nTwo days later we counted 12 nests on the west bank. We did not revisit the pier.",
    "Survey protocol\nRecord the tide and count occupied nests. Only compare visits made at the same tide.",
    "Weather log\nRain delayed the west bank visit. The north pier was dry during the first count.",
]
TOPICS = ["Shorebirds", "Night sky", "Field journals", "Ocean currents", "Botanical atlas", "Sound archive"]


def populate(orbit):
    citations = [
        Citation(source_id=s.id, locator=s.blocks[0].locator, quote=note.splitlines()[1].split(".")[0] + ".",
                 answer_span=span)
        for s, note, span in zip(orbit.sources, NOTES, ["18 nests", "12 nests"])
    ]
    orbit.turns.append(ChatTurn(
        question="Where did we record the most nests?",
        answer=Answer(
            text="The north pier had the higher count.\n\n"
                 "- **North pier** recorded 18 nests at low tide.\n"
                 "- **West bank** recorded 12 nests two days later.\n\n"
                 "The teams visited on different days, so these counts tell us little about "
                 "changes over time.",
            citations=citations, follow_ups=["Why did the team return two days later?", "What was the tide?"],
        ),
    ))


def seed(api, home):
    for i, title in enumerate(TOPICS):
        path = f"/orbits/field{i}"
        notes = NOTES if not i else [f"{title} field notes {n + 1}" for n in range(i + 1)]
        nodes = api.post("/horizon", json={"texts": notes}).raise_for_status().json()["nodes"]
        for n, (node, note) in enumerate(zip(nodes, notes)):
            route = f"/horizon/{node['id']}"
            api.put(route + "/title", json={"title": note.splitlines()[0]}).raise_for_status()
            tags = ["survey", "tide" if n in (0, 2) else "weather"] if not i else ["field"]
            api.put(route + "/tags", json={"tags": tags}).raise_for_status()
            body = {"orbit_id": f"field{i}", "create": n == 0}
            api.post(route + "/promote", json=body).raise_for_status()
            if not i:
                base = home / "horizon"
                names = [["North pier", "Tide"], ["West bank"], ["Tide"], ["West bank", "North pier"]]
                memory_store.store(base).label(node["id"], provenance="inferred", entities=names[n])
                horizon.update_node(node["id"], base_dir=base, state="ready")
        api.put(path + "/title", json={"title": title}).raise_for_status()
    mutate_orbit("field0", populate, base_dir=home / "orbits")


def capture(url):
    with sync_playwright() as play:
        browser = play.webkit.launch()
        page = browser.new_page(viewport={"width": 1440, "height": 880}, locale="en-US", color_scheme="dark")
        page.add_init_script("localStorage.setItem('penumbra-theme', 'dark')")
        page.goto(url)
        page.wait_for_selector("#starmap-svg .map-planet")

        def save(name):
            page.mouse.move(0, 0)
            page.evaluate("document.fonts.ready")
            page.wait_for_timeout(1200)
            page.screenshot(path=ROOT / "docs/images" / f"{name}.png", animations="disabled")

        save("horizon")
        page.evaluate("openOrbit('field0')")
        page.locator("[data-mode='graph']").first.click(timeout=5000)
        page.wait_for_function("graphState.layout && graphState.layout.captures.length")
        save("graph")
        page.locator("[data-mode='cols']").first.click(timeout=5000)
        page.locator("#tab-references").click()
        page.locator(".ref-card-head").first.click(timeout=5000)
        save("references")
        page.locator("#tab-podcast").click()
        save("podcast")
        browser.close()


def main():
    with tempfile.TemporaryDirectory() as directory, socket.socket() as sock:
        home = Path(directory)
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        sock.close()
        url = f"http://127.0.0.1:{port}"
        token = secrets.token_hex()
        env = {k: v for k, v in os.environ.items() if not k.startswith("PN_")}
        env.update(PN_API_TOKEN=token, PYTHONPATH=str(ROOT), PN_AUTO_DISTIL="0", PN_FILING_MODE="manual",
                   LITELLM_LOCAL_MODEL_COST_MAP="True", PYTHON_DOTENV_DISABLED="1")
        server = subprocess.Popen([sys.executable, "-m", "penumbra.cli", "serve", "--port", str(port)],
                                  cwd=home, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            headers = {"Authorization": f"Bearer {token}"}
            with httpx.Client(base_url=url, headers=headers, trust_env=False) as api:
                for _ in range(150):
                    try:
                        api.get("/orbits").raise_for_status()
                        break
                    except httpx.ConnectError:
                        time.sleep(0.2)
                else:
                    raise RuntimeError("Documentation server did not start")
                seed(api, home)
            capture(f"{url}/#token={token}")
        finally:
            server.terminate()
            server.wait(timeout=15)


if __name__ == "__main__":
    main()
