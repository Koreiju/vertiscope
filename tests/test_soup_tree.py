"""280: a captured page reads as a BeautifulSoup tree built from trie addresses."""
import domvec.fence_api as f

U = "https://x.test/r"
LINES = {
    "c1": [{"text": "# Cookies", "key": U + "|/html/body/h1|a|text", "control": False},
           {"text": "[More recipes](/recipes/more)", "key": U + "|/html/body/ul/li[1]/a|b|link", "control": True}],
    "c2": [{"text": "2 cups flour", "key": U + "|/html/body/ul/li[2]|c|text", "control": False},
           {"text": "( Search )", "key": U + "|/html/body/form/button|d|button", "control": True}],
}


def fake_get(path, missing=None):
    if path.startswith("/page_map"):
        return {"chunks": {k: [] for k in LINES}}
    return {"lines": LINES[path.rsplit("/", 1)[-1]], "xpath": "/html/body/ul"}


def test_tree_find_attrs_and_act(monkeypatch):
    monkeypatch.setattr(f, "_domvec_get", fake_get)
    acts = []
    monkeypatch.setattr(f, "_domvec_live", lambda ask, timeout=20, browser=None: acts.append(ask) or {"ok": True})
    p = f.Page(U)
    assert p.find("h1").text == "Cookies"
    a = p.find("a", href="recipes")
    assert a["href"] == "https://x.test/recipes/more" and a.text == "More recipes"
    ul = p.find("ul")
    assert [c.name for c in ul.children] == ["li", "li"] and "2 cups flour" in ul.text
    assert a.parent.name == "li" and a.parent.parent is ul
    p.find("form").click()  # acts on the first control under the form
    assert acts[-1]["act"]["address"].endswith("/html/body/form/button|d|button")


def test_planted_flat_addresses_lose_the_tree(monkeypatch):
    flat = {k: [dict(l, key=U + "|/html|z") for l in v] for k, v in LINES.items()}
    monkeypatch.setattr(f, "_domvec_get", lambda path, missing=None: {"chunks": {k: [] for k in flat}} if path.startswith("/page_map") else {"lines": flat[path.rsplit("/", 1)[-1]]})
    assert f.Page(U).find("ul") is None


def test_a_page_is_called_by_its_own_title(monkeypatch):
    """311: arXiv's first h1 is the site's own ("Bibliographic and Citation Tools"); the store holds the paper's title."""
    monkeypatch.setattr(f, "_domvec_get", fake_get)
    monkeypatch.setattr(f, "Database", type("D", (), {"cypher": staticmethod(lambda q: [["The paper"]])}), raising=False)
    assert f.Page(U).title == "The paper"
    monkeypatch.setattr(f, "Database", type("D", (), {"cypher": staticmethod(lambda q: [])}))  # planted: no stored title
    assert f.Page(U).title == "Cookies"


def store(monkeypatch, url, chunks):
    """A stored page: {cid: [(xpath, text), ...]}, served as the sidecar serves it."""
    def get(path, missing=None):
        if path.startswith("/page_map"):
            return {"chunks": {c: [x for x, _ in rows] for c, rows in chunks.items()}}
        cid = path.rsplit("/", 1)[-1]
        return {"cid": cid, "url": url, "lines": [{"text": t, "key": "%s|%s|h|link|%d" % (url, x, n), "control": "](" in t}
                                                  for n, (x, t) in enumerate(chunks[cid])]}
    monkeypatch.setattr(f, "_domvec_get", get)
    monkeypatch.setattr(f, "Browser", type("B", (), {"go": staticmethod(lambda u: u)}), raising=False)


