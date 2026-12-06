"""A control is named by the page, never by the taxonomy (M-9, R-K3).

An unnamed control used to be drawn under its tag -- `[ ] input`,
`( button )` -- the detector's word for the element, not the page's.
Planted PLANT_TAG_AS_NAME: the tag comes back as the name.
"""
import pytest

from domvec import markdown
from domvec.markdown import RenderReport, render_trie
from domvec.pipeline import run_pipeline
from domvec.trie import AddressTrie

HTML = ("<html><body><h1>Find</h1><form>"
        "<input type='text'>"
        "<input type='text' aria-label='Search the catalogue'>"
        "<button></button><button>Go</button>"
        "</form><p>Results appear below once a query is entered here.</p></body></html>")


def _lines():
    url = "https://names.test/find"
    result = run_pipeline(HTML, url, render=False)
    trie = AddressTrie.from_tagged(result.tagged, url)
    chunks = render_trie(trie, report=RenderReport())
    return [l.strip() for c in chunks for l in c.markdown.splitlines() if l.strip()]


def test_unnamed_controls_are_not_named_by_their_tag():
    lines = _lines()
    assert not any(l in ("[ ] input", "( button )") for l in lines), lines
    assert any("Search the catalogue" in l for l in lines), lines   # the page's own name is kept
    assert any("Go" in l for l in lines), lines


def test_planted_tag_as_name_is_caught(monkeypatch):
    monkeypatch.setattr(markdown, "PLANT_TAG_AS_NAME", True)
    lines = _lines()
    assert any(l in ("[ ] input", "( button )") for l in lines), lines
