"""Help while a cell is being written (PLUGIN_GOAL 320): an outline of what a name holds, and a hook where a choice exists.

The model types on. After each piece `hook` looks at the cell so far: a name or a quoted label that the page or the
library does not have is a decision point. It gives the few that do exist, each with a few words; someone chooses (the
closest, the model itself, JEV, a reader), the choice is written in place of the miss, and the model goes on from there.
Everything offered is read from the page's trie or from the library's own docstrings. Nothing is pressed, typed or saved
to find out: only reading calls are followed (`READS`)."""

from __future__ import annotations

import ast
import difflib
import functools
import inspect
import re
import sys
from collections import Counter
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

from . import fence_api as _f

#: Calls that only read, so a half-written cell may be followed through them.
READS = {"find", "find_all", "find_next", "find_parent", "section", "open", "soup", "get", "get_text", "text", "strip", "lower", "upper", "split",
         "replace", "len", "sorted", "list", "str", "int", "enumerate", "zip"}
FEW = 8  # few and different beats many and alike (note, 2026-12-23)
_HEAD = r"h[1-6]"


@dataclass
class Choice:
    start: int  # the span of the cell that a choice replaces
    end: int
    said: str
    what: str  # "heading", "field", ...: for the question
    options: Dict[str, str] = field(default_factory=dict)  # the code to write -> a few words on it
    words: Dict[str, str] = field(default_factory=dict)  # the code to write -> the words it is matched by


def _strings(line: str):
    """Closed quoted strings of a line, as (start, end) with their quotes; a comment ends the line."""
    out, at, quote = [], 0, ""
    for i, c in enumerate(line):
        if quote:
            if c == quote and line[i - 1] != "\\":
                out.append((at, i + 1)); quote = ""
        elif c in "\"'":
            at, quote = i, c
        elif c == "#":
            break
    return out, bool(quote)


def open_at(cell: str) -> int:
    """Where the string or the name still being typed begins; the end of the cell if none is. All before it has been looked at."""
    line = cell.rsplit("\n", 1)[-1]
    spans, unclosed = _strings(line)
    if unclosed:
        end = spans[-1][1] if spans else 0
        return len(cell) - len(line) + end + min(i for i in (line[end:].find(q) for q in "\"'") if i >= 0)
    if spans and spans[-1][1] == len(line):  # just closed: what comes next may tell what it was
        return len(cell) - len(line) + spans[-1][0]
    m = re.search(r"(?:\.|[(,]\s*)\w*$", line)
    return len(cell) - len(line) + m.start() if m else len(cell)


def _before(text: str) -> str:
    """The expression that ends `text`: names, dots, and balanced brackets, read backwards."""
    i, depth, quote = len(text), 0, ""
    while i:
        c = text[i - 1]
        if quote:
            quote = "" if c == quote else quote
        elif c in "\"'" and depth:
            quote = c
        elif c in ")]":
            depth += 1
        elif c in "([":
            if not depth:
                break
            depth -= 1
        elif not depth and not (c.isalnum() or c in "_."):
            break
        i -= 1
    return text[i:].strip()


def _reads_only(tree) -> bool:
    for n in ast.walk(tree):
        if isinstance(n, ast.Call) and ast.unparse(n.func) == "ego.open":   # another notebook: its names are read, none is asked for
            continue
        if isinstance(n, ast.Call) and (n.func.attr if isinstance(n.func, ast.Attribute) else getattr(n.func, "id", "")) not in READS:
            return False
        if isinstance(n, (ast.Import, ast.ImportFrom, ast.While, ast.With, ast.Delete, ast.FunctionDef, ast.ClassDef)):
            return False
    return True


def _loaded(line) -> bool:
    """An import that starts nothing new: a module already in use, or one of Python's own."""
    mods = [a.name for a in line.names] if isinstance(line, ast.Import) else [line.module or ""] if isinstance(line, ast.ImportFrom) and not line.level else []
    return bool(mods) and all(m in sys.modules or m.split(".")[0] in sys.stdlib_module_names - {"antigravity", "this"} for m in mods)


def value(expr: str, cell: str, names: Dict[str, Any]) -> Any:
    """What an expression of a half-written cell holds, by reading only; None when that cannot be told."""
    names, inside = dict(names), False
    for line in cell.split("\n")[:-1]:  # what the lines above it named
        inside = line.startswith("def ") or inside and not line[:1].strip()
        own = re.match(r"\s+(\w+)\s*=[^=]", line) if inside else None
        if own:   # a function's own name is not the note's, though what it holds cannot be told: page = soup(address)
            names.pop(own[1], None)
        try:
            tree = ast.parse(line)
            if tree.body and (isinstance(tree.body[0], ast.Assign) and _reads_only(tree) or _loaded(tree.body[0])):
                exec(compile(tree, "cell", "exec"), names)
        except Exception:  # noqa: BLE001 -- a half-written line names nothing yet
            continue
    try:
        tree = ast.parse(expr, mode="eval")
        for n in {n.id for n in ast.walk(tree) if isinstance(n, ast.Name)} - set(names):
            over = re.search(r"\bfor\s+%s\s+in\s+(.+?)(?::|\]|\bif\b|\n|$)" % re.escape(n), cell)
            first = value(over.group(1).strip(), "", names) if over else None
            if first is not None:
                names[n] = next(iter(first), None)
        return eval(compile(tree, "cell", "eval"), names) if _reads_only(tree) else None
    except Exception:  # noqa: BLE001
        return None


def outline(x, budget: int = 150) -> str:
    """What a page, a browser or a table holds, by the names a cell can use: what a name alone on a line shows."""
    from . import tokens
    if isinstance(x, _f.Tag) and x.name == "table":
        named = x._row_names   # said to be asked for in brackets: "20 rows; columns: none" hid what table["Publisher"] gives (328)
        return "" if not x.rows else '%d rows, each by its name in brackets: %s' % (len(x.rows), ", ".join('["%s"]' % w for w in named[:12]) + (", … %d in all" % len(named) if len(named) > 12 else "")) if named else (
            "%d rows; columns: %s" % (len(x.rows), ", ".join(c for c in x.columns if c) or "none"))
    page = _page(x) if isinstance(x, (_f.Page, _f._NamedBrowser)) else None
    if page is None:
        return ""
    own = [l for lines in page._own.values() for l in lines]
    title = next((t.text for t in page.find_all("h1")), "")
    names = lambda tags: list(dict.fromkeys(w for w in (" ".join(t.text.split()) for t in tags) if len(w) > 2))
    pressed = _labels(page, False)
    sizes = [t.name for t in page.descendants if re.fullmatch(_HEAD, t.name)]   # which size they are cannot be guessed: 69 recipes were h3
    parts = [("headings (%s)" % ", ".join("%d %s" % (sizes.count(k), k) for k in sorted(set(sizes))), names(root_heads(page))), ("fields", [w for w in _labels(page, True) if len(w) > 2 and not w.startswith("=")]),
             ("buttons", [w for w, d in pressed.items() if d == "a button" and len(w) > 2]),
             ("links", _content_links(page, title, own))]
    tables = page.find_all("table")
    cut = lambda w: w if len(w) <= 40 else w[:39].rstrip() + "…"
    for most in (8, 6, 4, 3, 2):  # the most that fits
        some = lambda have: ", ".join(map(cut, have[:most])) + (", … %d in all" % len(have) if len(have) > most else "")
        lines = ["%s: %s" % (k, some(v)) for k, v in parts if v]
        if tables:
            # a box of names and values has no columns: "columns: none" hid what page.find("table")["Publisher"] gives
            lines.append("tables: %d; %s" % (len(tables), " | ".join("columns: " + some([c for c in t.columns if c]) if any(t.columns) else "rows by name: " + some(t._row_names) if t._row_names else "columns: none" for i, t in enumerate(tables[:3]) if not i or any(t.columns))))
        out = "\n".join(lines)
        if tokens.count(out) <= budget:
            break
    return out


