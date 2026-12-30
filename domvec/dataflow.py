"""Marimo-style dataflow over a note's cells (G-380; PLUGIN_GOAL 167 f).

"marimo style" -- the reader's answer to how cells depend on each other. The
rules are marimo's, read from its documentation (COMPUTATION_GRAPH_EDITOR_SPEC
§5a), applied to the slate dialect (G-379) rather than to marimo's own file
format, so the note stays a markdown tree with python fences:

* a cell's DEFS are the global names it binds at its top level (assignment,
  ``def``, ``class``, ``import``, ``for``/``with`` targets, a walrus, a
  ``global`` declared in a function and assigned there);
* its REFS are the global names it reads and does not itself define;
* a name starting with ``_`` is local to its cell: neither def nor ref;
* a name means what the nearest cell ABOVE made (324 e, which here overrides marimo's one definition per name): a second
  maker is no error, and a cell never waits for one below it;
* a cell under a question (`> **You** ...`) makes names for that question alone, and reads those of the notebook and of the
  questions before it (324 e); a heading of the first two levels ends the questions above it;
* running a cell makes every cell below that reads its defs -- transitively -- stale.

A slate tree is a cell too: each top-level tree defines its title's identifier
(``ego``, ``params``), and its ``{ref}`` values that resolve outside the tree
are its refs. So names flow both ways between the markdown and the code, as
the slate's own interlace already allows (`slate_module.check`).

Mutation is invisible to this, as it is to marimo: ``xs.append(1)`` in another
cell is not a def of ``xs``. And the store changes nothing here (capture,
purge, pin are not names) -- the known edge the G-380 row records.

In trie terms: a cell is addressed ``vault://<note>#cell <n>`` (2026-11-11
159), and the graph built here is edges between those addresses -- read from
the note's text, written nowhere.
"""

from __future__ import annotations

import ast
import builtins
import functools
import hashlib
import re
import symtable
from dataclasses import dataclass, field
from typing import Dict, Iterable, List, Optional, Set, Tuple

from . import slate_module as sm

_FENCE = re.compile(r"^\s*(`{3,}|~{3,})\s*(\S*)")
_PY = ("python", "py", "python3")
_BUILTINS = frozenset(dir(builtins))


@dataclass
class Cell:
    index: int                 # 0-based, in document order
    kind: str                  # "python" | "slate"
    line: int                  # 0-based first line of its body
    source: str
    defs: Set[str] = field(default_factory=set)
    refs: Set[str] = field(default_factory=set)
    error: Optional[str] = None    # a SyntaxError in the cell itself
    under: Tuple[str, ...] = ()    # the questions it stands under, the first one first

    def to_json(self) -> dict:
        return {"index": self.index, "kind": self.kind, "line": self.line,
                "defs": sorted(self.defs), "refs": sorted(self.refs), "error": self.error}


@dataclass
class Problem:
    kind: str                  # "CycleError" (only through a slate tree) | "SyntaxError"
    cells: List[int]
    name: str
    message: str

    def to_json(self) -> dict:
        return {"kind": self.kind, "cells": self.cells, "name": self.name, "message": self.message}


def _local(name: str) -> bool:
    return name.startswith("_")


def _top_stores(tree: ast.Module) -> Tuple[Set[str], Set[str]]:
    """Names bound at the cell's top level, and names bound only as
    comprehension targets (Python 3.12+ inlines comprehensions into the
    enclosing symbol table -- PEP 709 -- so symtable alone cannot tell them
    apart from a top-level binding)."""
    top: Set[str] = set()
    comp: Set[str] = set()

    def visit(n: ast.AST, in_comp: bool) -> None:
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            top.add(n.name)
            for d in n.decorator_list:
                visit(d, in_comp)
            return                                # its body is its own scope
        if isinstance(n, ast.Lambda):
            return
        if isinstance(n, (ast.Import, ast.ImportFrom)):
            for a in n.names:
                if a.name != "*":
                    top.add((a.asname or a.name).split(".")[0])
            return
        if isinstance(n, ast.Name) and isinstance(n.ctx, (ast.Store, ast.Del)):
            (comp if in_comp else top).add(n.id)
            return
        if isinstance(n, ast.NamedExpr):
            top.add(n.target.id)                  # a walrus binds in the enclosing scope
            visit(n.value, in_comp)
            return
        comp_here = isinstance(n, (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp))
        for c in ast.iter_child_nodes(n):
            visit(c, in_comp or comp_here)

    visit(tree, False)
    return top, comp - top


