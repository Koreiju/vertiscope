"""280: a captured page reads as a BeautifulSoup tree built from trie addresses."""
import json

from domvec.address import page_order, split_steps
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
    first, second = f.world.web("q")
    assert isinstance(first, f.Tag) and first.find("h2").text == "Journals - DOAJ" and first["href"] == "https://doaj.test/"
    assert first.md == "[Journals - DOAJ](https://doaj.test/)\n[doaj.test](https://doaj.test/)\n[An index of journals.](https://doaj.test/)"
    assert second.find("h2").text == "Databases [Update 2026] - Paper" and second["href"] == "https://p.test/x_(y)"


def test_an_element_stands_for_the_address_its_link_leads_to(monkeypatch):
    store(monkeypatch, "https://html.duckduckgo.com/html/?q=q", SEARCH)
    first, second = f.world.web("q")
    assert first == "https://doaj.test/" and first in ["https://doaj.test/"] and first != second
    assert {first: 1}["https://doaj.test/"] == 1 and f._url(second) == "https://p.test/x_(y)"
    monkeypatch.setattr(f, "pages", lambda: ["https://doaj.test/"])
    left = f._GymBrowser("http://127.0.0.1:9").open([first, second], at_most=0)
    assert left == [second] and left[0] is second


def test_results_show_as_markdown_and_other_lists_as_before(monkeypatch):
    store(monkeypatch, "https://html.duckduckgo.com/html/?q=q", SEARCH)
    got = f.world.web("q")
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
    assert [x for x, _ in sorted(rows, key=lambda r: split_steps(r[0]))] != [x for x, _ in rows]  # planted: the old order


def test_pieces_that_share_a_parent_come_in_the_pages_order(monkeypatch):
    """328: on a museum page every box came before every heading, so nothing stood under "Pest Treatment". Numbers count per
    tag name; what stands between two tags is said by the pieces, whatever order they are given in."""
    b = "/html/body/main/"
    one, two, three = (["h2", "p"], ["h2[2]", "div"], ["div/p[2]", "div/p[3]"])
    last = ["h2[3]", "p[2]", "div[2]"]
    asked = {"4": last, "2": two, "3": three, "1": one}   # as a store may give them
    page = {c: [(b + x, "## H" if "h2" in x and x.startswith("h2") else x) for x in xs] for c, xs in asked.items()}
    store(monkeypatch, U, page)
    assert f._top_down({c: [x for x, _ in ls] for c, ls in page.items()}) == ["1", "2", "3", "4"]
    got = f.Page(U)
    assert [x.name for x in got.find("main").children] == ["h2", "p", "h2", "div", "h2", "p", "div"]
    assert [x.text for x in got.find_all("h2")[2].parent.children][-2:] == ["p[2]", "div[2]"]
    by_number = sorted(page, key=lambda c: min(split_steps(x) for x, _ in page[c]))
    assert by_number != ["1", "2", "3", "4"]  # planted: by the steps' names and numbers, as before


def test_a_tables_names_stand_first_wherever_they_were_found(monkeypatch):
    """333: Wikipedia's sorting script moves the names into a thead once the page is up; saved last, they stood under 251 rows, and row["Citations"] found nothing."""
    t = "/html/body/table/"
    head = [(t + "thead/tr/th[%d]" % (i + 1), w) for i, w in enumerate(["Rank", "Journal", "Citations"])]
    rows = [(t + "tbody/tr[%d]/td" % n, "| %d. | %s | %d |" % (n, w, c)) for n, (w, c) in enumerate([("Nature", 60480), ("Science", 43912)], 1)]
    store(monkeypatch, U, {"a": rows, "b": head})
    table = f.Page(U).find("table")
    assert table.columns == ["Rank", "Journal", "Citations"]
    assert [r["Journal"].text for r in table if int(r["Citations"]) > 50000] == ["Nature"]
    assert list(page_order([[x for x, _ in rows], [x for x, _ in head]]))[-1].endswith("th[3]")   # planted: the order they were found in


def test_pieces_that_contradict_each_other_still_all_come():
    assert sorted(page_order([["/a", "/b"], ["/b", "/a"], ["/c"]])) == ["/a", "/b", "/c"]
    assert page_order([["/m/p[2]"], ["/m/p[1]"]]) == {"/m": 0, "/m/p[1]": 1, "/m/p[2]": 2}


