"""Eight ways to write the same cells (PLUGIN_GOAL 320, 10), each shown to the model as a note that already uses it.

The five earlier cells of every style read the same facts off one page: what stands under a heading, a paragraph by a
word, a linked page's title, a table's column, and a search typed and sent. Only the way of writing differs. What the
library itself does not have (Playwright's names, verbs without an object) is put on for these runs alone, by `dress`."""
from __future__ import annotations

import re

E = "https://en.wikipedia.org/wiki/European_Conference_on_Computer_Vision"
LINKED = "International Conference on Computer Vision"

NOTES = {
    "soup": ['eccv = soup("%s")\neccv.find("h2", string="Location").find_next("p").text' % E,
             'eccv.find("p", string="biennial").text',
             'soup(eccv.find("a", string="%s")).title' % LINKED,
             'meetings = eccv.find_all("table")[1]\n[row.find_all("td")[2].text for row in meetings.find_all("tr")[1:4]]',
             'wiki = web.browser("%s")\nwiki.fill("Search Wikipedia", "stereo vision")\nwiki.click("Search")' % E],
    "playwright": ['eccv = soup("%s")\neccv.get_by_role("heading", name="Location").locator("xpath=following::p").first.inner_text()' % E,
                   'eccv.locator("p").filter(has_text="biennial").first.inner_text()',
                   'eccv.get_by_role("link", name="%s").first.goto().title()' % LINKED,
                   'meetings = eccv.locator("table").nth(1)\n[row.locator("td").nth(2).inner_text() for row in meetings.locator("tr").all()[1:4]]',
                   'wiki = web.browser("%s")\nwiki.get_by_label("Search Wikipedia").fill("stereo vision")\nwiki.get_by_role("button", name="Search").click()' % E],
    "forms": ['eccv = soup("%s")\neccv.section("Location").find("p").text' % E,
              'eccv.find("p", "biennial").text',
              'eccv.follow_link("%s").title' % LINKED,
              'meetings = eccv.tables[1]\n[row["Location"].text for row in meetings.rows[:3]]',
              'wiki = web.browser("%s")\nwiki["Search Wikipedia"] = "stereo vision"\nwiki.submit()' % E],
    "verbs": ['go("%s")\ntext("p", below="Location")' % E,
              'text("p", "biennial")',
              'click("%s")\ntext("h1")' % LINKED,
              'go("%s")\ncolumn("Location")[:3]' % E,
              'write("stereo vision", into="Search Wikipedia")\nclick("Search")'],
    "parts": ['eccv = soup("%s")\neccv.sections["Location"].paragraphs[0].text' % E,
              '[p.text for p in eccv.paragraphs if "biennial" in p][0]',
              'eccv.links["%s"].open().title' % LINKED,
              'meetings = eccv.tables[1]\nmeetings.location[:3]',
              'wiki = web.browser("%s")\nwiki.fields["Search Wikipedia"] = "stereo vision"\nwiki.buttons["Search"].click()' % E],
    "class": ['eccv = soup("%s")\neccv.section("Location").find("p").text' % E,
              'eccv.find("p", "biennial").text',
              'eccv.open("%s").title' % LINKED,
              'class Meeting:\n    year: int\n    location: str\n\nmeetings = eccv.tables[1].read(Meeting)\n[m.location for m in meetings[:3]]',
              'wiki = web.browser("%s")\nwiki.fill("Search Wikipedia", "stereo vision")\nwiki.click("Search")' % E],
    "plain": ['eccv = soup("%s")\nblocks = [b.text for b in eccv.blocks]\nblocks[blocks.index("Location") + 1]' % E,
              '[b for b in blocks if "biennial" in b][0]',
              '[a.open().title for a in eccv.links if a.text == "%s"][0]' % LINKED,
              'meetings = eccv.tables[1]\n[row["Location"].text for row in meetings][:3]',
              'wiki = web.browser("%s")\nwiki.fill("Search Wikipedia", "stereo vision")\nwiki.click("Search")' % E],
    "chain": ['eccv = soup("%s")\neccv.section("Location").find("p").text' % E,
              'eccv.find("p", "biennial").text',
              'eccv.open("%s").title' % LINKED,
              'eccv.tables[1].where("Year", lambda y: y >= 2020)["Location"][:3]',
              'web.browser("%s").fill("Search Wikipedia", "stereo vision").click("Search")' % E],
}

ROLES = {"heading": ["h1", "h2", "h3", "h4", "h5", "h6"], "link": "a", "button": ["button", "input", "a"], "row": "tr", "cell": "td", "listitem": "li", "paragraph": "p", "img": "img",
         "table": "table", "textbox": "input", "searchbox": "input", "columnheader": "th"}