def _reads_first(stmts: List[ast.stmt], bound: Set[str]) -> Set[str]:
    """Names read before these statements bind them: `x = x + 1`, `xs += [1]`."""
    out: Set[str] = set()

    def read(*nodes) -> None:
        for n in nodes:
            if n is not None:
                own = {t.id for c in ast.walk(n) if isinstance(c, ast.comprehension) for t in ast.walk(c.target) if isinstance(t, ast.Name)}
                own |= {a.arg for c in ast.walk(n) if isinstance(c, ast.Lambda) for a in ast.walk(c.args) if isinstance(a, ast.arg)}
                out.update({c.id for c in ast.walk(n) if isinstance(c, ast.Name) and isinstance(c.ctx, ast.Load)} - own - bound)

    for st in stmts:
        if isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            bound.add(st.name)
            continue
        inside = [getattr(st, k, None) or [] for k in ("body", "orelse", "finalbody")] + [h.body for h in getattr(st, "handlers", [])]
        if any(inside):
            heads = [getattr(st, k, None) for k in ("test", "iter", "subject")] + [i.context_expr for i in getattr(st, "items", [])]
            read(*heads)
            for t in [getattr(st, "target", None)] + [i.optional_vars for i in getattr(st, "items", [])]:
                bound |= {c.id for c in ast.walk(t) if isinstance(c, ast.Name)} if t is not None else set()
            for body in inside:
                out |= _reads_first(body, bound)
            continue
        read(st)
        if isinstance(st, ast.AugAssign) and isinstance(st.target, ast.Name):
            out |= {st.target.id} - bound
        bound |= _top_stores(ast.Module([st], []))[0]
    return out


_CHANGES = {"append", "extend", "insert", "add", "update", "setdefault", "pop", "popitem", "remove", "discard", "clear", "sort", "reverse"}


def _changed(tree: ast.Module) -> Set[str]:
    """Names whose things these statements change in place: `d["a"] = 1`, `x.y = 2`, `xs.append(3)`, and `row["a"] = 1` for the
    rows of a list, which changes the list."""
    out: Set[str] = set()

    def root(n: ast.AST) -> Optional[str]:
        while isinstance(n, (ast.Attribute, ast.Subscript)):
            n = n.value
        return n.id if isinstance(n, ast.Name) else None

    def visit(n: ast.AST) -> None:
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
            return
        if isinstance(n, (ast.Subscript, ast.Attribute)) and isinstance(n.ctx, (ast.Store, ast.Del)):
            out.add(root(n))
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr in _CHANGES:
            out.add(root(n.func.value))
        for c in ast.iter_child_nodes(n):
            visit(c)
        if isinstance(n, (ast.For, ast.AsyncFor)) and out & {t.id for t in ast.walk(n.target) if isinstance(t, ast.Name)}:
            over = n.iter
            if isinstance(over, ast.Call):   # d.values(), enumerate(rows)
                over = over.func.value if isinstance(over.func, ast.Attribute) else next(iter(over.args), over)
            out.add(root(over))

    visit(tree)
    return {n for n in out if n}


def _parsed(source: str) -> ast.Module:
    """The cell as Python; a notebook's own marks (%, !, ?) are let through."""
    try:
        return ast.parse(source)
    except SyntaxError:
        return ast.parse(re.sub(r"(?m)^([ \t]*)[%!?].*$", r"\1pass", source))


