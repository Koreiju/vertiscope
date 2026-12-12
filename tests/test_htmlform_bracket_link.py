"""A link whose words hold brackets (Wikipedia's `[[ 6 ]](#cite_note-6)`)
draws as a link in the page form, not as raw markdown (batch 2026-11-29,
seen on screen in a chunk fence card)."""
import re

from domvec.obsidian import htmlform


def _render(text):
    return htmlform.render_lines([{"text": text, "cls": "text"}], base="https://en.wikipedia.org/wiki/Trie")


def test_bracketed_citation_is_a_link():
    out = _render("[[ 6 ]](#cite_note-triememory-6)")
    assert '<a class="dv-a"' in out
    assert "cite_note-triememory-6" in out
    assert "](#" not in out


def test_plain_link_still_a_link():
    out = _render("[Radix tree](https://en.wikipedia.org/wiki/Radix_tree)")
    assert re.search(r'<a class="dv-a" href="https://en.wikipedia.org/wiki/Radix_tree"', out)


def test_planted_flat_pattern_leaves_raw_text(monkeypatch):
    # The old flat pattern: the defect this test exists to catch.
    flat = re.compile(r"^\[([^\]]*)\]\(((?:[^()\s]|\((?:[^()\s]|\([^()\s]*\))*\))*)\)\s*(.*)$")
    monkeypatch.setattr(htmlform, "_LINK", flat)
    monkeypatch.setattr(htmlform, "_INLINE", re.compile(r"(!?)\[([^\]]*)\]\(([^)]*)\)"))
    out = _render("[[ 6 ]](#cite_note-triememory-6)")
    assert "](#" in out


def test_composite_line_draws_inline_links_and_pictures():
    from domvec.obsidian.htmlform import render_lines
    line = ("Topic: [[ANN] Announcing ImageTally.jl](/t/ann/136705) [Pkg](/c/pkg/60) "
            "![alice profile](https://cdn.example.org/a.png) end")
    html = render_lines([{"text": line, "xpath": "/html/body/p"}], base="https://d.example.org/top")
    assert "](" not in html, html  # no raw markdown left
    assert 'href="https://d.example.org/t/ann/136705"' in html and ">[ANN] Announcing ImageTally.jl<" in html
    assert 'src="https://cdn.example.org/a.png"' in html and "Topic:" in html and "end" in html
