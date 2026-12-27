"""PLUGIN_GOAL 320, items 7 and 8: every way in gives the same element, at the same address of the page's trie."""
import re

import pytest

import domvec.fence_api as f
from domvec import parts

U = "https://journals.test/"
B = "/html/body/"
ROWS = [("Name", "Country", "Founded"), ("[Acta Andina](/acta)", "Peru", "1,968"), ("[Carpathica](/carp)", "Romania", "1990"), ("[Lima Letters](/lima)", "Peru", "2004")]


@pytest.fixture
def site(monkeypatch):
    lines = [(B + "h1", "# Journals", False), (B + "form/input", "[ ] Search", True), (B + "form/button", "( Go )", True), (B + "nav/a", "[Trie](/trie)", True),
             (B + "h2", "## History", False), (B + "p", "It began in Lima.", False), (B + "h2[2]", "## Acta Andina editors", False), (B + "p[2]", "They changed twice.", False)]
    for i, row in enumerate(ROWS):
        lines += [(B + "table/tr[%d]/%s[%d]" % (i + 1, "td" if i else "th", j + 1), c, "](" in c) for j, c in enumerate(row)]
    rows = [{"text": t, "key": "%s|%s|k%d|text" % (U, x, n), "control": c} for n, (x, t, c) in enumerate(lines)]
    monkeypatch.setattr(f, "_domvec_get", lambda path, missing=None: {"chunks": {"c": [r["key"].split("|")[1] for r in rows]}} if path.startswith("/page_map") else {"lines": rows, "xpath": B, "url": U})
    monkeypatch.setattr(f, "pages", lambda contains="": [U, U + "acta"], raising=False)
    did = []
    monkeypatch.setattr(f, "_domvec_live", lambda ask, timeout=20, browser=None: did.append(ask) or {"ok": True, "url": U})

    def call(spec, url=""):
        said = spec["browser"]["click"].lower()
        hit = next((r for r in rows if r["control"] and said in r["text"].lower()), None)
        return {"asks": [{"act": {"address": hit["key"], "value": spec["browser"].get("value")}}]} if hit else {"asks": []}
    monkeypatch.setattr(f, "_TOOLS", type("T", (), {"call": staticmethod(call)}), raising=False)
    monkeypatch.setattr(f, "Database", type("D", (), {"cypher": staticmethod(lambda q: [])}), raising=False)
    f.web.browsers.clear()
    f.web._now = None
    got = f.web.browser(U, "site")
    did.clear()
    got.did = did
    return got


def test_every_way_in_gives_the_same_element(site):
    page = site.page
    ways = {"list": page.links["Trie"], "dots of a list": page.links.trie, "brackets": page["Trie"], "dots": page.trie, "words": page.find("Trie"), "tag and words": page.find("a", "Trie"),
            "pattern": page.find("a", re.compile("^Tri")), "xpath": page.find(xpath="//a[.='Trie']"), "bare xpath": page.find("//nav/a"), "css": page.find(css="nav > a"), "bs4 select": page.select("a:contains('Trie')")[0]}
    assert {k: w.address for k, w in ways.items()} == dict.fromkeys(ways, U + "|" + B + "nav/a")  # its address in the page's own DOM
    assert {id(w) for w in ways.values()} == {id(page.links[0])}
    assert page.find(xpath="//h2").address != ways["dots"].address  # planted: another element is another address
    assert page.history.text == page["History"].text == page.sections["History"].text == page.section("History").text == "It began in Lima."
    assert [h.text for h in page.sections] == ["Journals", "History", "Acta Andina editors"]


def test_a_table_by_dots_brackets_and_where(site):
    table = site.page.table
    names = lambda rows: [r["Name"].text for r in rows]
    want = ["Acta Andina", "Lima Letters"]
    assert names(table.where(Country="Peru")) == names(table.country.peru) == names(table["Country"]["Peru"]) == names(site.page.where(Country="peru")) == names(table.where("Country", "Peru")) == want
    assert [c.text for c in table.country.romania["Name"]] == ["Carpathica"] and table.rows[0].founded.text == "1,968"
    assert names(table.where(Founded=1968)) == ["Acta Andina"] and names(table.where(Founded=lambda y: y > 1980)) == ["Carpathica", "Lima Letters"]
    assert names(table.where(Country=re.compile("^Ro"))) == ["Carpathica"] and names(table.where(Country="Chile")) == []
    assert {"peru", "romania"} <= set(dir(table.country))
    with pytest.raises(KeyError, match="there are: Name, Country, Founded"):
        table.where(Land="Peru")
    with pytest.raises(AttributeError):
        table.country.chile


