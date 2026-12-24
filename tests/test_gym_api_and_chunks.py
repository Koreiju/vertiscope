"""Unit tests for the minimal gym Python API (`G-457`) and planted non-vacuity arm."""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import threading

import pytest

from domvec.obsidian import kernel_objects


def _start_mock_sidecar():
    state = {
        "url": "https://example.org/docs",
        "title": "Example Docs",
        "tool_calls": [],
        "chunks": {
            "cid-alpha": {
                "cid": "cid-alpha",
                "url": "https://example.org/docs",
                "xpath": "/html/body/main/section[1]",
                "lines": [
                    {"text": "## Getting Started", "key": "https://example.org/docs:/h2:heading:Getting Started"},
                    {"text": "[ ] Search docs", "key": "https://example.org/docs:/input:textbox:Search docs", "control": "textbox", "cls": "textbox"},
                    {"text": "( Next page )", "key": "https://example.org/docs:/button:button:Next page", "control": "button", "cls": "button"},
                ],
                "html": "<div><h2>Getting Started</h2></div>",
            },
            "cid-beta": {
                "cid": "cid-beta",
                "url": "https://example.org/docs",
                "xpath": "/html/body/main/section[2]",
                "lines": [
                    {"text": "## API Reference", "key": "https://example.org/docs:/h2:heading:API Reference"},
                    {"text": "[Read guide](https://example.org/guide)", "key": "https://example.org/docs:/a:link:Read guide", "control": "link", "cls": "link"},
                ],
                "html": "<div><h2>API Reference</h2></div>",
            },
        },
    }

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def _send(self, obj):
            raw = json.dumps(obj).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            if self.path == "/browser_state":
                self._send({"url": state["url"], "title": state["title"]})
            elif self.path.startswith("/page_map"):
                self._send({"chunks": {k: {} for k in state["chunks"]}})
            elif self.path.startswith("/chunk/"):
                cid = self.path.split("/chunk/", 1)[1]
                self._send(state["chunks"].get(cid, {"cid": cid, "url": state["url"], "lines": []}))
            elif self.path.startswith("/tool_schemas"):
                self._send({"schemas": {"browser": {"search": "str"}, "search": {"query": "str"}}})
            elif self.path.startswith("/search"):
                self._send({"embedding_model": "nomic-embed-text-v1.5", "hits": [{"cid": "cid-alpha", "url": state["url"], "score": 0.91, "preview": "Getting Started"}]})
            else:
                self._send({})

        def do_POST(self):
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(n) or b"{}") if n else {}
            if self.path == "/tool_cell":
                state["tool_calls"].append(body)
                step = (body.get("spec") or {}).get("browser") or {}
                asks = [{"act": {"address": "a|" + step["click"], "value": step["value"]}}] if step.get("value") else [{"tool_ran": step}]
                self._send({"ok": True, "summary": "ran tool", "markdown": "ok", "asks": asks})
            elif self.path == "/chat_stream":
                msg = b"Hello gym!"  # the real /chat_stream streams plain text, not SSE (253, 2026-12-07)
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(len(msg)))
                self.end_headers()
                self.wfile.write(msg)
            else:
                self._send({"ok": True})

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    return srv, f"http://127.0.0.1:{srv.server_port}", state


