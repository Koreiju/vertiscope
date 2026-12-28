"""Snapping: a written cell, put right where one small thing is off (PLUGIN_GOAL 318, 320 item 6).

    cell, changes = snap('[r["Titel"] for r in tabel.rows if r["h5"].text > 700]', names)

One pass, after the writing. Each snap is one kind of slip with one clear mend; where two would do, it leaves the cell as it
is. It sees the cell, the library and what the open page says (`names`), and never runs the cell: only reading calls are
followed, as in `cell_hooks`. Every change is listed, with what was there."""

from __future__ import annotations

import ast
import builtins
import difflib
import re
from typing import Any, Callable, Dict, List, Optional, Tuple

from . import cell_hooks as h
from . import fence_api as _f

Edit = Tuple[int, int, str, str]  # start, end, the new code, why

NEAR, CLEAR = 0.80, 0.08  # spelling: how alike, and how far ahead of the next
MEANS, AHEAD = 0.82, 0.045  # meaning, by the embedder: 13 of 13 pairs of synonyms ranked first, 4 of 4 strangers under it (2026-12-27)
#: What other libraries call the same thing.
SAME = {"press": "click", "tap": "click", "type": "fill", "enter": "fill", "send_keys": "fill", "follow": "open", "follow_link": "open", "visit": "go", "goto": "go", "navigate": "go",
        "inner_text": "text", "innerText": "text", "text_content": "text", "textContent": "text", "all_text": "text", "get_attribute": "get", "getAttribute": "get", "query_selector": "find",
        "query_selector_all": "find_all", "findAll": "find_all", "find_elements": "find_all", "find_element": "find", "locator": "find", "contents": "children", "header": "columns", "headers": "columns"}
#: Elements that hold others: walking one is walking what is in it.
_HOLDS = {"table", "tbody", "thead", "tr", "ul", "ol", "div", "section", "main", "article", "nav", "body", "html", "form"}
_VALUES = {"text", "name", "href", "src", "alt", "url", "md", "string", "title", "address"}


def _tree(cell: str):
    try:
        return ast.parse(cell)
    except (SyntaxError, ValueError):
        return None


def _span(cell: str, node) -> Tuple[int, int]:
    """Where a node stands, in characters (the tree counts bytes)."""
    lines = cell.split("\n")
    at = lambda line, col: sum(len(l) + 1 for l in lines[:line - 1]) + len(lines[line - 1].encode()[:col].decode(errors="ignore"))
    return at(node.lineno, node.col_offset), at(node.end_lineno, node.end_col_offset)


def _code(cell, node) -> str:
    a, b = _span(cell, node)
    return cell[a:b]


def _value(cell, node, names):
    a, _ = _span(cell, node)
    return h.value(_code(cell, node), cell[:a] if "\n" in cell[:a] else cell, names)


def _tag_said(call) -> str:
    """The tag a find() names, or ''."""
    first = call.args[0] if call.args else None
    return first.value.lower() if isinstance(first, ast.Constant) and isinstance(first.value, str) and first.value.lower() in _f._HTML else ""


def _is(call, *methods) -> bool:
    return isinstance(call, ast.Call) and isinstance(call.func, ast.Attribute) and call.func.attr in methods


# -- the snaps -----------------------------------------------------------------------------------------------------------

def form(cell, names, mean) -> Optional[Edit]:
    """What is no Python: a chat's own marks, a prompt sign, a bracket or quote left open, a last line cut short."""
    clean = re.sub(r"<\|[^|>]*\|>[ \t]?", "", cell)
    clean = re.sub(r"(?m)^[ \t]*(?:```\w*|>>> |In \[\d*\]: )", "", clean)
    if _tree(clean) is not None:
        return (0, len(cell), clean, "not part of the code") if clean != cell else None

    def closed(text):
        depth, quote, prev = [], "", ""
        for c in text:
            if quote:
                quote = "" if c == quote and prev != "\\" or c == "\n" else quote
            elif c in "\"'":
                quote = c
            elif c in "([{":
                depth.append({"(": ")", "[": "]", "{": "}"}[c])
            elif c in ")]}" and depth and depth[-1] == c:
                depth.pop()
            prev = c
        return text.rstrip("\n") + quote + "".join(reversed(depth))
    lines = clean.rstrip("\n").split("\n")
    tries = [("left open", closed(clean))]
    for i, line in enumerate(lines):  # one line whose bracket was never closed, others after it
        if closed(line) != line:
            tries.append(("left open", "\n".join(lines[:i] + [closed(line)] + lines[i + 1:])))
    if len(lines) > 1:
        tries.append(("cut short", "\n".join(lines[:-1])))
    good = next(((why, t) for why, t in tries if _tree(t) is not None and _tree(t).body), None)
    return (0, len(cell), good[1], good[0]) if good else None


