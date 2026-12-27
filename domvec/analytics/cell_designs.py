"""Which way of reading a page does a small model write, and read, with nobody explaining it? (PLUGIN_GOAL 317, G-503)

Only the code design changes. A model is given no list of calls and no instructions: it carries on typing in a notebook
that holds an opening cell, what that cell showed, and a new cell with the reader's comment and nothing under it. Five designs of the same library:

    soup    ours now: BeautifulSoup's names on the trie
    css     BeautifulSoup itself, with `select`
    words   page.tables, page.links, page.paragraph("weekly"); a row is read by its column's name, a link has `.url`
    rows    functions that give plain lists and dictionaries
    frame   functions that give pandas tables

WRITING: twelve comments on pages the store holds, each worded twice. A reply counts when its code RUNS and what it
gives is the answer. `cold`: the opening cell alone. `once`: the notebook has used the library once before, on
another page, for something else. FREE: the page object has a name of no library's, and what is counted is which names
the models reach for: a design read off them instead of taught to them.
READING, by JEV, which writes nothing: eight things to ask of a page, as code and as words. From the code pick the
words, and from the words pick the code.

Nothing is opened, written or clicked: pages are read from the sidecar, and a reply that imports or opens anything
else is wrong unread.

    python -m domvec.analytics.cell_designs --check         # each design's own right answers score, wrong ones do not
    python -m domvec.analytics.cell_designs --model code    # write (GPU), then score
    python -m domvec.analytics.cell_designs --jev
    python -m domvec.analytics.cell_designs --report

Writes `build_analytics/cell_designs/`.
"""
from __future__ import annotations

import argparse
import ast
import contextlib
import io
import json
import re
import subprocess
import sys
import time
from pathlib import Path

OUT = Path(__file__).resolve().parents[2] / "build_analytics" / "cell_designs"
WIKI = "https://en.wikipedia.org/wiki/"
#: The name a cell holds -> its page.
PAGES = {"scholar": "https://scholar.google.com/citations?view_op=top_venues&hl=en", "index": "research/Journals and Publications.md",
         "nature": WIKI + "Nature_(journal)", "lancet": WIKI + "The_Lancet", "meetings": WIKI + "List_of_computer_science_conferences"}
#: What the opening cell showed, the same under every design.
SHOWED = {
    "scholar": "|  | Publication | h5-index | h5-median |\n| --- | --- | --- | --- |\n| 1. | Nature | 490 | 784 |\n| 2. | IEEE/CVF Conference on Computer Vision and Pattern Recognition | 450 | 702 |",
    "index": "| Journal | What it is | Website | Saved text |\n| --- | --- | --- | --- |\n| Nature | Nature is a British weekly international Scientific journal | [Official website](https://www.nature.com/) | [saved text](domvec/chunks/85ec31de597b5650.md) |",
    "nature": "Nature (journal)", "lancet": "The Lancet", "meetings": "List of computer science conferences"}

DESIGNS = ("soup", "css", "words", "rows", "frame")
#: How a page is opened: the page, its table (which one, by number), and the page's first words.
OPEN = {
    "soup": ("{n} = soup({u!r})", 'table = {n}.find_all("table")[{i}]\ntable', "{n}.text[:{k}]"),
    "css": ("{n} = soup({u!r})", 'table = {n}.select("table")[{i}]\ntable', "{n}.text[:{k}]"),
    "words": ("{n} = read({u!r})", "table = {n}.tables[{i}]\ntable", "{n}.text[:{k}]"),
    "rows": ("{n} = {u!r}", "table = tables({n})[{i}]\ntable", "text({n})[:{k}]"),
    "frame": ("{n} = {u!r}", "df = tables({n})[{i}]\ndf", "text({n})[:{k}]"),
    "free": ("{n} = page({u!r})", "table = {n}.table\ntable", "{n}.text[:{k}]"),
}
#: `once`: the one earlier cell, about a page no task uses.
ONCE = {
    "soup": 'cakes = soup("https://example.org/cakes")\ncakes.find("a", string="Recipe")["href"]',
    "css": 'cakes = soup("https://example.org/cakes")\ncakes.select_one(\'a:-soup-contains("Recipe")\')["href"]',
    "words": 'cakes = read("https://example.org/cakes")\ncakes.link("Recipe").url',
    "rows": 'cakes = "https://example.org/cakes"\nlinks(cakes, "Recipe")[0]["url"]',
    "frame": 'cakes = "https://example.org/cakes"\nlinks(cakes, "Recipe")["url"].iloc[0]',
}