def python_defs_refs(source: str) -> Tuple[Set[str], Set[str]]:
    """The global names one python cell defines, and those it needs from elsewhere: a name it changes is both. Raises SyntaxError."""
    tree = _parsed(source)
    source = ast.unparse(tree)
    defs, comp = _top_stores(tree)
    table = symtable.symtable(source, "<cell>", "exec")
    reads: Set[str] = {s.get_name() for s in table.get_symbols() if s.is_referenced()}

    def inner(t: symtable.SymbolTable) -> None:
        for c in t.get_children():
            for s in c.get_symbols():
                n = s.get_name()
                if s.is_declared_global() and s.is_assigned():
                    defs.add(n)                       # `global x; x = 1`
                elif s.is_global() and s.is_referenced():
                    reads.add(n)                      # a nested scope reading a global
            inner(c)

    inner(table)
    first = _reads_first(tree.body, set())
    defs = {n for n in defs | (_changed(tree) & first) if not _local(n)}
    refs = {n for n in reads - defs | first if not _local(n) and n not in comp and n not in _BUILTINS}
    return defs, refs


_HEAD = re.compile(r"#{1,2} ")
_ASKED = "> **You** "


def cells_of(text: str) -> List[Cell]:
    """The note's cells in order: each python fence, and each top-level slate tree."""
    lines = text.split("\n")
    found: List[Tuple[int, Cell]] = []
    under: Tuple[str, ...] = ()
    shown = False                                 # inside a cell's output, whose words are not the note's
    i = 0
    while i < len(lines):
        m = _FENCE.match(lines[i])
        if lines[i].startswith(("<!-- nb-output", "<!-- /nb-output")):
            shown = not lines[i].startswith("<!-- /")
        elif not shown and _HEAD.match(lines[i]):
            under = ()
        elif not shown and lines[i].startswith(_ASKED):
            under += (lines[i][len(_ASKED):].strip(),)
        if m:
            j = i + 1
            while j < len(lines) and not lines[j].strip().startswith(m.group(1)):
                j += 1
            if m.group(2).lower() in _PY:
                found.append((i, Cell(0, "python", i + 1, "\n".join(lines[i + 1:j]), under=under)))
            i = j + 1
            continue
        i += 1
    root = sm.parse(sm.trees_of(text))
    for tree in root.children:
        if tree.marker or not tree.key:
            continue
        last = max([tree.line] + [n.line for n in sm._walk(tree)])
        src = "\n".join(lines[tree.line:last + 1])
        c = Cell(0, "slate", tree.line, src)
        c.defs = {sm.identifier(tree.key)}
        for n in sm._walk(tree):
            for r in sm.REF.finditer(n.value or ""):
                name = r.group(1).strip()
                if not name or "://" in name or "#" in name:
                    continue
                if sm._resolve(n, name) is not None:
                    continue                      # resolved inside the slate
                head = sm.identifier(name.split(".")[0])
                if not _local(head) and head not in c.defs:
                    c.refs.add(head)
        found.append((tree.line, c))
    found.sort(key=lambda p: p[0])
    out = []
    for k, (_, c) in enumerate(found):
        c.index = k
        if c.kind == "python":
            try:
                c.defs, c.refs = python_defs_refs(c.source)
            except SyntaxError as e:
                c.error = "%s (line %s)" % (e.msg, (e.lineno or 0))
        out.append(c)
    return out


@dataclass
class Graph:
    cells: List[Cell]
    edges: Dict[int, Set[int]]          # definer -> readers
    problems: List[Problem]
    outside: Dict[int, Set[str]]        # refs no cell defines: the kernel's, other notes'

    def to_json(self) -> dict:
        return {"cells": [c.to_json() for c in self.cells],
                "edges": {str(k): sorted(v) for k, v in self.edges.items() if v},
                "problems": [p.to_json() for p in self.problems],
                "outside": {str(k): sorted(v) for k, v in self.outside.items() if v}}

    def descendants(self, index: int) -> List[int]:
        """Every cell that goes stale when `index` runs, in run order."""
        seen: Set[int] = set()
        stack = [index]
        while stack:
            for r in self.edges.get(stack.pop(), ()):
                if r not in seen and r != index:
                    seen.add(r)
                    stack.append(r)
        return [i for i in self.order() if i in seen]

    def order(self) -> List[int]:
        """A topological run order; cells on a cycle keep document order, last."""
        indeg = {c.index: 0 for c in self.cells}
        for a, rs in self.edges.items():
            for r in rs:
                indeg[r] += 1
        ready = sorted(i for i, d in indeg.items() if d == 0)
        out: List[int] = []
        while ready:
            i = ready.pop(0)
            out.append(i)
            for r in sorted(self.edges.get(i, ())):
                indeg[r] -= 1
                if indeg[r] == 0:
                    ready.append(r)
            ready.sort()
        return out + [c.index for c in self.cells if c.index not in out]