def test_a_note_with_words_above_its_first_heading_is_read_whole(monkeypatch):
    """312 c: only the shortest top-level part was kept, so such a notebook read as its first paragraph, with nothing in it."""
    store(monkeypatch, U, {"a": [("/p[1]", "Intro."), ("/section[1]/h2[1]", "## Search")], "b": [("/section[2]/h2[1]", "## Keep"), ("/section[2]/li[1]", "1. [DOAJ](https://doaj.test/)")]})
    note = f.Page(U)
    assert note.find("p").text == "Intro." and [h.text for h in note.find_all("h2")] == ["Search", "Keep"]
    assert [a["href"] for a in f.world.links(U, offsite=True)] == ["https://doaj.test/"]
    store(monkeypatch, U, {"a": [("/section[1]/h1[1]", "# T")]})
    assert f.Page(U).name == "section" and f.Page(U).find("h1").text == "T"


def test_a_shown_list_leaves_out_pictures_with_no_words(monkeypatch):
    store(monkeypatch, U, {"a": [("/html/body/div/a", "[T](/t)"), ("/html/body/div/img", "![](/i.ico)"), ("/html/body/p/img", "![](/p.png)")]})
    div, p = f.Page(U).find("div"), f.Page(U).find("p")
    assert "![]" in div.md and f._as_md([div]) == "1. [T](https://x.test/t)" and f._as_md([p]) == "1. ![](https://x.test/p.png)"
    assert f._as_md([{"Paper": div, "Seen": p}]).split("\n")[2] == "| [T](https://x.test/t) | ![](https://x.test/p.png) |"   # planted: the icon came with the title, as wide as the table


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
    world = f.world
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


def test_a_note_is_read_as_soup_and_never_written(monkeypatch, tmp_path):
    p = a_note(monkeypatch, tmp_path, NOTE.replace("\n", "\r\n"))
    note = f.soup("n.md")
    assert note.md == NOTE and note.find("p", string="Intro").md == "Intro words."
    for gone in ("append", "replace_with", "decompose"):          # the user, 2026-12-26: "remove soup's editing calls"
        assert not hasattr(note, gone) and not hasattr(note.find("table"), gone)
    assert p.read_bytes().decode() == NOTE.replace("\n", "\r\n")


def test_a_shown_note_section_does_not_end_the_output_block(monkeypatch, tmp_path):
    a_note(monkeypatch, tmp_path)
    note = f.soup("n.md")
    shown = note.find("section")._repr_markdown_()
    assert "<!--" not in shown and "```python" not in shown and "```text\nx = 1\n```" in shown  # read, not run
    assert note.find("table")._repr_markdown_().startswith("| name")


def test_a_notes_table_reads_as_rows_whose_links_open_the_saved_note(monkeypatch, tmp_path):
    """316: another notebook reads the index row by row, as it reads a web page's table."""
    p = a_note(monkeypatch, tmp_path, "# Index\n\nSee [[my chunk|the piece]] here.\n\n"
               "| Journal | Website | Saved text |\n| --- | --- | --- |\n"
               "| Nature | [site](https://www.nature.com/) | [[my chunk\\|saved text]] |\n"
               "| Cell | [site](https://www.cell.com/) | [[gone\\|saved text]] |\n")
    (p.parent / "my chunk.md").write_text("# Nature\n\nA weekly journal.\n", encoding="utf8")
    went = []
    monkeypatch.setattr(f, "Browser", type("B", (), {"go": staticmethod(went.append)}), raising=False)
    note = f.soup("n.md")
    head, nature, cell = note.find("table").find_all("tr")
    assert [c.text for c in head.find_all("th")] == ["Journal", "Website", "Saved text"]
    assert [c.text for c in nature.find_all("td")] == ["Nature", "site", "saved text"]
    assert [a.text for a in cell.find_all("a")] == ["site", "saved text"]        # each link once
    assert nature.find("a")["href"] == "https://www.nature.com/"
    assert "A weekly journal." in f.soup(nature.find("a", string="saved text")).text
    assert nature.find_all("td")[2].find("a")["href"] == "my%20chunk.md" and nature.find_all("td")[0].find("a") is None
    assert "A weekly journal." in f.soup(note.find("a", string="the piece")).text
    with pytest.raises(FileNotFoundError):
        f.soup(cell.find("a", string="saved text"))
    assert went == []                                                            # a note is never looked for in the browser
    assert note.find("table").md.count("\n") >= 3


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