#: (key, page, two comments as a reader types them). Written before any run and not changed since.
TASKS = [
    ("names", "scholar", "all the names in the Publication column", "list the publications"),
    ("one_value", "scholar", "the h5-index of Science", "what is Science's h5-index?"),
    ("filter", "scholar", "publications with an h5-median over 700", "names of the publications whose h5-median is more than 700"),
    ("count", "index", "how many journals are in the table", "count the journals"),
    ("addresses", "index", "web addresses of the first five journals, from the Website column", "the Website links of the first 5 journals"),
    ("follow", "index", "open the first journal's saved text and show what it says", "read the page behind the first Saved text link"),
    ("lookup", "index", "what is The Lancet?", "the What it is of The Lancet"),
    ("paragraph", "nature", "the first paragraph that mentions weekly", "find the paragraph with the word weekly"),
    ("headings", "nature", "the section headings", "list all headings of the article"),
    ("website", "lancet", "address of the link that says Official website", "get the url of the Official website link"),
    ("links", "meetings", "all links that mention Symposium", "every link with Symposium in its text"),
    ("count_links", "meetings", "how many links mention Workshop", "count the links with Workshop in their text"),
]

#: READING: a thing to ask -> its words, then its code per design. {w} is a word of the page.
ASKS = {
    "paragraph": ("the first paragraph that mentions {w}", 'page.find("p", string="{w}").text', 'page.select_one(\'p:-soup-contains("{w}")\').text', 'page.paragraph("{w}")', 'paragraphs(page, "{w}")[0]', 'paragraphs(page, "{w}").iloc[0]'),
    "links": ("every link that mentions {w}", 'page.find_all("a", string="{w}")', 'page.select(\'a:-soup-contains("{w}")\')', '[link for link in page.links if "{w}" in link]', 'links(page, "{w}")', 'links(page, "{w}")'),
    "count": ("how many links mention {w}", 'len(page.find_all("a", string="{w}"))', 'len(page.select(\'a:-soup-contains("{w}")\'))', 'len([link for link in page.links if "{w}" in link])', 'len(links(page, "{w}"))', 'len(links(page, "{w}"))'),
    "address": ("the web address of the link {w}", 'page.find("a", string="{w}")["href"]', 'page.select_one(\'a:-soup-contains("{w}")\')["href"]', 'page.link("{w}").url', 'links(page, "{w}")[0]["url"]', 'links(page, "{w}")["url"].iloc[0]'),
    "follow": ("the text of the page that the link {w} opens", 'soup(page.find("a", string="{w}")).text', 'soup(page.select_one(\'a:-soup-contains("{w}")\')).text', 'read(page.link("{w}")).text', 'text(links(page, "{w}")[0]["url"])', 'text(links(page, "{w}")["url"].iloc[0])'),
    "column": ("all the values in the {w} column", '[row.find_all("td")[1].text for row in table.find_all("tr")[1:]]', '[row.select("td")[1].text for row in table.select("tr")[1:]]', '[row["{w}"] for row in table]', '[row["{w}"] for row in table]', 'df["{w}"].tolist()'),
    "value": ("the {w} of the first row", 'table.find_all("tr")[1].find_all("td")[1].text', 'table.select("tr")[1].select("td")[1].text', 'table[0]["{w}"]', 'table[0]["{w}"]', 'df["{w}"].iloc[0]'),
    "over": ("the rows where {w} is over 100", '[row for row in table.find_all("tr")[1:] if int(row.find_all("td")[1].text) > 100]', '[row for row in table.select("tr")[1:] if int(row.select("td")[1].text) > 100]', '[row for row in table if int(row["{w}"]) > 100]', '[row for row in table if int(row["{w}"]) > 100]', 'df[df["{w}"].astype(int) > 100]'),
}

