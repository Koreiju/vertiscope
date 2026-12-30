"""One tree for a page, whichever way its chunks reach the 3D view (334: "link flickering between the 3D world and ego
nodes"; 249: "full trie. as in all links are things we see").

A page landed with 1,193 links, was drawn again by the chunk view with none, and a chunk placed later hung from the page
like a spoke: three routes, three ideas of a page's links. `layout.page_links` is the one they share.
"""

import threading
from types import SimpleNamespace

from domvec.address import ContentAddress
from domvec.graphstore import GraphStore
from domvec.markdown import MarkdownChunk, MarkdownLine
from domvec.obsidian import layout

URL = "https://example.org/tree"


def _chunk(xpath, word):
    at = ContentAddress(url=URL, xpath=xpath + "/p/text()[1]", tag="text.p", accessor="text")
    return MarkdownChunk(url=URL, xpath=xpath, lines=[MarkdownLine(depth=0, text=word, address=at)])


def _page(tmp_path):
    """head; a list of three rows no chunk stands above; a section with a chunk of its own and two below it."""
    store = GraphStore(tmp_path / "g.kuzu")
    c = {k: _chunk("/html/body/" + x, k) for k, x in {
        "head": "header", "row1": "main/ul/li[1]", "row2": "main/ul/li[2]", "row3": "main/ul/li[3]",
        "sec": "main/section", "para": "main/section/div/p[1]", "note": "main/section/div/p[2]"}.items()}
    store.ingest(URL, [], list(c.values()), complete=False)
    return store, {k: v.cid for k, v in c.items()}


class _Proj:
    def __init__(self, cids):
        self.lock = threading.Lock()
        self.pos = {c: [float(i), 0.0, 0.0] for i, c in enumerate(cids)}
        self.hsv, self.page_hsv, self.page_pos = {}, {}, {URL: [9.0, 9.0, 9.0]}
        self.epoch = self.seq = 1
        self.projection = object()

    def status(self, _ws):
        return {"epoch": 1, "seq": 1, "chunks_now": len(self.pos)}


def _parents(links):
    out = {}
    for e in links:
        assert e["target"] not in out, "two parents"
        out[e["target"]] = e["source"]
    return out


def test_each_piece_hangs_from_the_nearest_node_above_it(tmp_path):
    store, c = _page(tmp_path)
    nodes, links = layout.page_links(SimpleNamespace(store=store), URL, {cid: [float(i), 0, 0] for i, cid in enumerate(c.values())})
    up, path = _parents(links), "path:%s#/html/body" % URL
    assert {n["cid"] for n in nodes} == {path, path + "/main", path + "/main/ul", path + "/main/section/div"} - {path + "/main/section"}
    assert up[path] == "page:" + URL and up[c["head"]] == path and up[path + "/main"] == path
    assert up[c["row1"]] == up[c["row2"]] == up[c["row3"]] == path + "/main/ul"
    # A chunk that stands where the page forks IS the branch: no second node beside it.
    assert up[c["sec"]] == path + "/main" and up[path + "/main/section/div"] == c["sec"]
    # A branch stands at the middle of what is below it.
    assert next(n for n in nodes if n["cid"] == path + "/main/ul")["pos"] == [2.0, 0.0, 0.0]


def test_a_repeated_piece_is_linked_as_the_copy_it_is_drawn_as(tmp_path):
    store, c = _page(tmp_path)
    at = {cid: [0.0, 0.0, 0.0] for k, cid in c.items() if k != "row2"}
    at["elsewhere"] = [1.0, 0.0, 0.0]
    _n, links = layout.page_links(SimpleNamespace(store=store), URL, at, {c["row2"]: "elsewhere"})
    assert _parents(links)["elsewhere"].endswith("#/html/body/main/ul")


def test_placing_and_the_chunk_view_give_a_piece_the_same_parent(tmp_path):
    store, c = _page(tmp_path)
    ws, proj = SimpleNamespace(store=store), _Proj(c.values())
    store.chunks_for_placement = lambda cids: [(x.cid, x, [1.0, 0.0]) for x in store.chunks(URL) if x.cid in set(cids)]
    view = layout.projected_chunk_layout(ws, proj)
    whole = _parents(view["edges"])
    drawn = {n["cid"] for n in view["nodes"]}
    assert set(whole) == drawn - {"page:" + URL} and set(whole.values()) <= drawn, "a link to nothing, or a piece with none"
    # One at a time, the one that holds others last: a pane that keeps what it is sent has the whole tree at the end.
    have, links = set(), {}
    for one in ("row2", "note", "para", "head", "row1", "row3", "sec"):
        got = layout.place_projected(ws, [c[one]], proj)
        mine = _parents(got["edges"])
        assert c[one] in mine and mine.items() <= whole.items(), "placing moved a link"
        have |= {n["cid"] for n in got["nodes"]}
        links.update({t: s for t, s in mine.items() if t in have and s in have})
    assert have == drawn and links == whole


def test_what_the_chunk_view_sent_before_keeps_no_link_of_a_list(tmp_path):
    # The planted arm: "this chunk holds that one" alone, as the chunk view sent until 2026-12-29.
    store, c = _page(tmp_path)
    before = {b for _a, b in store.contains_within(URL)}
    assert before == {c["para"], c["note"]}      # five of seven pieces with no link