def test_a_printed_footnote_and_a_linked_picture_are_drawn_as_the_page_shows_them(monkeypatch):
    """330: "[[ 58 ]](url)" drew as a link to a note called 58, and a picture had its address as text before it."""
    pic = "https://x.test/wiki/File:M_(42).jpg"
    store(monkeypatch, U, {"c1": [("/html/body/p/a", "Seen in 1610 [[ 58 ]](/wiki/M#cite-58)"), ("/html/body/div/a", "[%s](%s) ![](https://x.test/m42.jpg)" % (pic, pic))]})
    p = f.Page(U)
    assert f._as_md(p.find("p")) == "Seen in 1610 [\\[58\\]](https://x.test/wiki/M#cite-58)"
    assert f._as_md(p.find("div")) == "[![](https://x.test/m42.jpg)](%s)" % pic
    assert "[[ 58 ]](" in p.find("p").md      # what code reads is as it was
    assert f._as_md([{"when": p.find("p"), "seen": p.find("div")}]).endswith("(https://x.test/wiki/M#cite-58) | [![](https://x.test/m42.jpg)](%s) |" % pic)
    monkeypatch.setattr(f, "_md_shown", lambda t: t.md)      # planted: shown as it is stored
    assert "[[ 58 ]](" in f._as_md(p.find("p"))


def test_a_table_whose_head_is_a_piece_of_its_own_still_has_its_columns(monkeypatch):
    """330: Wikipedia's Messier table, stored with its heading cells a line each, breaks inside their words, and a sorting
    label on some. Its rows came as one cell each, so the user's own `r["Country"] == "Peru"` (320) found no column."""
    H, R = "/html/body/table/thead/tr/th[%d]%s", "/html/body/table/tbody/tr[%d]/th/a"
    head = [(H % (1, ""), "Sort ascending Mes \xad sier"), (H % (1, "/abbr/text()[1]"), "no."), (H % (2, "/text()[1]"), "Common name"),
            (H % (4, "/a"), "[Constellation Con \xad stel \xad la \xad tion](/wiki/Constellation)")]
    drawn = "no.: [Orion Nebula M%d](/wiki/M%d) · Common name: Great %d · Constellation Con \xad stel \xad la \xad tion: [%s](/wiki/%s)"
    store(monkeypatch, U, {"c1": head, "c2": [(R % 1, drawn % (42, 42, 42, "Orion", "Orion"))], "c3": [(R % 2, drawn % (31, 31, 31, "Andromeda", "Andromeda"))]})
    t = f.Page(U).find("table")
    assert t.columns == ["Messier no.", "Common name", "", "Constellation"]
    assert [r["Common name"].text for r in t.rows if r["Constellation"] == "Orion"] == ["Great 42"]
    assert len(t) == len(list(t)) == len(t.rows) and len(t.rows[0]) == len(list(t.rows[0]))         # max(tables, key=len) is the longest (333)
    assert t.rows[1]["Constellation"].find("a")["href"] == "https://x.test/wiki/Andromeda"
    shown = f._as_md(t).split("\n")      # printed whole, its names are its head, not a line each above it
    assert shown[0] == "| Messier no. | Common name |  | Constellation |" and shown[1].startswith("| ---") and len(shown) == 4
    monkeypatch.setattr(f, "_standing_heads", lambda lines, have: {})      # planted: the names are never learned
    assert len(f.Page(U).find("table").rows[0].find_all(["td", "th"])) == 1


def test_rows_of_elements_show_as_a_table_with_links_to_their_chunks(monkeypatch):
    """312 e: the journal index. Rows with no page element in them stay the plain list they are."""
    store(monkeypatch, U, {"c1": [("/html/body/p/text()[1]", "A | b"), ("/html/body/a/text()[1]", "[Site](/s)")]})
    p = f.Page(U)
    got = f._as_md([{"Name": "x", "About": p.find("p"), "Saved": p.find("p").saved}, {"Name": "y", "Site": p.find("a")}]).split("\n")
    assert got == ["| Name | About | Saved | Site |", "| --- | --- | --- | --- |",
                   "| x | A \\| b | [[domvec/chunks/c1\\|saved text]] |  |", "| y |  |  | [Site](https://x.test/s) |"]
    assert f._as_md([{"Name": "x"}]) == "| Name |\n| --- |\n| x |" and f._as_md([{"a": p.find("p")}, 3]) is None


def test_a_paragraph_is_found_by_a_word_in_bold(monkeypatch):
    """316: an article opens "**Nature** is a weekly ..."; found by its own words alone, that paragraph was passed over."""
    store(monkeypatch, U, {"a": [("/html/body/p[1]/b[1]", "Nature"), ("/html/body/p[1]", "is a weekly journal."), ("/html/body/p[2]", "Nature began in 1869.")]})
    assert f.Page(U).find("p", string="Nature").text == "Nature is a weekly journal."
    assert f.Page(U).find(string="Nature").name == "b"