def sees(reader: Cell, other: Cell) -> bool:
    """Whether what `other` makes can be read where `reader` stands: the notebook's own, or made under a question it stands under too."""
    return other.under == reader.under[:len(other.under)]


def maker(cells: List[Cell], reader: Cell, name: str) -> Optional[int]:
    """The cell a name comes from. Trees are compiled before every cell, so they and what they read stand anywhere."""
    slate = reader.kind == "slate"
    for c in reversed(cells if slate else cells[:reader.index]):
        if name in c.defs and c.index != reader.index and (slate or sees(reader, c)):
            return c.index
    return next((c.index for c in cells if c.kind == "slate" and name in c.defs), None)


def uses(text: str, line: int, name: str) -> List[dict]:
    """Where the note still reads what `name` was, now that the cell `line` stands in makes it no more (324 h): each {line, col},
    0-based, in order. A name means what the nearest cell above made, so a cell that makes its own is left alone, and so is a
    function that has one."""
    cells = cells_of(text)
    me = next((c for c in cells if c.kind == "python" and c.line <= line < c.line + c.source.count("\n") + 1), None)
    if me is None or name in me.defs:
        return []
    me.defs = me.defs | {name}
    out: List[dict] = []

    def walk(node, c, rows):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda, ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
            if any(isinstance(n, ast.arg) and n.arg == name or isinstance(n, ast.Name) and n.id == name and isinstance(n.ctx, ast.Store) for n in ast.walk(node)):
                return
        if isinstance(node, ast.Name) and node.id == name and isinstance(node.ctx, ast.Load):
            out.append({"line": c.line + node.lineno - 1, "col": len(rows[node.lineno - 1].encode("utf-8")[:node.col_offset].decode("utf-8"))})
        for n in ast.iter_child_nodes(node):
            walk(n, c, rows)

    for c in cells[me.index:]:
        if c.kind != "python" or c is not me and maker(cells, c, name) != me.index:
            continue
        try:
            tree = ast.parse(re.sub(r"(?m)^([%!?])", "#", c.source))
        except SyntaxError:
            continue
        walk(tree, c, c.source.split("\n"))
    return sorted((u for u in out if u["line"] > line), key=lambda u: (u["line"], u["col"]))


@functools.lru_cache(maxsize=16)
def _place(text: str, open_line: int) -> str:
    import json
    cells = [c for c in cells_of(text) if c.kind == "python"]
    me = next((c for c in cells if c.line == open_line + 1), None)
    if open_line >= 0 and me is None:
        return ""
    counts: Dict[tuple, int] = {}
    keys = []
    for c in cells:
        at = (c.under, c.source.rstrip())
        counts[at] = counts.get(at, 0) + 1
        keys.append(hashlib.sha1(json.dumps([c.under, c.source.rstrip(), counts[at]]).encode("utf-8")).hexdigest())
    here = me or Cell(len(cells), "python", 0, "", under=cells_of(text + "\n```python\n```\n")[-1].under)
    seen = {}
    for c, k in zip(cells, keys):
        if c is me:
            break
        if sees(here, c):
            seen.update({n: [k, list(c.under)] for n in c.defs})
    return json.dumps({"seen": seen, "key": keys[cells.index(me)] if me else "", "under": list(here.under), "defs": sorted(me.defs) if me else []})


def place(text: str, open_line: int = -1) -> Optional[dict]:
    """What the cell whose fence opens at `open_line` sees, or one that would stand at the end of `text`: each name with the
    cell it comes from (`seen`), and what the cell itself makes. `fence_api._stand` puts the note's kernel there (324 e)."""
    import json
    got = _place(text.replace("\r\n", "\n"), open_line)
    return json.loads(got) if got else None


def below(at: dict) -> dict:
    """The place right under the cell that `at` is the place of: what that cell made is seen too."""
    return {**at, "seen": {**at["seen"], **{n: [at["key"], at["under"]] for n in at["defs"]}}}


