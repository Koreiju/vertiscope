"""324 e: a name means what the nearest cell above made; a question's names are its own; another notebook is called by its title."""
import json
import urllib.error
import urllib.request

import pytest

from domvec import dataflow, fence_api
from domvec.obsidian.kernel import KernelPool

F = "```"


def cell(code):
    return "%spython\n%s\n%s\n" % (F, code, F)


NOTE = "\n".join(["# Notes", cell("papers = ['mine']"), cell("papers = papers + ['more']"), cell("print(papers)"), "> **You** find papers", "",
                  cell("papers = ['found']\nhits = 1"), cell("print(papers, hits)"), "# My own", cell("print(papers, 'hits' in globals())")])


@pytest.fixture
def pool():
    p = KernelPool(timeout=60)
    yield p
    p.shutdown()


def play(pool, text, *which):
    """Run cells of a note by their order in it; what each printed."""
    cells, out = [c for c in dataflow.cells_of(text) if c.kind == "python"], []
    for i in which:
        got = pool.run("n.md", cells[i].source, dataflow.place(text, cells[i].line - 1))
        out.append(got["stdout"].strip() or str(got["error"] or "").strip().split("\n")[-1])
    return out


def test_a_name_is_what_the_nearest_cell_above_made(pool, monkeypatch):
    assert play(pool, NOTE, 0, 1, 2, 3, 4, 5) == ["", "", "['mine', 'more']", "", "['found'] 1", "['mine', 'more'] False"]
    # again, in any order: a cell that changes a name changes what stood above it once, and the question's names stay its own
    assert play(pool, NOTE, 1, 1, 5, 2, 4) == ["", "", "['mine', 'more'] False", "['mine', 'more']", "['found'] 1"]
    # planted: cells run without their place write over one another, as in any notebook
    monkeypatch.setattr(dataflow, "place", lambda *a: None)
    assert play(pool, NOTE, 0, 1, 1, 3, 5)[-1] == "['found'] True"


def test_a_cell_changed_and_not_run_still_gives_what_it_last_made(pool):
    play(pool, NOTE, 0, 1)
    assert play(pool, NOTE.replace("+ ['more']", "+ ['new']"), 2) == ["['mine', 'more']"]


def test_a_name_made_only_below_is_not_there_yet(pool):
    text = cell("print(late)") + cell("late = 1") + cell("print(late)")
    assert play(pool, text, 1, 2, 0) == ["", "1", "NameError: name 'late' is not defined"]


def test_a_name_that_was_there_before_comes_back(pool):
    text = cell("print(len([1, 2]), kept)") + cell("kept = 5") + cell("print(kept)")
    pool.run("n.md", "kept = 'before'")
    assert play(pool, text, 1, 2, 0) == ["", "5", "2 before"]


def test_suggestions_ask_where_the_cell_stands(pool):
    play(pool, NOTE, 0, 1, 3)
    seen = lambda upto: pool.peek("n.md", "print(papers)", place=dataflow.place(NOTE[:NOTE.index(upto)]))["stdout"].strip()
    assert seen("> **You**") == "['mine', 'more']" and seen("# My own") == "['found']"


JOURNALS = "# Journals\n\n" + cell("base = ['Acta']") + "\n" + cell("index = base + ['Nature']\ndef first(n):\n    \"The first few.\"\n    return index[:n]") \
    + "\n> **You** more\n\n" + cell("index = ['private']")


@pytest.fixture
def vault(tmp_path):
    from domvec.obsidian import sidecar
    from domvec.workspace import Workspace
    (tmp_path / "v" / "research").mkdir(parents=True)
    (tmp_path / "v" / "research" / "Journals and Publications.md").write_text(JOURNALS, encoding="utf-8")
    with Workspace(tmp_path / "ws") as ws:
        srv = sidecar.serve(ws, port=0, block=False, kernel=True)

        def run(code, note="mine.md"):
            text = cell(code)
            (tmp_path / "v" / note).write_text(text, encoding="utf-8")
            req = urllib.request.Request("http://127.0.0.1:%d/kernel" % srv.server_address[1], headers={"Content-Type": "application/json"},
                                         data=json.dumps({"note": note, "code": code, "line": 0, "markdown": text, "vault_root": str(tmp_path / "v")}).encode())
            try:
                got = json.load(urllib.request.urlopen(req, timeout=120))
            except urllib.error.HTTPError as e:
                got = json.load(e)
            return (got.get("stdout") or "").strip() or str(got.get("error") or got).strip().split("\n")[-1]
        try:
            yield run
        finally:
            srv.shutdown()
            srv.server_close()


def test_another_notebook_is_called_by_its_title(vault):
    """Its cells were never run: the ones needed run first, there. Its question's names do not leave it; its function runs in it."""
    assert vault('j = ego.open("Journals")\nprint(j.index, j.first(1), dir(j))') == "['Acta', 'Nature'] ['Acta'] ['base', 'first', 'index']"
    assert vault('print("index" in globals(), "base" in globals())') == "False False"
    assert vault('ego.open("Journals").indx') == "NameError: Journals makes no `indx`. It has: index"
    assert vault('ego.open("Nothing here")') == "NameError: no notebook is called Nothing here"
    assert "is this notebook" in vault('ego.open("mine")')


def test_web_objects_pass_between_notebooks():
    page = fence_api.Page("https://x.example/a", lines=[])
    assert fence_api._unpacked(fence_api._packed(page))["url"] == page["url"]