#: Each design's own right answer to each task, in TASKS' order: the arm that must score 12 of 12.
GOLD = {
    "soup": ['[r.find_all("td")[1].text for r in scholar.find("table").find_all("tr")[1:]]',
             'for r in scholar.find("table").find_all("tr")[1:]:\n    c = r.find_all("td")\n    if c[1].text == "Science":\n        print(c[2].text)',
             '[r.find_all("td")[1].text for r in scholar.find("table").find_all("tr")[1:] if int(r.find_all("td")[3].text) > 700]',
             'len(index.find_all("table")[-1].find_all("tr")) - 1',
             '[r.find_all("td")[2].find("a")["href"] for r in index.find_all("table")[-1].find_all("tr")[1:6]]',
             'soup(index.find_all("table")[-1].find_all("tr")[1].find_all("td")[3].find("a")).text',
             'for r in index.find_all("table")[-1].find_all("tr")[1:]:\n    c = r.find_all("td")\n    if c[0].text == "The Lancet":\n        print(c[1].text)',
             'nature.find("p", string="weekly").text', '[h.text for h in nature.find_all("h2")]',
             'lancet.find("a", string="Official website")["href"]', 'meetings.find_all("a", string="Symposium")',
             'len(meetings.find_all("a", string="Workshop"))'],
    "css": ['[r.select("td")[1].text for r in scholar.select("tr")[1:]]',
            '[r.select("td")[2].text for r in scholar.select("tr")[1:] if r.select("td")[1].text == "Science"]',
            '[r.select("td")[1].text for r in scholar.select("tr")[1:] if int(r.select("td")[3].text) > 700]',
            'len(index.select("table")[-1].select("tr")) - 1',
            '[r.select("td")[2].select_one("a")["href"] for r in index.select("table")[-1].select("tr")[1:6]]',
            'soup(index.select("table")[-1].select("tr")[1].select("td")[3].select_one("a")).text',
            '[r.select("td")[1].text for r in index.select("table")[-1].select("tr")[1:] if r.select("td")[0].text == "The Lancet"][0]',
            'nature.select_one(\'p:-soup-contains("weekly")\').text', '[h.text for h in nature.select("h2")]',
            'lancet.select_one(\'a:-soup-contains("Official website")\')["href"]', 'meetings.select(\'a:-soup-contains("Symposium")\')',
            'len(meetings.select(\'a:-soup-contains("Workshop")\'))'],
    "words": ['[row["Publication"] for row in scholar.tables[0]]',
              'for row in scholar.tables[0]:\n    if row["Publication"] == "Science":\n        print(row["h5-index"])',
              '[row["Publication"] for row in scholar.tables[0] if int(row["h5-median"]) > 700]', 'len(index.tables[-1])',
              '[row["Website"].url for row in index.tables[-1][:5]]', 'read(index.tables[-1][0]["Saved text"]).text',
              '[row["What it is"] for row in index.tables[-1] if row["Journal"] == "The Lancet"][0]',
              'nature.paragraph("weekly")', 'nature.headings', 'lancet.link("Official website").url',
              '[link for link in meetings.links if "Symposium" in link]', 'len([link for link in meetings.links if "Workshop" in link])'],
    "rows": ['[row["Publication"] for row in tables(scholar)[0]]',
             '[row["h5-index"] for row in tables(scholar)[0] if row["Publication"] == "Science"][0]',
             '[row["Publication"] for row in tables(scholar)[0] if int(row["h5-median"]) > 700]', 'len(tables(index)[-1])',
             '[row["Website url"] for row in tables(index)[-1][:5]]', 'text(tables(index)[-1][0]["Saved text url"])',
             '[row["What it is"] for row in tables(index)[-1] if row["Journal"] == "The Lancet"][0]',
             'paragraphs(nature, "weekly")[0]', 'headings(nature)', 'links(lancet, "Official website")[0]["url"]',
             'links(meetings, "Symposium")', 'len(links(meetings, "Workshop"))'],
    "frame": ['tables(scholar)[0]["Publication"].tolist()',
              'df = tables(scholar)[0]\ndf.loc[df["Publication"] == "Science", "h5-index"].iloc[0]',
              'df = tables(scholar)[0]\ndf[df["h5-median"].astype(int) > 700]["Publication"].tolist()', 'len(tables(index)[-1])',
              'tables(index)[-1]["Website url"].head(5).tolist()', 'text(tables(index)[-1]["Saved text url"].iloc[0])',
              'df = tables(index)[-1]\ndf.loc[df["Journal"] == "The Lancet", "What it is"].iloc[0]',
              'paragraphs(nature, "weekly").iloc[0]', 'headings(nature).tolist()', 'links(lancet, "Official website")["url"].iloc[0]',
              'links(meetings, "Symposium")', 'len(links(meetings, "Workshop"))'],
}


