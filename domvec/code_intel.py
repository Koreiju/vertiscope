"""Python code intelligence for fenced markdown code cells and CodeView (`G-447`).

Uses the environment's installed `jedi` and `parso` packages plus lightweight
typed stubs for the kernel's base app tools (`Database`, `search`, `WebBrowser`,
`Agent`, `Vault`, `Chat`, `Terminal`, `Search`, and editor calls) to provide
VS Code-grade completions, call signatures, hover documentation, go-to-definition,
and syntax diagnostics across multi-cell markdown notes.

In trie terms: reads `vault://<vault>/<note>#cell <k>` source cells and resolves
symbols against earlier cells in the same note, installed Python modules, or the
workspace's `code://` CPG nodes (`GET /code_nodes`), while keeping app-tool
internals opaque per `COMPUTATION_GRAPH_EDITOR_SPEC` §13n boundary 2.
"""

from __future__ import annotations

import collections
import pathlib
import re
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

#: Planted (G-447): `/code_intel` returns empty results, leaving fences bare.
PLANT_NO_CODE_INTEL = [False]

#: Auto-import suggestions for common stdlib / scientific symbols (`G-450`).
_AUTO_IMPORTS: List[Tuple[str, str, str]] = [
    ("np", "import numpy as np", "module numpy"),
    ("pd", "import pandas as pd", "module pandas"),
    ("nx", "import networkx as nx", "module networkx"),
    ("plt", "import matplotlib.pyplot as plt", "module matplotlib.pyplot"),
    ("Path", "from pathlib import Path", "class pathlib.Path"),
    ("dataclass", "from dataclasses import dataclass", "decorator dataclasses.dataclass"),
    ("defaultdict", "from collections import defaultdict", "class collections.defaultdict"),
    ("Counter", "from collections import Counter", "class collections.Counter"),
    (" deque", "from collections import deque", "class collections.deque"),
    ("json", "import json", "module json"),
    ("re", "import re", "module re"),
    ("math", "import math", "module math"),
    ("time", "import time", "module time"),
    ("asyncio", "import asyncio", "module asyncio"),
    ("Optional", "from typing import Optional", "typing.Optional"),
    ("Dict", "from typing import Dict", "typing.Dict"),
    ("List", "from typing import List", "typing.List"),
]

#: VS Code-style Python statement snippets (`G-450`).
_SNIPPETS: List[Dict[str, str]] = [
    {"label": "def", "apply": "def func(x):\n    ", "detail": "snippet · function definition", "type": "keyword"},
    {"label": "class", "apply": "class Model:\n    def __init__(self):\n        ", "detail": "snippet · class definition", "type": "keyword"},
    {"label": "for", "apply": "for item in items:\n    ", "detail": "snippet · for loop", "type": "keyword"},
    {"label": "with", "apply": "with open(path, \"r\", encoding=\"utf-8\") as f:\n    ", "detail": "snippet · context manager", "type": "keyword"},
    {"label": "try", "apply": "try:\n    pass\nexcept Exception as err:\n    ", "detail": "snippet · try/except", "type": "keyword"},
]

_JEDI_PROJECT: Any = None
_JEDI_LOCK = threading.Lock()
#: Receiver attribute completion LRU cache: `(imports_key, receiver_expr, want_private) -> List[dict]`.
_ATTR_CACHE: "collections.OrderedDict[Tuple[str, str, bool], List[Dict[str, Any]]]" = collections.OrderedDict()
_ATTR_CACHE_MAX = 256


def _get_jedi_project():
    global _JEDI_PROJECT
    if _JEDI_PROJECT is None:
        import jedi
        _JEDI_PROJECT = jedi.Project(path=pathlib.Path(__file__).resolve().parent.parent)
    return _JEDI_PROJECT


def _warm_jedi_bg() -> None:
    try:
        with _JEDI_LOCK:
            import jedi
            proj = _get_jedi_project()
            warm_src = "import math, json, pathlib\ntry:\n    import numpy as np\nexcept Exception:\n    pass\nnp."
            s = jedi.Script(code=warm_src, project=proj)
            _ = s.complete(5, 3)
    except Exception:  # noqa: BLE001
        pass


threading.Thread(target=_warm_jedi_bg, name="domvec-jedi-warm", daemon=True).start()

