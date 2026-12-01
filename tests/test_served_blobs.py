"""A stored chunk's encoded payload is not served as text.

transcanadahighway.com, 2026-11-30: a chunk stored before PLUGIN_GOAL 223's
projection guard held a 172-char base64 token as its whole markdown, and its
panel drew the token as raw text. `chunk_payload` blanks such a line, line
for line (the anchors' alignment holds). Planted `_PLANT_SERVE_BLOBS`: served
as stored.
"""
from types import SimpleNamespace

from domvec.address import ContentAddress
from domvec.graphstore import GraphStore
from domvec.markdown import MarkdownChunk, MarkdownLine
from domvec.obsidian import sidecar

URL = "https://example.org/search"
BLOB = "kAsXgS+58G5Xq98i7mga6QbDVU1oL+dB3gKsz0ZBK4p22vAh5htypocuqViAe6FWAN+FK4esvzKeXQL4Qgzp8j7DfpkC"


def _payload(tmp_path):
    store = GraphStore(tmp_path / "g.kuzu")
    a1 = ContentAddress(url=URL, xpath="/html/body/h1/text()[1]", tag="text.h1", accessor="text")
    a2 = ContentAddress(url=URL, xpath="/html/body/form/input[1]", tag="text.p", accessor="text")
    c = MarkdownChunk(url=URL, xpath="/html/body", lines=[
        MarkdownLine(depth=0, text="Honey Harbour", address=a1),
        MarkdownLine(depth=0, text=BLOB, address=a2),
    ])
    store.ingest(URL, [(l.address, l.text, "") for l in c.lines], [c], complete=False)
    ws = SimpleNamespace(store=store, addresses_for=store.addresses_of, context_window=256)
    return sidecar.chunk_payload(ws, c.cid)


def test_blob_line_served_blank_and_aligned(tmp_path):
    pay = _payload(tmp_path)
    texts = [l["text"] for l in pay["lines"]]
    assert BLOB not in "".join(texts)
    assert any("Honey Harbour" in t for t in texts)
    assert len(pay["lines"]) == 2


def test_planted_serves_the_blob(tmp_path):
    sidecar._PLANT_SERVE_BLOBS[0] = True
    try:
        pay = _payload(tmp_path)
    finally:
        sidecar._PLANT_SERVE_BLOBS[0] = False
    assert BLOB in "".join(l["text"] for l in pay["lines"])