HOP = "//duckduckgo.com/l/?uddg="
R = "/html/body/div/div"
SEARCH = {  # the shape of a real results page, its chunks under ids that sort the other way
    "zz": [(R + "/h2/a/text()[1]", "[Journals - DOAJ](%shttps%%3A%%2F%%2Fdoaj.test%%2F)" % HOP), (R + "/div/a/text()[1]", "  [doaj.test](%shttps%%3A%%2F%%2Fdoaj.test%%2F)" % HOP),
           (R + "/p/a/text()[1]", "[An index of journals.](%shttps%%3A%%2F%%2Fdoaj.test%%2F)" % HOP)],
    "aa": [(R + "[2]/h2/a/text()[1]", "[Databases [Update 2026] - Paper](%shttps%%3A%%2F%%2Fp.test%%2Fx_(y))" % HOP), (R + "[2]/p/a/text()[1]", "[The best of them.](%shttps%%3A%%2F%%2Fp.test%%2Fx_(y))" % HOP)],
    "mm": [(R + "[3]/a/text()[1]", "[Feedback](//duckduckgo.com/feedback.html)")],
}


def test_a_search_result_is_its_whole_piece_of_the_page(monkeypatch):
    """312 c: results were addresses with a title stuck on; "[Update 2026]" lost its title, and the page's first result came last."""
    store(monkeypatch, "https://html.duckduckgo.com/html/?q=q", SEARCH)
    first, second = f._Scope("web").web("q")
    assert isinstance(first, f.Tag) and first.find("h2").text == "Journals - DOAJ" and first["href"] == "https://doaj.test/"
    assert first.md == "[Journals - DOAJ](https://doaj.test/)\n[doaj.test](https://doaj.test/)\n[An index of journals.](https://doaj.test/)"
    assert second.find("h2").text == "Databases [Update 2026] - Paper" and second["href"] == "https://p.test/x_(y)"


def test_an_element_stands_for_the_address_its_link_leads_to(monkeypatch):
    store(monkeypatch, "https://html.duckduckgo.com/html/?q=q", SEARCH)
    first, second = f._Scope("web").web("q")
    assert first == "https://doaj.test/" and first in ["https://doaj.test/"] and first != second
    assert {first: 1}["https://doaj.test/"] == 1 and f._url(second) == "https://p.test/x_(y)"
    monkeypatch.setattr(f, "pages", lambda: ["https://doaj.test/"])
    left = f._GymBrowser("http://127.0.0.1:9").open([first, second], at_most=0)
    assert left == [second] and left[0] is second


def test_results_show_as_markdown_and_other_lists_as_before(monkeypatch):
    store(monkeypatch, "https://html.duckduckgo.com/html/?q=q", SEARCH)
    got = f._Scope("web").web("q")
    md = f._as_md(got)
    assert md.startswith("1. [Journals - DOAJ](https://doaj.test/)\n   [doaj.test]") and "\n2. [Databases [Update 2026] - Paper](https://p.test/x_(y))" in md
    assert f._as_md(["https://doaj.test/"]) is None and f._as_md([]) is None and f._as_md([got[0], 3]) is None
    store(monkeypatch, U, {"c": [("/html/pre", "```"), ("/html/a", "[x](/x)")]})
    assert f._as_md([f.Page(U)]).startswith("1. ")  # shown whatever is in it: see the next test


def test_every_link_is_an_element_with_its_address(monkeypatch):
    """312 c: a["href"] was empty (the words sit in a text node under it), and links inside a sentence were not found."""
    store(monkeypatch, U, {"c": [("/html/body/nav/a/text()[1]", "[Submit](/submit) [Log in](/login)"),
                                 ("/html/body/p/text()[1]", "By [Ada B](/a) and [Cy D](/c)."), ("/html/body/h1/a/text()[1]", "[Home](/)")]})
    page = f.Page(U)
    assert {a.text: a["href"] for a in page.find_all("a")} == {
        "Submit": "https://x.test/submit", "Log in": "https://x.test/login", "Ada B": "https://x.test/a", "Cy D": "https://x.test/c", "Home": "https://x.test/"}
    assert page.find("p").text == "By Ada B and Cy D." and page.text.count("Ada B") == 1  # the sentence is not said twice
    assert page.find("a", string="Cy").parent.name == "p" and page.find("a", string="Cy").click() == "https://x.test/c"