def short(x, most: int = 60) -> str:
    """What a name holds, in a few words, to stand beside the line that made it (328). "" for what its line says already: a
    function, a model, a module."""
    cut = lambda s, n=most: s if len(s) <= n else s[:n - 1].rstrip() + "…"
    words = lambda s, n=most: '"%s"' % cut(" ".join(str(s).split()), n)
    if x is None:
        return "nothing"
    if isinstance(x, (bool, int, float)):
        return repr(x)
    if isinstance(x, str):
        return words(x) if x.strip() else "no words"
    if isinstance(x, _f._NamedBrowser):
        page = _page(x)
        return "open at " + words(page.title) if page is not None else "nothing open yet"
    if isinstance(x, _f.Page):
        return words(x.title or x.url)
    if isinstance(x, _f.Tag):
        return cut("%d rows: %s" % (len(x.rows), ", ".join(filter(None, x.columns)) or ", ".join(x._row_names[:8]))).rstrip(": ") if x.name == "table" and x.rows else words(x.text.strip("| ").replace(" | ", ", ") if x.name == "tr" else x.text) if x.text.strip() else "a %s without words" % x.name
    if isinstance(x, dict):
        return cut("%d: %s" % (len(x), ", ".join(map(str, list(x)[:8])))) if x else "empty"
    if isinstance(x, (list, tuple, set)):
        some = list(x)[:4]
        if some and all(isinstance(r, dict) for r in some):
            return cut("%d rows: %s" % (len(x), ", ".join(map(str, some[0]))))
        return cut("%d: %s" % (len(x), ", ".join(filter(None, (short(r, 24) for r in some))))).rstrip(": ") if some else "empty"
    return ""


#: What may be typed after a dot and then stands around the value (328, "endings after a dot"): the line it makes, a few words on
#: it. {x}: the value, {one}: a name for one of them. For the person's hands: in 3,980 stored cells the small models needed one 6 times.
ENDINGS = {"for": ("for {one} in {x}:\n    ", "go through them"), "each": ("[{one} for {one} in {x}]", "a list, one thing from each"),
           "if": ("if {x}:\n    ", "only when there is something"), "len": ("len({x})", "how many"), "print": ("print({x})", "show it")}


def endings(before: str, expr: str, on: Any) -> Dict[str, List[str]]:
    """The endings that fit `expr` after `before`, the line up to it: ending -> [the code, a few words]."""
    from . import parts
    many = isinstance(on, (list, tuple, set, dict, parts.Column, parts.Parts))
    fits = [k for k in ENDINGS if (many or k in ("if", "print") or k == "len" and isinstance(on, str)) and (k not in ("for", "if") or not before.strip())]
    last = (re.findall(r"[A-Za-z_]\w*", expr) or [""])[-1]
    one = last[:-3] + "y" if last.endswith("ies") else last[:-2] if re.search(r"([xz]|ch|sh|ss)es$", last) else last[:-1] if re.search(r"..[^s]s$", last) else "one"
    return {k: [ENDINGS[k][0].replace("{one}", one).replace("{x}", expr), ENDINGS[k][1]] for k in fits}


def _content_links(page, title, own):
    """Its links, those that stand after its title first: a site's menu comes before it, and says little about the page. Where the
    menus are named as such (nav, header), theirs come last wherever they stand."""
    out, past = {}, not title
    named = lambda l: bool(re.search(r"/(?:nav|header|footer)\b", str(l.get("key") or "").partition("|")[2]))
    some = any(not named(l) and _f._LINK.search(str(l.get("text") or "")) for l in own)
    for l in own:
        text = str(l.get("text") or "")
        past = past or bool(title) and _f._bare(_f._plain(text)) == _f._bare(title)
        for w, _ in _f._LINK.findall(text):
            w = " ".join(w.split())
            if len(w) > 2 and not re.fullmatch(r"\[? ?\w{1,3} ?\]?|https?://\S+", w):   # a footnote's mark, a picture's address
                out[w] = out.get(w, False) or past and not (some and named(l))
    return sorted(out, key=lambda w: not out[w])


#: Words of a comment that name a kind of thing, an order or an act, and so point at no one place on a page (321).
_PLAIN = set("""a an the and or of on in at to into for from with by as is are was were be been it its this that these those they their them there here what which who whose whom
when where how many much does do did has have had not no all any each every some one ones two three four five six seven eight nine ten first second third last next previous other than then
over under above below after before between about page pages site website web heading headings section sections paragraph paragraphs link links address addresses table tables row rows column
columns cell cells list lists item items text texts word words name names named title titles picture pictures image images button buttons field fields box boxes result results number numbers
show shows print get give find count read open go follow press click type search put write save keep note say says said mention mentions mentioned call calls called tell tells
h1 h2 h3 h4 h5 h6 out up only own small large article articles right left after word contains according ask asks check see use let pick choose send pass look grab pull gather collect""".split())
_KINDS = ("p", "li", "a", "td", "th")
_NUMBERS = "two three four five six seven eight nine ten eleven twelve".split()
_NUMBER = re.compile(r"\b(?:%s)\b" % "|".join(_NUMBERS), re.I)
#: What a comment calls a thing, and the elements that are one: those come first.
_CALLED = [(r"paragraphs?|text about", ("p",)), (r"list items?", ("li",)), (r"links?|address(es)?|go to|open|follow", ("a", "button")), (r"headings?|h[1-6]", ("h1", "h2", "h3", "h4", "h5", "h6")),
           (r"under|section", ("h1", "h2", "h3", "h4", "h5", "h6")), (r"buttons?|press|click|show|hide", ("button", "a")), (r"type|box|field|search", ("field",))]