def test_a_paragraph_reads_in_page_order(monkeypatch):
    """312 e: Wikipedia's "is a British weekly ___ publishing": the words that are links came after the sentence."""
    P = "/html/body/p"
    store(monkeypatch, U, {"c1": [(P + "/b/text()[1]", "Nature"), (P + "/text()[1]", "is a"), (P + "/a", "[weekly journal](/w)"), (P + "/text()[2]", "of science.")]})
    p = f.Page(U).find("p")
    assert p.get_text(" ") == "Nature is a weekly journal of science."
    assert p.md == "Nature is a [weekly journal](https://x.test/w) of science."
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


def test_beautifulsoups_own_ways_of_asking_are_understood(monkeypatch):
    """317: each of these found nothing, and said nothing, though a small model writes them first."""
    import re
    monkeypatch.setattr(f, "_domvec_get", fake_get)
    p = f.Page(U)
    link, flour = p.find("a"), p.find_all("li")[1]
    assert p.find("a", text="More") is link and p.find("li", text="flour") is flour
    assert p.find_all("a", href=True) == [link] and p.find_all("li", href=True) == []
    assert p.find("a", href=lambda h: h and "recipes" in h) is link and p.find("a", href=re.compile("more$")) is link
    assert p.find("li", string=lambda t: "flour" in t) is flour and p.find("li", string=re.compile("FLOUR")) is None
    assert p.find("a", {"href": "recipes"}) is link and p.find("a", attrs={"href": "nowhere"}) is None
    assert p.h1.text == "Cookies" and p.table is None
    assert p.h1.find_next("li").name == "li" and p.find("button").find_next("h1") is None
    assert p.find("li").find_next_sibling("li") is flour and flour.find_next_siblings() == []
    assert link.find_parent("ul") is p.find("ul") and link.find_parent("table") is None
    assert not hasattr(p, "h7") and not hasattr(p, "sentences")


def test_what_a_small_model_guesses_is_understood(monkeypatch):
    """317 (3): link.href, result.title, row.cells, rows[0][1], h2.next, page.links. Each stopped the cell."""
    b = "/html/body/"
    store(monkeypatch, U, {"c": TABLE + [(b + "h2", "## Uses"), (b + "p", "One [Moon](/moon) here"), (b + "h2[2]", "## Ends"), (b + "p[2]", "Two")]})
    p = f.Page(U)
    row, link = p.find("table").rows[0], p.find("a", "Moon")
    assert row[1] == row.cells[1] == "Computer Science" and [c.text for c in row[:2]] == ["1.", "Computer Science"] and row[-1].href == "https://x.test/cs"
    assert link.href == link.url == link.attr("href") == "https://x.test/moon" and p.find("p").title == "Moon"
    assert p.h2.next.text == p.h2.next_sibling.text == p.section("Uses").next.text == "One Moon here"
    assert [h.text for h in p.headings] == ["Uses", "Ends"] == [h.text for h in p.sections] and len(p.links) == 3 and len(p.tables) == 1
    assert p.find_next("h2", text="Ends").find_next("p").text == "Two"
    for bad in (lambda: p.find("p", "Two").href, lambda: p.find("p", "Two").title, lambda: p.h2.cells):   # never a silent nothing
        with pytest.raises(AttributeError):
            bad()
    with pytest.raises(IndexError):
        row[9]
    assert f.connect("http://127.0.0.1:0")["re"].sub("a", "b", "a") == "b"


TABLE = [("/html/body/table/tr[%d]/%s" % (i + 1, "td" if i else "th"), t) for i, t in enumerate([
    "| Rank | Publication | h5-index | Site |", "| 1. | Computer Science | 1,450 | [home](/cs) |", "| 2. | Science | 415 | [home](/science) |"])]


