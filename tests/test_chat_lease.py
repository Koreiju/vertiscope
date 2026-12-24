"""256.4: the chat model leases its memory from the GPU arbiter as `stream`."""
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import urllib.request

import pytest

from domvec import chat_cuda


@pytest.fixture(autouse=True)
def patient(monkeypatch):
    """The client gives the arbiter 1-2 s. A loaded machine can hold this process longer, and that is not what is tested."""
    real = urllib.request.urlopen
    monkeypatch.setattr(urllib.request, "urlopen", lambda *a, timeout=0, **k: real(*a, timeout=60, **k))


def _arbiter(answers):
    seen = []

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _send(self, obj):
            b = json.dumps(obj).encode()
            self.send_response(200); self.send_header("content-length", str(len(b))); self.end_headers(); self.wfile.write(b)

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["content-length"])) or b"{}")
            seen.append((self.path, body))
            self._send(answers.pop(0) if self.path == "/gpu/lease" and answers else {"released": True})

        def do_GET(self):
            seen.append((self.path, None)); self._send({"evict": True})

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, seen


def test_lease_waits_then_holds_and_releases(monkeypatch):
    srv, seen = _arbiter([{"granted": False, "wait_s": 0.01}, {"granted": True}])
    monkeypatch.setattr(chat_cuda, "LEASE_URL", "http://127.0.0.1:%d" % srv.server_address[1])
    try:
        assert chat_cuda.acquire_lease()["mode"] == "granted"
        assert seen[0][1] == {"tenant": "domvec-chat", "mib": chat_cuda.LEASE_MIB, "priority": "stream"}
        assert chat_cuda.evict_requested() is True
        chat_cuda.release_lease()
        assert seen[-1][0] == "/gpu/release" and chat_cuda.LEASE["held"] is False
    finally:
        srv.shutdown()


def test_denied_after_waiting_is_reported(monkeypatch):
    srv, _ = _arbiter([{"granted": False, "wait_s": 0.01}] * 50)
    monkeypatch.setattr(chat_cuda, "LEASE_URL", "http://127.0.0.1:%d" % srv.server_address[1])
    try:
        assert chat_cuda.acquire_lease(wait_s=0.05)["mode"] == "denied"
    finally:
        srv.shutdown()


def test_no_arbiter_loads_unleased(monkeypatch):
    monkeypatch.setattr(chat_cuda, "LEASE_URL", "http://127.0.0.1:9")
    assert chat_cuda.acquire_lease()["mode"] == "no_arbiter"
