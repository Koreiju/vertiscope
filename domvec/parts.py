"""One structure, many ways in (PLUGIN_GOAL 320, items 7 and 8): a page's things by the words on them.

    page.links["Trie"]   page["Trie"]   page.trie   page.find("Trie")   page.find(xpath="//a[.='Trie']")

all give the same element of the page's trie, with the same address. Nothing here holds a page's words itself: a name is
matched against the trie's own lines each time a page is read."""

from __future__ import annotations

import keyword
import re
from typing import Any, List

from . import fence_api as _f


def slug(words: Any) -> str:
    """Words as a Python name: "Acta Andina" is acta_andina."""
    s = re.sub(r"\W+", "_", _f._bare(_f._plain(str(words)))).strip("_")[:60].rstrip("_")
    return "_" + s if s[:1].isdigit() else s + "_" if keyword.iskeyword(s) else s


def at(names: List[str], want: str, dotted: bool = False):
    """Which of some names is meant: said exactly, then beginning with it, then holding it. A dot has to be exact."""
    if dotted:
        return next((i for i, n in enumerate(names) if slug(n) == want), None)
    want, have = _f._bare(want), [_f._bare(n) for n in names]
    for fits in (str.__eq__, str.startswith, str.__contains__):
        i = next((i for i, n in enumerate(have) if want and n and fits(n, want)), None)
        if i is not None:
            return i
    return next((i for i, n in enumerate(names) if slug(n) == slug(want)), None)


class Parts(list):
    """Things of one kind, in page order: by number, or by the words on them, in brackets or after a dot."""

    def __init__(self, items, names, what, by_name=None):
        super().__init__(items)
        self.by_name = by_name or (lambda t: t)  # a heading asked for as a section is what stands under it
        self.names, self.what = [" ".join(str(n).split()) for n in names], what

    def __getitem__(self, k):
        if not isinstance(k, str):
            return super().__getitem__(k)
        i = at(self.names, k)
        if i is None:
            raise KeyError("no %s says %r; there are: %s" % (self.what, k, "; ".join(n[:40] for n in self.names[:12]) or "none"))
        return self.nth(i)

    def nth(self, i):
        return self.by_name(super().__getitem__(i))

    def __call__(self, words):
        """Those that say so: page.headings("stollen")."""
        return [self.nth(i) for i, n in enumerate(self.names) if _f._bare(words) in _f._bare(n)]

    def __setitem__(self, k, value):
        if isinstance(k, str):
            self[k].fill(value)
        else:
            super().__setitem__(k, value)

    def __getattr__(self, name):
        i = None if name.startswith("__") else at(self.names, name, True)
        if i is None:
            raise AttributeError("no %s is called %s" % (self.what, name))
        return self.nth(i)

    def __contains__(self, x):
        return at(self.names, x) is not None if isinstance(x, str) else super().__contains__(x)

    def __dir__(self):
        return [*super().__dir__(), *(s for s in map(slug, self.names) if s)]


class Rows(list):
    """Rows of a table: by number, or one column of them by its name."""

    def __getitem__(self, k):
        return Column([r[k] for r in self], self) if isinstance(k, str) else super().__getitem__(k)

    def where(self, column=None, value=None, **named):
        """The rows that say so: where(Country="Peru")."""
        out = self
        for name, want in [*([(column, value)] if column else []), *named.items()]:
            cells = [(r, r[name]) for r in out]
            if isinstance(want, str):
                same = [r for r, c in cells if _f._bare(c.text) == _f._bare(want)]
                out = same or [r for r, c in cells if _f._bare(want) in _f._bare(c.text)]
            elif isinstance(want, (int, float)):
                out = [r for r, c in cells if re.search(r"\d", c.text) and _f._number(c) == want]
            elif callable(want):
                out = [r for r, c in cells if re.search(r"\d|\w", c.text) and want(c)]
            else:
                out = [r for r, c in cells if _f._hit(want, c.text)]
        return Rows(out)

    def open(self, words=""):
        """The page a link in them leads to."""
        link = next((a for r in self for a in r.find_all("a") if _f._bare(words) in _f._bare(a.text)), None)
        if link is None:
            raise LookupError("no link in these rows says %r" % words)
        return link.open()

    def __getattr__(self, name):
        table = self[0].find_parent("table") if self and not name.startswith("_") else None
        if table is None or at(table.columns, name, True) is None:
            raise AttributeError("no column is called %s" % name)
        return self[name]