def said(comment: str, x: Any, most: int = 2) -> Dict[str, list]:
    """The comment's own words that stand on the page, longest first, and where: [(kind, its label)] with the kinds column,
    field, button, value (label: its column), or a tag (label: "" or the whole heading). Read from the page alone."""
    page = _page(x) if isinstance(x, (_f.Page, _f._NamedBrowser)) else None
    table = x if getattr(x, "name", "") == "table" else None
    if page is None and table is None:
        return {}
    words = [(m.group(0), m.start(), m.end()) for m in re.finditer(r"[^\s,;:?!()\"]+", comment)]
    called = [(m.start(), k) for says, k in _CALLED for m in re.finditer(r"\b(%s)\b" % says, comment, re.I)]
    spots = []  # (kind, label, words as they are compared)
    if table is not None:
        spots += [("column", c, _f._bare(c)) for c in table.columns if c]
        heads = table.columns
        for row in table.rows:
            cells = [c for c in row.children if getattr(c, "name", "") in ("td", "th")]
            spots += [("value", heads[i] if len(heads) == len(cells) else "", _f._bare(c.text)) for i, c in enumerate(cells)]
    else:
        site = isinstance(x, _f._NamedBrowser)
        spots += [("field" if field else "button", w, _f._bare(w)) for field in ((True, False) if site else ()) for w, d in _labels(page, field).items() if d != "a link"]
        for e in page.descendants:
            if re.fullmatch(_HEAD, e.name) or e.name in _KINDS:
                spots.append((e.name, " ".join(e.text.split())[:60] if e.name not in ("p", "li") else "", _f._bare(e.text)))
    out: Dict[str, list] = {}
    used: set = set()
    typed = re.search(r"\b(?:search|look)\b.*?\bfor\s+(.+)|\b(?:type|enter|write)\s+(.+?)\s+(?:in|into)\b", comment, re.I) if table is None and isinstance(x, _f._NamedBrowser) else None
    if typed:  # what is to be typed is not looked for on the page
        a, b = typed.span(1 if typed.group(1) else 2)
        used |= {i for i, (_, at, end) in enumerate(words) if at >= a and end <= b}
    for n in range(min(8, len(words)), 0, -1):
        for i in range(len(words) - n + 1):
            part = words[i:i + n]
            bare = [w.lower().strip(".'") for w, _, _ in part]
            if used & set(range(i, i + n)) or bare[0] in _PLAIN and n > 1 and bare[0] in ("a", "an", "the", "of", "in", "on", "to", "and", "or", "by", "for", "from", "with"):
                continue
            telling = [w for w in bare if w not in _PLAIN and (len(w) > 2 or w.isdigit() and n > 1)]
            phrase = comment[part[0][1]:part[-1][2]].strip(".'")
            find = re.compile(r"(?<!\w)%s(?!\w)" % re.escape(_f._bare(phrase)))
            whole = [s for s in spots if s[2] == _f._bare(phrase) and s[0] in ("column", "field", "button", "value")]
            if not telling and not (n > 1 and whole):
                continue
            hit = whole or [s for s in spots if find.search(s[2])]
            if not hit and phrase != (digits := _NUMBER.sub(lambda m: str(_NUMBERS.index(m[0].lower()) + 2), phrase)):
                phrase, find = digits, re.compile(r"(?<!\w)%s(?!\w)" % re.escape(_f._bare(digits)))
                hit = [s for s in spots if find.search(s[2])]
            if not hit or n == 1 and not whole and phrase.islower() and len(hit) > max(2, min(12, (len(table.rows) if table is not None else len(spots)) / 8)):  # an everyday word, all over the page
                continue
            used |= set(range(i, i + n))
            first = min(called, key=lambda c: abs(c[0] - part[0][1]), default=(0, ()))[1]  # the kind of thing named nearest to it
            if table is not None:  # a column the comment names is where its value is looked for
                first = tuple(p[0][1] for p in out.values() if p[0][0] == "column")
            kinds: Dict[str, list] = {}
            for kind, label, bare_text in sorted(hit, key=lambda s: ((s[1] if s[0] == "value" else s[0]) not in first, len(s[2]))):
                kinds.setdefault(kind if kind != "value" else "value " + label, [kind, label])
            most_kinds = 1 if whole or first and hit and any(k[0] in first for k in kinds.values()) else 2
            out[phrase] = [tuple(v) for v in kinds.values()][:most_kinds]
            if len(out) == most:
                return out
    return out


#: The places a search looks in, as a reader names them (328: "simple toggles for each can be boolean vars on code-tool calls").
_WHERE = {"world": r"\b(?:already|saved|pages?)\b[^.]*?\bread\b|\bread (?:already|before)\b|\bsaved (?:web )?pages?\b|\bworld\b", "web": r"\b(?:web|internet|online)\b(?! ?(?:page|site))",
          "ego": r"\b(?:my|our|your)(?: own)? (?:notes?|notebooks?|vault)\b|\bego\b"}


def places(comment: str) -> str:
    """The places a comment names for its search, as that call's switches: "the web" is world=False, ego=False. Empty when it names
    none, or all."""
    yes, *no = re.split(r"\b(?:not|without|except|but no)\b", comment, maxsplit=1, flags=re.I)
    on = [k for k, says in _WHERE.items() if re.search(says, yes, re.I)]
    off = [k for k, says in _WHERE.items() if k not in on and (on or no and re.search(says, no[0], re.I))]
    return ", ".join(k + "=False" for k in ("world", "web", "ego") if k in off) if re.search(r"(?i)\b(?:search|find|look|results?|check|see|which)\b", comment) and len(off) < 3 else ""


def under(page, heading: str) -> str:
    """What stands under a heading, by kind and number: "6 h3, 34 p". Told only that the words are in an h2, a small model asked
    for the subheadings there wrote find_all("h2") (328)."""
    part = page.section(heading)
    count = [t.name for t in part.descendants]
    kinds = ["%d %s" % (count.count(k), k) for k in ("h2", "h3", "h4", "h5", "p", "li", "table", "img", "a") if k in count]
    return ", ".join(["words of its own"] * bool(part.lines or not kinds and part.text) + kinds)


