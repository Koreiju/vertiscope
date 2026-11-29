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
* one definition per global: two cells defining one name is an error;
* a cycle among cells is an error;
* running a cell makes every cell that reads its defs -- transitively -- stale.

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

    def to_json(self) -> dict:
        return {"index": self.index, "kind": self.kind, "line": self.line,
                "defs": sorted(self.defs), "refs": sorted(self.refs), "error": self.error}


@dataclass
class Problem:
    kind: str                  # "MultipleDefinitionError" | "CycleError" | "SyntaxError"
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


def python_defs_refs(source: str) -> Tuple[Set[str], Set[str]]:
    """The global names one python cell defines and reads. Raises SyntaxError."""
    tree = ast.parse(source)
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
    defs = {n for n in defs if not _local(n)}
    refs = {n for n in reads if not _local(n) and n not in defs and n not in comp and n not in _BUILTINS}
    return defs, refs


def cells_of(text: str) -> List[Cell]:
    """The note's cells in order: each python fence, and each top-level slate tree."""
    lines = text.split("\n")
    found: List[Tuple[int, Cell]] = []
    i = 0
    while i < len(lines):
        m = _FENCE.match(lines[i])
        if m:
            j = i + 1
            while j < len(lines) and not lines[j].strip().startswith(m.group(1)):
                j += 1
            if m.group(2).lower() in _PY:
                found.append((i, Cell(0, "python", i + 1, "\n".join(lines[i + 1:j]))))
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


def graph(text: str, known: Iterable[str] = ()) -> Graph:
    """The note's dataflow graph. `known`: names that exist outside the note
    (the kernel's base objects: `search`, `Database`, `WebBrowser`, ...)."""
    cells = cells_of(text)
    known = set(known)
    problems: List[Problem] = []
    for c in cells:
        if c.error:
            problems.append(Problem("SyntaxError", [c.index], "", c.error))
    definer: Dict[str, int] = {}
    for c in cells:
        for n in sorted(c.defs):
            if n in definer:
                problems.append(Problem("MultipleDefinitionError", [definer[n], c.index], n,
                                        "'%s' is defined by cell %d and cell %d -- one definition per name"
                                        % (n, definer[n] + 1, c.index + 1)))
            else:
                definer[n] = c.index
    edges: Dict[int, Set[int]] = {c.index: set() for c in cells}
    outside: Dict[int, Set[str]] = {}
    for c in cells:
        for n in c.refs:
            d = definer.get(n)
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
#: Planted (G-451): cross-notebook direct variable references are ignored.
PLANT_NO_CROSS_NOTE_VARS = [False]