def test_a_table_is_read_by_the_names_on_it(monkeypatch):
    """317: small models count cells wrongly; a column and a row have names."""
    store(monkeypatch, U, {"c": TABLE + [("/html/body/table[2]/tr[1]/th", "| Trie | |"), ("/html/body/table[2]/tr[2]/th", "| Invented | 1960 |")]})
    t, box = f.Page(U).find_all("table")
    assert t.columns == ["Rank", "Publication", "h5-index", "Site"] and len(t.rows) == 2 and list(t) == t.rows
    assert [c.text for c in t["Publication"]] == ["Computer Science", "Science"] and t["publication"] == t["Publication"]
    assert [r["Publication"].text for r in t if r["h5-index"] > 700] == ["Computer Science"]
    assert t["Science"]["h5-index"] == 415 and t["Science"]["Site"]["href"] == "https://x.test/science"
    assert sum(t["h5-index"]) == 1865 and max(t["h5-index"]).text == "1,450" and int(t[1]["h5-index"]) == 415
    assert t[0]["Publication"] == "Computer Science" and t[0]["Publication"] != "Science" and "computer" in t[0]["Publication"].lower()
    assert box["Invented"].text == "1960"
    for bad in (lambda: t["Median"], lambda: t[0]["Median"]):                       # never a silent nothing
        with pytest.raises(KeyError, match="h5-index"):
            bad()


def test_a_link_opens_its_page_and_the_exact_words_win(monkeypatch):
    store(monkeypatch, U, {"c": [("/html/body/p/a", "[Hash trie](/hash)"), ("/html/body/p[2]/a", "[Trie](/trie)"), ("/html/body/p[3]", "C++ (draft)")]})
    monkeypatch.setattr(f, "pages", lambda: ["https://x.test/trie", "https://x.test/hash"])
    p = f.Page(U)
    assert p.find("a", "trie").text == "Trie" and [a.text for a in p.find_all("a", "trie")] == ["Hash trie", "Trie"]
    assert p.find("a", "Trie").open().url == p.open("Trie").url == "https://x.test/trie" and p.open("hash").url.endswith("/hash")
    assert p.find("C++ (draft)").name == "p" and p.find("video") is None             # words, but never for an element's name
    for bad in (lambda: p.open("Heap"), lambda: p.find("p", "draft").open()):
        with pytest.raises(LookupError):
            bad()


def test_a_section_is_what_stands_under_its_heading(monkeypatch):
    b = "/html/body/"
    rows = [(b + "div/h2", "## History"), (b + "div/span", "  ["), (b + "div/span/a", "[Edit section: History](/e)]"), (b + "p", "a [x](/x)"), (b + "div[2]/h3", "### Early"), (b + "div[3]/ul/li", "b"),
            (b + "div[4]/p", "c"), (b + "div[4]/h2", "## Next"), (b + "div[4]/p[2]", "d"), (b + "h2", "## Last"), (b + "p[2]", "e")]
    store(monkeypatch, U, {"c": rows})
    p = f.Page(U)
    s = p.section("history")
    assert s.text.split("\n") == ["a x", "Early", "b", "c"] and s.find("p").text == "a x" and s.find("a")["href"] == "https://x.test/x"
    assert p.section("Early").text.split("\n") == ["b", "c"] and p.section("Next").text == "d" and p.section("Last").text == "e"
    with pytest.raises(LookupError, match="History"):
        p.section("Uses")


def test_a_browser_is_read_and_worked_as_its_page(monkeypatch):
    """317: site.find("Search").fill("tides"). site.search went to the web though the page had a box of its own."""
    b = "/html/body/"
    page = [(b + "h1", "# Tides"), (b + "form/input", "[ ] Search tides"), (b + "form/button", "( Search )"), (b + "p/a", "[Moon](/moon)")]
    monkeypatch.setattr(f, "_domvec_get", lambda path, missing=None: {"chunks": {"c": []}} if path.startswith("/page_map") else {
        "lines": [{"text": t, "key": "%s|%s|x" % (U, x), "control": x[-1] != "1"} for x, t in page]})
    did = []
    said = {"search": {True: "input", False: "button"}, "moon": {False: "a"}, "search tides": {True: "input"}}
    monkeypatch.setattr(f, "_TOOLS", type("T", (), {"call": staticmethod(lambda spec, url="": {"asks": [{"act": {
        "address": said[spec["browser"]["click"].lower()][spec["browser"].get("value") is not None], "value": spec["browser"].get("value")}}]
        if spec["browser"]["click"].lower() in said else []})}), raising=False)
    monkeypatch.setattr(f._NamedBrowser, "_live", lambda self, ask, timeout=20: did.append(ask) or {"ok": True})
    site = f._NamedBrowser("", "site")
    site._at = U
    steps = lambda: [(d["act"]["address"], d["act"]["value"]) if "act" in d else d["go"] for d in did if "look" not in d]
    assert site.h1.text == site.find("h1").text == "Tides"
    site.find("Search").fill("neap")          # its first match is the button, which nothing can be typed into
    site.search("ebb"); site.go("Moon"); site.open("Moon")
    assert steps() == [("input", "neap"), ("input", "ebb"), ("button", None), ("a", None), ("a", None)]
    did.clear()
    site.fill("spring"); site.fill("Search Tides Now", "king"); site.find("Tide Search").fill("low"); site.type("high"); site.press("Search")
    assert steps() == [("input", "spring"), ("input", "king"), (U + "|/html/body/form/input|x", "low"), ("input", "high"), ("button", None)]
    assert site.find("Tide table") is None and site.page.links[0].text == "Moon" and site.links[0].text == "Moon"
    with pytest.raises(LookupError):
        site.fill("First name", "Ada")        # only a search box may go by other words
    did.clear(); said.pop("search")
    site.search("ebb"); site.go("https://y.test/a")
    assert steps() == ["https://html.duckduckgo.com/html/?q=ebb", "https://y.test/a"]
    with pytest.raises(AttributeError):
        site.teleport


