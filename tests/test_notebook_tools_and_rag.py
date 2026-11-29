"""Unit tests for `G-459` (notebook/module <-> tool schemas + ephemeral library UI)
and `G-460` / `G-238` (embedding-model-scoped multi-graph code RAG, references, and rename)."""

from __future__ import annotations

from domvec import code_intel, dataflow


def test_notebook_tool_schemas_bridge_notebooks_and_keep_libraries_ephemeral():
    notes = {
        "domvec/graph/metrics.md": (
            "# Metrics Notebook\n\n"
            "Computes cosine and jaccard overlap over chunk token sets.\n\n"
            "```python\n"
            "import numpy as np\n\n"
            "def jaccard_score(a: set, b: set) -> float:\n"
            '    """Return Jaccard similarity |a & b| / |a | b|."""\n'
            "    return len(a & b) / max(len(a | b), 1)\n"
            "```\n"
        ),
    }
    clean = dataflow.notebook_tool_schemas(notes, plant_lib_tools=False)
    assert "notebook.metrics" in clean
    funcs = clean["notebook.metrics"]["functions"]
    names = [f["name"] for f in funcs]
    assert names == ["jaccard_score"]
    assert "Jaccard similarity" in funcs[0]["docstring"]
    assert "cosine and jaccard" in funcs[0]["context_note"]
    assert not any(f.get("is_external_library") for f in funcs)

    # Non-vacuity planted arm: PLANT_LIB_TOOLS leaks `np` (`numpy`) into procedural tools!
    planted = dataflow.notebook_tool_schemas(notes, plant_lib_tools=True)
    p_names = [f["name"] for f in planted["notebook.metrics"]["functions"]]
    assert "np" in p_names

    # Ephemeral UI check on library completions (`np.`):
    items = code_intel.complete(["import math\nmath."], cell_index=0, line=2, col=5)
    assert items and all(it.get("ephemeral") is True for it in items)

    # Cross-notebook callable AST extraction (`def`/`class` export across kernels):
    callable_src = dataflow.extract_callable_defs_source(
        "import math\n\ndef scale_vec(x: float) -> float:\n    return math.sqrt(x)\n\nunused = 5\n",
        ["scale_vec"],
    )
    assert "import math" in callable_src
    assert "def scale_vec" in callable_src
    assert "unused" not in callable_src


def test_scoped_graph_rag_artifact_links_references_and_rename():
    notes = {
        "domvec/graph/upstream.md": (
            "# Upstream Scorer\n\n"
            "Weighted token overlap helper.\n\n"
            "```python\n"
            "def score_tokens(xs: list[str], weight: float = 1.0) -> float:\n"
            '    """Score token list with a scalar weight."""\n'
            "    return len(xs) * weight\n"
            "```\n"
        ),
        "domvec/graph/downstream.md": (
            "# Downstream Pipeline\n\n"
            "Uses [Upstream Scorer](domvec/graph/upstream.md) and [Domain Notes](domvec/graph/domain%20notes.md).\n\n"
            "```python\n"
            "total = score_tokens(['trie', 'radix'], weight=2.0)\n"
            "```\n"
        ),
        "domvec/graph/domain notes.md": (
            "# Domain Notes\n\n"
            "Patricia tries compress unary radix paths into edge labels.\n"
        ),
    }

    class FakeStore:
        def _rows(self, q, params=None):
            if "CodeNode" in q:
                return [("function", "patricia_merge", "domvec.trie.patricia_merge", "code://repo/trie.py", "Merge unary trie edges")]
            if "Triple" in q:
                return [("Patricia trie", "IS_A", "Space-optimized radix tree", "cid-t1")]
            return []

    class FakeWS:
        embedding_model = "nomic-embed-text-v1.5"
        store = FakeStore()

    ws = FakeWS()

    # 1. Matching embedding model succeeds and populates separate code_graph, artifact_links, and web_kg!
    rag = code_intel.graph_rag_context(
        "score_tokens patricia",
        note="domvec/graph/downstream.md",
        notes_map=notes,
        workspace=ws,
        embedding_model="nomic-embed-text-v1.5",
    )
    assert rag["ok"] is True
    assert rag["embedding_model"] == "nomic-embed-text-v1.5"
    assert any("score_tokens" in x["signature"] for x in rag["code_graph"])
    assert any(x["note"] == "domvec/graph/upstream.md" for x in rag["artifact_links"])
    assert any(x["note"] == "domvec/graph/domain notes.md" for x in rag["artifact_links"])
    assert rag["web_kg"] and rag["web_kg"][0]["subject"] == "Patricia trie"

    # 2. Mismatched embedding model is refused in clean mode, allowed in planted unscoped mode!
    bad = code_intel.graph_rag_context(
        "score_tokens",
        note="domvec/graph/downstream.md",
        notes_map=notes,
        workspace=ws,
        embedding_model="incompatible-bge-small",
    )
    assert bad["ok"] is False and "embedding model mismatch" in bad["error"]

    unscoped = code_intel.graph_rag_context(
        "score_tokens",
        note="domvec/graph/downstream.md",
        notes_map=notes,
        workspace=ws,
        embedding_model="incompatible-bge-small",
        plant_unscoped=True,
    )
    assert unscoped["ok"] is True and unscoped["embedding_model"] == "unscoped"

    # 3. Cross-notebook references & token-safe rename (`score_tokens` -> `rank_tokens`):
    up_cells = ["def score_tokens(xs: list[str], weight: float = 1.0) -> float:\n    # score_tokens comment stays\n    obj.score_tokens = 1\n    return len(xs) * weight\n"]
    refs = code_intel.find_references(up_cells, 0, 1, 6, note="domvec/graph/upstream.md", notes_map=notes)
    assert any(r["note"] == "domvec/graph/downstream.md" for r in refs)

    ren = code_intel.rename_symbol(up_cells, 0, 1, 6, "rank_tokens", note="domvec/graph/upstream.md", notes_map=notes)
    assert ren["ok"] is True and ren["replacements"] == 2
    assert "def rank_tokens(" in ren["cells"][0]
    assert "# score_tokens comment stays" in ren["cells"][0]
    assert "obj.score_tokens = 1" in ren["cells"][0]  # attribute access untouched!
    assert "rank_tokens(['trie', 'radix']" in ren["note_edits"]["domvec/graph/downstream.md"]

    # 4. §5.3 `code_toolspace_call` seam (`{"code": ...}`)
    tool_res = code_intel.code_toolspace_call({"search": "score", "chunks": True}, workspace=ws)
    assert tool_res["ok"] is True and tool_res["tool"] == "code"
    assert "nomic-embed-text-v1.5" in tool_res["markdown"]