def test_the_page_reads_in_its_own_order(monkeypatch):
    """312 c: siblings came by tag name -- every heading, then every paragraph."""
    b = "/html/body/"
    rows = [(b + "h2", "## One"), (b + "p", "a"), (b + "p[2]", "b"), (b + "h2[2]", "## Two"), (b + "p[3]", "c"), (b + "blockquote", "d")]
    store(monkeypatch, U, {"c": rows})
    assert f.Page(U).text.split("\n") == ["One", "a", "b", "Two", "c", "d"]
    assert [x for x, _ in sorted(rows, key=lambda r: f._order(r[0]))] != [x for x, _ in rows]  # planted: the old order


def test_a_note_with_words_above_its_first_heading_is_read_whole(monkeypatch):
    """312 c: only the shortest top-level part was kept, so such a notebook read as its first paragraph, with nothing in it."""
    store(monkeypatch, U, {"a": [("/p[1]", "Intro."), ("/section[1]/h2[1]", "## Search")], "b": [("/section[2]/h2[1]", "## Keep"), ("/section[2]/li[1]", "1. [DOAJ](https://doaj.test/)")]})
    note = f.Page(U)
    assert note.find("p").text == "Intro." and [h.text for h in note.find_all("h2")] == ["Search", "Keep"]
    assert [a["href"] for a in f._Scope("web").links(U, offsite=True)] == ["https://doaj.test/"]
    store(monkeypatch, U, {"a": [("/section[1]/h1[1]", "# T")]})
    assert f.Page(U).name == "section" and f.Page(U).find("h1").text == "T"


def test_a_shown_list_leaves_out_pictures_with_no_words(monkeypatch):
    store(monkeypatch, U, {"a": [("/html/body/div/a", "[T](/t)"), ("/html/body/div/img", "![](/i.ico)"), ("/html/body/p/img", "![](/p.png)")]})
    div, p = f.Page(U).find("div"), f.Page(U).find("p")
    assert "![]" in div.md and f._as_md([div]) == "1. [T](https://x.test/t)" and f._as_md([p]) == "1. ![](https://x.test/p.png)"


import os, pytest


@pytest.mark.skipif(not os.environ.get("DOMVEC_LIVE"), reason="live sidecar")
def test_live_recipe_page_reads_as_soup():
    f.connect("http://127.0.0.1:8797")
    url = next(u for u in f.pages() if "/recipes/" in u)
    p = f.Page(url)
    print(p, p.title, p.find_all("h2")[:5], p.find_all("a", limit=3), p.search("ingredients", k=2))
    assert p.title and p.find_all("a") and p.find("body") is not None


def test_links_reads_every_link_on_a_line_and_other_sites_when_asked(monkeypatch):
    """312: a list page names several journals on one line, on their own sites; only the first, same-site one came back."""
    store(monkeypatch, "https://list.org/j", {"c1": [("/html/body/p", "[About](/about) | [Nature](https://www.nature.com/) | "
                                                      "[Science](https://www.science.org/) [mail](mailto:a@b.c)")]})
    world = f._Scope("web")
    assert world.links("https://list.org/j") == ["https://list.org/about"]
    away = world.links("https://list.org/j", offsite=True)
    assert [a["href"] for a in away] == ["https://www.nature.com/", "https://www.science.org/"] and away[1].text == "Science"
    assert world.links("https://list.org/j", like="science", offsite=True) == ["https://www.science.org/"]


def test_a_pages_chunks_come_from_the_top_down(monkeypatch):
    """312 b: they came by id, so a search asked for 8 results left out the first one on the page."""
    r = "/html/body/div/div[3]/div/div/div"
    page = {"0aa": [r + "[10]/div/h2/a/text()[1]"], "1bb": [r + "[2]/div/h2/a/text()[1]", r + "[2]/div/a"], "fcc": [r + "/div/h2/a/text()[1]"]}
    monkeypatch.setattr(f, "_domvec_get", lambda path, missing=None: {"chunks": page})
    assert [c.cid for c in f._ChunkCollection(None, url=U)] == ["fcc", "1bb", "0aa"]
    assert sorted(page) == ["0aa", "1bb", "fcc"]  # planted: the old order, last result first