def test_the_value_beside_a_rows_own_heading_is_a_cell_not_a_heading(monkeypatch):
    """324, 5: an info box (Publisher | IOP) had two headings a row, and find_next_sibling("td") found nothing. Planted: a table
    whose first row is all headings keeps them."""
    row = "/html/body/table[%d]/tbody/tr[%d]/%s"
    box = [(row % (1, 1, "th"), "| Publisher | IOP Publishing |"), (row % (1, 2, "th"), "| History | 1967 to present |"), (row % (1, 3, "th"), "| Frequency | Monthly |")]
    grid = [(row % (2, 1, "th"), "| Title | Year |"), (row % (2, 2, "td"), "| Nature | 1869 |"), (row % (2, 3, "td"), "| Science | 1880 |")]
    store(monkeypatch, U, {"c1": box, "c2": grid})
    one, two = f.Page(U).find_all("table")
    assert one.find("th", "Publisher").find_next_sibling("td").text == "IOP Publishing"
    assert [c.name for c in two.find("tr").find_all(["th", "td"])] == ["th", "th"]


def test_a_table_and_a_list_of_its_rows_show_as_tables(monkeypatch):
    """324, 8. Planted: two rows of two tables stay a numbered list, and a table that has its line gets no second one."""
    row = "/html/body/table[%d]/tbody/tr[%d]/%s"
    grid = lambda n: [(row % (n, 1, "th"), "| Title | [Year](javascript:void(0)) |"), (row % (n, 2, "td"), "| Nature | 1869 |"), (row % (n, 3, "td"), "| Science | 1880 |")]
    store(monkeypatch, U, {"c1": grid(1), "c2": grid(2)})
    one, two = f.Page(U).find_all("table")
    assert f._as_md(one).split("\n") == ["| Title | Year |", "| --- | --- |", "| Nature | 1869 |", "| Science | 1880 |"]
    assert f._as_md([one.rows[1]]).split("\n") == ["| Title | Year |", "| --- | --- |", "| Science | 1880 |"]
    assert f._as_md([one.rows[0], two.rows[0]]).startswith("1. ")
    assert f._ruled(["words", "| a |", "| --- |", "| b |"]) == "words\n\n| a |\n| --- |\n| b |"


# -- 328: found by writing right answers to wishes somebody else wrote

def test_a_section_has_the_words_beside_its_heading_and_ends_with_its_article(monkeypatch):
    """arXiv's "Submission history" is words of the box its heading stands in; the last section of a page took the foot in too."""
    b = "/html/body/main/div"
    store(monkeypatch, U, {"c": [(b + "/h2", "## Before"), (b + "/p", "not this"), (b + "[2]/h2", "## History"), (b + "[2]/text()[2]", "From: Ann, 2016"),
                                 (b + "[3]/p", "still under it"), (b + "[4]/p", "Links: ## Access"), (b + "[5]/p", "past it"), ("/html/body/footer/p", "the foot")]})
    page = f.Page(U)
    assert page.section("History").text.split("\n") == ["From: Ann, 2016", "still under it"]
    assert "not this" not in page.section("History").text and page.section("Before").text == "not this"
    store(monkeypatch, U, {"c": [(b + "/h2", "## Last"), (b + "/p", "a"), ("/html/body/footer/p", "the foot")]})
    last = f.Page(U).section("Last")
    assert last.text == "a" and "the foot" in f.Page(U).text   # planted: the foot is on the page, and was in the section