def test_fields_buttons_verbs_and_a_form_do_the_same(site):
    def did(*steps):
        site.did.clear()
        for step in steps:
            step()
        return [(d["act"]["address"].split("|")[1], d["act"]["value"]) for d in site.did if "act" in d]
    want = [(B + "form/input", "Peru"), (B + "form/button", None)]
    f.web._now = site

    def form():
        site["Search"] = "Peru"

    def field():
        site.fields["Search"] = "Peru"
    ways = [did(lambda: site.fill("Search", "Peru"), lambda: site.click("Go")), did(form, site.submit), did(field, lambda: site.buttons["Go"].click()),
            did(lambda: f.web.write("Peru", into="Search"), lambda: f.web.click("Go")), did(lambda: site.find("Search").fill("Peru"), lambda: site.find("Go").click()), did(lambda: site.search("Peru"))]
    assert ways == [want] * 6
    assert site.search("Peru").table.where(Country="Peru")[0]["Name"].text == "Acta Andina"  # one chain
    assert site.search("Peru")["ok"] is True  # and still what the step gave back


def test_a_search_presses_the_button_that_sends_it():
    """Pages as they are: YouTube's first button with the word clears the box, arXiv's is a link that leaves without the words."""
    from domvec.analytics import soup_control as sc
    if not sc.PAGES.exists():
        pytest.skip("the frozen pages are not on this machine")
    w = sc.World()

    def pressed(url, how):
        w.did, w.at = [], {}
        w.f.web.browsers.clear()
        b = w.f.web.browser(url, "b")
        how(b)
        return [d[2] for d in w.did if d[0] == "press"], w.at["b"] == url
    submits = lambda b: (b.fill("Search", "tides"), b.submit())
    pages = {k: next(u for u in w.maps if k in u) for k in ("youtube.com/", "goodreads.com/", "amazon.com/Hegel", "iana.org/protocols", "arxiv.org/abs/2405")}
    for how in (submits, lambda b: b.search("tides")):
        assert pressed(pages["youtube.com/"], how) == pressed(pages["goodreads.com/"], how) == (["search"], True)
        for only_clears_or_leaves in ("iana.org/protocols", "arxiv.org/abs/2405"):
            with pytest.raises(LookupError, match="no button here says Search"):
                pressed(pages[only_clears_or_leaves], how)
    assert pressed(pages["amazon.com/Hegel"], lambda b: b.search("tides")) == (["go"], True)  # its Submit is another form's


def test_a_class_is_filled_from_the_columns_of_its_names(site):
    class Journal:
        name: str
        country: str
        founded: int
        editor: str
    got = site.page.read(Journal)
    assert [(j.name, j.country, j.founded, j.editor) for j in got] == [("Acta Andina", "Peru", 1968, None), ("Carpathica", "Romania", 1990, None), ("Lima Letters", "Peru", 2004, None)]

    class Weather:
        rain: float
    with pytest.raises(LookupError, match="no table here has a column called rain"):  # planted: nothing is made up
        site.page.read(Weather)


def test_blocks_are_plain_python(site):
    assert [b.text for b in site.page.blocks if "lima" in b and b.name == "p"] == ["It began in Lima."]
    assert [b.name for b in site.page.blocks][:3] == ["h1", "h2", "p"]


def test_real_names_come_before_a_page_s_words(site):
    assert callable(site.page.find) and site.page.title == "Journals" and parts.slug("2016 Results") == "_2016_results" and parts.slug("Class") == "class_"


def test_words_with_an_open_bracket_are_looked_for_as_they_stand(site):
    assert f._hit("Lookup [edit", "Lookup [edit]") and not f._hit("Lookup [edit", "Insertion")
    assert f._hit("^Tri", "Trie") and not f._hit("(", None)  # a pattern still is one