# -- 312 d: a search of saved pages gives elements; a note can be written to

def test_a_search_of_saved_pages_gives_elements(monkeypatch):
    u, asked = "https://a.test/", []
    lines = {"c1": [{"text": "[Journals](/j)", "key": u + "|/html/body/div[1]/a[1]|h|text.visible|x"}],
             "c2": [{"text": "Elsewhere", "key": u + "|/html/body/div[2]|h|text.visible|x"}]}

    def get(path, missing=None):
        asked.append(path)
        if path.startswith("/page_map"):
            return {"chunks": {"c1": ["/html/body/div[1]"], "c2": ["/html/body/div[2]"]}}
        cid = path.rsplit("/", 1)[-1]
        return {"xpath": "/html/body/div[1]", "lines": lines[cid]} if cid in lines else missing
    hits = [{"cid": "c1", "url": u, "text": "Journals"}, {"cid": "gone", "url": u, "text": "left the store"}]
    monkeypatch.setattr(f, "_domvec_get", get)
    monkeypatch.setattr(f, "Database", type("D", (), {"search": staticmethod(lambda q, k, w: hits)}), raising=False)
    r, gone = f.world.search("journals")
    assert isinstance(r, f.Tag) and (r["cid"], r["url"], r["text"]) == ("c1", u, "Journals")
    assert r.find("a")["href"] == "https://a.test/j" and f._url(r) == u and f._url(r.find("a")) == "https://a.test/j"
    assert gone.text == "left the store"
    assert "from <https://a.test/>" in f._as_md([r])
    assert not any(p.startswith("/page_map") for p in asked)      # one read per result, not its whole page
    assert "Elsewhere" in r.parent.text                           # climbing out reads the rest


NOTE = """---
tags: x
---
Intro words.

## Sources

| name | link |
|---|---|
| A | a |

- one
- two
- three

```python
x = 1
```
<!-- nb-output hash=aa count=1 status=ok -->
```
1
```
<!-- /nb-output -->

## After

Last words."""


def a_note(monkeypatch, tmp_path, text=NOTE):
    import sys
    (tmp_path / "v").mkdir()
    p = tmp_path / "v" / "n.md"
    p.write_bytes(text.encode())
    root = p.parent
    monkeypatch.setattr(sys.modules["__main__"], "Vault", type("V", (), {
        "root": root, "_at": staticmethod(lambda path, writing=False: root / path.lstrip("/"))}), raising=False)
    monkeypatch.setattr(f, "pages", lambda: [])
    return p


def test_a_note_is_written_to_as_soup(monkeypatch, tmp_path):
    p = a_note(monkeypatch, tmp_path)
    note = f.soup("n.md")
    assert note.md == NOTE and note.find("p", string="Intro").md == "Intro words."
    note.find("table").append("| B | b |")
    note.find("table").append("| C | c |")                        # from the same reading, twice: both, in order
    for li in note.find_all("li"):
        if "two" not in li.text:
            li.decompose()                                        # each finds its own line after the others have gone
    note.find("h2", string="Sources").append("New at the end.")
    note.find("h2", string="Sources").append("New at the end.")   # a cell that runs again adds nothing
    note.find("code").replace_with(note.find("code").md.replace("1", "2"))
    want = NOTE.replace("| A | a |", "| A | a |\n| B | b |\n| C | c |").replace("- one\n", "").replace("- three\n", "") \
        .replace("x = 1", "x = 2").replace("<!-- /nb-output -->", "<!-- /nb-output -->\n\nNew at the end.")
    assert p.read_text() == want
    f.soup("n.md").append("The end.")
    assert p.read_text() == want + "\n\nThe end.\n"


