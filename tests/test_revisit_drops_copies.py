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


def _visit(port):
    sc._capture_sessions.clear()                     # a new visit: the sensor starts again
    req = urllib.request.Request("http://127.0.0.1:%d/capture" % port, headers={"Content-Type": "application/json"},
                                 data=json.dumps({"url": URL, "payload": PAYLOAD}).encode())
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.load(r)


def _held(ws):
    return {cid: (md, dup) for cid, md, dup in ws.store._rows("MATCH (c:Chunk) RETURN c.cid, c.md, c.dup_of")}


def _at(xpath, texts):
    return MarkdownChunk(url=URL, xpath=xpath, lines=[
        MarkdownLine(depth=0, text=t, address=ContentAddress(url=URL, xpath="%s/p[%d]" % (xpath, i + 1), tag="text.visible", accessor="text()"))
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