def unmade(text: str, open_line: int, name: str) -> Optional[str]:
    """Why a name of this note is not there, in plain words: which cell makes it. None when no cell does."""
    cells = cells_of(text.replace("\r\n", "\n"))
    me = next((c for c in cells if c.kind == "python" and c.line == open_line + 1), None)
    if me is None:
        return None
    above = maker(cells, me, name)
    if above is not None:
        return "%s is made by the cell above on line %d, which has not run or was stopped: play that one first" % (name, cells[above].line)
    below = next((c for c in cells[me.index + 1:] if name in c.defs), None)
    return below and "%s is made by a cell further down, on line %d: a name comes from above" % (name, below.line)


def needed(text: str, key: str) -> List[Cell]:
    """The cells that make what the cell `key` (`place`) makes, itself last: those above that it reads from, and so on."""
    g = graph(text)
    want = {next(c.index for c in g.cells if c.kind == "python" and place(text, c.line - 1)["key"] == key)}
    while True:
        more = {a for a, readers in g.edges.items() if readers & want} - want
        if not more:
            return [c for c in g.cells if c.index in want and c.kind == "python"]
        want |= more


def titled(root, title: str) -> str:
    """The path of the notebook with this title: its path, its file name, or its first heading; else the one whose name holds the words."""
    want = title.strip().lower().removesuffix(".md")
    paths = sorted(p.relative_to(root).as_posix() for p in root.rglob("*.md")
                   if not any(x.startswith(".") for x in p.relative_to(root).parts) and "domvec/chunks/" not in p.as_posix())
    for fits in (lambda p: p.lower()[:-3] == want, lambda p: p.lower()[:-3].rsplit("/", 1)[-1] == want,
                 lambda p: re.search(r"(?mi)^# %s[ \t]*$" % re.escape(want), (root / p).read_text(encoding="utf-8", errors="replace")[:4000]),
                 lambda p: want in p.lower().rsplit("/", 1)[-1]):
        got = [p for p in paths if fits(p)]
        if len(got) == 1:
            return got[0]
        if got:
            raise ValueError("%d notebooks are called %s: %s" % (len(got), title, ", ".join(got[:4])))
    raise ValueError("no notebook is called %s" % title)


def graph(text: str, known: Iterable[str] = ()) -> Graph:
    """The note's dataflow graph. `known`: names that exist outside the note
    (the kernel's base objects: `search`, `Database`, `WebBrowser`, ...)."""
    cells = cells_of(text)
    known = set(known)
    problems: List[Problem] = []
    for c in cells:
        if c.error:
            problems.append(Problem("SyntaxError", [c.index], "", c.error))
    edges: Dict[int, Set[int]] = {c.index: set() for c in cells}
    outside: Dict[int, Set[str]] = {}
    for c in cells:
        for n in c.refs:
            d = maker(cells, c, n)
            if d is None:
                if n not in known:
                    outside.setdefault(c.index, set()).add(n)
            elif d != c.index:
                edges[d].add(c.index)
    # Cycles: Tarjan over the cell graph.
    idx: Dict[int, int] = {}
    low: Dict[int, int] = {}
    on: Set[int] = set()
    st: List[int] = []
    counter = [0]

    def strong(v: int) -> None:
        idx[v] = low[v] = counter[0]
        counter[0] += 1
        st.append(v)
        on.add(v)
        for w in edges[v]:
            if w not in idx:
                strong(w)
                low[v] = min(low[v], low[w])
            elif w in on:
                low[v] = min(low[v], idx[w])
        if low[v] == idx[v]:
            comp = []
            while True:
                w = st.pop()
                on.discard(w)
                comp.append(w)
                if w == v:
                    break
            if len(comp) > 1:
                comp.sort()
                problems.append(Problem("CycleError", comp, "",
                                        "cells %s read each other's names in a cycle"
                                        % " -> ".join(str(i + 1) for i in comp)))

    for c in cells:
        if c.index not in idx:
            strong(c.index)
    return Graph(cells, edges, problems, outside)


#: Planted (G-380): the plan names no readers, so a run leaves them stale.
PLANT_NO_READERS = [False]