def test_a_note_edit_never_lands_on_other_words(monkeypatch, tmp_path):
    import pytest
    p = a_note(monkeypatch, tmp_path)
    note = f.soup("n.md")
    p.write_text(NOTE.replace("Intro words.", "Typed meanwhile.\n\nMore.").replace("Last words.", "Last words, changed."))
    note.find("li", string="two").replace_with("- TWO")           # moved down by the typing: still its own line
    with pytest.raises(ValueError, match="changed here"):
        note.find("p", string="Last").decompose()                 # changed under us: refused, nothing lost
    got = p.read_text()
    assert "- one\n- TWO\n- three" in got and "Typed meanwhile.\n\nMore." in got and "Last words, changed." in got


def test_what_a_note_refuses(monkeypatch, tmp_path):
    import pytest
    text = NOTE.replace("```\n1\n```\n<!-- /", "- a result\n<!-- /")
    p = a_note(monkeypatch, tmp_path, text)
    note = f.soup("n.md")
    for act in (lambda: note.find("li", string="result").decompose(), lambda: note.replace_with("x"), lambda: note.find("code").append("y")):
        with pytest.raises(ValueError):
            act()
    monkeypatch.setattr(f, "_domvec_get", fake_get)
    with pytest.raises(ValueError, match="only a note"):
        f.Page("https://a.test/").append("x")
    assert p.read_text() == text


def test_a_windows_note_keeps_its_line_ends(monkeypatch, tmp_path):
    p = a_note(monkeypatch, tmp_path, NOTE.replace("\n", "\r\n"))
    f.soup("n.md").find("table").append("| B | b |")
    assert p.read_bytes().decode() == NOTE.replace("| A | a |", "| A | a |\n| B | b |").replace("\n", "\r\n")


def test_a_shown_note_section_does_not_end_the_output_block(monkeypatch, tmp_path):
    a_note(monkeypatch, tmp_path)
    note = f.soup("n.md")
    shown = note.find("section")._repr_markdown_()
    assert "<!--" not in shown and "```python" not in shown and "```text\nx = 1\n```" in shown  # read, not run
    assert note.find("table")._repr_markdown_().startswith("| name")


# -- 312 e: browsers are objects with names

def named(monkeypatch, answer=None):
    asks = []

    def live(ask, timeout=20, browser=None):
        asks.append(ask)
        return (answer or (lambda a: {"ok": True, "url": a.get("go") or a["browser"]["url"]}))(ask)
    monkeypatch.setattr(f, "_domvec_live", live)
    monkeypatch.setattr(f, "BASE", "http://x", raising=False)
    return f._Web(), asks


def test_a_browser_is_named_after_its_variable_and_keeps_its_own_page(monkeypatch):
    web, asks = named(monkeypatch)
    doaj = web.browser("https://doaj.test/")
    papers = web.browser("https://p.test/")
    assert (doaj.name, papers.name) == ("doaj", "papers") and set(web.browsers) == {"doaj", "papers"}
    assert [(a["go"], a["browser"]["name"]) for a in asks] == [("https://doaj.test/", "doaj"), ("https://p.test/", "papers")]
    assert doaj.url == "https://doaj.test/" and papers.url == "https://p.test/"   # one's page is not the other's
    assert web["doaj"] is doaj and web.browser(name="doaj") is doaj               # the same name is the same browser


def test_what_is_clicked_on_its_page_is_clicked_in_that_browser(monkeypatch):
    store(monkeypatch, "https://doaj.test/", {"c": [("/html/body/a[1]", "[Journals](/j)")]})
    real = f._domvec_live
    web, asks = named(monkeypatch)
    sent = []
    monkeypatch.setattr(f._NamedBrowser, "_live", lambda self, ask, timeout=20: sent.append((self.name, ask)) or {"ok": True})
    doaj = web.browser(name="doaj")
    doaj._at = "https://doaj.test/"
    page = doaj.page
    monkeypatch.setattr(f, "_domvec_live", real)
    monkeypatch.setattr(page.find("a"), "_control", lambda: "k")
    page.find("a").click()
    assert sent[-1] == ("doaj", {"act": {"address": "k", "value": None}})


def test_a_named_browser_that_could_not_act_says_so(monkeypatch):
    import pytest
    web, _ = named(monkeypatch, lambda a: {"ok": False, "error": "no browser named doaj is open"})
    with pytest.raises(RuntimeError, match="doaj"):
        web.browser("https://doaj.test/", name="doaj")
    with pytest.raises(KeyError):
        web["never"]


