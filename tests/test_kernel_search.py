"""One `search` over the pages read, the web and the notes, each a true/false (PLUGIN_GOAL 328, 240; G-288)."""
import pytest

import domvec.fence_api as fa
from domvec.obsidian import kernel_objects as ko

NOTE, READ, OUTSIDE = "vault://v/tries.md", "https://en.wikipedia.org/wiki/Radix_tree", "https://db.example/art"
RESULTS = "https://html.duckduckgo.com/html/?q=x"   # an earlier search, saved like any page


def _element(url, words, href=""):
    page = fa.Page(url, [{"text": "[%s](%s)" % (words, href) if href else words, "key": url + "|/html[1]/body[1]/%s[1]" % ("a" if href else "p"), "cid": "c"}])
    return page.find("a") if href else page.find("p")


@pytest.fixture
def places(monkeypatch):
    """Two passages read, one note, and three results of the web, one of them a page already read."""
    asked = []
    held = {"pages": [("r1", READ, .9), ("r2", READ + "#b", .5), ("old", RESULTS, .8)], "ego": [("n1", NOTE, .7), ("r1", READ, .9)]}

    class DB:
        def search(self, q, k=5, where=""):
            asked.append(where)
            return [{"cid": c, "url": u, "text": q, "score": s} for c, u, s in held[where]][:k]

    def passage(h):
        t = _element(h["url"], h["cid"])
        t.hit = True
        return t
    monkeypatch.setattr(fa, "Database", DB(), raising=False)
    monkeypatch.setattr(fa, "_passage", passage)
    monkeypatch.setattr(fa._World, "web", lambda self, q, k=5: asked.append("web") or [
        _element(RESULTS, w, u) for w, u in (("w1", OUTSIDE), ("again", READ), ("w2", OUTSIDE + "2"))])
    return asked


def _words(got):
    return [t.text for t in got]


def test_everything_by_default_best_first_and_by_turns(places):
    got = fa.search("radix tree")
    assert places == ["pages", "ego", "web"]
    # r1 is both read and pinned to the ego: once. The web's own link to a page already read gives way to the passage.
    assert _words(got) == ["r1", "w1", "n1", "w2", "r2"]
    assert all(isinstance(t, fa.Tag) for t in got) and _words(fa.search("radix tree", k=2)) == ["r1", "w1"]


def test_each_place_is_a_switch_of_its_own(places):
    assert _words(fa.search("x", web=False)) == ["r1", "old", "n1", "r2"] and "web" not in places
    assert _words(fa.search("x", web=False, world=False)) == ["r1", "n1"]
    assert _words(fa.search("x", world=False, ego=False)) == ["w1", "again", "w2"]
    assert fa.search("x", world=False, web=False, ego=False) == []


def test_planted_the_web_after_everything_held(places, monkeypatch):
    monkeypatch.setattr(fa, "PLANT_WEB_LAST", [True])
    assert _words(fa.search("x", k=2)) == ["r1", "n1"]


def test_without_the_web_what_is_held_still_comes_and_the_miss_is_said(places, monkeypatch, capsys):
    def none(self, q, k=5):
        raise RuntimeError("no browser is open")
    monkeypatch.setattr(fa._World, "web", none)
    assert _words(fa.search("x")) == ["r1", "n1", "r2"]
    assert "the web was not searched: no browser is open" in capsys.readouterr().out
    with pytest.raises(RuntimeError, match="no browser"):
        fa.search("x", world=False, ego=False)


def test_a_cell_only_looked_at_leaves_the_browser_alone(places, monkeypatch):
    monkeypatch.setattr(fa, "STILL", [True])
    assert _words(fa.search("x")) == ["r1", "n1", "r2"] and "web" not in places


def test_boot_is_idempotent_and_keeps_pending_asks():
    ns: dict = {}
    exec(ko.boot("http://127.0.0.1:1"), ns)
    eval(ko.DRAIN, ns)
    ns["link"]("a", "b")
    exec(ko.boot("http://127.0.0.1:1"), ns)        # the next cell's bootstrap
    assert ko.parse_asks({"value": repr(eval(ko.DRAIN, ns))}) == [{"link": ["a", "b"]}]
    assert ko.parse_asks({"value": repr(eval(ko.DRAIN, ns))}) == []


def test_parse_asks_refuses_what_is_not_a_drain():
    assert ko.parse_asks(None) == []
    assert ko.parse_asks({"value": None}) == []
    assert ko.parse_asks({"value": "42"}) == []
    assert ko.parse_asks({"value": repr('[{"web": "x"}, 3]')}) == [{"web": "x"}]