def said_line(comment: str, x: Any, name: str = "page", as_code: bool = False) -> str:
    """`said` in one comment line for each phrase: in words, or as the call that reaches it. Empty when nothing stands there."""
    calls = {"column": lambda w, l: '%s[%s]' % (name, _quote(l)), "field": lambda w, l: "%s.fill(%s, ...)" % (name, _quote(l)), "button": lambda w, l: "%s.click(%s)" % (name, _quote(l)),
             "value": lambda w, l: "%s.where(%s, %s)" % (name, _quote(l), _quote(w)) if l else "%s.find(\"tr\", %s)" % (name, _quote(w))}
    told = {"column": lambda w, l: "column " + _quote(l), "field": lambda w, l: "field " + _quote(l), "button": lambda w, l: "button " + _quote(l), "value": lambda w, l: "in column " + _quote(l) if l else "in a row"}
    goes = re.search(r"\b(open|go to|follow|click|press)\b", comment, re.I)
    if goes:
        calls["a"] = lambda w, l: "%s.%s(%s)" % (name, "click" if isinstance(x, _f._NamedBrowser) else "open", _quote(w))
    out, page = [], _page(x) if not getattr(x, "name", "") == "table" else None
    for h in ("h1", "h2", "h3", "h4", "h5", "h6") if page is not None else ():
        told[h] = lambda w, l, h=h: "in %s; %s.section(%s) has %s" % (h, name, _quote(l), under(page, l) or "nothing")
    stands = said(comment, x)
    def in_box(w, l):
        """A name in a box of names and values, by the call that gives its value."""
        at = next(((i, k) for i, t in enumerate(page.find_all("table")) for k in t._row_names if _f._bare(w) in _f._bare(k)), None) if page is not None else None
        return "in th" if at is None else "a row; %s.%s[%s]" % (name, 'find("table")' if not at[0] else 'find_all("table")[%d]' % at[0], _quote(at[1]))
    told["th"] = in_box
    nth = re.search(r"(?i)\b(second|third|fourth|fifth|last) (paragraph|table|list|picture|image)\b", comment) if page is not None and not any(re.fullmatch(_HEAD, k) for at in stands.values() for k, _ in at) else None
    if nth and not as_code:   # counting is not left to a small model: "the third paragraph" was looked for by its words
        out.append('# the %s %s: %s.find_all("%s")[%d]' % (nth[1].lower(), nth[2].lower(), name, {"paragraph": "p", "table": "table", "list": "ul"}.get(nth[2].lower(), "img"), {"second": 1, "third": 2, "fourth": 3, "fifth": 4, "last": -1}[nth[1].lower()]))
    for words, places in stands.items():
        if as_code:
            out.append("# " + "   ".join((calls.get(k) or (lambda w, l, k=k: '%s.find("%s", %s)' % (name, k, _quote(w))))(words, l) for k, l in places[:2]))
        else:
            out.append("# %s: %s" % (_quote(words), ", ".join((told.get(k) or (lambda w, l, k=k: "in " + k))(words, l) for k, l in places)))
    return "\n".join(out)


# -- the places where a choice exists --------------------------------------------------------------------------------------

#: Every trigger: where the cursor stands, what it offers, and when it says nothing (320, 2). `offers` and `hook` follow it.
TRIGGERS = [
    ("after a dot", 'table.', "its calls, and the page's own words as names; for anything of any library, what the editor's engine knows it has", "what stands before the dot cannot be told without running it"),
    ("inside a bracket", 'table["', "the table's columns; a page's fields, buttons, headings and links", "the column is there, or the key is an attribute (href, src, alt)"),
    ("first argument", 'site.fill("', "fill: fields; click: buttons and links; open: links; section: headings; find: the elements that say it", "the page has it, or the words are an HTML tag"),
    ("second argument", 'site.fill("Search", "', "fill: what to type (a hint, no list); find: the words of that tag; where: a column's values", "the element is found, or the argument is free text"),
    ("an argument's name", 'world.web("tides", limit=', "the arguments that call takes, with their types", "it takes any, or its signature cannot be read"),
    ("loop variable", 'for row in table.rows: row["', "what the first one of them has, as if it were named", "the loop is over something this cell only gets by acting"),
]
#: What each argument is for, in a few words: shown beside the list, or instead of one.
ARGS = {"fill": ("the field's words", "the words to type"), "write": ("the words to type", "the field's words"), "click": ("the button's or link's words",), "open": ("the link's words",),
        "section": ("the heading's words",), "find": ("a tag, or the words on it", "the words in it"), "find_all": ("a tag, or the words on it", "the words in it"),
        "where": ("a column's name", "the value to look for"), "search": ("the words to look for",), "read": ("a class with typed fields",)}
#: The calls that take a name of what is on this computer, and what there is.
_NAMED = {"model.load": lambda on: {**{k: "a small model" for k in ("chat", "jev")}, **{re.sub(r"(?i)[.-](i?q\w+|f16|bf16|gguf)$", "", c["name"]): "a %s model" % c["kind"] for c in on.cards()}},
          "ego.open": lambda on: {p.rsplit("/", 1)[-1][:-3]: "a notebook of yours" for p in on.pages()}}
_BLOCK = {"a": "a link", "p": "a paragraph", "td": "a table cell", "li": "a list item", "th": "a table heading", "input": "a field", "button": "a button"}

_HOLDS = {"table": "a table", "tr": "a table row", "ul": "a list", "img": "a picture"}


@dataclass
class Slot:
    """One place in a cell: what stands before it, and what could stand in it."""
    kind: str  # one of TRIGGERS
    on: Any  # the object the name or the words belong to
    method: str = ""
    tag: str = ""  # find("h2", "...
    start: int = 0  # where a choice begins: at the method's name, for a call
    column: str = ""  # where(Country="...


def _quote(words: str, q: str = '"') -> str:
    return q + words.replace("\\", "").replace(q, "") + q


def still(do):
    """A helper only looks: no browser is asked for anything. The app answers while a cell runs, and here each question waited
    20 s for nothing."""
    @functools.wraps(do)
    def looking(*a, **k):
        was, _f.STILL[0] = _f.STILL[0], True
        try:
            return do(*a, **k)
        finally:
            _f.STILL[0] = was
    return looking


#: A browser's page as last seen: {id: (address and acts, page)}.
_SEEN: Dict[int, Tuple[Any, Any]] = {}


def _page(x) -> Optional["_f.Page"]:
    try:
        if not isinstance(x, _f._NamedBrowser):
            return x.page if isinstance(x, _f.Tag) else None
        if not x._at:  # it has opened nothing yet
            return None
        at = (x._at, x._did)
        if _SEEN.get(id(x), ("",))[0] != at:
            _SEEN[id(x)] = (at, x.page)
        return _SEEN[id(x)][1]
    except Exception:  # noqa: BLE001
        return None


def _root(x):
    return _page(x) if isinstance(x, _f._NamedBrowser) else x


def root_heads(on):
    return _root(on).find_all(re.compile("^%s$" % _HEAD))


#: What a control is, by the class the page's trie gives it: what one types into or picks from is a field; a tick or a slider is moved.
_MOVED = {"check": "a box to tick", "slider": "a slider"}