class Found(list):
    """Playwright's locator, as far as these tasks go: what is found so far, narrowed and read."""

    def locator(self, said):
        said = said[6:] if said.startswith("xpath=") else said
        css = re.sub(r":has-text\(", ":-soup-contains(", said)
        get = (lambda t: t.find_all(xpath=said if said.startswith("/") else said.replace("following::", "./following::"))) if re.match(r"(//|\.?/|following::)", said) else (lambda t: t.find_all(css=css))
        return Found(dict.fromkeys(x for t in self for x in get(t)))

    def get_by_role(self, role, name=None, exact=False, **_):
        tags = [x for t in self for x in t.find_all(ROLES.get(role, role))]
        said = lambda t: " ".join(t.text.split()).lower()
        want = name if hasattr(name, "search") else None if name is None else str(name).lower()
        hit = [t for t in tags if want is None or (want.search(t.text) if hasattr(want, "search") else want == said(t) if exact else want in said(t))]
        return Found(sorted(hit, key=lambda t: want is not None and said(t) != want))

    def get_by_text(self, words, exact=False):
        inner = [x for t in self for x in t.descendants if str(words).lower() in x.text.lower()]
        return Found(x for x in inner if not any(k is not x and str(words).lower() in k.text.lower() for k in x.descendants))

    def get_by_label(self, words, exact=False):
        return Found(x for t in self for x in [t.page.fields[words]])

    get_by_placeholder = get_by_label

    def filter(self, has_text=None, **_):
        return Found(t for t in self if has_text is None or (has_text.search(t.text) if hasattr(has_text, "search") else str(has_text).lower() in t.text.lower()))

    first, last = property(lambda self: Found(self[:1])), property(lambda self: Found(self[-1:]))
    nth = lambda self, i: Found([self[i]])
    all = lambda self: [Found([t]) for t in self]
    count = lambda self: len(self)
    one = lambda self: self[0] if self else _nothing()
    inner_text = text_content = lambda self: self.one().text
    all_inner_texts = all_text_contents = lambda self: [t.text for t in self]
    get_attribute = lambda self, k: self.one().get(k)
    click = lambda self: _press(self.one())
    fill = type = lambda self, words: self.one().fill(words)
    goto = lambda self: Page(self.one().open())


class Page(Found):
    def __init__(self, page):
        super().__init__([page])

    title = lambda self: self[0].title


def _nothing():
    raise LookupError("the locator found nothing")


def _press(tag):
    b = tag.page.browser
    return b.click(" ".join(tag.text.split())) if b else tag.click()


def dress(f):
    """Playwright's and MechanicalSoup's names on pages and browsers. They say nothing in a panel or a list."""
    for name in ("locator", "get_by_role", "get_by_text", "get_by_label", "get_by_placeholder"):
        def way(self, *a, _name=name, **k):
            return getattr(Found([self.page if isinstance(self, f._NamedBrowser) else self]), _name)(*a, **k)
        for kind in (f.Tag, f._NamedBrowser):
            setattr(kind, name, way)
    f.Tag.inner_text = lambda self: self.text
    f.Tag.follow_link = lambda self, words: self.open(words)
    f._NamedBrowser.follow_link = f._NamedBrowser.click
    f._NamedBrowser.select_form = lambda self, *a, **k: self
    f._NamedBrowser.submit_selected = f._NamedBrowser.submit


def verbs(f, names, load):
    """Verbs with no object: they act on what the note has open, the last page, browser or table opened."""
    at = {}

    def here():
        return at.get("page") or next((names[k] for k in ("site", "page", "table") if k in names), None) or f.web._in()

    def page():
        x = here()
        return x.page if isinstance(x, f._NamedBrowser) else x

    def go(url):
        """Open a page."""
        at["page"] = load(url)

    def text(tag="", words=None, below=""):
        """The words of an element, or of what stands under a heading."""
        on = page().section(below) if below else page()
        got = on.find(tag, words) if tag else on
        return got.text if got else None

    def texts(tag, words=None):
        """The words of every such element."""
        return [t.text for t in page().find_all(tag, words)]

    def click(words):
        """Press what says these words."""
        x = here()
        if isinstance(x, f._NamedBrowser):
            return x.click(words)
        exact = any(f._bare(n) == f._bare(words) for n in x.links.names)
        if not exact and words in x.buttons:
            return x.buttons[words].click()
        at["page"] = x.open(words)

    def write(words, into="Search"):
        """Type words into a field."""
        x = here()
        if isinstance(x, f._NamedBrowser):
            return x.write(words, into)
        return x.fields[into].fill(words)

    table = lambda name=None: page() if page().name == "table" else next((t for t in page().tables if name is None or t._column(name) is not None), None)

    def column(name):
        """A table's column."""
        return table(name)[name]

    def rows(**named):
        """Table rows that say so."""
        return table(next(iter(named), None)).where(**named) if named else table().rows
    return dict(go=go, text=text, texts=texts, click=click, write=write, column=column, rows=rows)