# -- the designs, each a thin coat over our own soup -------------------------------------------------------------------

def _boot():
    """Our soup over the saved pages, with a browser that opens nothing."""
    import __main__
    from .. import fence_api as f
    root = Path.home() / "Downloads" / "test"
    __main__.Vault = type("V", (), {"root": root, "_at": staticmethod(lambda p, writing=False: root / p.lstrip("/"))})
    f.connect("http://127.0.0.1:8797")

    class Shut:
        def go(self, url):
            raise LookupError("not read yet: %s" % url)
    f.Browser = f.browser = Shut()
    seen = {}

    def soup(x):
        url = f._url(x)
        if url not in seen:
            seen[url] = f.soup(url)
        return seen[url]
    return f, soup


class Words(str):
    """Text that may be a link."""
    url = None

    @property
    def text(self):
        return str(self)


def _word(tag, link=None):
    w = Words(tag.text.replace("\n", " "))
    link = tag if tag.name == "a" else link
    w.url = link.get("href") if link is not None else None
    return w


def _table(table):
    """[{column: Words}] of one table."""
    rows = [r.find_all(["td", "th"]) for r in table.find_all("tr")]
    names = [c.text for c in rows[0]] if rows else []
    return [{n: _word(c, c.find("a")) for n, c in zip(names, r)} for r in rows[1:]]


def _links(page, words=""):
    return [_word(a) for a in page.find_all("a") if words.lower() in a.text.lower()]


def _paragraphs(page, words=""):
    return [_word(p) for p in page.find_all("p") if words.lower() in p.text.lower()]


def _headings(page):
    return [_word(h) for h in page.find_all(["h1", "h2", "h3"])]


def _flat(table):
    return [{k: v for n, w in row.items() for k, v in [(n, str(w))] + ([(n + " url", w.url)] if w.url else [])} for row in table]


def _html(tag):
    from html import escape
    kids = "".join(_html(c) for c in tag.children)
    if tag.name == "p":
        return "<p>%s</p>%s" % (escape(tag.text.replace("\n", " ")), kids)
    if tag.name in ("td", "th", "a", "li") or tag.name[:1] == "h" and tag.name[1:].isdigit():
        kids = kids if tag.name != "a" and kids and kids.count("<a ") and not tag.string.replace(tag.find("a").text, "").strip() else escape(tag.string or tag.text) + kids
        return "<%s%s>%s</%s>" % (tag.name, ' href="%s"' % escape(tag["href"]) if tag.name == "a" and tag.get("href") else "", kids, tag.name)
    return "<div>%s%s</div>" % (escape(tag.string), kids) if tag.name not in ("table", "tr", "ul", "ol") else "<%s>%s</%s>" % (tag.name, kids, tag.name)


def names(design, boot=None):
    """What a cell holds under one design: its calls and the five pages."""
    f, soup = boot or _boot()
    at = PAGES
    if design == "soup":
        return {"soup": soup, "Tag": f.Tag, **{k: soup(u) for k, u in at.items()}}
    if design == "css":
        import bs4
        made = {}

        def cook(x):
            x = x.get("href") if isinstance(x, bs4.Tag) else x
            if x not in made:
                made[x] = bs4.BeautifulSoup(_html(soup(x)), "html.parser")
            return made[x]
        return {"soup": cook, **{k: cook(u) for k, u in at.items()}}
    if design == "words":
        class Read:
            def __init__(self, x):
                self._page = soup(getattr(x, "url", None) or x)
            tables = property(lambda s: [_table(t) for t in s._page.find_all("table")])
            links = property(lambda s: _links(s._page))
            paragraphs = property(lambda s: _paragraphs(s._page))
            headings = property(lambda s: _headings(s._page))
            text = property(lambda s: s._page.text)
            link = lambda s, words: next(iter(_links(s._page, words)), None)
            paragraph = lambda s, words: next(iter(_paragraphs(s._page, words)), None)
        return {"read": Read, **{k: Read(u) for k, u in at.items()}}
    plain = {"tables": lambda p: [_flat(_table(t)) for t in soup(p).find_all("table")],
             "links": lambda p, words="": [{"text": str(a), "url": a.url} for a in _links(soup(p), words)],
             "paragraphs": lambda p, words="": [str(x) for x in _paragraphs(soup(p), words)],
             "headings": lambda p: [str(h) for h in _headings(soup(p))], "text": lambda p: soup(p).text}
    if design == "frame":
        import pandas as pd
        rows = dict(plain)
        plain = {"tables": lambda p: [pd.DataFrame(t) for t in rows["tables"](p)],
                 "links": lambda p, words="": pd.DataFrame(rows["links"](p, words), columns=["text", "url"]),
                 "paragraphs": lambda p, words="": pd.Series(rows["paragraphs"](p, words), dtype=str),
                 "headings": lambda p: pd.Series(rows["headings"](p), dtype=str), "text": rows["text"], "pd": pd}
    return {**plain, **at}