def ours(cell, names, mean) -> Optional[Edit]:
    """A page or a notebook read by a library the writer knows, where one call here does the same (324 g: "changed, listed, with
    undo", clear cases alone): BeautifulSoup(requests.get(link).text) is soup(link), and json.load of a notebook's file is ego.open."""
    if "soup" not in names or "ego" not in names:
        return None
    tree, edits, read = _tree(cell), [], {}
    fetched = lambda n: _code(cell, n.args[0]) if _is(n, "get") and getattr(n.func.value, "id", "") in ("requests", "httpx") and len(n.args) == 1 and all(k.arg in ("headers", "timeout") for k in n.keywords) else None
    for st in tree.body:
        if isinstance(st, ast.Assign) and len(st.targets) == 1 and isinstance(st.targets[0], ast.Name) and fetched(st.value):
            read[st.targets[0].id] = (st, fetched(st.value))
        if isinstance(st, ast.With) and len(st.items) == 1 and len(st.body) == 1 and isinstance(st.body[0], ast.Assign):
            call = st.items[0].context_expr
            file = call.args[0].value if getattr(getattr(call, "func", None), "id", "") == "open" and call.args and isinstance(call.args[0], ast.Constant) else ""
            title = re.sub(r"\.(ipynb|md)$", "", str(file)).rsplit("/", 1)[-1]
            if title != str(file).rsplit("/", 1)[-1] and (_is(st.body[0].value, "load", "read")) and any(p.rsplit("/", 1)[-1][:-3].lower() == title.lower() for p in names["ego"].pages(title)):
                edits.append((*_span(cell, st), "%s = ego.open(%s)" % (_code(cell, st.body[0].targets[0]), h._quote(title)), "open"))
    for n in ast.walk(tree):
        if isinstance(n, ast.Call) and getattr(n.func, "attr", getattr(n.func, "id", "")) == "BeautifulSoup" and n.args and isinstance(n.args[0], ast.Attribute) and n.args[0].attr in ("text", "content"):
            of = n.args[0].value
            link = fetched(of) or read.get(getattr(of, "id", ""), (None, None))[1]
            if link:
                edits.append((*_span(cell, n), "soup(%s)" % link, "requests.get"))
    if not edits:
        return None
    used = lambda text, name: sum(isinstance(n, ast.Name) and n.id == name and isinstance(n.ctx, ast.Load) for n in ast.walk(_tree(text) or ast.parse("")))
    new, said = cell, edits[0][3]
    for a, b, code, _ in sorted(edits, reverse=True):
        new = new[:a] + code + new[b:]
    for name, (st, _) in read.items():  # what only fed the calls that are gone goes too
        checks = re.compile(r"(?m)^%s\.raise_for_status\(\)\n?" % name)
        if used(checks.sub("", new), name) == 0:
            new = checks.sub("", new).replace(_code(cell, st) + "\n", "", 1)
    for line in [l for l in new.split("\n") if re.match(r"(import (requests|httpx|json|bs4)|from bs4 import BeautifulSoup)\s*$", l)]:
        if not used(new, line.split()[-1]):
            new = new.replace(line + "\n", "", 1)
    return 0, len(cell), new, "%s here" % {"open": "ego.open reads a notebook", "requests.get": "soup reads a page"}[said]


