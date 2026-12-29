"""A revisit cleans up what an earlier visit left behind (PLUGIN_GOAL 302), through the real route and a real store:
the copy of a text the page draws goes, the drawn chunk stays and is drawn, a text the page does not draw stays."""
import json
import urllib.request
from pathlib import Path

import pytest

from domvec.address import ContentAddress
from domvec.markdown import MarkdownChunk, MarkdownLine
from domvec.obsidian import sidecar as sc
from domvec.workspace import Workspace

PAYLOAD = json.loads((Path(__file__).parent / "fixtures" / "sensor_payload_small.json").read_text(encoding="utf-8"))
URL = PAYLOAD["url"]


def _visit(port, url=URL, **said):
    if not said:
        sc._capture_sessions.clear()                 # a new visit: the sensor starts again
    req = urllib.request.Request("http://127.0.0.1:%d/capture" % port, headers={"Content-Type": "application/json"},
                                 data=json.dumps({"url": url, **(said or {"payload": PAYLOAD})}).encode())
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.load(r)


def _settle(port, url):
    for session in sc._capture_sessions.values():
        session["born"] = 0                          # a visit that lasted, not a page still loading
    return _visit(port, url, settle=True)


def _held(ws):
    return {cid: (md, dup) for cid, md, dup in ws.store._rows("MATCH (c:Chunk) RETURN c.cid, c.md, c.dup_of")}


def _at(xpath, texts, url=URL):
    return MarkdownChunk(url=url, xpath=xpath, lines=[
        MarkdownLine(depth=0, text=t, address=ContentAddress(url=url, xpath="%s/p[%d]" % (xpath, i + 1), tag="text.visible", accessor="text()"))
        for i, t in enumerate(texts)])


@pytest.mark.parametrize("planted", [False, True])
def test_a_copy_left_by_an_earlier_visit_goes_on_the_next(tmp_path, monkeypatch, planted):
    monkeypatch.setattr(sc, "PLANT_KEEP_STALE_COPIES", [planted])
    with Workspace(tmp_path / "ws") as ws:
        srv = sc.serve(ws, port=0, block=False, capture=True)
        try:
            port = srv.server_address[1]
            _visit(port)
            page = _held(ws)
            text = next(md for md, _d in page.values() if md.strip())
            left, other = _at("/html/body/old[9]", text.split("\n")), _at("/html/body/old[8]", ["a line only an earlier visit saw"])
            assert left.markdown == text, "the plant must be the same text"
            ws.ingest_chunks(URL, [left, other], complete=False)
            assert len(_held(ws)) == len(page) + 2
            diff = _visit(port)["diff"]
            after = _held(ws)
            assert (left.cid in after) is planted          # planted: the old rule never looks at it
            assert other.cid in after and set(page) <= set(after)
            if not planted:
                assert left.cid in diff["retired"] and diff["renamed"][left.cid] in page
                assert all(not dup or dup in after for _md, dup in after.values()), "no copy names a chunk that is gone"
                assert sc.store_integrity(ws, sc._RENDERED)["problems"] == []
        finally:
            srv.shutdown(); srv.server_close()
            sc._capture_sessions.clear(); sc._RENDERED.pop(URL, None)


@pytest.mark.parametrize("url,planted,kept", [
    ("https://find.test/?q=witchfire&ia=web", False, True),
    ("https://find.test/?q=witchfire&ia=web", True, False),       # planted: the short visit is taken as the whole page
    ("https://shop.test/list?page=2", False, False)])             # no search: a page that shrank is as it now is
def test_a_longer_scan_of_a_search_page_stays_until_a_visit_draws_as_much(tmp_path, monkeypatch, url, planted, kept):
    monkeypatch.setattr(sc, "PLANT_SHORTER_VISIT_WINS", [planted])
    with Workspace(tmp_path / "ws") as ws:
        srv = sc.serve(ws, port=0, block=False, capture=True)
        try:
            port = srv.server_address[1]
            _visit(port, url)
            page = set(_held(ws))
            scrolled = [_at("/html/body/ol/li[%d]" % i, ["result %d of the longer scan" % i], url) for i in range(3)]
            ws.ingest_chunks(url, scrolled, complete=False)
            more = {c.cid for c in scrolled}
            _visit(port, url)
            _settle(port, url)
            assert (more <= set(_held(ws))) is kept and page <= set(_held(ws))
            sc._capture_sessions.clear()
            _visit(port, url)
            next(iter(sc._capture_sessions.values()))["stored"] = page      # a visit that drew as much as was held
            _settle(port, url)
            assert not more & set(_held(ws))
        finally:
            srv.shutdown(); srv.server_close()
            sc._capture_sessions.clear(); sc._RENDERED.pop(url, None)