def test_a_menus_small_print_is_no_paragraph_and_a_lists_mark_no_text(monkeypatch):
    """Wikipedia's first paragraph was "This page always uses small font size."; an item in italics read "- Communications Biology"."""
    store(monkeypatch, U, {"c": [("/html/body/header/nav/p", "small font size"), ("/html/body/main/p", "A trie is a tree."), ("/html/body/main/ul/li/i", "  - Biology"), ("/html/body/main/ul/li[2]", "-5 degrees")]})
    page = f.Page(U)
    assert page.find("p").text == "A trie is a tree." and [p.text for p in page.find("nav").find_all("p")] == ["small font size"]
    assert [x.text for x in page.find_all("li")] == ["Biology", "-5 degrees"] and "small font size" in page.text
    store(monkeypatch, U, {"c": [("/html/body/nav/p", "all there is")]})
    assert f.Page(U).find("p").text == "all there is"


def test_a_saved_table_row_and_paragraph_keep_their_words(monkeypatch):
    """A table could not be saved (KeyError 'href'); a paragraph was kept as the address of its page."""
    t = "/html/body/table/tbody/tr"
    store(monkeypatch, U, {"c": [("/html/body/p", "Words with a [link](/a)."), (t + "/th", "| Registry | Area |"), (t + "[2]/td", "| [ARIN](https://arin.test/) | Canada |")]})
    page = f.Page(U)
    kept = lambda x: json.loads(json.dumps(x, default=f._kept))
    assert kept(page.find("table")) == [{"Registry": "ARIN", "Area": "Canada"}] == kept(page.find("table").rows)
    assert kept(page.find("p")) == "Words with a link." and kept(page.find("p").find("a")) == "https://x.test/a"
    with pytest.raises(KeyError):
        f._url(page.find("table"))   # planted: what the note asked before


def test_a_list_that_says_its_headings_word_is_still_under_it(monkeypatch):
    """328: journals of semiotics under "Semiotics" were taken for the heading's own edit link, and the section was empty."""
    b = "/html/body/main/"
    store(monkeypatch, U, {"c": [(b + "h2", "## Semiotics"), (b + "span/a", "[Edit section: Semiotics](/e)"), (b + "ul/li/a", "[The American Journal of Semiotics](/s)"), (b + "ul/li[2]/a", "[Sign Systems](/t)")]})
    under = f.Page(U).section("Semiotics")
    assert [x.text for x in under.find_all("li")] == ["The American Journal of Semiotics", "Sign Systems"] and "Edit" not in under.text   # planted: the edit link stays out


def test_cells_with_no_number_do_not_stop_a_comparison(monkeypatch):
    t = "/html/body/table/tbody/tr"
    store(monkeypatch, U, {"c": [(t + "/th", "| City | Accepted |"), (t + "[2]/td", "| Rio |  |"), (t + "[3]/td", "| Seoul | 6,352 |"), (t + "[4]/td", "| Lille | \u2014 |"), (t + "[5]/td", "| Bonn | 270 |")]})
    rows = f.Page(U).find("table").rows
    assert max(rows, key=lambda r: r["Accepted"])["City"].text == "Seoul"                       # planted: ValueError: no number in ''
    assert [r["City"].text for r in rows if r["Accepted"] < 1000] == ["Bonn"] == [r["City"].text for r in rows if not r["Accepted"] > 1000 and r["Accepted"] >= 270]
    assert [r["City"].text for r in sorted(rows, key=lambda r: r["City"])] == ["Bonn", "Lille", "Rio", "Seoul"]


def test_a_line_two_pieces_hold_is_said_once(monkeypatch):
    b = "/html/body/main/"
    store(monkeypatch, U, {"a": [(b + "h2", "## History"), (b + "p", "One.")], "b": [(b + "h2", "## History"), (b + "p", "One."), (b + "p[2]", "One.")]})
    page = f.Page(U)
    assert page.find("h2").text == "History" and [p.text for p in page.find_all("p")] == ["One.", "One."]   # planted: "History\\nHistory"


def test_a_heading_whose_words_are_in_a_box_of_their_own_has_its_section(monkeypatch):
    """328: "## Slow Cooker Ham" stood in a p inside the h2, which was read as the next heading: every section was empty."""
    b = "/html/body/main/div/"
    store(monkeypatch, U, {"c": [(b + "h2/p", "## Ham"), (b + "div/p", "Let the slow cooker do the work."), (b + "div/p[2]", "Get the recipe."), (b + "h2[2]/p", "## Beans"), (b + "div[2]/p", "Fry them.")]})
    page = f.Page(U)
    assert [p.text for p in page.section("Ham").find_all("p")] == ["Let the slow cooker do the work.", "Get the recipe."]
    assert page.section("Beans").find("p").text == "Fry them."