#: What a cell calls by its bare name, and how it is loaded.
_MODELS = {"jev": 'jev = model.load("jev")', "chat": 'chat = model.load("chat")'}


def imports(cell, names, mean) -> Optional[Edit]:
    """A name every notebook knows, used without its import; a model, without being loaded."""
    from .code_intel import _AUTO_IMPORTS
    tree = _tree(cell)
    known = {**{n.strip(): line for n, line, _ in _AUTO_IMPORTS}, **(_MODELS if "model" in names else {})}
    given = set(names) | set(dir(builtins)) | {n.id for n in ast.walk(tree) if isinstance(n, ast.Name) and not isinstance(n.ctx, ast.Load)}
    given |= {(a.asname or a.name).split(".")[0] for n in ast.walk(tree) if isinstance(n, (ast.Import, ast.ImportFrom)) for a in n.names}
    lost = next((n.id for n in ast.walk(tree) if isinstance(n, ast.Name) and n.id in known and n.id not in given), None)
    return (0, 0, known[lost] + "\n", "%s was not %s" % (lost, "loaded" if lost in _MODELS else "imported")) if lost else None


#: What a cell that gives one of the shown names away most likely made.
_INSTEAD = {"search": "found", "soup": "page", "web": "site", "world": "found", "ego": "notes", "model": "loaded"}


def kept(cell, names, mean) -> Optional[Edit]:
    """One of the shown names given to something else (soup = soup(link)): every later cell of the note would lose the tool."""
    tree = _tree(cell)
    for st in tree.body:
        said = getattr(st.targets[0], "id", None) if isinstance(st, ast.Assign) and len(st.targets) == 1 else None
        if said in _INSTEAD:
            new, a = _INSTEAD[said], _span(cell, st)[0]
            own = {id(n) for n in ast.walk(st.value)}  # its right side still means the tool
            at = [_span(cell, n) for n in ast.walk(tree) if isinstance(n, ast.Name) and n.id == said and id(n) not in own]
            out = cell
            for x, z in sorted((p for p in at if p[0] >= a), reverse=True):
                out = out[:x] + new + out[z:]
            return a, len(cell), out[a:], "%s stays the notebook's own name" % said
    return None


def spelling(cell, names, mean) -> Optional[Edit]:
    """A variable no cell made, one slip away from one that is there."""
    tree = _tree(cell)
    made = {n.id for n in ast.walk(tree) if isinstance(n, ast.Name) and not isinstance(n.ctx, ast.Load)} | {a.arg for a in ast.walk(tree) if isinstance(a, ast.arg)}
    made |= {(a.asname or a.name).split(".")[0] for n in ast.walk(tree) if isinstance(n, (ast.Import, ast.ImportFrom)) for a in n.names}
    made |= {n.name for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.ClassDef))}
    # things the note holds, not the library's hidden functions: page, not run yet, is no slip for pages()
    have = made | {n for n, v in names.items() if not n.startswith("_") and (n in _f.SHOWN or isinstance(v, (_f.Tag, _f._NamedBrowser, list, dict, str, int, float)))}
    for n in ast.walk(tree):
        if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load) and n.id not in have and n.id not in names and not hasattr(builtins, n.id):
            near = sorted(((difflib.SequenceMatcher(None, n.id, x).ratio(), x) for x in have), reverse=True)[:2]
            if near and near[0][0] >= NEAR and (len(near) < 2 or near[0][0] - near[1][0] >= CLEAR):
                return (*_span(cell, n), near[0][1], "no %s here" % n.id)
    return None