def _kind(line, words: str) -> str:
    """A field's purpose and type in a few words, as far as the page says them (324, 3)."""
    how, low = str(line.get("key") or ""), words.lower()
    if line.get("cls") == "choice":
        return "a list to pick from"
    if re.search(r"/searchbox|queryform|search\.vocab", how) or re.search(r"\bsearch\b", low):
        return "a search box, text"
    for says, kind in ((r"e-?mail", "an email address"), (r"phone|\btel\b|\(\d{3}\)", "a phone number"), (r"\bdate\b|yyyy", "a date"), (r"comment|thoughts|message", "a longer text")):
        if re.search(says, low):
            return "a field, " + kind
    return "a field, text"


def _labels(page, wants_field: bool) -> Dict[str, str]:
    """A page's fields, or what can be pressed on it, by their words. One that says the same with its shortcut is there once."""
    out: Dict[str, str] = {}
    for lines in page._own.values():
        for l in lines:
            text = str(l.get("text") or "")
            links = [w for w, _ in _f._LINK.findall(text)]
            drawn, moved = "[ ]" in text, _MOVED.get(l.get("cls"))
            if not (l.get("control") or links) or (drawn and not moved) != wants_field:
                continue
            for words in links or [_f._plain(text)]:
                words = re.sub(r"\s*\[[a-z-]*\+?alt[a-z+-]*\]$", "", " ".join(words.split()))[:60]
                if words:
                    out.setdefault(words, _kind(l, words) if wants_field else moved if drawn else "a link" if links else "a button")
    return out


def _table_of(x):
    return x if isinstance(x, _f.Tag) and x.name == "table" else x.find_parent("table") if isinstance(x, _f.Tag) and x.name == "tr" else None


def _slot(cell: str, start: int, names, rest: str = "") -> Optional[Slot]:
    """The place where a quoted string begins at `start`. `rest`: the line after it, where a list says what it goes through."""
    head = cell[:start]
    if head.rstrip().endswith("["):
        expr = _before(head.rstrip()[:-1])
        on = value(expr, head, names) if expr else None
        over = on is None and expr and re.search(r"\bfor\s+%s\s+in\s+(.+?)(?:\bif\b|[\]}):]*$|\]|\))" % re.escape(expr), rest)
        first = value(over[1].strip(), head, names) if over else None   # [row["..."] for row in rows]
        if isinstance(first, (list, tuple)) and first:
            on = first[0]
        if on is None and re.fullmatch(r"\w+", expr or "") and expr not in names:  # [row["..."] for row in: named before it is told what it is
            table = next((v for v in names.values() if isinstance(v, _f.Tag) and v.name == "table"), None)
            on = table.rows[0] if table is not None and table.rows else None
        if on is None:
            return None
        return Slot("loop variable" if over or re.search(r"\bfor\s+%s\s+in\b" % re.escape(expr), cell) else "inside a bracket", on, "[", start=start)
    m = re.search(r"\((?P<args>[^()]*)$", head)
    call = _before(head[:m.start()]) if m else ""
    if "." not in call:
        return None
    expr, method = call.rsplit(".", 1)
    if call in _NAMED and hasattr(names.get(expr), method) and not m.group("args").strip():
        return Slot("first argument", names[expr], call, start=start)
    if method not in ARGS:
        return None
    on, args = value(expr, head, names), m.group("args").strip()
    if _page(on) is None:
        return None
    slot = Slot("first argument", on, method, start=m.start() - len(method))
    if args:
        tag, column = re.fullmatch(r"""["'](\w+)["'],\s*(?:string\s*=\s*)?""", args), re.search(r"""(?:^|,\s*)(\w+)\s*=$|^["']([^"']+)["'],$""", args)
        slot.kind = "second argument"
        if method in ("find", "find_all") and tag:
            slot.tag = tag.group(1).lower()
        elif method == "where" and column:
            slot.column = column.group(1) or column.group(2)
        elif method not in ("fill", "write"):
            return None
    elif method in ("click", "fill", "write") and not isinstance(on, _f._NamedBrowser):  # on an element, the words are what to type
        return None
    return slot


def _keys(on) -> list:
    """The words any other thing can be asked for in brackets: a dict's keys, a data frame's columns."""
    try:
        return [k for k in list(on.columns if hasattr(on, "columns") else on.keys() if hasattr(on, "keys") else ())[:200] if isinstance(k, str)]
    except Exception:  # noqa: BLE001
        return []


def _says(on, said: str, method: str = "find") -> Dict[str, Tuple[str, str]]:
    """Where else some words stand: find(tag, words) for the nearest element of each kind that says them."""
    out: Dict[str, Tuple[str, str]] = {}
    want = _f._bare(said)
    for t in _root(on).descendants if len(want) > 2 else ():
        if (t.name in _BLOCK or re.fullmatch(_HEAD, t.name)) and t.name not in {c.split('"')[1] for c in out} and want in _f._bare(t.text):
            out['%s("%s", %s' % (method, t.name, _quote(said))] = (" ".join(t.text.split())[:60], _BLOCK.get(t.name, "a heading"))
    return out


