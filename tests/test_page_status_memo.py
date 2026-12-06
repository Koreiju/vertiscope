"""/page_status never serves its memo across a store write (B-254, 2026-12-06).

The browser asks for a page's cids as it lands, before capture has stored
any. The answer was kept 4 s, so a capture finishing inside that window was
reported as "the new page stored no chunks". Planted: the memo kept across
the write serves the stale empty answer.
"""
import json
import time
import urllib.request

import pytest

from domvec.obsidian import sidecar as sc

SRC = '"""Memo probe."""\n\n\ndef a():\n    """A returns one."""\n    return 1\n'


def _cids(port, url):
    with urllib.request.urlopen("http://127.0.0.1:%d/page_status?cids=1&url=%s" % (port, urllib.request.quote(url, safe="")), timeout=60) as r:
        return json.load(r).get("cids") or []


@pytest.fixture
def served(tmp_path):
    from domvec.workspace import Workspace
    with Workspace(tmp_path / "ws") as ws:
        srv = sc.serve(ws, port=0, block=False)
        try:
            yield ws, srv.server_address[1]
        finally:
            srv.shutdown(); srv.server_close()


def _store_then_ask(ws, port):
    url = "code://repo/_memo_probe_%d.py" % time.time_ns()
    assert _cids(port, url) == []                 # asked while landing: nothing yet
    ws.index_source(SRC, url[len("code://repo/"):], root="repo")
    sc._LAST_WRITE[0] = time.time()               # what every capture does
    return _cids(port, url)


def test_a_write_invalidates_the_memo(served):
    assert _store_then_ask(*served) != []


def test_planted_memo_across_write_serves_the_stale_empty_answer(served, monkeypatch):
    monkeypatch.setattr(sc, "PLANT_STATUS_MEMO_ACROSS_WRITE", [True])
    assert _store_then_ask(*served) == []
