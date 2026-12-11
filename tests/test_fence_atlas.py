"""`Atlas` in the fence API (ATLAS_PLUGIN_DESIGN surface B): a cell's `Atlas.near` reaches the
atlas server through agy's client and returns its terminal result."""
import json
import os
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

ROOT = Path(os.environ.get("DOMVEC_ATLAS_ROOT") or Path.home() / "Documents" / "activation-atlas")
pytestmark = pytest.mark.skipif(not (ROOT / "atlas" / "client.py").exists(), reason="no activation-atlas checkout")


def _stub(seen):
    class H(BaseHTTPRequestHandler):
        def do_POST(self):
            seen.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            body = (json.dumps({"progress": {"verb": "near", "step": "encode", "pct": 50, "detail": ""}}) + "\n"
                    + json.dumps({"result": {"matches": [{"id": "p1", "source_url": "https://x/", "source_xpath": "/html/body/p", "score": 0.9}]}}) + "\n").encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson")
            self.send_header("X-Atlas-Contract", "1.5")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass
    return H


def test_fence_atlas_near_goes_through_the_client(monkeypatch):
    seen = []
    srv = HTTPServer(("127.0.0.1", 0), _stub(seen))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        monkeypatch.setenv("DOMVEC_ATLAS_URL", "http://127.0.0.1:%d" % srv.server_port)
        from domvec import fence_api
        a = fence_api._AtlasCell()
        got = a.near("okapi", k=1)
        assert got["matches"][0]["source_xpath"] == "/html/body/p"
        assert seen and seen[0].get("verb") in ("near", None)
        assert "Atlas" in fence_api.connect("http://127.0.0.1:9")
    finally:
        srv.shutdown()