#: Typed stubs for the kernel's built-in app tools (`kernel_objects.py` BOOT),
#: so completions, hover docs, and parameter hints work even before a kernel boots.
_KERNEL_STUBS = '''
class _DomvecDatabase:
    """Read-only workspace store interface: search(query, k=5, where='') and cypher(query)."""
    def search(self, query: str, k: int = 5, where: str = "") -> list[dict]:
        """Return ranked chunks `{cid, url, text}` from the store."""
        ...
    def cypher(self, query: str) -> list:
        """Execute a read-only Cypher query over the workspace Kuzu store."""
        ...

class _DomvecBrowser:
    """Live Electron browser cell tool surface."""
    url: str = ""
    title: str = ""
    def go(self, url: str) -> str:
        """Navigate the active browser cell to `url`."""
        ...
    def chunks(self) -> list[dict]:
        """Stored chunks of the currently displayed page."""
        ...
    def pin(self, xpath: str) -> dict:
        """Pin the chunk at `xpath` onto the 2D plane."""
        ...
    def controls(self, cid: str = "") -> list[dict]:
        """Interactive affordances on the current page or chunk `cid`."""
        ...
    def act(self, address: str, value: object = None) -> dict:
        """Act on an interactive element in place via its trie address."""
        ...

class _DomvecVault:
    """Vault file reader/writer scoped strictly inside the Obsidian vault."""
    def read(self, path: str) -> str:
        """Read a vault markdown note by relative path (creates a compiled link)."""
        ...
    def write(self, path: str, text: str) -> str:
        """Write `text` to `path` inside the vault."""
        ...

class _DomvecAgent:
    """Local quantized language model interface."""
    def ask(self, prompt: str, context: list = []) -> str:
        """Ask the sidecar's local quantized model with optional context chunks."""
        ...

class _DomvecChat:
    """Live mirror of a note's conversation turns (`G-412`, `G-452`, `G-457`)."""
    def messages(self, note: str | None = None) -> list[dict]:
        """Return `[{'role': 'user'|'assistant', 'content': ...}]` turns of `note`."""
        ...
    def send(self, prompt: str, note: str | None = None, system: str | None = None) -> dict:
        """Stream `prompt` into `note`'s ` ```chat ` cell."""
        ...
    def ask(self, prompt: str, context: list = [], system: str | None = None, session: str | None = None) -> str:
        """Synchronous multi-turn quantized chat reply."""
        ...

class _DomvecTerminal:
    """Live readout & runner of the command terminal pane (`G-440`, `G-457`)."""
    def last(self, pane: str | None = None) -> dict:
        """Return `{command, output, exit_code}` of the last terminal command."""
        ...
    def run(self, command: str) -> dict:
        """Run `command` in the note's terminal session."""
        ...

class _DomvecSearch:
    """Minimal search interface mirroring the `search` toolspace (`G-441`, `G-457`, `G-460`)."""
    def last(self) -> dict:
        """Return `{query, hits}` of the most recent 3D search."""
        ...
    def query(self, q: str, k: int = 8, where: str = "", model: str = "") -> list[dict]:
        """Ranked chunks from the store, optionally scoped to `where` and embedding `model`."""
        ...
    def similar(self, cid: str, k: int = 8) -> list[dict]:
        """Return the `k` nearest neighbour chunks of `cid`."""
        ...

class _DomvecActionChain:
    """Selenium-style fluent browser routine builder (`G-457`)."""
    def go(self, url: str) -> "_DomvecActionChain": ...
    def search(self, query: str) -> "_DomvecActionChain": ...
    def next_chunk(self) -> "_DomvecActionChain": ...
    def prev_chunk(self) -> "_DomvecActionChain": ...
    def click(self, target: str) -> "_DomvecActionChain": ...
    def fill(self, target: str, value: str) -> "_DomvecActionChain": ...
    def back(self) -> "_DomvecActionChain": ...
    def forward(self) -> "_DomvecActionChain": ...
    def to_tool_calls(self) -> list[dict]: ...
    def perform(self) -> dict: ...

class _DomvecChunkCollection:
    """BeautifulSoup-style collection of distilled patricia-trie chunks (`Browser.chunks`, `G-457`)."""
    def __call__(self, url: str | None = None) -> "_DomvecChunkCollection": ...
    def __getitem__(self, item: int | str) -> object: ...
    def find(self, query: str | None = None, kind: str | None = None) -> object: ...
    def select(self, query: str = "", kind: str | None = None) -> list: ...
    def controls(self) -> list: ...

class _DomvecGymBrowser:
    """Minimal gym Python API mirroring `{\"browser\": ...}` & ` ```chunk ` cells (`G-457`)."""
    url: str = ""
    title: str = ""
    chunks = _DomvecChunkCollection()
    def chunk(self, cid: str) -> object: ...
    def go(self, url: str) -> dict: ...
    def search(self, query: str, chunks: bool = True) -> dict: ...
    def click(self, target: str) -> dict: ...
    def fill(self, target: str, value: str) -> dict: ...
    def next_chunk(self) -> dict: ...
    def prev_chunk(self) -> dict: ...
    def controls(self, url: str | None = None) -> list: ...
    def chain(self) -> _DomvecActionChain: ...

class _DomvecTools:
    """Python mirror of ` ```tool ` cells (`G-457`, `G-459`)."""
    def call(self, spec: dict, note: str | None = None) -> dict: ...
    def schemas(self) -> dict: ...
    def cell(self, spec: dict) -> str: ...

Database = _DomvecDatabase()
WebBrowser = _DomvecBrowser()
Browser = _DomvecGymBrowser()
Tools = _DomvecTools()
Vault = _DomvecVault()
Agent = _DomvecAgent()
Chat = _DomvecChat()
Terminal = _DomvecTerminal()
Search = _DomvecSearch()

def search(query: str, db: bool = True, duckduckgo: bool = False, k: int = 8, where: str = "") -> list[dict]:
    """Search the workspace store (`db=True`), DuckDuckGo (`duckduckgo=True`), or both."""
    ...

def similar(cid: str, k: int = 8) -> list[dict]:
    """Return the `k` nearest neighbour chunks of `cid`."""
    ...

def chunk(cid: str) -> dict | None:
    """Return `{cid, url, lines}` for stored chunk `cid`."""
    ...

def page_form(cid: str) -> str | None:
    """Saved HTML snapshot of chunk `cid`, if captured."""
    ...

def resolve(url: str, xpath: str) -> dict | None:
    """Resolve `(url, xpath)` to the stored chunk covering that trie address."""
    ...

def focus(cid: str) -> str:
    """Fly the 3D camera to chunk or page `cid`."""
    ...

def unfold(url: str) -> list:
    """Unfold page `url` into its chunks in the 3D view."""
    ...

def pages(contains: str = "") -> list[str]:
    """Stored page URLs, optionally filtered by substring `contains`."""
    ...

def ego() -> dict:
    """Current ego computation-graph nodes and compiled links."""
    ...

def attach(cid: str) -> str:
    """Tag chunk `cid` into the ego graph."""
    ...

def view(mode: str = "third") -> str:
    """Switch camera between `'first'` and `'third'` person."""
    ...

def types(query: str = "") -> list[dict]:
    """Mined trie-path aggregate types matching `query`."""
    ...

def check(slate: str) -> list[dict]:
    """Check slate tree syntax for duplicate definitions or cycles."""
    ...

def create(name: str, body: str = "", kind: str = "notebook") -> str:
    """Create a panel card (`'notebook'` or `'slate'`) on the 2D plane."""
    ...

def link(a: str, b: str) -> str:
    """Create a compiled `Vault.read` link from note `a` to note `b`."""
    ...
'''.lstrip("\n")

_STUB_LINES = _KERNEL_STUBS.count("\n")
_REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent


def _assemble(cells: List[str], cell_index: int, line: int) -> Tuple[str, int, List[Tuple[int, int]]]:
    """Concatenate kernel stubs + all cells, returning `(vdoc, vline, spans)`.

    `spans[i]` is `(start_1based, end_1based)` in `vdoc` for `cells[i]`.
    """
    parts: List[str] = [_KERNEL_STUBS]
    cur_line = _STUB_LINES + 1
    spans: List[Tuple[int, int]] = []
    for idx, raw in enumerate(cells):
        body = str(raw or "").replace("\r\n", "\n")
        header = f"# --- domvec_cell_{idx} ---\n"
        parts.append(header)
        cur_line += 1
        n_lines = body.count("\n") + 1
        start = cur_line
        end = cur_line + n_lines - 1
        spans.append((start, end))
        parts.append(body + "\n")
        cur_line = end + 1
    safe_idx = max(0, min(cell_index, len(spans) - 1)) if spans else 0
    vline = (spans[safe_idx][0] + max(1, int(line)) - 1) if spans else _STUB_LINES + 1
    return "".join(parts), vline, spans