class Column(list):
    """One column's cells: by number; a value in it, in brackets or after a dot, is the rows that say it."""

    def __init__(self, cells, rows):
        super().__init__(cells)
        self.rows = rows

    def __getitem__(self, k):
        if not isinstance(k, str):
            return super().__getitem__(k)
        got = Rows(r for r, c in zip(self.rows, self) if _f._bare(c.text) == _f._bare(k))
        if not got:
            raise KeyError("no cell here says %r; there are: %s" % (k, "; ".join(list(dict.fromkeys(c.text[:40] for c in self))[:12])))
        return got

    def __getattr__(self, name):
        got = Rows() if name.startswith("_") else Rows(r for r, c in zip(self.rows, self) if slug(c.text) == name)
        if not got:
            raise AttributeError("no cell here is called %s" % name)
        return got

    def __dir__(self):
        return [*super().__dir__(), *(s for s in dict.fromkeys(slug(c.text) for c in self) if s)]


def _controls(page, field: bool):
    out, names = [], []
    for t in [page, *page.descendants]:
        for l in t.lines:
            text = str(l.get("text") or "")
            said = " ".join(_f._plain(text).split())
            if l.get("control") and said and ("[ ]" in text) == field and (field or not _f._LINK.search(text)):
                out.append(t); names.append(said)
                break
    return Parts(out, names, "field" if field else "button")


def of(page, kind: str) -> Parts:
    """A page's links, fields, buttons, headings, sections, tables, ..., read once."""
    kept = page.__dict__.setdefault("_parts", {})
    if kind not in kept:
        if kind in ("fields", "buttons"):
            kept[kind] = _controls(page, kind == "fields")
        else:
            tags = [t for t in page.find_all(_f._KINDS[kind]) if kind != "links" or t.get("href")]   # one that leads nowhere is no link
            names = [t.text for t in tags]
            kept[kind] = Parts(tags, names, kind[:-1], _f._Section if kind == "sections" else None)
    return kept[kind]


ORDER = ("fields", "buttons", "sections", "links")  # a page's word is first what one can act on


def named(page, words: str, dotted: bool = False):
    """The one thing on a page that says so, of any kind; None if none does."""
    kinds = [of(page, k) for k in ORDER]
    for exact in (True, False):
        for have in kinds:
            i = at(have.names, words, True) if dotted else next((i for i, n in enumerate(have.names) if _f._bare(n) == _f._bare(words)), None) if exact else at(have.names, words)
            if i is not None:
                return have.nth(i)
        if dotted:
            return None
    return None


# -- XPath and CSS, by the engines people know ---------------------------------------------------------------------------

def _tree(page):
    """The page as an XML tree whose every element knows which Tag it is."""
    if "_xml" not in page.__dict__:
        from lxml import etree
        tags = []

        def grow(tag, up):
            name = tag.name if re.fullmatch(r"[A-Za-z][\w.-]*", tag.name) else "div"
            el = etree.Element(name) if up is None else etree.SubElement(up, name)
            el.set("tag-n", str(len(tags)))
            tags.append(tag)
            for k, v in tag.attrs.items():
                el.set(k, re.sub(r"[\x00-\x08\x0b-\x1f]", "", str(v)))
            kids = tag.children
            if not kids:
                el.text = re.sub(r"[\x00-\x08\x0b-\x1f]", "", tag.text)
            else:
                el.text = re.sub(r"[\x00-\x08\x0b-\x1f]", "", tag.string or "") if not any(c.text in (tag.string or "") and c.text for c in kids) else ""
            for c in kids:
                grow(c, el)
            return el
        page._xml = grow(page, None), tags
    return page._xml