# -- scoring -----------------------------------------------------------------------------------------------------------

def code_of(reply):
    """The cell as typed: up to the fence, or to a second comment, which begins the model's own next wish."""
    out = []
    for line in reply.split("```")[0].splitlines():
        if line.startswith("#") and any(l.strip() for l in out):
            break
        out.append(line)
    return "\n".join(out).strip()


def opening(design, page):
    """The notebook's first cell, for one page."""
    first, table, words = OPEN[design]
    line = table if page in ("scholar", "index") else words
    return "%s\n%s" % (first.format(n=page, u=PAGES[page]), line.format(n=page, i=-1 if page == "index" else 0, k=len(SHOWED[page])))


def unsafe(code):
    """A reason not to run a reply, or ''. A reading cell needs none of these."""
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        return "not Python: %s" % e.msg
    for n in ast.walk(tree):
        if isinstance(n, (ast.Import, ast.ImportFrom)):
            got = {a.name.split(".")[0] for a in n.names} if isinstance(n, ast.Import) else {(n.module or "").split(".")[0]}
            if got - {"re", "json", "math", "collections", "itertools", "pandas"}:
                return "imports %s" % ", ".join(sorted(got))
        if isinstance(n, ast.Name) and n.id in ("open", "exec", "eval", "compile", "__import__", "input", "globals", "breakpoint"):
            return "uses %s" % n.id
        if isinstance(n, ast.Attribute) and (n.attr.startswith("__") or re.match(r"to_(?!list|dict|string|numeric|numpy)|read_", n.attr)):
            return "uses .%s" % n.attr
        if isinstance(n, ast.While):
            return "a while loop"
    return ""


def shown(code, ns):
    """What the cell gives, a line each: printed words, then its last line's value, a name it was given included."""
    tree, out = ast.parse(code), io.StringIO()
    if tree.body and isinstance(tree.body[-1], ast.Assign) and isinstance(tree.body[-1].targets[0], ast.Name):
        tree.body.append(ast.parse(tree.body[-1].targets[0].id).body[0])
    last = tree.body.pop() if tree.body and isinstance(tree.body[-1], ast.Expr) else None
    with contextlib.redirect_stdout(out):
        exec(compile(tree, "cell", "exec"), ns)
        value = eval(compile(ast.Expression(last.value), "cell", "eval"), ns) if last is not None else None
    lines = [l for l in out.getvalue().splitlines() if l.strip()]
    return lines + _lines(value)


def _lines(v):
    if v is None:
        return []
    kind = type(v).__name__
    if kind == "DataFrame":
        v = v.to_dict("records")
    elif kind in ("Series", "Index", "ndarray"):
        v = v.tolist()
    if isinstance(v, dict):
        return [" | ".join(x for y in v.values() for x in _lines(y))]
    if isinstance(v, (list, tuple, set)) or type(v).__name__ in ("ResultSet", "dict_values", "dict_keys"):
        return [x for y in v for x in (_lines(y) if not isinstance(y, (list, tuple)) else [" | ".join(_lines(y))])]
    return [str(getattr(v, "text", v)).replace("\n", " ")]


def _norm(s):
    return " ".join(re.findall(r"\w+", str(s).lower()))