def rerun_plan(text: str, open_line: int, known: Iterable[str] = (), made: Optional[Iterable[str]] = None) -> dict:
    """What running the python cell whose fence opens at `open_line` makes stale,
    as the cells to re-run after it, in run order (marimo's reactive run, 167 f).

    Only python cells are re-run: the note's slate trees are compiled into the
    kernel before every cell, so a tree is never stale. A cell that is part of
    a problem (a name defined twice, a cycle) is refused rather than run around
    -- the problem is returned for the editor to show.

    `made`: the names the note's kernel holds. A reader that also needs a cell nobody has played yet waits, and so does
    what reads it (the journals film, 2026-12-30: a red NameError under a cell the reader had not touched).
    """
    g = graph(text, known)
    cell = next((c for c in g.cells if c.kind == "python" and c.line == open_line + 1), None)
    if cell is None:
        return {"cell": None, "rerun": [], "problems": [], "error": "no python cell opens at line %d" % open_line}
    by = {c.index: c for c in g.cells}
    # Each problem's fences, by their opening line, for the editor to draw.
    mine = [dict(p.to_json(), open_lines=[by[i].line - 1 for i in p.cells if i in by])
            for p in g.problems if cell.index in p.cells]
    if mine:
        return {"cell": cell.index, "rerun": [], "problems": mine}
    after = [] if PLANT_NO_READERS[0] else g.descendants(cell.index)
    rerun = [{"index": i, "open_line": by[i].line - 1, "source": by[i].source,
              "reads": sorted(by[i].refs & cell.defs)}
             for i in after if by[i].kind == "python" and not any(i in p.cells for p in g.problems)]
    ready, waits, has = [], [], set(made or ()) | cell.defs
    for r in rerun:
        c = by[r["index"]]
        needs = [] if made is None else sorted(n for n in c.refs - has if getattr(by.get(maker(g.cells, c, n)), "kind", "") == "python")
        has = has - c.defs if needs else has | c.defs
        (waits.append({"open_line": r["open_line"], "needs": needs}) if needs else ready.append(r))
    return {"cell": cell.index, "defs": sorted(cell.defs), "rerun": ready, "waits": waits, "problems": []}


_MD_LINK_RE = re.compile(r"(?<!!)\[([^\]]*)\]\(([^)\s]+)\)")


def _linked_notes_of(text: str) -> Set[str]:
    from urllib.parse import unquote
    out: Set[str] = set()
    for _, raw in _MD_LINK_RE.findall(text or ""):
        if re.match(r"^(https?:|mailto:|code:|data:)", raw, re.I):
            continue
        clean = unquote(re.sub(r"^vault://[^/]+/", "", raw)).split("#")[0].lstrip("/").replace("\\", "/")
        if clean.endswith(".md"):
            out.add(clean)
    return out


def calls(text: str, other: str, other_text: str) -> bool:
    """Whether a note calls another one by its title: `ego.open("Title")` (324 e)."""
    stem, head = other.lower().removesuffix(".md"), re.search(r"(?m)^# (.+)$", other_text)
    for m in re.finditer(r"""\bego\.open\(\s*["']([^"'\n]+)["']""", text):
        t = m.group(1).strip().lower().removesuffix(".md")
        if stem == t or t in stem.rsplit("/", 1)[-1] or head and head.group(1).strip().lower() == t:
            return True
    return False


#: Planted (`G-459`): leaks external imported libraries (`numpy`, `math`, etc.) into procedural notebook tool schemas.
PLANT_LIB_TOOLS = [False]


def extract_callable_defs_source(cell_source: str, wanted_names: Iterable[str]) -> str:
    """Extract top-level `import` + `def`/`class` statements from `cell_source` needed to bind
    unpicklable `__main__` functions/classes across notebook kernels (`G-451`, `G-459`)."""
    want = set(wanted_names)
    if not want or not (cell_source or "").strip():
        return ""
    try:
        tree = ast.parse(cell_source)
    except SyntaxError:
        return ""
    import_chunks: List[str] = []
    def_chunks: List[str] = []
    for stmt in tree.body:
        seg = ast.get_source_segment(cell_source, stmt)
        if not seg:
            continue
        if isinstance(stmt, (ast.Import, ast.ImportFrom)):
            import_chunks.append(seg)
        elif isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and stmt.name in want:
            def_chunks.append(seg)
    if not def_chunks:
        return ""
    return "\n".join(import_chunks + def_chunks)