def address(cell, names, mean) -> Optional[Edit]:
    """A page's address made up from memory: the page already open, or the link here that says so."""
    pages = {k: h._page(v) for k, v in names.items() if isinstance(v, (_f.Page, _f._NamedBrowser)) and k not in ("browser", "Browser")}
    if not pages:
        return None
    for n in ast.walk(_tree(cell)):
        call = isinstance(n, ast.Call) and len(n.args) == 1 and isinstance(n.args[0], ast.Constant) and isinstance(n.args[0].value, str) and n.args[0].value.startswith("http")
        if not call or not (getattr(n.func, "id", "") in ("soup", "_page") or _is(n, "browser", "open", "go") and getattr(n.func.value, "id", "") == "web"):
            continue
        url, bare = n.args[0].value, lambda u: re.sub(r"^https?://(www\.)?|[/#?]*$|#.*$", "", u).lower()
        same = next((k for k, p in pages.items() if p is not None and bare(p.url) == bare(url)), None)
        browses = _is(n, "browser", "open", "go")
        if same and browses == isinstance(names[same], _f._NamedBrowser):
            return (*_span(cell, n), same, "that page is open as %s" % same)
        last = lambda u: re.sub(r"\W+", " ", re.sub(r"\([^)]*\)|\.html?$", "", _f._up.unquote(bare(u).rsplit("/", 1)[-1]))).replace("_", " ").strip()
        for k, p in pages.items():
            links = {a.get("href"): " ".join(a.text.split()) for a in p.find_all("a") if a.get("href")} if p is not None else {}
            if url in links or any(bare(u) == bare(url) for u in links):
                break
            want = last(url)
            fits = {u: w for u, w in links.items() if want and want in (_f._bare(w), last(u))}
            if len({bare(u) for u in fits}) == 1:
                return (*_span(cell, n.args[0]), repr(next(iter(fits))), "no such page; %s links to %s" % (k, next(iter(fits.values()))[:40]))
    return None


def _clear(choice, mean: Optional[Callable]) -> Tuple[Optional[str], str]:
    """The one option a miss clearly means, by its words, then by its spelling, then by its meaning; and which of them told."""
    words = {c: _f._bare(choice.words.get(c, c)) for c in choice.options}
    said = _f._bare(choice.said.replace("_", " "))
    by_method = [c for c in choice.options if c.rstrip("(") == SAME.get(choice.said)]
    if by_method:
        return by_method[0], "another library's name for it"
    stands = [c for c in choice.options if choice.what in ("element", "heading", "link") and re.search(r'"%s"$' % re.escape(choice.said), c)]
    if stands:  # the very words stand on the page, in another kind of element
        return (stands[0], "those words are there") if len(stands) == 1 else (None, "")
    score = {}
    for c, w in words.items():
        score[w] = max(score.get(w, 0), difflib.SequenceMatcher(None, said, w).ratio())
    best = sorted(score, key=score.get, reverse=True)[:2]
    if best and score[best[0]] >= NEAR and (len(best) < 2 or score[best[0]] - score[best[1]] >= CLEAR):
        return next(c for c in choice.options if words[c] == best[0]), "spelling"
    if mean and choice.what != "call" and len(said) > 2:
        some = sorted(score, key=score.get, reverse=True)[:60]
        got = dict(zip(some, mean(choice.said, some)))
        best = sorted(got, key=got.get, reverse=True)[:2]
        if best and got[best[0]] >= MEANS and (len(best) < 2 or got[best[0]] - got[best[1]] >= AHEAD):
            return next(c for c in choice.options if words[c] == best[0]), "meaning"
    return None, ""


def named(cell, names, mean) -> Optional[Edit]:
    """A call, a column, a heading, a control or an element that is not there, and one that clearly is meant."""
    after = 0
    for _ in range(8):
        got = h.hook(cell + "\n", names, after)
        if got is None:
            return None
        pick, how = _clear(got, mean)
        if pick:
            return got.start, min(got.end, len(cell)), pick, "no %s %r here (%s)" % (got.what, got.said, how)
        after = got.end
    return None


def filters(cell, names, mean) -> Optional[Edit]:
    """A column asked for as if it were an attribute of the row: find("tr", {"Year": "2013"})."""
    for n in ast.walk(_tree(cell)):
        if _is(n, "find", "find_all") and _tag_said(n) == "tr" and len(n.args) == 2 and isinstance(n.args[1], ast.Dict) and n.args[1].keys:
            table = h._table_of(_value(cell, n.func.value, names))
            keys = [getattr(k, "value", None) for k in n.args[1].keys]
            if table is not None and all(isinstance(k, str) and table._column(k) is not None for k in keys):
                code = "%s.where(**%s)" % (_code(cell, n.func.value), _code(cell, n.args[1]))
                return (*_span(cell, n), code + ("[0]" if n.func.attr == "find" else ""), "a row's cells are its columns, not attributes")
    return None