def _map_vline(vline: int, spans: List[Tuple[int, int]]) -> Optional[Tuple[int, int]]:
    """Map a 1-based line in `vdoc` back to `(cell_index, 1_based_cell_line)`."""
    if vline <= _STUB_LINES:
        return (-1, vline)
    for idx, (a, b) in enumerate(spans):
        if a <= vline <= b:
            return (idx, vline - a + 1)
    return None


def _short_sig(item: Any) -> str:
    try:
        sigs = item.get_signatures()
        if sigs:
            s = sigs[0]
            params = ", ".join(p.description.replace("param ", "") for p in s.params[:6])
            if len(s.params) > 6:
                params += ", …"
            return f"{s.name}({params})"
    except Exception:  # noqa: BLE001
        pass
    return str(getattr(item, "description", "") or "")


def _extract_imports_sig(vdoc: str) -> str:
    return "\n".join(
        ln.strip()
        for ln in vdoc.splitlines()
        if ln.lstrip().startswith(("import ", "from ", "def ", "class "))
    )


def _imported_module_attrs(vdoc: str, receiver: str, want_private: bool = False) -> List[Dict[str, Any]]:
    """Resolve `receiver` (e.g. `np` or `np.linalg`) against top-level `import` / `from ... import`
    aliases in `vdoc` so PEP-562 lazy/dynamic exports (`numpy.zeros`, `numpy.linalg`, `pandas.DataFrame`)
    appear alongside static Jedi completions (`G-450`)."""
    import ast
    import importlib

    alias_map: Dict[str, str] = {}
    for ln in vdoc.splitlines():
        s = ln.strip()
        if not s.startswith(("import ", "from ")):
            continue
        try:
            mod_node = ast.parse(s)
        except SyntaxError:
            continue
        for stmt in mod_node.body:
            if isinstance(stmt, ast.Import):
                for al in stmt.names:
                    bound = al.asname or al.name.split(".")[0]
                    alias_map[bound] = al.name if al.asname else al.name.split(".")[0]
            elif isinstance(stmt, ast.ImportFrom) and stmt.module:
                for al in stmt.names:
                    if al.name == "*":
                        continue
                    bound = al.asname or al.name
                    alias_map[bound] = f"{stmt.module}.{al.name}"

    parts = receiver.split(".")
    if not parts or parts[0] not in alias_map:
        return []
    target_path = alias_map[parts[0]]
    rest = parts[1:]
    try:
        obj: Any = importlib.import_module(target_path.split(".")[0])
        for seg in target_path.split(".")[1:] + rest:
            if hasattr(obj, seg):
                obj = getattr(obj, seg)
            else:
                obj = importlib.import_module(f"{obj.__name__}.{seg}")
        res: List[Dict[str, Any]] = []
        for name in dir(obj):
            if name.startswith("_") and not want_private:
                continue
            val = getattr(obj, name, None)
            kind = "module" if isinstance(val, type(ast)) else ("class" if isinstance(val, type) else ("function" if callable(val) else "property"))
            res.append({"label": name, "type": kind, "detail": f"{kind} {receiver}.{name}"[:90], "info": "", "ephemeral": True})
        return res
    except Exception:  # noqa: BLE001
        return []