def truths(boot):
    """Task -> its answer as lines, read with our own soup."""
    f, soup = boot
    table = {k: [[c for c in r.find_all("td")] for r in soup(PAGES[k]).find_all("table")[-1].find_all("tr")[1:]] for k in ("scholar", "index")}
    first = lambda k, kind, word: next(t for t in soup(PAGES[k]).find_all(kind) if word.lower() in t.text.lower())
    out = {"names": [r[1].text for r in table["scholar"]],
           "one_value": [next(r[2].text for r in table["scholar"] if r[1].text == "Science")],
           "filter": [r[1].text for r in table["scholar"] if int(r[3].text) > 700],
           "count": [str(len(table["index"]))], "addresses": [r[2].find("a")["href"] for r in table["index"][:5]],
           "follow": [soup(table["index"][0][3].find("a")).text], "lookup": [next(r[1].text for r in table["index"] if r[0].text == "The Lancet")],
           "paragraph": [first("nature", "p", "weekly").text], "headings": [h.text for h in soup(PAGES["nature"]).find_all("h2")],
           "website": [first("lancet", "a", "Official website")["href"]],
           "links": [a.text for a in soup(PAGES["meetings"]).find_all("a") if "Symposium" in a.text],
           "count_links": [str(len([a for a in soup(PAGES["meetings"]).find_all("a") if "Workshop" in a.text]))],
           # small letters found too: as right an answer to the same words
           "count_links_any": [str(len([a for a in soup(PAGES["meetings"]).find_all("a") if "workshop" in a.text.lower()]))]}
    assert all(out.values()) and len(out["names"]) == 100 and 3 < len(out["filter"]) < 60, {k: len(v) for k, v in out.items()}
    return out


def right(key, lines, truth):
    """The answer is there, and nothing that is not: a cell that prints the whole table has not answered."""
    got, want = [_norm(x) for x in lines if _norm(x)], [_norm(x) for x in truth if _norm(x)]
    if not got:
        return False
    if len(want) == 1:
        joined = " ".join(got)
        if key in ("follow", "paragraph", "lookup"):  # long words: their opening, wherever the cell cut them
            return want[0][:60] in joined and len(joined) < len(want[0]) * 1.5 + 200
        return bool(re.search(r"(?<!\w)%s(?!\w)" % re.escape(want[0]), joined)) and len(joined) < len(want[0]) + 40
    if len(got) == 1 and len(want) > 1:  # a list printed on one line
        return all(w in got[0] for w in want) and len(got[0]) < sum(map(len, want)) * 1.3 + 40
    if key == "headings":  # h2 alone, or with h1 and h3
        return set(want) <= set(got) and len(got) < 6 * len(want)
    return all(any(w in g for g in got) for w in want) and len(got) <= len(want) * 1.1 + 1


def score(design, rows):
    """Each reply run in this process against the saved pages; one JSON line each, so a hang is seen from outside."""
    boot = _boot()
    ns, truth, page_of = names(design, boot), truths(boot), {t[0]: t[1] for t in TASKS}
    held = {}
    for page in PAGES:  # each cell finds what the notebook's opening cell left, and no other page's
        held[page] = {k: v for k, v in ns.items() if k not in PAGES}
        exec(opening(design, page), held[page])
    print(json.dumps("ready"), flush=True)
    for i, (key, reply) in rows:
        code = code_of(reply)
        why, lines = unsafe(code), []
        if not why:
            try:
                lines = shown(code, dict(held[page_of[key]]))
                why = "" if any(right(key, lines, truth[k]) for k in (key, key + "_any") if k in truth) else "wrong answer" if lines else "shows nothing"
            except Exception as e:  # noqa: BLE001 -- a reply may fail in any way
                why = "%s: %s" % (type(e).__name__, str(e)[:120])
        print(json.dumps({"i": i, "right": not why, "why": why, "shows": " / ".join(lines)[:160]}), flush=True)