def invented(cell, names, mean) -> Optional[Edit]:
    """A class or an id, which our pages do not keep (only href, src and alt), so that nothing can match; and the tag alone says
    what is meant: every heading, or the one table. A real class is dropped too: the answer may be wider than was asked."""
    for n in ast.walk(_tree(cell)):
        tag = _tag_said(n) if _is(n, "find", "find_all") else ""
        if not tag or tag in (_HOLDS - {"table"}) | {"a", "li", "span"}:  # every link, or every box, is not what was meant
            continue
        some = n.args[1] if len(n.args) == 2 and isinstance(n.args[1], ast.Dict) else None
        asked = [(k.arg, k.value) for k in n.keywords] + [(getattr(k, "value", None), v) for k, v in (zip(some.keys, some.values) if some else ())]
        if len(asked) != 1 or asked[0][0] not in ("class", "class_", "id") or not isinstance(getattr(asked[0][1], "value", None), str) or len(n.args) > 1 and not some:
            continue
        on, (key, said) = _value(cell, n.func.value, names), asked[0]
        if not isinstance(on, _f.Tag) or any(_f._hit(said.value, t.attrs.get(key.rstrip("_"))) for t in on.page.descendants):
            continue
        left = on.find_all(tag)
        if left and (n.func.attr == "find_all" or len(left) == 1):
            return (*_span(cell, n), "%s(%s)" % (_code(cell, n.func), _code(cell, n.args[0])), "the page as kept has no %s %r; every %s is given" % (key.rstrip("_"), said.value, tag))
    return None


def many(cell, names, mean) -> Optional[Edit]:
    """One where several are meant, and the other way round."""
    tree = _tree(cell)
    single = lambda c: _is(c, "find") and _tag_said(c) and _tag_said(c) not in _HOLDS and not any(k.arg in ("css", "xpath") for k in c.keywords)

    def plural(call):
        at = _span(cell, call.func.value)[1]
        return at + cell[at:].index("find"), at + cell[at:].index("find") + 4, "find_all", "find gives one, and several are meant"
    for n in ast.walk(tree):
        if isinstance(n, ast.Subscript) and single(n.value) and (isinstance(n.slice, (ast.Slice, ast.UnaryOp)) or isinstance(getattr(n.slice, "value", None), int)):
            return plural(n.value)
        if isinstance(n, ast.Call) and getattr(n.func, "id", "") in ("len", "enumerate", "sorted", "list") and n.args and single(n.args[0]):
            return plural(n.args[0])
        if isinstance(n, (ast.For, ast.comprehension)) and single(n.iter):
            return plural(n.iter)
    calls = {id(n.func) for n in ast.walk(tree) if isinstance(n, ast.Call)}
    for n in ast.walk(tree):
        if isinstance(n, ast.Attribute) and n.attr in _VALUES and id(n) not in calls:
            got = _value(cell, n.value, names)
            if isinstance(got, list) and got and all(isinstance(t, _f.Tag) for t in got) and not hasattr(got, n.attr):
                return (*_span(cell, n), "[x.%s for x in %s]" % (n.attr, _code(cell, n.value)), "a list has no %s; each of them does" % n.attr)
    return None