def _options(slot: Slot, said: str = "") -> Dict[str, Tuple[str, str]]:
    """What could stand here: code -> (the words to match, a few words on it)."""
    on, method = slot.on, slot.method
    if method in _NAMED:
        return {_quote(w): (w, d) for w, d in _NAMED[method](on).items()}
    if method == "[":
        table = _table_of(on)
        if table is not None:
            return {_quote(c): (c, "a column") for c in table.columns if c} or {_quote(w): (w, "a row") for w in (table._row_names if table is on else ())}
        if not _dotted(on):
            return {_quote(k): (k, "a column" if hasattr(on, "columns") else "a key") for k in _keys(on)}
        page = _page(on)
        if page is None or on is not page and not isinstance(on, _f._NamedBrowser):
            return {}
        return {_quote(w): (w, d) for w, d in {**_labels(page, True), **_labels(page, False), **{" ".join(t.text.split())[:60]: "a heading" for t in root_heads(on)}}.items() if w}
    if method == "where":
        table = next((t for t in ([on] if getattr(on, "name", "") == "table" else _root(on).find_all("table")) if t.columns), None)
        if table is None:
            return {}
        if not slot.column:
            return {"where(%s" % _quote(c): (c, "a column") for c in table.columns if c}
        at = table._column(slot.column)
        return {} if at is None else {_quote(w): (w, "a value there") for w in dict.fromkeys(" ".join(c.text.split())[:60] for c in table[table.columns[at]]) if w}
    if method in ("search", "read") or slot.kind == "second argument" and not slot.tag:
        return {}
    page = _page(on)
    if method in ("fill", "write"):
        have = _labels(page, True)
    elif method == "click":
        have = _labels(page, False)
    elif method == "open":
        have = {w: d for w, d in _labels(page, False).items() if d == "a link" or isinstance(on, _f._NamedBrowser)}
    elif method == "section":
        have = {" ".join(t.text.split())[:60]: "a heading" for t in root_heads(on)}
    elif slot.tag:
        have = {" ".join(t.text.split())[:60]: _BLOCK.get(slot.tag, "a heading" if slot.tag[0] == "h" else slot.tag) for t in _root(on).find_all(slot.tag)}
        return {**_says(on, said, method), **{'%s("%s", %s' % (method, slot.tag, _quote(w)): (w, d) for w, d in have.items() if w}}
    else:
        tags = Counter(t.name for t in _root(on).descendants) if not said else {}
        kinds = {'%s("%s"' % (method, t): (t, "%d of them: %s" % (n, _BLOCK.get(t) or _HOLDS.get(t, "a heading"))) for t, n in tags.items() if t in _BLOCK or t in _HOLDS or re.fullmatch(_HEAD, t)}
        have = {" ".join(t.text.split())[:60]: _BLOCK.get(t.name, "a heading") for t in _root(on).descendants if t.name in ("a", "button", "th") or re.fullmatch(_HEAD, t.name)}
        return {**kinds, **_says(on, said, method), **{"%s(%s" % (method, _quote(w)): (w, d) for w, d in have.items() if w}}
    more = _says(on, said) if method in ("section", "open") else {}
    return {**more, **{"%s(%s" % (method, _quote(w)): (w, d) for w, d in have.items() if w}}


def _there(slot: Slot, said: str) -> bool:
    """Whether what was written is there already."""
    on, method = slot.on, slot.method
    want = _f._bare(said)
    if method in _NAMED:
        return bool(on.find(said)) if method == "model.load" else any(said.lower().removesuffix(".md") in p.lower() for p in on.pages())
    if method in ("search", "read") or slot.kind == "second argument" and not slot.tag and not slot.column:
        return True
    try:
        if method == "[":
            table = _table_of(on)
            if not _dotted(on):
                return said in _keys(on) or not _keys(on)
            if table is None:
                return said in ("href", "src", "alt", "url", "text", "cid") or not isinstance(on, (_f.Page, _f._NamedBrowser)) or _page(on).__getitem__(said) is not None
            return table._column(said) is not None or on.name == "tr" and on.get(said) is not None or table is on and any(_f._bare(c.text) == want for r in table._head()[0] for c in r._cells())
        if method == "where":
            tables = [on] if getattr(on, "name", "") == "table" else _root(on).find_all("table")
            return any(t._column(slot.column or said) is not None for t in tables) and (not slot.column or bool(on.where(**{slot.column: said})))
        if method in ("find", "find_all"):
            return not slot.tag and (want in _f._HTML or said.startswith(("//", "/html"))) or (_root(on).find(slot.tag, said) if slot.tag else on.find(said)) is not None
    except (KeyError, LookupError, AttributeError):
        return False
    return any(want in _f._bare(w) for w, _ in _options(slot).values())


def _members(on, called: bool) -> Dict[str, Tuple[str, str]]:
    """What may follow a dot: its calls and values with their own first words, and the page's words as names."""
    if isinstance(on, _f._Notebook):
        return {n + "(" * (n in on._calls): (n.replace("_", " "), "a function of that notebook" if n in on._calls else "a name of that notebook") for n in on._names}
    out: Dict[str, Tuple[str, str]] = {}
    kinds = [type(on)] + ([_f.Page] if isinstance(on, _f._NamedBrowser) else [])
    for n in dict.fromkeys(n for k in kinds for n in dir(k)):
        got = next((getattr(k, n) for k in kinds if hasattr(k, n)), None)
        doc = getattr(got, "__doc__", None)
        if n.startswith("_") or not doc or isinstance(on, (list, dict)):
            continue
        does = doc.strip().split("\n")[0].rstrip(".")
        if callable(got):
            out[n + "("] = (n.replace("_", " "), does)
        elif not called:
            out[n] = (n.replace("_", " "), does)
    if called:
        return out
    from . import parts
    if isinstance(on, (_f.Page, _f._NamedBrowser)):
        for k in ("links", "buttons", "fields", "headings", "sections", "tables"):
            out[k] = (k, "its " + k)
        for t in root_heads(on):
            out.setdefault(parts.slug(t.text), (" ".join(t.text.split())[:60], "a section"))
    elif _table_of(on) is not None:
        for c in _table_of(on).columns:
            if c:
                out.setdefault(parts.slug(c), (c, "a column"))
        for w in _table_of(on)._row_names if _table_of(on) is on else ():
            out.setdefault(parts.slug(w), (w, "a row"))
    elif isinstance(on, parts.Column):
        for c in on:
            out.setdefault(parts.slug(c.text), (" ".join(c.text.split())[:60], "a value there"))
    elif isinstance(on, parts.Parts):
        for n in on.names:
            out.setdefault(parts.slug(n), (n[:60], "a " + on.what))
    out.pop("", None)
    return out


def _library(cell: str, names, on: Any = None) -> Dict[str, Tuple[str, str]]:
    """What may follow the dot that ends `cell`, for anything of any library (324 b): the editor's own engine reads the type of
    what stands there and runs nothing. Empty when it cannot tell, or when names there are made up as they are asked for."""
    import jedi
    try:
        got = jedi.Interpreter(cell, [names]).complete()
    except Exception:  # noqa: BLE001 -- a half-written cell, or an object that does not like to be looked at
        return {}
    if on is None and any(c.name == "__getattr__" for c in got):
        return {}
    public = getattr(on, "__all__", None) if inspect.ismodule(on) else None  # not what the module itself imports
    first = lambda c: next((l.strip().rstrip(".") for l in c.docstring(raw=True, fast=True).split("\n") if l.strip()), c.type)[:80]
    return {c.name + "(" * (c.type in ("function", "class")): (c.name.replace("_", " "), first(c)) for c in got if not c.name.startswith("_") and (public is None or c.name in public)}


def _arguments(cell: str, names) -> Dict[str, Tuple[str, str]]:
    """The arguments the call left open at the end of `cell` takes by name, each with its type; empty when it takes any, or none can be told."""
    import jedi
    try:
        got = jedi.Interpreter(cell, [names]).get_signatures()
        params = [q for s in got[:1] for q in s.params]
        if any(q.kind.name == "VAR_KEYWORD" for q in params):
            return {}
        return {q.name + "=": (q.name.replace("_", " "), q.to_string()[:80]) for q in params if q.kind.name in ("KEYWORD_ONLY", "POSITIONAL_OR_KEYWORD")}
    except Exception:  # noqa: BLE001
        return {}