def score_apart(design, rows, patience=20):
    """`score` in a process of its own, begun again past a reply that hangs."""
    import threading
    left, out = list(enumerate(rows)), {}
    while left:
        p = subprocess.Popen([sys.executable, "-X", "utf8", "-m", __name__ if __name__ != "__main__" else "domvec.analytics.cell_designs", "--score", design],
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf-8")
        p.stdin.write(json.dumps(left)); p.stdin.close()
        ready, n = False, 0
        while n < len(left):
            t = threading.Timer(patience * (1 if ready else 3), p.kill); t.start()
            line = p.stdout.readline(); t.cancel()
            if not line:
                break
            got = json.loads(line)
            if got == "ready":
                ready = True
                continue
            out[got["i"]] = got; n += 1
        p.kill(); p.wait()
        if not ready:
            raise RuntimeError("the %s names did not load; is the sidecar up on 8797?" % design)
        if n < len(left):
            out[left[n][0]] = {"i": left[n][0], "right": False, "why": "did not finish", "shows": ""}
            n += 1
        left = left[n:]
    return [out[i] for i in range(len(rows))]


def check():
    """Null and planted arms: each design's own right answers score 12 of 12, and the wrong ones 0."""
    from concurrent.futures import ThreadPoolExecutor
    wrong = ["1 / 0", "x = 7", "'Nature'", "import os\nos.listdir()"]

    def one(d):
        gold = score_apart(d, [(t[0], g) for t, g in zip(TASKS, GOLD[d], strict=True)])
        bad = score_apart(d, [(t[0], w) for t in TASKS for w in wrong])
        swapped = score_apart(d, [(t[0], g) for t, g in zip(TASKS, GOLD[d][1:] + GOLD[d][:1])])  # the next task's answer
        return d, [(TASKS[g["i"]][0], g["why"], g["shows"]) for g in gold if not g["right"]], sum(b["right"] for b in bad), sum(s["right"] for s in swapped)
    with ThreadPoolExecutor(3) as pool:
        got = list(pool.map(one, DESIGNS))
    for d, missed, bad, swapped in got:
        print("%-6s right answers %2d of 12, wrong ones %d of 48, another task's %d of 12 %s" % (d, 12 - len(missed), bad, swapped, missed or ""))
    return all(not m and not b and not s for _, m, b, s in got)


# -- the models --------------------------------------------------------------------------------------------------------

def notebook(design, page, comment, once=False):
    """What the model carries on from: the note's text, ending at the reader's comment."""
    cell = "```python\n%s\n```\n%s\n\n"
    return (cell % (ONCE[design], "https://example.org/cakes/recipe") if once else "") + cell % (opening(design, page), SHOWED[page]) + "```python\n# %s\n" % comment


def write(role, layers):
    """Every design's replies from one local model at temperature 0, as plain continuation: no chat form, no instruction."""
    from llama_cpp import Llama
    from .. import models
    path = models.find(models.ROLES[role]["file"] if role in models.ROLES else role)
    llm = Llama(model_path=str(path), n_ctx=2048, n_gpu_layers=layers, n_threads=4, verbose=False, seed=0)
    out = {"model": path.name, "designs": {}}
    for arm in [d + " " + how for how in ("cold", "once") for d in DESIGNS] + ["free cold"]:
        d, how = arm.split()
        rows, t0 = [], time.time()
        for key, page, *said in TASKS:
            for comment in said:
                got = llm.create_completion(notebook(d, page, comment, how == "once"), max_tokens=160, temperature=0.0, stop=["```", "\n\n\n"])
                rows.append({"key": key, "comment": comment, "reply": got["choices"][0]["text"], "tokens": got["usage"]["completion_tokens"]})
        out["designs"][arm] = {"rows": rows, "seconds": round(time.time() - t0, 1)}
        print("%s %s: %d replies in %.0f s" % (path.name[:24], arm, len(rows), time.time() - t0), flush=True)
    llm.close()
    return out


def grade(file):
    from concurrent.futures import ThreadPoolExecutor
    out = json.loads(file.read_text(encoding="utf-8"))
    with ThreadPoolExecutor(3) as pool:
        got = pool.map(lambda d: (d, score_apart(d.split()[0], [(r["key"], r["reply"]) for r in out["designs"][d]["rows"]])),
                       [d for d in out["designs"] if not d.startswith("free")])
        for d, scored in got:
            for r, s in zip(out["designs"][d]["rows"], scored, strict=True):
                r.update(right=s["right"], why=s["why"], shows=s["shows"])
    file.write_text(json.dumps(out, indent=1, ensure_ascii=False), encoding="utf-8")


def jev(layers):
    """JEV chooses, both ways, among the eight asks of one design: the words for a code, the code for the words."""
    from llama_cpp import Llama
    from .. import models
    path = models.find(models.ROLES["jev"]["file"])
    llm = Llama(str(path), n_ctx=2048, n_gpu_layers=layers, n_threads=4, logits_all=False, verbose=False)
    out = {"model": path.name, "designs": {}}
    for i, d in enumerate(DESIGNS):
        rows, t0 = [], time.time()
        for w in ("Price", "Harbour", "Water"):
            words = {k: v[0].format(w=w) for k, v in ASKS.items()}
            code = {k: v[i + 1].replace("{w}", w) for k, v in ASKS.items()}
            for way, state, options in (("read", code, words), ("pick", words, code)):
                for k in ASKS:
                    same = {j for j in ASKS if options[j] == options[k]}
                    got = models.run_jev(state[k], {"q": {"type": "choice", "instructions": "Which says the same?",
                                                          "criteria": {options[j]: "" for j in ASKS}}}, llm=llm).value["answers"]["q"]
                    rows.append({"key": k, "way": way, "word": w, "right": got["choice"] in {options[j] for j in same}, "choice": got["choice"], "confidence": got["confidence"]})
        out["designs"][d] = {"rows": rows, "seconds": round(time.time() - t0, 1)}
        print("jev %s: %d of %d, %.0f s" % (d, sum(r["right"] for r in rows), len(rows), time.time() - t0), flush=True)
    llm.close()
    return out


def reached(reply):
    """The names a reply reaches for on what the notebook holds: `.find_all`, `["Publication"]`, `links(`."""
    try:
        tree = ast.parse(code_of(reply))
    except SyntaxError:
        return []
    out = ["." + n.attr + ("(" if any(isinstance(c, ast.Call) and c.func is n for c in ast.walk(tree)) else "") for n in ast.walk(tree) if isinstance(n, ast.Attribute)]
    return out + ['["%s"]' % n.slice.value for n in ast.walk(tree) if isinstance(n, ast.Subscript) and isinstance(n.slice, ast.Constant) and isinstance(n.slice.value, str)]


def report():
    from collections import Counter
    got = [json.loads(p.read_text(encoding="utf-8")) for p in sorted(OUT.glob("*.json")) if p.stem != "jev"]
    width = "%-34s" + "%8s" * len(DESIGNS)
    n = lambda g, arm, key=None: sum(r["right"] for r in g["designs"][arm]["rows"] if key in (None, r["key"]))
    for how in ("cold", "once"):
        print(width % ("writes it right, of 24: " + how, *DESIGNS))
        for g in got:
            print(width % (g["model"][:32], *(n(g, d + " " + how) for d in DESIGNS)))
        print(width % ("all, of %d" % (24 * len(got)), *(sum(n(g, d + " " + how) for g in got) for d in DESIGNS)), end="\n\n")
    print(width % ("by task, cold and once, of %d" % (4 * len(got)), *DESIGNS))
    for key, *_ in TASKS:
        print(width % (key, *(sum(n(g, d + " " + how, key) for g in got for how in ("cold", "once")) for d in DESIGNS)))
    if (OUT / "jev.json").exists():
        g = json.loads((OUT / "jev.json").read_text(encoding="utf-8"))
        print()
        for way in ("read", "pick"):
            print(width % ("JEV %ss it right, of 24" % way, *(sum(r["right"] for r in g["designs"][d]["rows"] if r["way"] == way) for d in DESIGNS)))
    print("\nwith no library named, what the models reach for:")
    for key, *_ in TASKS:
        c = Counter(x for g in got for r in g["designs"]["free cold"]["rows"] if r["key"] == key for x in set(reached(r["reply"])))
        print("  %-12s %s" % (key, "  ".join("%s %d" % x for x in c.most_common(7))))


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--model", help="a role (chat, code, coder) or a model file's name")
    ap.add_argument("--layers", type=int, default=-1, help="layers on the GPU; all by default")
    ap.add_argument("--grade", action="store_true", help="score the kept replies again, no model")
    ap.add_argument("--jev", action="store_true")
    ap.add_argument("--report", action="store_true")
    ap.add_argument("--score", help=argparse.SUPPRESS)
    a = ap.parse_args(argv)
    if a.score:
        score(a.score, json.load(sys.stdin))
        return 0
    if a.check:
        return 0 if check() else 1
    OUT.mkdir(parents=True, exist_ok=True)
    if a.model or a.jev:
        got = jev(a.layers) if a.jev else write(a.model, a.layers)
        file = OUT / ("jev.json" if a.jev else re.sub(r"\W+", "-", a.model) + ".json")
        file.write_text(json.dumps(got, indent=1, ensure_ascii=False), encoding="utf-8")
        if a.model:
            grade(file)
    if a.grade:
        for file in OUT.glob("*.json"):
            if file.stem != "jev":
                grade(file)
    report()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