def by_xpath(tag, path: str) -> list:
    """Elements an XPath finds; an address of the page's own trie is one."""
    page = tag.page
    if tag is page and path in page._tags and path != page.xpath:
        return [page._tags[path]]
    root, tags = _tree(page)
    here = root if tag is page else next((e for e in root.iter() if tags[int(e.get("tag-n"))] is tag), root)
    got = here.xpath(path)
    return [tags[int(e.get("tag-n"))] for e in got if hasattr(e, "get")] if isinstance(got, list) else []


def by_css(tag, selector: str) -> list:
    """Elements a CSS selector finds. The trie keeps no classes or ids; tags, places and links' addresses it does."""
    import bs4
    import soupsieve
    from lxml import etree
    page = tag.page
    root, tags = _tree(page)
    if "_bs" not in page.__dict__:
        page._bs = bs4.BeautifulSoup(etree.tostring(root, encoding="unicode"), "html.parser")
    within = page._bs if tag is page else page._bs.find(attrs={"tag-n": str(next(i for i, t in enumerate(tags) if t is tag))})
    return [tags[int(e["tag-n"])] for e in soupsieve.select(selector.replace(":contains(", ":-soup-contains("), within)]


# -- a class as a template -----------------------------------------------------------------------------------------------

def _as_type(cell, kind):
    if cell is None:
        return None
    kind = {"int": int, "float": float, "str": str}.get(kind, kind)
    if kind in (int, float):
        try:
            return kind(_f._number(cell))
        except ValueError:
            return None
    return cell if isinstance(kind, type) and issubclass(kind, _f.Tag) else " ".join(cell.text.split())


def _make(cls, values):
    import dataclasses
    if dataclasses.is_dataclass(cls):
        return cls(**values)
    one = cls.__new__(cls)
    for k, v in values.items():
        setattr(one, k, v)
    return one


def read(tag, cls) -> list:
    """The page's rows as objects of a class: each typed field is the column of its name."""
    fields = {n: t for n, t in getattr(cls, "__annotations__", {}).items()}
    if not fields:
        raise TypeError("%s names no typed fields: write  name: str  under it" % cls.__name__)
    tables = [tag] if tag.name == "table" else tag.find_all("table")
    fits = [(sum(t._column(n) is not None for n in fields), t) for t in tables if t.columns]
    n, table = max(fits, key=lambda x: x[0], default=(0, None))
    if n:
        put = {f: table._column(f) for f in fields}
        cells = [r._cells() for r in table.rows]
        return [_make(cls, {f: _as_type(c[put[f]] if put[f] is not None and put[f] < len(c) else None, t) for f, t in fields.items()}) for c in cells]
    boxes = []  # a box of names and values describes one thing
    for t in tables:
        pairs = {slug(c[0].text): c[1] for c in (r._cells() for r in t._head()[0]) if len(c) == 2}
        got = {f: next((v for k, v in pairs.items() if f in (k, slug(k)) or f in k), None) for f in fields}
        boxes.append((sum(v is not None for v in got.values()), got))
    n, got = max(boxes, key=lambda x: x[0], default=(0, None))
    if not n:
        raise LookupError("no table here has a column called %s; there are: %s" % (", ".join(fields), "; ".join(", ".join(c for c in t.columns if c)[:80] for t in tables[:4]) or "no tables"))
    return [_make(cls, {f: _as_type(v, fields[f]) for f, v in got.items()})]


class Did(dict):
    """What a step gave back, and the browser it was done in: site.search("Peru").table goes on from there."""

    def __init__(self, got, browser):
        super().__init__(got)
        self._browser = browser

    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)
        return getattr(self._browser, name)