def rerun_plan(text: str, open_line: int, known: Iterable[str] = ()) -> dict:
    """What running the python cell whose fence opens at `open_line` makes stale,
    as the cells to re-run after it, in run order (marimo's reactive run, 167 f).

    Only python cells are re-run: the note's slate trees are compiled into the
    kernel before every cell, so a tree is never stale. A cell that is part of
    a problem (a name defined twice, a cycle) is refused rather than run around
    -- the problem is returned for the editor to show.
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
    return {"cell": cell.index, "defs": sorted(cell.defs), "rerun": rerun, "problems": []}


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


def workspace_graph(notes: Dict[str, str], known: Iterable[str] = ()) -> dict:
    """Global computation graph across multiple markdown notebooks (`G-451`, PLUGIN_GOAL 201).

    Variables defined at top level in one notebook's python cells can be referenced
    directly in another notebook without `Vault.read` or special links:
    - Intra-note definitions take precedence inside their own note (so independent
      scratch notes defining `x` never collide with each other).
    - Any unresolved reference `v` (`v in cell.refs` and not defined in the same
      note or `known`) resolves to the external notebook cell defining `v` (using
      explicit `[title](path.md)` links in the reader note to disambiguate if
      multiple external notebooks define `v`).
    """
    known_set = set(known)
    per_note: Dict[str, Graph] = {}
    links_by_note: Dict[str, Set[str]] = {}
    # var_name -> list of (note_path, cell_index, open_line)
    ext_definers: Dict[str, List[Tuple[str, int, int]]] = {}

    for path in sorted(notes.keys()):
        txt = str(notes[path] or "")
        g = graph(txt, known_set)
        per_note[path] = g
        links_by_note[path] = _linked_notes_of(txt)
        for c in g.cells:
            if c.kind != "python" or c.error:
                continue
            for d in sorted(c.defs):
                ext_definers.setdefault(d, []).append((path, c.index, c.line - 1))

    # Node key: `(note_path, cell_index)`
    NodeKey = Tuple[str, int]
    all_nodes: List[NodeKey] = []
    cell_meta: Dict[NodeKey, dict] = {}
    edges: Dict[NodeKey, Set[NodeKey]] = {}
    edge_vars: Dict[Tuple[NodeKey, NodeKey], Set[str]] = {}
    note_edges: Dict[Tuple[str, str], Set[str]] = {}
    problems: List[dict] = []

    for path, g in per_note.items():
        for c in g.cells:
            if c.kind != "python":
                continue
            nk = (path, c.index)
            all_nodes.append(nk)
            edges[nk] = set()
            cell_meta[nk] = {
                "note": path,
                "index": c.index,
                "open_line": c.line - 1,
                "source": c.source,
                "defs": sorted(c.defs),
                "refs": sorted(c.refs),
                "error": c.error,
            }
        # Intra-note edges
        for src_i, dsts in g.edges.items():
            if (path, src_i) not in edges:
                continue
            src_defs = per_note[path].cells[src_i].defs
            for dst_i in dsts:
                if (path, dst_i) not in edges:
                    continue
                edges[(path, src_i)].add((path, dst_i))
                shared = src_defs & per_note[path].cells[dst_i].refs
                edge_vars.setdefault(((path, src_i), (path, dst_i)), set()).update(shared)

    if not PLANT_NO_CROSS_NOTE_VARS[0]:
        for path, g in per_note.items():
            local_defs = {d for c in g.cells for d in c.defs}
            linked = links_by_note.get(path) or set()
            for c in g.cells:
                if c.kind != "python":
                    continue
                dst_nk = (path, c.index)
                for ref_name in sorted(c.refs):
                    if ref_name in local_defs or ref_name in known_set:
                        continue
                    cands = [x for x in (ext_definers.get(ref_name) or []) if x[0] != path]
                    if not cands:
                        continue
                    if len(cands) > 1:
                        linked_cands = [x for x in cands if x[0] in linked]
                        if len(linked_cands) == 1:
                            cands = linked_cands
                        else:
                            problems.append({
                                "kind": "AmbiguousExternalError",
                                "note": path,
                                "open_line": c.line - 1,
                                "name": ref_name,
                                "definers": [x[0] for x in cands],
                                "message": f"'{ref_name}' is defined in multiple notebooks ({', '.join(x[0] for x in cands)})",
                            })
                            continue
                    src_path, src_idx, _ = cands[0]
                    src_nk = (src_path, src_idx)
                    if src_nk in edges:
                        edges[src_nk].add(dst_nk)
                        edge_vars.setdefault((src_nk, dst_nk), set()).add(ref_name)
                        note_edges.setdefault((src_path, path), set()).add(ref_name)

    # Topological sort over `all_nodes` (Kahn's algorithm; cycle participants reported).
    indeg: Dict[NodeKey, int] = {nk: 0 for nk in all_nodes}
    rev_edges: Dict[NodeKey, Set[NodeKey]] = {nk: set() for nk in all_nodes}
    for u, vs in edges.items():
        for v in vs:
            indeg[v] += 1
            rev_edges[v].add(u)

    ready = sorted([nk for nk, d in indeg.items() if d == 0])
    topo: List[NodeKey] = []
    while ready:
        u = ready.pop(0)
        topo.append(u)
        for v in sorted(edges.get(u, ())):
            indeg[v] -= 1
            if indeg[v] == 0:
                ready.append(v)
        ready.sort()

    cycle_nodes = [nk for nk in all_nodes if nk not in topo]
    if cycle_nodes:
        problems.append({
            "kind": "CrossCycleError",
            "nodes": [{"note": n[0], "index": n[1], "open_line": cell_meta[n]["open_line"]} for n in cycle_nodes],
            "message": "cross-notebook cycle among " + ", ".join(f"{n[0]}#{n[1] + 1}" for n in cycle_nodes),
        })
        topo.extend(cycle_nodes)

    return {
        "nodes": [cell_meta[nk] for nk in topo],
        "topo": topo,
        "edges": edges,
        "rev_edges": rev_edges,
        "edge_vars": edge_vars,
        "cell_meta": cell_meta,
        "note_edges": [
            {"from": a, "to": b, "vars": sorted(vs)}
            for (a, b), vs in sorted(note_edges.items())
        ],
        "cell_edges": [
            {
                "from_note": u[0],
                "from_line": cell_meta[u]["open_line"],
                "to_note": v[0],
                "to_line": cell_meta[v]["open_line"],
                "vars": sorted(vs),
            }
            for (u, v), vs in sorted(edge_vars.items())
        ],
        "external_defs": [
            {
                "name": var,
                "note": locs[0][0],
                "cell_index": locs[0][1],
                "open_line": locs[0][2],
            }
            for var, locs in sorted(ext_definers.items())
            if len(locs) == 1
        ],
        "problems": problems,
    }


def compile_plan(
    notes: Dict[str, str],
    target_note: str,
    open_line: int = -1,
    known: Iterable[str] = (),
) -> dict:
    """Return upstream cells (across other notebooks + earlier cells) that must be
    evaluated BEFORE `(target_note, open_line)`, and downstream cells across all
    notebooks that become stale AFTER `(target_note, open_line)` runs (`G-451`)."""
    wg = workspace_graph(notes, known)
    topo: List[Tuple[str, int]] = wg["topo"]
    edges = wg["edges"]
    rev_edges = wg["rev_edges"]
    edge_vars = wg["edge_vars"]
    cell_meta = wg["cell_meta"]

    # Locate target cell(s) in `target_note`.
    targets = [
        nk for nk in topo
        if nk[0] == target_note and (open_line < 0 or cell_meta[nk]["open_line"] == open_line)
    ]
    if not targets:
        return {
            "note": target_note,
            "open_line": open_line,
            "upstream": [],
            "downstream": [],
            "note_edges": wg["note_edges"],
            "cell_edges": wg["cell_edges"],
            "external_defs": wg["external_defs"],
            "problems": wg["problems"],
        }

    # Upstream closure (ancestors in `rev_edges`, excluding `targets` themselves).
    anc: Set[Tuple[str, int]] = set()
    stack = list(targets)
    while stack:
        cur = stack.pop()
        for p in rev_edges.get(cur, ()):
            if p not in anc and p not in targets:
                anc.add(p)
                stack.append(p)

    upstream = []
    for nk in topo:
        if nk not in anc:
            continue
        meta = cell_meta[nk]
        if meta.get("error"):
            continue
        # Which vars defined by `nk` are read by downstream nodes in `anc | set(targets)`?
        needed: Set[str] = set()
        for dst in edges.get(nk, ()):
            if dst in anc or dst in targets:
                needed.update(edge_vars.get((nk, dst), set()))
        upstream.append({
            "note": nk[0],
            "index": nk[1],
            "open_line": meta["open_line"],
            "source": meta["source"],
            "exports": sorted(needed or set(meta["defs"])),
        })

    # Downstream closure (descendants in `edges`, excluding `targets`).
    desc: Set[Tuple[str, int]] = set()
    if not PLANT_NO_READERS[0]:
        stack = list(targets)
        while stack:
            cur = stack.pop()
            for ch in edges.get(cur, ()):
                if ch not in desc and ch not in targets:
                    desc.add(ch)
                    stack.append(ch)

    downstream = []
    for nk in topo:
        if nk not in desc:
            continue
        meta = cell_meta[nk]
        if meta.get("error"):
            continue
        reads_vars: Set[str] = set()
        for p in rev_edges.get(nk, ()):
            if p in targets or p in desc:
                reads_vars.update(edge_vars.get((p, nk), set()))
        downstream.append({
            "note": nk[0],
            "index": nk[1],
            "open_line": meta["open_line"],
            "source": meta["source"],
            "reads": sorted(reads_vars),
        })

    return {
        "note": target_note,
        "open_line": open_line,
        "upstream": upstream,
        "downstream": downstream,
        "note_edges": wg["note_edges"],
        "cell_edges": wg["cell_edges"],
        "external_defs": wg["external_defs"],
        "problems": wg["problems"],
    }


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
