"""A page unfolds when its chunks' stored colours carry the spectrum: 26 values, 6..9 null, against 6 placed.

Until 2026-12-23 `/unfold` answered ValueError for every such page and the pane showed nothing (found by chains.mjs).
"""
import threading
from types import SimpleNamespace

import numpy as np

from domvec.obsidian import layout

URL = "https://example.org/a"
LONG = [10.0, 0.5, 0.6, 0.1, 0.2, 0.3] + [None] * 4 + [1.0] * 16


def test_a_chunk_with_a_spectrum_unfolds_with_all_of_it(monkeypatch):
    chunks = [SimpleNamespace(cid=c, xpath="/html/body/p[%d]" % i, part=0, md="words " + c, chars=7, redundant=False, group_of="", group_n=1)
              for i, c in enumerate(("a", "b"), 1)]
    ws = SimpleNamespace(store=SimpleNamespace(chunks=lambda url: chunks, embeddings_for=lambda url: {"a": [1.0, 0.0], "b": [0.0, 1.0]}))
    place = lambda block: (np.zeros((len(block), 3), np.float32), np.full((len(block), 6), 0.5, np.float32))
    cp = SimpleNamespace(projection=SimpleNamespace(place=place), lock=threading.Lock(), pos={"a": [1.0, 2.0, 3.0]}, hsv={"a": LONG})
    monkeypatch.setattr(layout, "_live_chunk_projector", lambda: cp)
    monkeypatch.setattr(layout, "_edges_among", lambda *a, **k: [], raising=False)
    got = {n["cid"]: n for n in layout.unfold(ws, URL)["nodes"]}
    assert got["a"]["hsv"] == LONG and got["a"]["pos"] == [1.0, 2.0, 3.0]
    assert got["b"]["hsv"] == [0.5] * 6