def _dotted(on) -> bool:
    from . import parts
    return isinstance(on, (_f.Tag, _f._NamedBrowser, _f._Notebook, parts.Column, parts.Parts))


def _name_choice(cell: str, start: int, end: int, names) -> Optional[Choice]:
    """A name after a dot that its object does not have."""
    said, expr = cell[start:end], _before(cell[:start - 1])
    on = value(expr, cell[:start], names) if expr else None
    called = cell[end:end + 1] == "("
    if not _dotted(on):
        if not expr or isinstance(on, (list, tuple)) and any(_dotted(x) for x in on):  # several elements asked as one: a snap
            return None
        opts = _library(cell[:start], names, on)
        if not opts or said in opts or said + "(" in opts or on is not None and hasattr(on, said):
            return None
        opts = {c: o for c, o in opts.items() if c.endswith("(")} if called else opts
        return Choice(start, end + called, said, "call" if called else "name", {c: d for c, (_, d) in opts.items()}, {c: w for c, (w, _) in opts.items()})
    if said in on._names if isinstance(on, _f._Notebook) else hasattr(on, said):
        return None
    asked = isinstance(on, _f._Notebook) and re.match(r"""\(\s*["']([^"'\n]+)["']\s*\)""", cell[end:])
    if asked:   # note.section("Example"): the name itself
        from . import parts
        its = next((n for n in on._names if parts.slug(n) == parts.slug(asked[1])), None)
        if its:
            return Choice(start, end + asked.end(), its, "call", {its: "a name of that notebook"}, {its: its})
    opts = _members(on, called)
    if called and isinstance(on, _f._NamedBrowser):  # site.hide_tools(): what the page itself can do comes as its own button
        words = [w for w in said.lower().split("_") if len(w) > 2 and w not in ("click", "press", "button", "the")]
        press = {'click(%s' % _quote(w): (w, d) for w, d in _labels(_page(on), False).items() if any(re.search(r"\b" + re.escape(x), w, re.I) for x in words)}
        opts = {**press, **opts}
    return Choice(start, end + called, said, "call", {c: d for c, (_, d) in opts.items()}, {c: w for c, (w, _) in opts.items()})


def _argument_choice(cell: str, start: int, end: int, names) -> Optional[Choice]:
    """An argument by a name the call does not take: world.web("tides", limit=5)."""
    said, opts = cell[start:end], _arguments(cell[:start], names)
    if not opts or said in opts:
        return None
    given = set(re.findall(r"(\w+=)(?!=)", cell[cell.rfind("(", 0, start):start]))
    opts = {c: o for c, o in opts.items() if c not in given}
    return Choice(start, end, said, "argument", {c: d for c, (_, d) in opts.items()}, {c: w for c, (w, _) in opts.items()})


def _open_rest(cell: str, start: int, end: int) -> str:
    """What follows `end` up to where the brackets open at `start` are closed, on however many lines."""
    bare = re.sub(r"\"[^\"\n]*\"|'[^'\n]*'|#.*", lambda m: " " * len(m[0]), cell)
    depth = 0
    for c in bare[:start]:
        depth = depth + 1 if c in "([{" else max(0, depth - 1) if c in ")]}" else depth
    for i, c in enumerate(bare[end:], end):
        depth += (c in "([{") - (c in ")]}")
        if depth <= 0:
            return cell[end:i + 1].replace("\n", " ")
    return cell[end:].split("\n", 1)[0]


def _label_choice(cell: str, start: int, end: int, names) -> Optional[Choice]:
    """Quoted words: None if the page has them, or if nothing can be told."""
    said = cell[start + 1:end - 1]
    if not said.strip() or re.search(r"%[sd]|[{}]", said):  # still being put together
        return None
    slot = _slot(cell[:end], start, names, _open_rest(cell, start, end))
    if slot is None or _there(slot, said):
        return None
    if slot.method == "fill" and not cell[end:].lstrip().startswith(","):  # site.fill("tides") types into the search box
        return None
    opts = _options(slot, said)
    whole = slot.method != "[" and not slot.column and slot.method not in _NAMED
    return Choice(slot.start if whole else start, end, said, {"[": "column" if _table_of(slot.on) is not None else "name", "section": "heading", "open": "link", "click": "button or link", "fill": "field", "model.load": "model", "ego.open": "notebook",
                                                             "write": "field", "where": "value" if slot.column else "column"}.get(slot.method, "element"),
                  {c: d for c, (_, d) in opts.items()}, {c: w for c, (w, _) in opts.items()})


@still
def hook(cell: str, names: Dict[str, Any], after: int = 0) -> Optional[Choice]:
    """The first miss at or after `after`, with the few that exist; None when there is nothing to choose."""
    at = 0
    for line in cell.split("\n"):
        spans, _ = _strings(line)
        found = [(s, e, _label_choice) for s, e in spans]
        found += [(m.start(1), m.end(1), _name_choice) for m in re.finditer(r"\.([A-Za-z_]\w*)(?=\W)", line + ("\n" if at + len(line) < len(cell) else ""))
                  if not any(s <= m.start() < e for s, e in spans) and "#" not in line[:m.start()]]
        found += [(m.start(1), m.end(1), _argument_choice) for m in re.finditer(r"[(,]\s*([a-z_]\w*=)(?!=)", line)
                  if not any(s <= m.start() < e for s, e in spans) and "#" not in line[:m.start()]]
        for s, e, look in sorted(found, key=lambda x: x[1]):
            if at + s >= after:
                got = look(cell, at + s, at + e, names)
                if got and got.options:
                    return got
        at += len(line) + 1
    return None


