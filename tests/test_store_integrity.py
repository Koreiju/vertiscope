"""The store's half of integrity() (PLUGIN_GOAL 300): one real store, one planted fault at a time."""
from types import SimpleNamespace

from domvec.obsidian.sidecar import _digest, store_integrity

URL = "https://example.org/a"


def _ask(rows, render, kept=()):
    ws = SimpleNamespace(store=SimpleNamespace(_rows=lambda *a: rows))
    return store_integrity(ws, {URL: {"render": {c: _digest(t) for c, t in render.items()}, "kept": set(kept)}})["problems"]


def test_a_page_and_its_store_that_agree_have_no_problem():
    rows = [("a", URL, "one", "", ""), ("b", URL, "same", "", ""), ("c", URL, "same", "b", ""), ("old", URL, "same", "", "")]
    assert _ask(rows, {"a": "one", "b": "same", "c": "same"}, kept=["old"]) == []   # the page says "same" twice itself


def test_each_fault_is_named():
    one = [("a", URL, "one", "", "")]
    assert "stored twice" in _ask(one + [("moved", URL, "one", "", "")], {"a": "one"})[0]
    assert "other text" in _ask(one, {"a": "one, edited"})[0]
    assert "not stored" in _ask(one, {"a": "one", "b": "two"})[0]
    assert "gone" in _ask([("a", URL, "one", "lost", "")], {"a": "one"})[0]


def test_what_stands_for_a_copy_is_held_for_the_page():
    """A page whose text another page had first is drawn by that page's chunks: no phantom (2026-12-28)."""
    rows = [("a", URL, "one", "lead", ""), ("lead", "https://example.org/first", "one", "", "")]
    ws = SimpleNamespace(store=SimpleNamespace(_rows=lambda *a: rows))
    page = store_integrity(ws, {URL: {"render": {"a": _digest("one")}, "kept": set()}})["pages"][URL]
    assert page["cids"] == ["a", "lead"] and page["stored"] == 1


def test_a_group_whose_lead_is_deleted_is_freed_and_planted_it_is_not(tmp_path):
    from domvec import graphstore
    from domvec.address import ContentAddress
    from domvec.markdown import MarkdownChunk, MarkdownLine

    def chunk(n):
        at = ContentAddress(url=URL, xpath="/html/body/p[%d]" % n, tag="text.visible", accessor="text")
        return MarkdownChunk(url=URL, xpath="/html/body/p[%d]" % n, lines=[MarkdownLine(depth=0, text="words %d" % n, address=at)])

    def faults(store):
        a, b, c = chunk(2), chunk(3), chunk(4)
        for cs in ([a, b, c],):
            store.ingest(URL, [(l.address, l.text, "") for x in cs for l in x.lines], cs, complete=True)
        store.set_groups(URL, [[a.cid, b.cid]])
        store.ingest(URL, [], [], complete=False, removed=[a.cid])
        return store_integrity(SimpleNamespace(store=store), {})["problems"]

    assert faults(graphstore.GraphStore(tmp_path / "a.kuzu")) == []
    graphstore.PLANT_KEEP_LOST_LEAD[0] = True
    try:
        store = graphstore.GraphStore(tmp_path / "b.kuzu")
        assert "which is gone" in faults(store)[0]
    finally:
        graphstore.PLANT_KEEP_LOST_LEAD[0] = False
    assert store.free_groups() == 1 and store_integrity(SimpleNamespace(store=store), {})["problems"] == []