def test_gym_browser_soup_chunks_and_action_chain_and_planted_arm(tmp_path: Path, monkeypatch):
    # vault_boot chdirs into the note's folder; undone here, or 160 later tests lose their relative paths
    monkeypatch.chdir(tmp_path)
    srv, base, state = _start_mock_sidecar()
    try:
        ns = {"_domvec_note": "domvec/graph/test.md"}
        kernel_objects.PLANT_NO_GYM_API[0] = False
        exec(kernel_objects.boot(base), ns)
        exec(kernel_objects.vault_boot(str(tmp_path), "domvec/graph/test.md"), ns)

        Browser = ns["Browser"]
        assert "Tools" not in ns  # 252: the tool library IS the fence API; no separate Tools
        Search = ns["Search"]
        Chat = ns["Chat"]

        # 1. Soup-style Browser.chunks traversal & inlaid interactions
        assert len(Browser.chunks) == 2
        c0 = Browser.chunks[0]
        assert "Getting Started" in c0.text
        assert len(c0.controls) == 2
        btn = c0.find("Next page")
        assert btn is not None and btn.text == "Next page"
        clicked = c0.click("Next page")
        assert clicked["ok"] is True and "Next page" in clicked["address"]

        # Navigation to next_chunk / prev_chunk + standardized ```chunk cell export
        c1 = c0.next_chunk()
        assert c1 is not None and c1.cid == "cid-beta"
        assert c1.prev_chunk().cid == "cid-alpha"
        cell_md = c0.to_cell()
        assert cell_md.startswith("```chunk\ncid: cid-alpha")
        assert '"click": "Next page"' in cell_md

        # 2. Selenium-style ActionChain mirrors slim ```tool dicts 1-to-1
        chain = Browser.chain().search("patricia trie").next_chunk().click("Read guide").fill("Search docs", "radix")
        tool_dicts = chain.to_tool_calls()
        assert len(tool_dicts) == 4
        assert tool_dicts[0] == {"browser": {"search": "patricia trie", "back": False, "forward": False, "chunks": True}}
        res = chain.perform()
        assert res["ok"] is True and res["steps"] == 4
        assert len(state["tool_calls"]) == 4  # the fill is a tool step too: one resolver for labels (G-512)

        # 3. Symmetric Search, Tools, and Chat.ask interfaces
        hits = Search.query("trie", k=3, model="nomic-embed-text-v1.5")
        assert hits[0]["cid"] == "cid-alpha" and hits[0]["embedding_model"] == "nomic-embed-text-v1.5"
        assert "Tools" not in dir()  # 252: not a name a cell sees
        assert Chat.ask("hi") == "Hello gym!"

        # Drain asks recorded by inlaid interactions + ActionChain
        asks = kernel_objects.parse_asks({"value": repr(eval(kernel_objects.DRAIN, ns))})
        assert any("act" in a for a in asks)
        assert any("focus" in a for a in asks)

        # 4. Non-vacuity planted arm: PLANT_NO_GYM_API removes Browser & Tools
        kernel_objects.PLANT_NO_GYM_API[0] = True
        try:
            ns_planted = {}
            exec(kernel_objects.boot(base), ns_planted)
            assert "Browser" not in ns_planted
            assert "Tools" not in ns_planted
        finally:
            kernel_objects.PLANT_NO_GYM_API[0] = False
    finally:
        srv.shutdown()


def test_chunk_media_localized_in_both_halves_and_exposed_in_gym(tmp_path):
    """`G-480` / `P-W7`: cached workspace media localizes across HTML + markdown halves while remote stays untouched (`R-H2`)."""
    from types import SimpleNamespace
    from domvec.obsidian import snapshots

    ws = SimpleNamespace(path=str(tmp_path / "ws"))
    cached_url = "https://example.org/assets/diagram.png?w=640&q=75"
    uncached_url = "https://remote.example.com/pixel.png"
    saved = snapshots.save_media(ws, cached_url, b"\x89PNG\r\n\x1a\n...", "image/png")
    assert saved["saved"] is True
    expected_local = f"http://127.0.0.1:8795/media/{saved['key']}"

    raw_payload = {
        "cid": "cmedia01",
        "url": "https://example.org/docs/page",
        "markdown": "![Diagram](/assets/diagram.png?w=640&q=75)\n![Remote](https://remote.example.com/pixel.png)",
        "html": '<figure class="dv-fig"><img class="dv-img" src="https://example.org/assets/diagram.png?w=640&amp;q=75"></figure>'
                '<figure class="dv-fig"><img class="dv-img" src="https://remote.example.com/pixel.png"></figure>',
        "lines": [
            {"text": "![Diagram](/assets/diagram.png?w=640&q=75)", "key": "u|x|img[1]"},
            {"text": "[Overview](https://example.org/docs)", "key": "u|x|a[1]"},
        ],
    }

    localized = snapshots.localize_chunk(ws, raw_payload, "http://127.0.0.1:8795")
    assert expected_local in localized["html"]
    assert expected_local in localized["markdown"]
    assert expected_local in localized["lines"][0]["text"]
    assert uncached_url in localized["html"]
    assert len(localized["media"]) == 1 and localized["media"][0]["local_url"] == expected_local

    # Planted `PLANT_NO_CHUNK_MEDIA` skips localization (non-vacuity)
    snapshots.PLANT_NO_CHUNK_MEDIA[0] = True
    try:
        unlocalized = snapshots.localize_chunk(ws, raw_payload, "http://127.0.0.1:8795")
        assert expected_local not in unlocalized["html"]
        assert expected_local not in unlocalized["markdown"]
    finally:
        snapshots.PLANT_NO_CHUNK_MEDIA[0] = False

    # Verify `_ChunkSoup.media` vs `_ChunkSoup.links` separation
    ns = {}
    exec(kernel_objects.boot("http://127.0.0.1:9"), ns)
    ch = ns["Browser"].chunk("cmedia01")
    ch._payload = localized
    assert len(ch.media) == 1 and ch.media[0]["src"] == expected_local
    assert len(ch.links) == 1 and ch.links[0]["href"] == "https://example.org/docs"
