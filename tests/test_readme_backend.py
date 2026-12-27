"""The README's example server runs as printed: it answers with a key, and gives nothing without one."""
import json
import re
import threading
import types
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

README = (Path(__file__).resolve().parents[1] / "README.md").read_text(encoding="utf-8")
CODE = re.search(r"<!-- example: feed -->\s*```python\n(.*?)```", README, re.S).group(1)


def test_the_example_server_answers_with_the_key_only(monkeypatch):
    monkeypatch.setenv("FEED_KEY", "k1")
    ns = {"__name__": "feed"}
    exec(compile(CODE, "README.md", "exec"), ns)
    page = types.SimpleNamespace(title="One", find_all=lambda name: [types.SimpleNamespace(text="Hello")] if name == "p" else [{"src": "/a.png"}])
    ns["dv"] = types.SimpleNamespace(soup=lambda url: page, world=types.SimpleNamespace(pages=lambda site: ["https://example.org/1"] if site == "example.org" else []))
    server = ThreadingHTTPServer(("127.0.0.1", 0), ns["Feed"])
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = "http://127.0.0.1:%d" % server.server_port
    ask = lambda path, key: urllib.request.urlopen(urllib.request.Request(url + path, headers={"X-Key": key}), timeout=5)
    try:
        got = json.load(ask("/feed?site=example.org", "k1"))
        assert got == [{"url": "https://example.org/1", "title": "One", "text": ["Hello"], "images": ["/a.png"]}]
        for path, key, code in (("/feed", "wrong", 403), ("/feed", "", 403), ("/kernel", "k1", 404)):
            with pytest.raises(urllib.error.HTTPError) as no:
                ask(path, key)
            assert no.value.code == code
    finally:
        server.shutdown()
        server.server_close()
