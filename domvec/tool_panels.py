"""The kernel's tool panels as pages: searchable, embedded, placed in 3D (G-382; PLUGIN_GOAL 170 a, 172 [2]).

"yes" -- tool panels and subgraphs get vectors and a place in 3D, as mortegon
UR O.22 had it ("search over data space seamlessly blends with search over the
space of computational tasks"); and "yes" to their own address, `tool://`.

One panel per kernel object (`search`, `Database`, `WebBrowser`, `Agent`,
`Vault`, and `editor` for the plane's own calls, G-386), rendered from the kernel's own bootstrap (`kernel_objects`): each
line one call, a comment at its end -- the call's purpose, from the first line
of its docstring. The body behind a call is never shown (mortegon F.6; 167 c:
"no way of exploring the underlying codebase"). Every line is checked against
the kernel by `tool_surface.parse` before it is stored, so a panel cannot name
a call the kernel lacks.

In trie terms: each panel is a page at `tool://kernel/<Name>`, tagged like a
note (`vault.tag_note`) and ingested by the page path -- the same trie, chunks,
vectors and projection as any page. `python -m domvec.obsidian purge --prefix
tool://` removes them all.
"""

from __future__ import annotations

import ast
from typing import Dict, List, Tuple

from .fence_api import SHOWN
from .tool_surface import MADE

ROOT = "tool://kernel/"
PLANT_UNCHECKED = [False]
#: The editor's own calls (G-386), one panel: the plane, by the gestures' methods.
EDITOR = ("create", "link", "invoke", "commit", "review")


def _first_line(doc: str) -> str:
    for line in (doc or "").strip().split("\n"):
        if line.strip():
            return line.strip().rstrip(".")
    return ""


def _sig(fn: ast.FunctionDef, skip_self: bool) -> str:
    """The parameters as written, defaults included: `query, k=5, where=""`, `url, *names`."""
    args = fn.args.args[1:] if skip_self else fn.args.args
    defaults = [None] * (len(args) - len(fn.args.defaults)) + list(fn.args.defaults)
    more = [star + a.arg for star, a in (("*", fn.args.vararg), ("**", fn.args.kwarg)) if a]
    return ", ".join([a.arg if d is None else "%s=%s" % (a.arg, ast.unparse(d)) for a, d in zip(args, defaults)] + more)


def _calls() -> Dict[str, List[Tuple[str, str]]]:
    """Kernel global -> [(call as written, purpose)], read from the bootstrap's AST."""
    from .tool_surface import boot_tree
    tree = boot_tree()
    classes: Dict[str, ast.ClassDef] = {n.name: n for n in ast.walk(tree) if isinstance(n, ast.ClassDef)}
    out: Dict[str, List[Tuple[str, str]]] = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.FunctionDef) and node.name in ("search", "soup") and node.col_offset <= 4:
            out[node.name] = [("%s(%s)" % (node.name, _sig(node, False)),
                               _first_line(ast.get_docstring(node) or ""))]
        if isinstance(node, ast.FunctionDef) and node.name in EDITOR and node.col_offset <= 4:
            out.setdefault("editor", []).append(("%s(%s)" % (node.name, _sig(node, False)),
                                                 _first_line(ast.get_docstring(node) or "")))
        if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name) and isinstance(node.value, ast.Call) \
                and isinstance(node.value.func, ast.Name) and node.value.func.id in classes:
            name = node.targets[0].id
            if name.startswith("_"):  # private backends (`_TOOLS`) are not a name a cell sees
                continue
            rows = _members(name, classes[node.value.func.id], classes)
            if rows:
                out[name] = rows
    for name, (made, cls) in MADE.items():
        out[name] += _members(made, classes[cls], classes)
    return out


def _members(name: str, cls: ast.ClassDef, classes: Dict[str, ast.ClassDef]) -> List[Tuple[str, str]]:
    """A class's calls as written on `name`, its own first, then what it inherits."""
    rows: Dict[str, Tuple[str, str]] = {}
    for c in [cls] + [classes[b.id] for b in cls.bases if isinstance(b, ast.Name) and b.id in classes]:
        for b in c.body:
            if not isinstance(b, ast.FunctionDef) or b.name.startswith("_"):
                continue
            is_prop = any(isinstance(d, ast.Name) and d.id == "property" for d in b.decorator_list)
            call = "%s.%s" % (name, b.name) + ("" if is_prop else "(%s)" % _sig(b, True))
            rows.setdefault(b.name, (call, _first_line(ast.get_docstring(b) or "") or b.name.replace("_", " ")))
    return list(rows.values())


