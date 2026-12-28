"""301: what the editor suggests is what a cell can call. The suggestions were a hand-kept copy: 14 names missing, 1 gone."""
import http.server
import json
import threading
import types

import pytest

from domvec import code_intel as ci
from domvec import fence_api, tool_panels as tp
from domvec import tool_surface as ts
from domvec.obsidian import kernel_objects as ko


def _cell_names(tmp_path, monkeypatch):
    """The public tools a booted cell really holds, by running the boot."""
    monkeypatch.chdir(tmp_path)
    ns: dict = {}
    exec(ko.boot("http://127.0.0.1:9"), ns)
    exec(ko.vault_boot(str(tmp_path), "n.md"), ns)
    return {k for k, v in ns.items() if not k.startswith("_") and not isinstance(v, (types.ModuleType, type))
            and (callable(v) or type(v).__module__ in ("domvec.fence_api", "builtins", "domvec.fence_model") or hasattr(v, "__dict__"))}


def _suggested(text):
    return {i["label"] for i in ci.complete([text], 0, text.count("\n") + 1, len(text.split("\n")[-1]), limit=2000)}


def test_the_shown_names_are_suggested_and_the_older_ones_go_on_working(tmp_path, monkeypatch):
    """316: "yes, go in that order, and keep those six names"; Vault is the ego's notes; 328 added `search`, over all three places."""
    real = _cell_names(tmp_path, monkeypatch) - {"print"}  # Python's own name
    got = _suggested("x = 1\n")
    assert {"browser", "search", "notes", "invoke", "commit", "Vault", *fence_api.SHOWN} <= real
    assert real & got == set(fence_api.SHOWN), sorted(real & got)
    assert not {"Tools", "connect", "gym", "Tag", "Page"} & got
    assert {i["label"] for i in ci.complete(["x = 1\n"], 0, 2, 0)[:6]} == set(fence_api.SHOWN)
    assert "browser" in _suggested("browser = web.browser()\nbro")   # a name of the reader's own is theirs
    monkeypatch.setattr(ci, "_UNSHOWN", set())                       # planted: nothing held back
    assert {"browser", "notes"} <= _suggested("x = 1\n")


def test_methods_and_chains_complete():
    assert {"go", "chain", "wait_for", "open"} <= _suggested("browser.")
    assert {"click", "perform"} <= _suggested("browser.chain().")
    assert {"click", "perform"} <= _suggested("browser.chain().click('a').")
    assert {"search", "read", "add"} == _suggested("notes.")


def _reads(monkeypatch, source):
    """The kernel's source, as if fence_api.py held this."""
    real = ts.Path.read_text
    monkeypatch.setattr(ts.Path, "read_text", lambda self, **k: source if self.name == "fence_api.py" else real(self, **k))


def test_planted_a_call_added_to_the_kernel_alone_reaches_both(monkeypatch):
    src = ts.Path(fence_api.__file__).read_text(encoding="utf-8")
    grown = src.replace("class _Notes:", "class _Notes:\n    def forget(self, id):\n        \"\"\"Drop one.\"\"\"\n", 1)
    _reads(monkeypatch, grown)
    assert "def forget(self, id)" in ts.kernel_stubs()
    assert any(c == "notes.forget(id)" for c, _ in tp._calls()["notes"])


def test_notes_speaks_the_port(monkeypatch):
    got = []

    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a): pass

        def do_POST(self):
            got.append((self.path, json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
            bad = got[-1][1]["op"] == "read"
            raw = json.dumps({"error": "KeyError: no node"} if bad else {"result": [1]}).encode()
            self.send_response(400 if bad else 200)
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    monkeypatch.setenv("DOMVEC_NOTES_URL", "http://127.0.0.1:%d" % srv.server_address[1])
    try:
        assert fence_api.notes.search("atlas", k=3) == [1]
        assert got == [("/notes", {"op": "search", "q": "atlas", "project": "domvec", "k": 3})]
        with pytest.raises(ValueError, match="no node"):
            fence_api.notes.read("nope")
    finally:
        srv.shutdown()
        srv.server_close()
    with pytest.raises(RuntimeError, match="not running"):
        fence_api.notes.search("x")


def _few(text):
    return 2 <= len(text.split()) <= 6


def test_every_description_is_a_handful_of_words():
    """G-513: suggestions, panels (and so the ego's tool cards) and the agent's tools, each at most 6 words."""
    import ast
    from domvec import agent_tools as at
    stubs = {n.name: (ast.get_docstring(n) or "").split("\n")[0] for n in ast.walk(ast.parse(ts.kernel_stubs()))
             if isinstance(n, ast.FunctionDef)}
    assert [k for k, d in stubs.items() if not _few(d)] == []
    assert [c for c, d in tp.purposes().items() if not _few(d)] == []
    assert not _few("one") and not _few("a line of far more than six words")
    agent = [at._Search, at._Cypher, at._Chunks, at._ToolCell] + [type(t) for t in at.editor_tools([])]
    said = {**tp.purposes(), "_TOOLS.call": at._ToolCell.description}
    for t in agent:
        assert t.kernel_name in said and t.description == said[t.kernel_name] and _few(t.description), t.name


def test_planted_a_reworded_call_is_reworded_everywhere(monkeypatch):
    src = ts.Path(fence_api.__file__).read_text(encoding="utf-8")
    _reads(monkeypatch, src.replace("Join two cards.", "Tie two cards.", 1).replace("Paths of your notes.", "Every note of yours.", 1))
    assert tp.purposes()["link"] == "Tie two cards"
    assert "Every note of yours" in tp.render()["ego"]
    assert "Tie two cards." in ts.kernel_stubs()