@still
def offers(cell: str, names: Dict[str, Any], most: int = 12) -> Optional[Dict[str, Any]]:
    """What the editor shows where the cursor stands, at the end of `cell`: the same lists the hook chooses from, before a
    name is finished. {trigger, start, typed, hint, options: {code: a few words}}; None where nothing is offered."""
    line = cell.rsplit("\n", 1)[-1]
    base = len(cell) - len(line)
    spans, unclosed = _strings(line)
    if unclosed:
        end = spans[-1][1] if spans else 0
        start = base + end + min(i for i in (line[end:].find(q) for q in "\"'") if i >= 0)
        slot, typed = _slot(cell, start, names), cell[start + 1:]
        if slot is None:
            return None
        opts = {w: (w, d) for w, d in _options(slot).values()}
        hint, trigger, at = ARGS.get(slot.method, ("its name",) if slot.method in _NAMED else ("a name on it",)), slot.kind, start + 1
        hint = hint[min(len(hint) - 1, slot.kind == "second argument")]
    else:
        m = re.search(r"\.(\w*)$", line)
        expr = _before(line[:m.start()]) if m and "#" not in line[:m.start()] else ""
        if not expr:
            return None
        on = value(expr, cell, names)
        opts, typed, hint, trigger, at = _members(on, False) if _dotted(on) else _library(cell[:base + m.start(1)], names, on), m.group(1), "", "after a dot", base + m.start(1)
        ends = {k: e for k, e in endings(line[:m.start() - len(expr)], expr, on).items() if k.startswith(typed)} if on is not None else {}
        if not opts and not ends:
            return None
    want = _f._bare(typed).replace("_", " ")
    first = [c for c, (w, _) in opts.items() if _f._bare(w).startswith(want)]
    rest = [c for c, (w, _) in opts.items() if want in _f._bare(w) and c not in first]
    task = " ".join(re.findall(r"#(.*)", cell))
    asks, says = _telling(task), " %s " % _f._bare(task)
    # what the comment names comes first, and a label it says in full before one it says a part of
    near = lambda c: -len(asks & _telling(opts[c][0])) - (" %s " % _f._bare(opts[c][0]) in says) * len(re.findall(r"\w+", opts[c][0]))
    first.sort(key=near)
    if trigger == "after a dot":  # the page's own words, then the everyday calls: both are always in sight
        own = [c for c in first if not c.endswith("(") and opts[c][1] in _OWN]
        calls = sorted((c for c in first if c not in own and c.rstrip("(") in USED), key=lambda c: USED.index(c.rstrip("(")))
        own = own[:max(most - len(calls), most // 2)]
        first = own + calls + [c for c in first if c not in own and c not in calls]
    # the endings go beside the list, not in it: a choice in it is written after the dot, an ending takes the value's place. `many`: they come
    # first, unless the page's own words stand there (.peru / .romania)
    ends = {"endings": ends, "over": len(expr) + 1, "many": ("for" in ends or "each" in ends) and not own} if not unclosed and ends else {}
    return {"trigger": trigger, "start": at, "typed": typed, "hint": hint, "options": {c: opts[c][1] for c in (first + rest)[:most]}, **ends}


_OWN = ("a value there", "a column", "a row", "a section", "a link", "a field", "a button")


def _telling(words: str) -> set:
    """The words that tell one thing from another, plural or not."""
    return {re.sub(r"(?<=\w{3})s$", "", w) for w in re.findall(r"\w{2,}", words.lower()) if w not in _PLAIN}


@still
def asked(cell: str, names: Dict[str, Any]) -> Optional[str]:
    """What a line that only looks something up would show (320, 5): `help(x)`, or an opened page, browser or table by its
    name alone. None for any other line; what a cell found itself is its answer, not a question."""
    line = cell.rstrip("\n").rsplit("\n", 1)[-1].strip()
    m = re.fullmatch(r"help\((.*)\)", line)
    if m is None:
        on = names.get(line)
        return "%s\n%s" % (on if isinstance(on, _f._NamedBrowser) else line, outline(on)) if isinstance(on, (_f.Page, _f._NamedBrowser)) or getattr(on, "name", "") == "table" else None
    said = m.group(1).strip()
    owner, _, call = said.rpartition(".")
    on = value(owner or said, cell, names)
    if on is None or not _dotted(on):
        return None
    if owner and call:  # one call: what it does, and what goes in its brackets
        got = getattr(type(on), call, None) or getattr(_f.Page, call, None)
        doc = " ".join(str(getattr(got, "__doc__", "") or "").split())
        return "%s(%s)  %s" % (call, ", ".join(ARGS.get(call, ())), doc[:400]) if doc else None
    calls = ["%s  %s" % (c.rstrip("(") + ("(%s)" % ", ".join(ARGS.get(c[:-1], ())) if c.endswith("(") else ""), d) for c, (_, d) in _members(on, False).items() if c.rstrip("(") in USED]
    return "\n".join([outline(on), *calls]).strip()


@still
def nothing(cell: str, names: Dict[str, Any]) -> Optional[str]:
    """What an empty answer looked through (324 d, "plain words"): the list its last filter went over, how long it is, and what one
    of it is, which is nearly always why nothing fitted. None where the cell filtered nothing that can be told."""
    try:
        tree = ast.parse(cell)
    except (SyntaxError, ValueError):
        return None
    for n in sorted((n for n in ast.walk(tree) if isinstance(n, ast.comprehension)), key=lambda n: (n.iter.lineno, n.iter.col_offset), reverse=True):
        over = ast.unparse(n.iter)
        got = value(over, "", names)
        try:
            some = list(got)[:1] if got is not None else None
        except TypeError:
            some = None
        if some == []:
            return "Nothing to look through: `%s` is empty." % over
        if some and n.ifs:
            one = " ".join(str(some[0]).split())
            return "None of the %d in `%s` fits %s. The first is: %s" % (len(got) if hasattr(got, "__len__") else 1, over, " and ".join("`%s`" % ast.unparse(i) for i in n.ifs), one[:160] + ("…" if len(one) > 160 else ""))
    return None


#: The calls help() lists first: enough to read, follow and act; help(x.call) tells the rest.
USED = ("find", "find_all", "section", "open", "where", "rows", "columns", "text", "links", "click", "fill", "search")


def few(choice: Choice, task: str, k: int = FEW) -> Tuple[Dict[str, str], float]:
    """The k options nearest to what was written, then to the task's words; and how near the first is (0 to 1)."""
    said, words = _f._bare(choice.said.replace("_", " ")), set(re.findall(r"\w{3,}", task.lower() + " " + choice.said.lower().replace("_", " ")))

    def near(code):
        bare = _f._bare(choice.words.get(code, code))
        return max(difflib.SequenceMatcher(None, said, bare).ratio(), 0.95 * bool(said in bare or len(bare) > 3 and bare in said))
    score = {c: (near(c), len(words & set(re.findall(r"\w{3,}", (choice.words.get(c, c) + " " + choice.options[c]).lower())))) for c in choice.options}
    by_said = sorted(score, key=lambda c: score[c], reverse=True)
    by_task = sorted(score, key=lambda c: (score[c][1], score[c][0]), reverse=True)
    out = list(dict.fromkeys(x for pair in zip(by_said, by_task) for x in pair))[:k]
    out.sort(key=lambda c: score[c], reverse=True)
    return {c: choice.options[c] for c in out}, score[by_said[0]][0]


def write_in(cell: str, choice: Choice, code: str) -> str:
    """The cell with the choice in the place of the miss. What was typed right after the miss stays: a model that wrote `")`
    as one piece, and is shown the quote alone, goes on as if the bracket were still to be argued (320, 4)."""
    return cell[:choice.start] + code + cell[choice.end:]