def brackets(cell, names, mean) -> Optional[Edit]:
    """A value called like a function, and a function left uncalled."""
    tree = _tree(cell)
    calls = {id(n.func) for n in ast.walk(tree) if isinstance(n, ast.Call)}
    shown = {id(n.value) for n in tree.body if isinstance(n, ast.Expr)} | {id(a) for n in ast.walk(tree) if isinstance(n, ast.Call) and getattr(n.func, "id", "") in ("print", "len", "str") for a in n.args}
    for n in ast.walk(tree):
        if isinstance(n, ast.Call) and not n.args and not n.keywords and isinstance(n.func, ast.Attribute) and n.func.attr in _VALUES | {"rows", "columns", "children", "parent"}:
            on = _value(cell, n.func.value, names)
            if isinstance(on, _f.Tag) and hasattr(on, n.func.attr) and not callable(getattr(on, n.func.attr)):
                return (*_span(cell, n), _code(cell, n.func), "%s is a value, not a call" % n.func.attr)
        if isinstance(n, ast.Attribute) and id(n) not in calls and id(n) in shown and n.attr in ("lower", "upper", "strip", "title", "get_text", "split"):
            on = _value(cell, n.value, names)
            if isinstance(on, (str, _f.Tag)) and callable(getattr(on, n.attr, None)):
                return (*_span(cell, n), _code(cell, n) + "()", "%s has to be called" % n.attr)
    return None


def case(cell, names, mean) -> Optional[Edit]:
    """Capitals looked for in words just made small."""
    for n in ast.walk(_tree(cell)):
        if isinstance(n, ast.Compare) and len(n.ops) == 1 and isinstance(n.ops[0], (ast.In, ast.NotIn, ast.Eq, ast.NotEq)):
            for a, b in ((n.left, n.comparators[0]), (n.comparators[0], n.left)):
                if isinstance(a, ast.Constant) and isinstance(a.value, str) and _is(b, "lower", "upper") and not b.args:
                    want = getattr(a.value, b.func.attr)()
                    if want != a.value:
                        return (*_span(cell, a), repr(want).replace("'", '"') if '"' not in want else repr(want), "compared with words made %s-case" % b.func.attr)
    return None


def number(cell, names, mean) -> Optional[Edit]:
    """Words where a number is meant: a cell of a table counts as its number, its .text does not."""
    text = lambda n: isinstance(n, ast.Attribute) and n.attr == "text"
    drop = lambda n: (*_span(cell, n), _code(cell, n.value), "compared as a number")
    for n in ast.walk(_tree(cell)):
        if isinstance(n, ast.Compare) and len(n.ops) == 1 and isinstance(n.ops[0], (ast.Lt, ast.Gt, ast.LtE, ast.GtE)):
            for a, b in ((n.left, n.comparators[0]), (n.comparators[0], n.left)):
                if text(a) and isinstance(b, ast.Constant) and isinstance(b.value, (int, float)):
                    return drop(a)
        if isinstance(n, ast.Call) and getattr(n.func, "id", "") in ("int", "float") and len(n.args) == 1:
            a = n.args[0]
            a = a.func.value if _is(a, "replace", "strip") and text(a.func.value) else a
            if text(a):  # int("1,960") stops; int(cell) reads it
                return (*_span(cell, n.args[0]), _code(cell, a.value), "read as a number")
        if isinstance(n, ast.Call) and getattr(n.func, "id", "") == "sum" and n.args and isinstance(n.args[0], (ast.GeneratorExp, ast.ListComp)) and text(n.args[0].elt):
            return drop(n.args[0].elt)
        if isinstance(n, ast.Call) and getattr(n.func, "id", "") in ("max", "min", "sorted"):
            key = next((k.value for k in n.keywords if k.arg == "key"), None)
            if isinstance(key, ast.Lambda) and text(key.body) and n.args:
                some = _value(cell, n.args[0], names)
                try:
                    cells = [eval(compile(ast.Expression(key.body.value), "cell", "eval"), {key.args.args[0].arg: x}) for x in some[:5]] if h._reads_only(key.body) else []
                except Exception:  # noqa: BLE001
                    cells = []
                if cells and all(re.fullmatch(r"[\d,.\s%$€£-]+", c.text or "x") for c in cells):
                    return drop(key.body)
    return None