def complete(
    cells: List[str],
    cell_index: int = 0,
    line: int = 1,
    col: int = 0,
    workspace: Any = None,
    limit: int = 120,
    kernel_pool: Any = None,
    note: str = "",
    external_defs: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    if PLANT_NO_CODE_INTEL[0] or not cells:
        return []
    import jedi

    vdoc, vline, _ = _assemble(cells, cell_index, line)
    lines = vdoc.split("\n")
    safe_line = max(1, min(vline, len(lines)))
    line_text = lines[safe_line - 1]
    safe_col = max(0, min(int(col), len(line_text)))
    before = line_text[:safe_col]

    # Prefix before cursor to decide whether dunder/private names were asked for,
    # and whether we are completing a member attribute (`receiver.prefix`).
    k = safe_col
    while k > 0 and (line_text[k - 1].isalnum() or line_text[k - 1] == "_"):
        k -= 1
    prefix = line_text[k:safe_col]
    want_private = prefix.startswith("_")
    is_attr = k > 0 and line_text[k - 1] == "."
    receiver = ""
    if is_attr:
        r_end = k - 1
        r_start = r_end
        while r_start > 0 and (line_text[r_start - 1].isalnum() or line_text[r_start - 1] in "._"):
            r_start -= 1
        receiver = line_text[r_start:r_end]

    # Fast path (`G-450`, < 2 ms): receiver attribute cache (`np.`, `np.ar`, etc.).
    cache_key: Optional[Tuple[str, str, bool]] = None
    if is_attr and receiver:
        cache_key = (_extract_imports_sig(vdoc), receiver, want_private)
        cached = _ATTR_CACHE.get(cache_key)
        if cached is not None:
            _ATTR_CACHE.move_to_end(cache_key)
            if not prefix:
                return cached[:limit]
            p_low = prefix.lower()
            starts = [it for it in cached if it["label"].lower().startswith(p_low)]
            contains = [it for it in cached if p_low in it["label"].lower() and not it["label"].lower().startswith(p_low)]
            return (starts + contains)[:limit]

    out: List[Dict[str, Any]] = []
    seen = set()

    try:
        with _JEDI_LOCK:
            proj = _get_jedi_project()
            # When completing `receiver.prefix`, query Jedi at `receiver.` (`k`) when
            # caching so ALL attributes of `receiver` are cached in one shot!
            query_col = k if cache_key is not None else safe_col
            script = jedi.Script(code=vdoc, project=proj)
            raw_items = script.complete(safe_line, query_col)
            max_collect = 800 if cache_key is not None else limit
            for c in raw_items:
                name = str(c.name or "")
                if not name or name.startswith("_Domvec") or name.startswith("_domvec"):
                    continue
                if name.startswith("_") and not want_private:
                    continue
                if name in seen:
                    continue
                seen.add(name)
                c_type = str(c.type or "variable")
                doc = ""
                det = c_type
                if len(out) < 14:
                    det = _short_sig(c)[:90] or c_type
                    try:
                        doc = (c.docstring(raw=False) or "").strip()[:300]
                    except Exception:  # noqa: BLE001
                        doc = ""
                out.append({
                    "label": name,
                    "type": c_type,
                    "detail": det,
                    "info": doc,
                    "ephemeral": bool(is_attr),
                })
                if len(out) >= max_collect:
                    break
    except Exception:  # noqa: BLE001
        pass

    # Augment imported modules with runtime `dir()` so PEP-562 dynamic exports (`np.zeros`, `np.linalg`) are complete (`G-450`).
    if is_attr and receiver:
        for it in _imported_module_attrs(vdoc, receiver, want_private=want_private):
            lb = it["label"]
            if lb not in seen:
                seen.add(lb)
                out.append(it)

    # Live kernel runtime fallback for dynamic objects (`df.`, `obj.`) in `note`'s kernel.
    if is_attr and receiver and not out and kernel_pool is not None and note:
        try:
            probe = (
                "import json as _dj\n"
                f"_do = eval({receiver!r}, globals())\n"
                "print('__DOMVEC_DIR__' + _dj.dumps(["
                "{'label': a, 'type': 'function' if callable(getattr(_do, a, None)) else 'property'} "
                "for a in dir(_do) if not a.startswith('_')"
                "][:200]))"
            )
            rep = kernel_pool.run(note, probe)
            for ln in (rep.get("stdout") or "").splitlines():
                if ln.startswith("__DOMVEC_DIR__"):
                    for it in __import__("json").loads(ln[len("__DOMVEC_DIR__"):]):
                        lb = str(it.get("label") or "")
                        if lb and lb not in seen:
                            seen.add(lb)
                            out.append({"label": lb, "type": it.get("type") or "property", "detail": f"{receiver}.{lb}", "info": ""})
        except Exception:  # noqa: BLE001
            pass

    if cache_key is not None and out:
        _ATTR_CACHE[cache_key] = list(out)
        if len(_ATTR_CACHE) > _ATTR_CACHE_MAX:
            _ATTR_CACHE.popitem(last=False)
        if prefix:
            p_low = prefix.lower()
            starts = [it for it in out if it["label"].lower().startswith(p_low)]
            contains = [it for it in out if p_low in it["label"].lower() and not it["label"].lower().startswith(p_low)]
            return (starts + contains)[:limit]
        return out[:800]

    # NEVER pollute dot-attribute completions (`np.`) with top-level symbols, snippets, or buffer words!
    if is_attr:
        return out[:limit]

    # Top-level completions: cross-notebook variables (`G-451`), auto-imports, snippets, and CPG symbols (`G-450`).
    p_low = prefix.lower()
    for ext in external_defs or []:
        nm = str(ext.get("name") or "")
        src_note = str(ext.get("note") or "")
        if nm and nm not in seen and (not p_low or nm.lower().startswith(p_low)):
            seen.add(nm)
            out.insert(0, {
                "label": nm,
                "type": "variable",
                "detail": f"from {src_note}",
                "info": f"Cross-notebook variable defined in `{src_note}` (compiled automatically in DAG order).",
            })

    stmt_head = before.lstrip()
    if prefix and stmt_head == prefix:
        for sn in _SNIPPETS:
            if sn["label"].startswith(p_low):
                key_sn = sn["label"] + "…"
                if key_sn not in seen:
                    seen.add(key_sn)
                    out.append({
                        "label": sn["label"],
                        "apply": sn["apply"],
                        "type": "keyword",
                        "detail": sn["detail"],
                        "info": "",
                    })

    if prefix:
        for sym, imp_stmt, det in _AUTO_IMPORTS:
            s_clean = sym.strip()
            if s_clean not in seen and s_clean.lower().startswith(p_low) and imp_stmt not in vdoc:
                seen.add(s_clean)
                out.append({
                    "label": s_clean,
                    "type": "module" if imp_stmt.startswith("import ") else "class",
                    "detail": f"auto-import · {imp_stmt}",
                    "info": det,
                    "auto_import": imp_stmt,
                })

    if workspace is not None and len(prefix) >= 2 and len(out) < limit:
        try:
            rows = workspace.store._rows(
                "MATCH (n:CodeNode) WHERE lower(n.name) STARTS WITH $q "
                "RETURN n.kind, n.name, n.qname LIMIT 12",
                {"q": p_low},
            )
            for kind, name, qname in rows:
                nm = str(name or "")
                if nm and nm not in seen:
                    seen.add(nm)
                    out.append({
                        "label": nm,
                        "type": "class" if kind == "class" else ("function" if kind in ("function", "method") else "variable"),
                        "detail": f"{kind} {qname or nm}"[:90],
                        "info": "",
                    })
        except Exception:  # noqa: BLE001
            pass
    return out[:limit]


def signature(cells: List[str], cell_index: int = 0, line: int = 1, col: int = 0) -> List[Dict[str, Any]]:
    if PLANT_NO_CODE_INTEL[0] or not cells:
        return []
    import jedi

    vdoc, vline, _ = _assemble(cells, cell_index, line)
    lines = vdoc.split("\n")
    safe_line = max(1, min(vline, len(lines)))
    safe_col = max(0, min(int(col), len(lines[safe_line - 1])))
    out: List[Dict[str, Any]] = []
    try:
        script = jedi.Script(code=vdoc)
        for s in script.get_signatures(safe_line, safe_col):
            doc = ""
            try:
                doc = (s.docstring(raw=False) or "").strip()[:360]
            except Exception:  # noqa: BLE001
                doc = ""
            out.append({
                "name": str(s.name or ""),
                "index": s.index if s.index is not None else 0,
                "params": [p.description.replace("param ", "") for p in s.params],
                "docstring": doc,
            })
    except Exception:  # noqa: BLE001
        pass
    return out


def hover(cells: List[str], cell_index: int = 0, line: int = 1, col: int = 0) -> Optional[Dict[str, Any]]:
    if PLANT_NO_CODE_INTEL[0] or not cells:
        return None
    import jedi

    vdoc, vline, _ = _assemble(cells, cell_index, line)
    lines = vdoc.split("\n")
    safe_line = max(1, min(vline, len(lines)))
    safe_col = max(0, min(int(col), len(lines[safe_line - 1])))
    try:
        script = jedi.Script(code=vdoc)
        items = script.help(safe_line, safe_col) or script.infer(safe_line, safe_col)
        for it in items:
            name = str(it.name or "")
            if not name or name.startswith("_Domvec"):
                continue
            doc = ""
            try:
                doc = (it.docstring(raw=False) or "").strip()[:600]
            except Exception:  # noqa: BLE001
                doc = ""
            sig = _short_sig(it)
            if not doc and not sig and it.type in ("keyword", "operator"):
                continue
            return {
                "name": name,
                "type": str(it.type or ""),
                "signature": sig[:140],
                "docstring": doc,
            }
    except Exception:  # noqa: BLE001
        pass
    return None


def goto(
    cells: List[str],
    cell_index: int = 0,
    line: int = 1,
    col: int = 0,
    workspace: Any = None,
) -> Optional[Dict[str, Any]]:
    if PLANT_NO_CODE_INTEL[0] or not cells:
        return None
    import jedi

    vdoc, vline, spans = _assemble(cells, cell_index, line)
    lines = vdoc.split("\n")
    safe_line = max(1, min(vline, len(lines)))
    safe_col = max(0, min(int(col), len(lines[safe_line - 1])))
    try:
        script = jedi.Script(code=vdoc)
        defs = script.goto(safe_line, safe_col, follow_imports=True)
        for d in defs:
            if d.module_path is None and d.line is not None:
                mapped = _map_vline(int(d.line), spans)
                if mapped is None:
                    continue
                c_idx, c_line = mapped
                if c_idx < 0:
                    # Spec §13n boundary 2: app tools are read-only surfaces,
                    # never opening internal app implementation source.
                    return {"kind": "app_tool", "name": str(d.name or "")}
                return {
                    "kind": "cell",
                    "cell_index": c_idx,
                    "line": c_line,
                    "column": int(d.column or 0),
                    "name": str(d.name or ""),
                }
            if d.module_path is not None:
                mp = pathlib.Path(d.module_path).resolve()
                # Boundary 2: do not expose domvec's own internal package files.
                try:
                    rel = mp.relative_to(_REPO_ROOT)
                    if rel.parts and rel.parts[0] == "domvec":
                        return {"kind": "app_tool", "name": str(d.name or "")}
                except ValueError:
                    pass
                # Check if CPG holds a `code://` URL for this symbol.
                url = ""
                if workspace is not None and d.name:
                    try:
                        rows = workspace.store._rows(
                            "MATCH (n:CodeNode) WHERE n.name = $nm RETURN n.url, n.line LIMIT 1",
                            {"nm": str(d.name)},
                        )
                        if rows:
                            url = f"{rows[0][0]}#L{rows[0][1] or d.line or 1}"
                    except Exception:  # noqa: BLE001
                        pass
                return {
                    "kind": "external",
                    "name": str(d.name or ""),
                    "module": str(d.full_name or d.module_name or ""),
                    "path": str(mp),
                    "line": int(d.line or 1),
                    "url": url,
                }
    except Exception:  # noqa: BLE001
        pass
    return None


def diagnostics(cells: List[str]) -> List[Dict[str, Any]]:
    if PLANT_NO_CODE_INTEL[0] or not cells:
        return []
    import parso

    grammar = parso.load_grammar()
    out: List[Dict[str, Any]] = []
    for idx, raw in enumerate(cells):
        src = str(raw or "").replace("\r\n", "\n")
        if not src.strip():
            continue
        try:
            tree = grammar.parse(src, error_recovery=True)
            for err in grammar.iter_errors(tree):
                ln, col = err.start_pos
                end_ln, end_col = err.end_pos
                out.append({
                    "cell_index": idx,
                    "line": int(ln),
                    "col": int(col),
                    "end_line": int(end_ln),
                    "end_col": int(end_col),
                    "message": str(err.message or "Syntax error"),
                })
        except Exception:  # noqa: BLE001
            pass
    return out


def handle(
    body: Dict[str, Any],
    workspace: Any = None,
    kernel_pool: Any = None,
) -> Dict[str, Any]:
    op = str(body.get("op") or "complete").strip().lower()
    cells = [str(c) for c in (body.get("cells") or [])]
    if not cells and "code" in body:
        cells = [str(body.get("code") or "")]
    cell_index = int(body.get("cell_index") or 0)
    line = int(body.get("line") or 1)
    col = int(body.get("col") or 0)
    note = str(body.get("note") or "")
    ext_defs = body.get("external_defs") if isinstance(body.get("external_defs"), list) else None

    if op == "complete":
        return {
            "items": complete(
                cells,
                cell_index,
                line,
                col,
                workspace=workspace,
                kernel_pool=kernel_pool,
                note=note,
                external_defs=ext_defs,
            )
        }
    if op == "signature":
        return {"signatures": signature(cells, cell_index, line, col)}
    if op == "hover":
        return {"hover": hover(cells, cell_index, line, col)}
    if op == "goto":
        return {"target": goto(cells, cell_index, line, col, workspace=workspace)}
    if op == "diagnostics":
        return {"diagnostics": diagnostics(cells)}
    if op == "references":
        return {
            "references": find_references(
                cells, cell_index, line, col, note=note, notes_map=body.get("notes")
            )
        }
    if op == "rename":
        return rename_symbol(
            cells,
            cell_index,
            line,
            col,
            str(body.get("new_name") or ""),
            note=note,
            notes_map=body.get("notes"),
        )
    if op == "graph_rag":
        return graph_rag_context(
            str(body.get("query") or ""),
            note=note,
            cells=cells,
            notes_map=body.get("notes"),
            workspace=workspace,
            embedding_model=str(body.get("embedding_model") or ""),
            plant_unscoped=bool(body.get("plant_unscoped")),
        )
    if op == "notebook_tools":
        from . import dataflow as _df
        nmap = body.get("notes") if isinstance(body.get("notes"), dict) else {}
        return {"schemas": _df.notebook_tool_schemas(nmap, plant_lib_tools=body.get("plant_lib_tools"))}
    if op == "toolspace":
        return code_toolspace_call(
            body.get("spec") or body.get("action") or {},
            workspace=workspace,
            vault_root=str(body.get("vault_root") or ""),
            kernel_pool=kernel_pool,
        )
    return {"error": f"unknown op: {op}"}


#: Planted (`G-460`): disables embedding-model scope validation and multi-graph traversal in `graph_rag_context`.
PLANT_UNSCOPED_CODE_RAG = [False]

_CODE_TOOL_STACKS: Dict[str, Dict[str, Any]] = {}


def active_embedding_model(workspace: Any = None) -> str:
    """Return the workspace's active embedding model identifier (`G-460`)."""
    if workspace is not None:
        for attr in ("embedding_model", "embed_model", "model_name"):
            v = getattr(workspace, attr, None)
            if isinstance(v, str) and v.strip():
                return v.strip()
        emb = getattr(workspace, "embedder", None) or getattr(workspace, "_embedder", None)
        if emb is not None:
            for attr in ("model_name", "model", "name"):
                v = getattr(emb, attr, None)
                if isinstance(v, str) and v.strip():
                    return pathlib.Path(v.strip()).stem
    return "nomic-embed-text-v1.5"


def _identifier_at(cells: List[str], cell_index: int, line: int, col: int) -> str:
    if not cells:
        return ""
    idx = max(0, min(cell_index, len(cells) - 1))
    ls = str(cells[idx] or "").replace("\r\n", "\n").split("\n")
    ln = ls[max(0, min(line - 1, len(ls) - 1))] if ls else ""
    c = max(0, min(col, len(ln)))
    a, b = c, c
    while a > 0 and (ln[a - 1].isalnum() or ln[a - 1] == "_"):
        a -= 1
    while b < len(ln) and (ln[b].isalnum() or ln[b] == "_"):
        b += 1
    return ln[a:b]


def find_references(
    cells: List[str],
    cell_index: int = 0,
    line: int = 1,
    col: int = 0,
    *,
    note: str = "",
    notes_map: Optional[Dict[str, str]] = None,
) -> List[Dict[str, Any]]:
    """Find all references to the symbol at `(cell_index, line, col)` across this note's cells
    and across linked/workspace notebooks (`G-460`)."""
    if PLANT_NO_CODE_INTEL[0] or not cells:
        return []
    import jedi

    sym = _identifier_at(cells, cell_index, line, col)
    vdoc, vline, spans = _assemble(cells, cell_index, line)
    lines = vdoc.split("\n")
    safe_line = max(1, min(vline, len(lines)))
    safe_col = max(0, min(int(col), len(lines[safe_line - 1])))
    out: List[Dict[str, Any]] = []
    seen = set()

    try:
        with _JEDI_LOCK:
            script = jedi.Script(code=vdoc, project=_get_jedi_project())
            refs = script.get_references(safe_line, safe_col, include_builtins=False)
            for r in refs:
                if r.module_path is not None or r.line is None:
                    continue
                mapped = _map_vline(int(r.line), spans)
                if not mapped or mapped[0] < 0:
                    continue
                c_idx, c_line = mapped
                c_lines = cells[c_idx].replace("\r\n", "\n").split("\n")
                snip = c_lines[c_line - 1].strip() if 1 <= c_line <= len(c_lines) else ""
                key = (note, c_idx, c_line, int(r.column or 0))
                if key not in seen:
                    seen.add(key)
                    out.append({
                        "note": note,
                        "cell_index": c_idx,
                        "line": c_line,
                        "col": int(r.column or 0),
                        "name": str(r.name or sym),
                        "snippet": snip[:140],
                    })
    except Exception:  # noqa: BLE001
        pass

    # Cross-notebook AST identifier scan (`notes_map`).
    if sym and sym.isidentifier() and isinstance(notes_map, dict):
        import ast
        from . import dataflow as _df
        for other_path, raw_md in sorted(notes_map.items()):
            if other_path == note:
                continue
            for c in _df.cells_of(str(raw_md or "")):
                if c.kind != "python" or c.error:
                    continue
                try:
                    tree = ast.parse(c.source)
                except SyntaxError:
                    continue
                src_lines = c.source.split("\n")
                for node_ast in ast.walk(tree):
                    if isinstance(node_ast, ast.Name) and node_ast.id == sym:
                        ln1 = int(getattr(node_ast, "lineno", 1))
                        col0 = int(getattr(node_ast, "col_offset", 0))
                        key = (other_path, c.index, ln1, col0)
                        if key not in seen:
                            seen.add(key)
                            out.append({
                                "note": other_path,
                                "cell_index": c.index,
                                "open_line": c.line - 1,
                                "line": ln1,
                                "col": col0,
                                "name": sym,
                                "snippet": (src_lines[ln1 - 1].strip() if 1 <= ln1 <= len(src_lines) else "")[:140],
                            })
                    elif isinstance(node_ast, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node_ast.name == sym:
                        ln1 = int(getattr(node_ast, "lineno", 1))
                        key = (other_path, c.index, ln1, 0)
                        if key not in seen:
                            seen.add(key)
                            out.append({
                                "note": other_path,
                                "cell_index": c.index,
                                "open_line": c.line - 1,
                                "line": ln1,
                                "col": 0,
                                "name": sym,
                                "snippet": (src_lines[ln1 - 1].strip() if 1 <= ln1 <= len(src_lines) else "")[:140],
                            })
    return out


def _rename_in_python_source(src: str, old_name: str, new_name: str) -> Tuple[str, int]:
    """Scope/token-safe Python rename via `parso` (preserves comments/strings/formatting;
    skips `.attr` accesses where `old_name` follows a dot)."""
    import parso

    tree = parso.parse(src)
    count = 0
    prev_tok = None
    tok = tree.get_first_leaf()
    while tok is not None:
        if tok.type == "name" and tok.value == old_name:
            is_attr = prev_tok is not None and prev_tok.value == "."
            if not is_attr:
                tok.value = new_name
                count += 1
        if tok.type not in ("newline", "indent", "dedent"):
            prev_tok = tok
        tok = tok.get_next_leaf()
    return tree.get_code(), count


def rename_symbol(
    cells: List[str],
    cell_index: int,
    line: int,
    col: int,
    new_name: str,
    *,
    note: str = "",
    notes_map: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    """Rename symbol at `(cell_index, line, col)` to `new_name` across `cells` and any
    dependent notebooks in `notes_map` (`G-460`)."""
    clean_new = (new_name or "").strip()
    if not clean_new.isidentifier():
        return {"ok": False, "error": f"invalid identifier: {new_name!r}"}
    old_name = _identifier_at(cells, cell_index, line, col)
    if not old_name or not old_name.isidentifier():
        return {"ok": False, "error": "no renameable symbol under cursor"}
    if old_name == clean_new:
        return {"ok": True, "old_name": old_name, "new_name": clean_new, "cells": cells, "note_edits": {}, "replacements": 0}

    updated_cells: List[str] = []
    total_repl = 0
    for c_src in cells:
        nxt, cnt = _rename_in_python_source(c_src, old_name, clean_new)
        updated_cells.append(nxt)
        total_repl += cnt

    note_edits: Dict[str, str] = {}
    if isinstance(notes_map, dict):
        from . import dataflow as _df
        fence_re = _df._FENCE
        for other_path, raw_md in sorted(notes_map.items()):
            if other_path == note:
                continue
            md_lines = str(raw_md or "").split("\n")
            changed_note = False
            i = 0
            while i < len(md_lines):
                m = fence_re.match(md_lines[i])
                if m:
                    j = i + 1
                    while j < len(md_lines) and not md_lines[j].strip().startswith(m.group(1)):
                        j += 1
                    if m.group(2).lower() in _df._PY:
                        body_src = "\n".join(md_lines[i + 1:j])
                        nxt_body, cnt = _rename_in_python_source(body_src, old_name, clean_new)
                        if cnt > 0:
                            md_lines[i + 1:j] = nxt_body.split("\n")
                            total_repl += cnt
                            changed_note = True
                            j = i + 1 + len(nxt_body.split("\n"))
                    i = j + 1
                    continue
                i += 1
            if changed_note:
                note_edits[other_path] = "\n".join(md_lines)

    return {
        "ok": True,
        "old_name": old_name,
        "new_name": clean_new,
        "cells": updated_cells,
        "note_edits": note_edits,
        "replacements": total_repl,
    }


def graph_rag_context(
    query: str,
    *,
    note: str = "",
    cells: Optional[List[str]] = None,
    notes_map: Optional[Dict[str, str]] = None,
    workspace: Any = None,
    embedding_model: str = "",
    plant_unscoped: bool = False,
) -> Dict[str, Any]:
    """Multi-graph RAG context (`G-238` + `G-460`) combining:
    1. `code_graph`: CPG/code-diff `CodeNode`s & call edges + cross-notebook AST `defs -> refs` & docstrings;
    2. `artifact_links`: `[title](encodeURI(path))` markdown links + cross-notebook linked callables/headings;
    3. `web_kg`: Triplex knowledge-graph triples (`Entity` / `Triple` / `Triplex`) as a separate graph;
    4. `scoped_hits`: store retrieval explicitly scoped to `embedding_model`."""
    unscoped = PLANT_UNSCOPED_CODE_RAG[0] or plant_unscoped
    active_model = active_embedding_model(workspace)
    requested_model = (embedding_model or "").strip()

    if requested_model and not unscoped and requested_model.lower() != active_model.lower():
        return {
            "ok": False,
            "scoped_refused": True,
            "error": f"embedding model mismatch: requested {requested_model!r}, workspace index uses {active_model!r}",
            "embedding_model": active_model,
            "code_graph": [],
            "artifact_links": [],
            "web_kg": [],
            "scoped_hits": [],
        }

    q_words = [w.lower() for w in re.findall(r"[A-Za-z_]\w{2,}", query or "")][:8]
    code_graph: List[Dict[str, Any]] = []
    artifact_links: List[Dict[str, Any]] = []
    web_kg: List[Dict[str, Any]] = []
    scoped_hits: List[Dict[str, Any]] = []

    # 1. Cross-notebook AST + docstrings + `[title](link)` artifact traversal (`G-460`).
    if isinstance(notes_map, dict) and notes_map and not unscoped:
        from . import dataflow as _df
        wg = _df.workspace_graph(notes_map)
        nb_schemas = _df.notebook_tool_schemas(notes_map)

        # Follow markdown `[title](path)` links AND cross-notebook `note_edges` touching `note`.
        linked_paths = set()
        if note and note in notes_map:
            linked_paths.update(_df._linked_notes_of(notes_map[note]))
        for e in wg.get("note_edges") or []:
            if e.get("from") == note:
                linked_paths.add(str(e.get("to") or ""))
            elif e.get("to") == note:
                linked_paths.add(str(e.get("from") or ""))

        for tkey, schema in nb_schemas.items():
            npath = str(schema.get("note") or "")
            is_linked = (npath in linked_paths) or (npath == note)
            for fn in schema.get("functions") or []:
                fn_name = str(fn.get("name") or "")
                fn_doc = str(fn.get("docstring") or "")
                fn_ctx = str(fn.get("context_note") or "")
                blob = f"{fn_name} {fn_doc} {fn_ctx}".lower()
                relevant = is_linked or not q_words or any(w in blob for w in q_words)
                if not relevant:
                    continue
                sig_str = f"{fn_name}({', '.join(p['name'] + (': ' + p['type'] if p.get('type') and p['type'] != 'any' else '') for p in fn.get('params') or [])})"
                entry = {
                    "note": npath,
                    "toolspace": tkey,
                    "signature": sig_str,
                    "docstring": fn_doc[:240],
                    "context_note": fn_ctx[:200],
                    "linked_from_note": bool(is_linked),
                }
                code_graph.append(entry)
                if is_linked and npath != note:
                    artifact_links.append(entry)

        # Also capture prose `# Heading` notes on `[title](link)` markdown targets that have no Python cells.
        for lp in sorted(linked_paths):
            if lp in notes_map and not any(a.get("note") == lp for a in artifact_links):
                preview = "\n".join(l for l in notes_map[lp].splitlines()[:8] if l.strip())[:240]
                artifact_links.append({
                    "note": lp,
                    "toolspace": "",
                    "signature": "",
                    "docstring": "",
                    "context_note": preview,
                    "linked_from_note": True,
                })

    # 2. CPG / Code-diff `CodeNode` graph + Triplex Web KG in `workspace.store` (`G-238`).
    if workspace is not None and not unscoped:
        for kw in (q_words[:3] or [""]):
            try:
                c_rows = workspace.store._rows(
                    "MATCH (n:CodeNode) WHERE $w = '' OR lower(n.name) CONTAINS $w OR lower(n.doc) CONTAINS $w "
                    "RETURN n.kind, n.name, n.qname, n.url, n.doc LIMIT 6",
                    {"w": kw},
                )
                for kind, name, qname, url, doc in c_rows:
                    if not any(x.get("signature") == (qname or name) for x in code_graph):
                        code_graph.append({
                            "note": str(url or ""),
                            "toolspace": "code",
                            "signature": str(qname or name or ""),
                            "kind": str(kind or ""),
                            "docstring": str(doc or "")[:240],
                            "context_note": "",
                            "linked_from_note": False,
                        })
            except Exception:  # noqa: BLE001
                pass

            # Triplex Web Knowledge Graph (`Triple` / `Entity` tables or `model://triplex` runs).
            for cypher_q in (
                "MATCH (s)-[r:Triple]->(o) WHERE $w = '' OR lower(s.name) CONTAINS $w OR lower(o.name) CONTAINS $w "
                "RETURN s.name, r.predicate, o.name, r.cid LIMIT 8",
                "MATCH (t:Run) WHERE t.target = 'model://triplex' AND ($w = '' OR lower(t.output) CONTAINS $w) "
                "RETURN t.call, 'TRIPLEX', t.output, '' LIMIT 6",
            ):
                try:
                    t_rows = workspace.store._rows(cypher_q, {"w": kw})
                    for subj, pred, obj, cid in t_rows:
                        triple = {"subject": str(subj or ""), "predicate": str(pred or ""), "object": str(obj or "")[:200], "cid": str(cid or "")}
                        if triple not in web_kg:
                            web_kg.append(triple)
                    if web_kg:
                        break
                except Exception:  # noqa: BLE001
                    continue

        # 3. Embedding-model-scoped store search (`G-460`).
        if (query or "").strip():
            try:
                from .obsidian.sidecar import search_payload
                got = search_payload(workspace, query, 6)
                for h in got.get("hits") or []:
                    scoped_hits.append({
                        "cid": h.get("cid"),
                        "url": h.get("url"),
                        "score": h.get("score"),
                        "preview": str(h.get("preview") or "")[:240],
                        "embedding_model": active_model,
                    })
            except Exception:  # noqa: BLE001
                pass

    return {
        "ok": True,
        "embedding_model": "unscoped" if unscoped else active_model,
        "code_graph": code_graph[:12],
        "artifact_links": artifact_links[:10],
        "web_kg": web_kg[:10],
        "scoped_hits": scoped_hits[:8],
    }


def _collect_vault_notes(vault_root: str) -> Dict[str, str]:
    notes: Dict[str, str] = {}
    if not vault_root:
        return notes
    root = pathlib.Path(vault_root)
    if not root.is_dir():
        return notes
    for folder in (root / "domvec", root / "domvec" / "graph"):
        if not folder.is_dir():
            continue
        for p in sorted(folder.glob("*.md"))[:80]:
            try:
                rel = p.relative_to(root).as_posix()
                notes[rel] = p.read_text(encoding="utf-8")
            except Exception:  # noqa: BLE001
                continue
    return notes


def code_toolspace_call(
    action: Dict[str, Any],
    *,
    workspace: Any = None,
    vault_root: str = "",
    kernel_pool: Any = None,
    note: str = "kernel",
) -> Dict[str, Any]:
    """§5.3 Cross-Track Seam: slim `{\"code\": {\"search\": str, \"defs\": str, \"refs\": str,
    \"rename\": dict, \"back\": bool, \"forward\": bool, \"chunks\": bool}}` toolspace (`G-459`, `G-460`)."""
    st = _CODE_TOOL_STACKS.setdefault(note, {"frames": [], "idx": -1})
    if action.get("back") and st["idx"] > 0:
        st["idx"] -= 1
        return dict(st["frames"][st["idx"]], stack_index=st["idx"], stack_len=len(st["frames"]))
    if action.get("forward") and st["idx"] < len(st["frames"]) - 1:
        st["idx"] += 1
        return dict(st["frames"][st["idx"]], stack_index=st["idx"], stack_len=len(st["frames"]))

    notes_map = _collect_vault_notes(vault_root)
    from . import dataflow as _df
    nb_schemas = _df.notebook_tool_schemas(notes_map)

    q = str(action.get("search") or action.get("defs") or action.get("refs") or "").strip()
    want_chunks = bool(action.get("chunks", True))
    rag = graph_rag_context(
        q,
        note=note if note.endswith(".md") else "",
        notes_map=notes_map,
        workspace=workspace,
        embedding_model=str(action.get("model") or ""),
    )
    if not rag.get("ok"):
        return {
            "ok": False,
            "tool": "code",
            "summary": rag.get("error") or "code toolspace error",
            "markdown": f"**Error**: {rag.get('error')}",
            "children": [],
            "instructions": "Specify matching `model` or omit to use workspace's active embedding model.",
        }

    md_lines = [f"### Code & Notebook Toolspace (`model: {rag['embedding_model']}`)"]
    for item in rag.get("code_graph") or []:
        sig = item.get("signature") or ""
        doc = item.get("docstring") or item.get("context_note") or ""
        md_lines.append(f"- `{sig}` ({item.get('note')})" + (f" — {doc}" if doc else ""))
    if rag.get("artifact_links"):
        md_lines.append("\n**Linked Artifacts (`[title](link)` / DAG):**")
        for al in rag["artifact_links"][:5]:
            md_lines.append(f"- `{al.get('note')}`: {al.get('signature') or al.get('context_note') or ''}")
    if rag.get("web_kg"):
        md_lines.append("\n**Web KG Triples:**")
        for tr in rag["web_kg"][:4]:
            md_lines.append(f"- `{tr['subject']}` —*{tr['predicate']}*→ `{tr['object']}`")

    children: List[Dict[str, Any]] = []
    if want_chunks:
        for tkey, sc in list(nb_schemas.items())[:8]:
            for fn in (sc.get("functions") or [])[:4]:
                children.append({
                    "label": f"{tkey}: {fn['name']}()",
                    "spec": {tkey: {"call": fn["name"], "args": {}, "back": False, "forward": False, "chunks": False}},
                })

    frame = {
        "ok": True,
        "tool": "code",
        "title": f"code · {q or 'workspace artifacts'}",
        "summary": f"code({q or 'all'}) -> {len(rag.get('code_graph') or [])} symbols, {len(children)} callable notebook tools",
        "instructions": "Use `{\"code\": {\"search\": \"...\", \"chunks\": true}}` to inspect workspace functions/docstrings/links, or call `{\"notebook.<name>\": {\"call\": \"fn\", \"args\": {...}}}`.",
        "markdown": "\n".join(md_lines),
        "children": children,
        "embedding_model": rag["embedding_model"],
        "result": {"embedding_model": rag["embedding_model"], "symbols": len(rag.get("code_graph") or [])},
        "rag": rag,
        "asks": [],
    }
    st["frames"] = st["frames"][: st["idx"] + 1] + [frame]
    st["idx"] = len(st["frames"]) - 1
    return dict(frame, stack_index=st["idx"], stack_len=len(st["frames"]))