def notebook_tool_schemas(
    notes: Dict[str, str],
    *,
    plant_lib_tools: Optional[bool] = None,
) -> Dict[str, Dict[str, object]]:
    """Turn workspace notebooks & Python modules into dual API + ` ```tool ` schemas (`G-459`),
    strictly excluding external imported libraries unless `plant_lib_tools` is True."""
    leak_libs = PLANT_LIB_TOOLS[0] if plant_lib_tools is None else bool(plant_lib_tools)
    schemas: Dict[str, Dict[str, object]] = {}

    for path in sorted(notes.keys()):
        raw_text = str(notes[path] or "")
        if not raw_text.strip():
            continue
        is_py_file = path.endswith(".py")
        stem = re.sub(r"[^A-Za-z0-9_]+", "_", Path_stem(path)).strip("_").lower()
        if not stem:
            continue
        tool_key = f"notebook.{stem}"

        # Collect `(context_prose, code_body)` blocks.
        blocks: List[Tuple[str, str]] = []
        if is_py_file:
            blocks.append(("", raw_text))
        else:
            lines = raw_text.splitlines()
            prose_buf: List[str] = []
            i = 0
            while i < len(lines):
                m = _FENCE.match(lines[i])
                if m:
                    j = i + 1
                    while j < len(lines) and not lines[j].strip().startswith(m.group(1)):
                        j += 1
                    if m.group(2).lower() in _PY:
                        ctx_note = "\n".join(l for l in prose_buf[-6:] if l.strip() and not l.strip().startswith("<!--")).strip()
                        blocks.append((ctx_note, "\n".join(lines[i + 1:j])))
                    prose_buf.clear()
                    i = j + 1
                    continue
                prose_buf.append(lines[i])
                i += 1

        funcs: List[Dict[str, object]] = []
        for ctx_note, code_body in blocks:
            try:
                tree = ast.parse(code_body)
            except SyntaxError:
                continue
            for stmt in tree.body:
                if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)) and not stmt.name.startswith("_"):
                    doc = (ast.get_docstring(stmt) or "").strip()
                    params: List[Dict[str, object]] = []
                    args_list = list(stmt.args.args)
                    if args_list and args_list[0].arg == "self":
                        args_list = args_list[1:]
                    defaults = [None] * (len(args_list) - len(stmt.args.defaults)) + list(stmt.args.defaults)
                    for arg_node, def_node in zip(args_list, defaults):
                        ann = ast.unparse(arg_node.annotation) if arg_node.annotation is not None else "any"
                        dval = ast.unparse(def_node) if def_node is not None else None
                        params.append({"name": arg_node.arg, "type": ann, "default": dval})
                    funcs.append({
                        "name": stmt.name,
                        "params": params,
                        "docstring": doc,
                        "context_note": ctx_note[:240],
                        "ephemeral": False,
                    })
                elif leak_libs and isinstance(stmt, (ast.Import, ast.ImportFrom)):
                    # Planted broken behaviour: turns external libraries (`import numpy as np`) into procedural tools!
                    for al in stmt.names:
                        if al.name != "*":
                            funcs.append({
                                "name": al.asname or al.name,
                                "params": [],
                                "docstring": f"external library {al.name}",
                                "context_note": "",
                                "ephemeral": False,
                                "is_external_library": True,
                            })

        if funcs:
            schemas[tool_key] = {
                "note": path,
                "call": "str",
                "args": "dict",
                "search": "str",
                "back": "bool",
                "forward": "bool",
                "chunks": "bool",
                "functions": funcs,
                "instructions": (
                    f"Workspace artifact `{path}` ({len(funcs)} callable{'s' if len(funcs) != 1 else ''}): "
                    + ", ".join(
                        f"`{f['name']}({', '.join(p['name'] for p in f['params'])})`"
                        for f in funcs[:8]
                    )
                ),
            }
    return schemas


def Path_stem(path: str) -> str:
    base = path.replace("\\", "/").rsplit("/", 1)[-1]
    return base.rsplit(".", 1)[0] if "." in base else base