def saving(cell, names, mean) -> Optional[Edit]:
    """A list or an element given to write(), which takes words."""
    for n in ast.walk(_tree(cell)):
        if _is(n, "write") and n.args and not isinstance(n.args[-1], (ast.Constant, ast.JoinedStr, ast.BinOp)):
            a = n.args[-1]
            code = _code(cell, a)
            if isinstance(a, (ast.GeneratorExp, ast.ListComp, ast.List)):
                x, y = _span(cell, a)
                if isinstance(a, ast.GeneratorExp) and cell[:x].rstrip().endswith("write"):  # alone in its call, its brackets are the call's
                    x, y = x + 1, y - 1
                return x, y, '"\\n".join(map(str, %s))' % code, "a file takes words, not a list"
            got = _value(cell, a, names)
            if isinstance(got, list):
                return (*_span(cell, a), '"\\n".join(map(str, %s))' % code, "a file takes words, not a list")
            if isinstance(got, _f.Tag):
                return (*_span(cell, a), code + ".text", "a file takes words, not an element")
    return None


def show(cell, names, mean) -> Optional[Edit]:
    """A cell that ends without showing what it found."""
    tree = _tree(cell)
    if not tree.body or any(isinstance(n, ast.Call) and (getattr(n.func, "id", "") in ("print", "display") or _is(n, "write", "click", "fill", "submit", "search", "note")) for n in ast.walk(tree)):
        return None
    last = tree.body[-1]
    if isinstance(last, ast.Assign) and isinstance(last.targets[0], ast.Name) and not isinstance(last.value, ast.Lambda):
        return len(cell.rstrip()), len(cell), "\n" + last.targets[0].id, "nothing was shown"
    if isinstance(last, ast.For) and len(last.body) == 1:
        inner = last.body[0]
        inner = inner.body[0] if isinstance(inner, ast.If) and len(inner.body) == 1 and not inner.orelse else inner
        if isinstance(inner, ast.Expr) and not _is(inner.value, "append", "add", "update", "extend"):
            return (*_span(cell, inner.value), "print(%s)" % _code(cell, inner.value), "a loop shows nothing by itself")
        if isinstance(inner, ast.Expr) and isinstance(inner.value.func.value, ast.Name):
            return len(cell.rstrip()), len(cell), "\n" + inner.value.func.value.id, "nothing was shown"
    return None


#: The snaps that need the cell alone, for a note whose kernel has not started.
ALONE = (form, kept, case, show)
SNAPS = (form, ours, imports, kept, spelling, address, filters, named, invented, many, brackets, case, number, saving, show)

_EMBED: List[Any] = [None]


def meaning(said: str, options: List[str]) -> List[float]:
    """How close in meaning each option is, by the embedder the app already has: the sidecar's, asked from a note's kernel, and
    one of its own on the processor where there is no sidecar."""
    import numpy as np
    if getattr(_f, "BASE", "").startswith("http") and not _f.BASE.endswith(":0"):
        import json
        import urllib.request
        ask = urllib.request.Request(_f.BASE + "/embed", data=json.dumps({"texts": [said, *options]}).encode(), headers={"content-type": "application/json"})
        with urllib.request.urlopen(ask, timeout=10) as r:
            return [float(x) for x in json.load(r)["near"]]
    if _EMBED[0] is None:
        from .core.embedding_service import EmbeddingService
        _EMBED[0] = EmbeddingService(device="cpu")
    v = np.asarray(_EMBED[0].embed_texts([said, *options]))
    v = v / np.linalg.norm(v, axis=1, keepdims=True)
    return [float(x) for x in v[1:] @ v[0]]


def snap(cell: str, names: Dict[str, Any], mean: Optional[Callable] = meaning, snaps=SNAPS) -> Tuple[str, List[Dict[str, str]]]:
    """The cell put right, and the list of changes: {snap, at, was, now, why}, each on the cell the one before left. Nothing is run and nothing is tried twice."""
    changes: List[Dict[str, str]] = []
    for one in snaps:
        for _ in range(6):  # the same slip may stand in several places
            if one is not form and _tree(cell) is None:
                break
            edit = one(cell, names, mean)
            if edit is None:
                break
            a, b, new, why = edit
            better = cell[:a] + new + cell[b:]
            if better == cell or _tree(better) is None:
                break
            changes.append({"snap": one.__name__, "at": a, "was": cell[a:b], "now": new, "why": why})
            cell = better
    return cell, changes