def purposes() -> Dict[str, str]:
    """Call name -> its few words, from the kernel: what a panel, a card and an agent's tool all say of it."""
    return {call.split("(")[0]: purpose for rows in _calls().values() for call, purpose in rows}


def render() -> Dict[str, str]:
    """Shown name -> its panel's markdown: a title line, then the surface as a python block."""
    from .tool_surface import kernel_names, parse
    names, calls = kernel_names(), _calls()
    panels: Dict[str, str] = {}
    for name, rows in ((n, calls[n]) for n in SHOWN):
        width = max(len(c) for c, _ in rows) + 2
        lines = ["%s# exists: %s" % (c.ljust(width), purpose) for c, purpose in rows]
        surface = parse("# " + name + "\n" + "\n".join(lines) + "\n", names)
        if surface.problems and not PLANT_UNCHECKED[0]:
            raise ValueError("tool panel %s does not match the kernel: %s" % (name, surface.problems))
        panels[name] = "\n".join(["# %s" % name, "",
                                  "A tool panel: the calls a kernel cell or an agent makes on `%s`. "
                                  "Read-only; the code behind them is not shown." % name,
                                  "", "```python", *lines, "```", ""])
    return panels


def url_of(name: str) -> str:
    return ROOT + name


# ---------------------------------------------------------------------------
# G-376: THE TOOLSPACES ARE THE README'S PANES (167 b: "a table at the very
# beginning of our readme on what would become the 25-line tool surfaces").
# Each pane's surface -- COMPUTATION_GRAPH_EDITOR_SPEC section 8, one block a
# pane -- is a tool panel of its own at `tool://pane/<pane>`, beside the
# per-object panels above. The block is the source; `tool_surface` checks
# every line against the kernel before anything is stored, so a pane panel
# cannot name a call a cell cannot make.
# ---------------------------------------------------------------------------

PANE_ROOT = "tool://pane/"
SPEC = "docs/COMPUTATION_GRAPH_EDITOR_SPEC.md"


def pane_slug(title: str) -> str:
    """`notebook / slates -- the computation graph itself` -> `notebook-slates`."""
    import re
    head = title.split(" -- ", 1)[0].strip().lower()
    return re.sub(r"[^a-z0-9]+", "-", head).strip("-") or "pane"


def render_panes(spec_text: str = None) -> Dict[str, str]:
    """Pane slug -> its tool panel markdown, from the spec's section 8 blocks."""
    from pathlib import Path
    from .tool_surface import surfaces
    if spec_text is None:
        p = Path(__file__).resolve().parents[1] / SPEC
        if not p.exists():
            return {}
        spec_text = p.read_text(encoding="utf-8")
    out: Dict[str, str] = {}
    for s in surfaces(spec_text):
        if (s.problems or not all(l.resolves for l in s.lines)) and not PLANT_UNCHECKED[0]:
            raise ValueError("pane %s does not match the kernel: %s" % (s.title, s.problems or
                             [l.target for l in s.lines if not l.resolves]))
        width = max([len(l.code) for l in s.lines] + [0]) + 2
        lines = ["%s# %s" % (l.code.ljust(width), l.comment) for l in s.lines]
        title = s.title.split(" -- ", 1)
        out[pane_slug(s.title)] = "\n".join([
            "# %s" % title[0].strip(), "",
            "The %s toolspace%s: every call a kernel cell or an agent makes on it, one a line. "
            "Read-only; the code behind them is not shown." % (title[0].strip(), (" -- " + title[1]) if len(title) > 1 else ""),
            "", "```python", *lines, "```", ""])
    return out


def index(workspace) -> List[dict]:
    """Every panel into the store as a page (the page path: trie, chunks, vectors):
    one per kernel object (G-382) and one per README pane (G-376)."""
    from .trie import AddressTrie
    from .vault import tag_note
    out = []
    every = [(url_of(n), "tool panel: %s" % n, t) for n, t in render().items()] + \
            [(PANE_ROOT + n, "toolspace: %s" % n, t) for n, t in render_panes().items()]
    for url, title, text in every:
        trie = AddressTrie.from_tags(tag_note(text), url)
        chunks, _ = workspace.ingest(url, trie, title=title)
        out.append({"url": url, "chunks": len(chunks)})
    return out
