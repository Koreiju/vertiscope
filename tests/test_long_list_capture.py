"""A results page that grows costs what was added, not what it holds (2026-12-28: a search scan's captures took 3 s, then 13 s)."""
import pytest

from domvec import markdown as M
from domvec.stream import StreamingScan


def page(n):
    row = ('<li><article><div><a href="https://site{0}.test/a"><span>site{0}.test</span></a></div>'
           '<h2><a href="https://site{0}.test/a"><span>Result number {0}</span></a></h2>'
           '<div><span>What the page of result {0} says about the thing that was searched for, in two lines.</span></div></article></li>')
    side = "".join("<section><div><h3>Panel {0}</h3><p>{1}</p></div></section>".format(i, "words of a side panel " * 60) for i in range(2))
    return "<html><body><main>%s<section><div><ol>%s</ol></div></section></main></body></html>" % (
        side, "".join(row.format(i) for i in range(n)))


def grown(monkeypatch, n):
    """The most units any one element was drawn with while a page of `n` results took 10 more, and the two texts."""
    scan = StreamingScan("https://results.test/q", context_window=256)
    memo = M.RenderMemo()
    scan.push(page(n), passno=0)
    M.render_trie(scan.trie, context_window=256, memo=memo)
    scan.push(page(n + 10), passno=1)
    drawn, collect = [], M._collect
    monkeypatch.setattr(M, "_collect", lambda *a: drawn.append(collect(*a)) or drawn[-1])
    got = [(c.cid, c.markdown) for c in M.render_trie(scan.trie, context_window=256, memo=memo)]
    monkeypatch.setattr(M, "_collect", collect)
    return max(map(len, drawn)), got, [(c.cid, c.markdown) for c in M.render_trie(scan.trie, context_window=256)]


def test_ten_more_results_do_not_redraw_the_list(monkeypatch):
    small, a, a_whole = grown(monkeypatch, 40)
    large, b, b_whole = grown(monkeypatch, 400)
    assert a == a_whole and b == b_whole
    assert large == small


def test_the_planted_whole_drawing_is_caught(monkeypatch):
    monkeypatch.setattr(M, "PLANT_RECORD_DRAWN_WHOLE", True)
    small, _, _ = grown(monkeypatch, 40)
    large, b, b_whole = grown(monkeypatch, 400)
    assert b == b_whole
    assert large > 5 * small


@pytest.mark.parametrize("asked,want", [("/a", True), ("/a/b", True), ("/a/b/c", True), ("/a/bb", False), ("/a/b/c/d", False)])
def test_with_ancestors(asked, want):
    assert (asked in M._with_ancestors(["/a/b/c"])) is want
