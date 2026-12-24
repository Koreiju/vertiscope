"""A partial write deletes the chunks its diff NAMES, in a real store (2026-12-23).

`GraphStore._reconcile` rebound its `removed` parameter to its own report dict from 2026-10-04 on, so a delta
"deleted" the strings `chunks_removed` / `addresses_removed`: nothing went, and every chunk whose address
shifted stayed stored beside its copy (Trie page, live: 213 of 213 renamed chunks, 343 stored for 117 drawn).
test_central_diff read only the diff record, never the store.
"""
from domvec.graphstore import GraphStore
from domvec.workspace import Workspace

from test_obsidian_layout import _StubEmbedder

URL = "https://tiles.test/"
HTML = "<html><body><main>%s</main></body></html>" % "".join(
    "<section><h2>Part %d</h2><p>%s</p></section>" % (i, ("quasicrystal tiling number %d covers the plane. " % i) * 40)
    for i in range(4))


def _cids(w):
    return {r[0] for r in w.store._rows("MATCH (c:Chunk {url: $u}) RETURN c.cid", {"u": w.page_url(URL)})}


def _retire_one(w):
    w.index_html(HTML, URL)
    before = _cids(w)
    assert len(before) >= 2, "the page must hold more than the chunk retired"
    old = sorted(before)[0]
    _, counts = w.ingest_chunks(w.page_url(URL), [], complete=False, removed=[old])
    return before, old, counts


def test_a_named_chunk_leaves_and_only_it(tmp_path):
    with Workspace(tmp_path / "ws", embedder=_StubEmbedder()) as w:
        before, old, counts = _retire_one(w)
        assert _cids(w) == before - {old}
        assert counts["chunks_removed"] == 1


def test_a_delta_that_names_nothing_deletes_nothing(tmp_path):
    with Workspace(tmp_path / "ws", embedder=_StubEmbedder()) as w:
        w.index_html(HTML, URL)
        before = _cids(w)
        w.ingest_chunks(w.page_url(URL), [], complete=False)
        assert _cids(w) == before


def test_planted_the_shadowed_parameter_keeps_the_old_chunk(tmp_path, monkeypatch):
    real = GraphStore._reconcile

    def shadowed(self, *a, removed=None, **k):
        return real(self, *a, removed=["chunks_removed", "addresses_removed"] if removed else removed, **k)
    monkeypatch.setattr(GraphStore, "_reconcile", shadowed)
    with Workspace(tmp_path / "ws", embedder=_StubEmbedder()) as w:
        before, _old, _counts = _retire_one(w)
        assert _cids(w) == before