def test_a_table_row_has_its_cells_in_either_wording(monkeypatch):
    """312 e: a row far from its table's head is stored as `Name: value · ...`; soup reads it as the row it is."""
    T = "/html/body/table/tbody/tr[%d]/%s/text()[1]"
    rows = [(T % (1, "th"), "|  | Publication | h5 |"), (T % (2, "td"), "| 1. | Nature | [490](/v?n=1) |"),
            (T % (9, "td"), "8. · Publication: Cell · Reports · h5: [301](/v?n=8)"), ("/html/body/p/text()[1]", "A · note: here")]
    store(monkeypatch, U, {"c1": rows})
    p = f.Page(U)
    got = [[c.text for c in r.find_all(["td", "th"])] for r in p.find_all("tr")]
    assert got == [["", "Publication", "h5"], ["1.", "Nature", "490"], ["8.", "Cell · Reports", "301"]]
    assert p.find_all("td")[-1]["href"] == "https://x.test/v?n=8" and p.find("p").text == "A · note: here"
    assert p.find("table").md.splitlines()[-1].startswith("| 8. | Cell · Reports | [301]")
    monkeypatch.setattr(f, "_cells", lambda text, names: ())      # planted: the line stays one cell
    assert len(f.Page(U).find_all("tr")[1].find_all("td")) == 1


def test_rows_of_elements_show_as_a_table_with_links_to_their_chunks(monkeypatch):
    """312 e: the journal index. Rows with no page element in them stay the plain list they are."""
    store(monkeypatch, U, {"c1": [("/html/body/p/text()[1]", "A | b"), ("/html/body/a/text()[1]", "[Site](/s)")]})
    p = f.Page(U)
    got = f._as_md([{"Name": "x", "About": p.find("p"), "Saved": p.find("p").saved}, {"Name": "y", "Site": p.find("a")}]).split("\n")
    assert got == ["| Name | About | Saved | Site |", "| --- | --- | --- | --- |",
                   "| x | A \\| b | [[domvec/chunks/c1\\|saved text]] |  |", "| y |  |  | [Site](https://x.test/s) |"]
    assert f._as_md([{"Name": "x"}]) is None and f._as_md([{"a": p.find("p")}, 3]) is None


def test_a_paragraph_reads_in_page_order(monkeypatch):
    """312 e: Wikipedia's "is a British weekly ___ publishing": the words that are links came after the sentence."""
    P = "/html/body/p"
    store(monkeypatch, U, {"c1": [(P + "/b/text()[1]", "Nature"), (P + "/text()[1]", "is a"), (P + "/a", "[weekly journal](/w)"), (P + "/text()[2]", "of science.")]})
    p = f.Page(U).find("p")
    assert p.get_text(" ") == "Nature is a weekly journal of science."
    assert p.md.split("\n")[2] == "[weekly journal](https://x.test/w)"
    p.page._nth.clear()                                # planted: no page order
    assert p.get_text(" ") != "Nature is a weekly journal of science."


def test_a_link_reads_as_the_page_shows_it():
    """312 e: a wiki's tooltip is the page's name, kept in front of the words shown."""
    W = "https://en.wikipedia.org/wiki/"
    for words, at, shown in [("Impact factor impact factors", "Impact_factor", "impact factors"), ("Nature (journal) Nature", "Nature_(journal)", "Nature"),
                             ("Princess of Asturias Awards Prince of Asturias Award", "Princess_of_Asturias_Awards", "Prince of Asturias Award"),
                             ("Bora Bora", "Bora_Bora", "Bora Bora"), ("Nature Communications", "Nature", "Nature Communications"),
                             ("Journals directory", "journals/", "Journals directory"), ("[ 1 ]", "Nature#cite-1", "[ 1 ]"), ("Site", "", "Site")]:
        assert f._plain("[%s](%s%s)" % (words, W, at)) == shown