def test_a_pages_headings_are_asked_by_their_words(monkeypatch):
    b = "/html/body/main/"
    store(monkeypatch, U, {"c": [(b + "h2", "## Panettone"), (b + "h3", "### Vegan stollen"), (b + "h3[2]", "### Stollen bites"), (b + "div/p", "In a box."), (b + "p", "Outside.")]})
    page = f.Page(U)
    assert [h.text for h in page.headings("stollen")] == ["Vegan stollen", "Stollen bites"] and page.headings("pie") == []
    assert [p.text for p in page.find("main").find_all("p", recursive=False)] == ["Outside."]   # planted: bs4's word was looked for among the attributes


def test_an_empty_cell_counts_as_nothing(monkeypatch):
    t = "/html/body/table/tbody/tr"
    store(monkeypatch, U, {"c": [(t + "/th", "| City | Accepted |"), (t + "[2]/td", "| Rio |  |"), (t + "[3]/td", "| Seoul | 6,352 |")]})
    rows = f.Page(U).find("table").rows
    assert [r["City"].text for r in rows if r["Accepted"]] == ["Seoul"]                         # planted: both
    assert bool(rows[0]) and bool(rows[0].find_parent("table"))


def test_a_page_read_under_two_addresses_says_each_line_once(monkeypatch):
    """328: PNAS was stored by its short address and by its long one; its headings and rows came twice."""
    b = "/html/body/main/"
    held = {"a": [(b + "h2", "## History"), (b + "p", "One.")], "b": [(b + "h2", "## History"), (b + "p", "One."), (b + "p[2]", "Two.")]}
    store(monkeypatch, U, held)
    got = f._domvec_get
    def other(path, **k):  # what "b" holds was first read under another address
        said = got(path, **k)
        for l in said["lines"] if path == "/chunk/b" else ():
            l["key"] = "https://x.test/long|" + l["key"].partition("|")[2]
        return said
    monkeypatch.setattr(f, "_domvec_get", other)
    page = f.Page(U)
    assert page.find("h2").text == "History" and [p.text for p in page.find_all("p")] == ["One.", "Two."]


def test_a_sentence_is_one_line_however_many_links_stand_in_it(monkeypatch):
    """Seen live 2026-12-30: "The Kepler space telescope was a", "Space telescope", "launched by" each on a line, "Exoplanet planets"."""
    P = "/html/body/p"
    store(monkeypatch, U, {"c1": [(P + "/b/text()[1]", "Kepler"), (P + "/text()[1]", "looked for"), (P + "/a/text()[1]", "[Exoplanet planets](/wiki/Exoplanet)"),
                                  (P + "/text()[2]", ", and"), (P + "/sup/a", "[more](/m)"), ("/html/body/p[2]", "It stopped in 2018.")]})
    page = f.Page(U)
    assert page.text.split("\n") == ["Kepler looked for planets, and more", "It stopped in 2018."]
    assert page.find("p").md == "Kepler looked for [planets](https://x.test/wiki/Exoplanet), and [more](https://x.test/m)"
    assert page.find("p").get_text("\n").count("\n") == 4                      # a separator asked for stands between every two pieces
    monkeypatch.setattr(f, "_INLINE", f._gym_re.compile("(?!)"))               # planted: every element breaks the line
    assert len(page.text.split("\n")) > 2


def test_a_table_is_drawn_under_its_names_wherever_a_script_put_them(monkeypatch):
    """Seen live 2026-12-30 on Wikipedia's space telescopes: the names stood under the last row, as "Photo", "Sort ascending", "Name"."""
    T = "/html/body/table"
    rows = [("/html/body/p", "Before."), (T + "/tbody/tr[1]/td[1]", "| Kepler | NASA |"), (T + "/tbody/tr[2]/td[1]", "| Gaia | ESA |"), ("/html/body/p[2]", "After."),
            (T + "/thead/tr/th[1]", "Name"), (T + "/thead/tr/th[2]", "Agency")]
    store(monkeypatch, U, {"c1": rows})
    page = f.Page(U)
    assert f._as_md(page.find("table")).split("\n") == ["| Name | Agency |", "| --- | --- |", "| Kepler | NASA |", "| Gaia | ESA |"]
    assert page.text.split("\n")[0] == "Before." and page.text.endswith("After.")
    monkeypatch.setattr(f, "_TABLE", f._gym_re.compile("(?!)"))                # planted: the names stay where they came
    assert f._as_md(f.Page(U).find("table")).split("\n")[0] != "| Name | Agency |"
