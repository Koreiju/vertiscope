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
        run.pool = srv.RequestHandlerClass.kernel_pool
        run.at = "http://127.0.0.1:%d/" % srv.server_address[1]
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


def test_the_first_cell_of_a_note_knows_what_every_cell_has(vault, tmp_path, monkeypatch):
    """Nothing in the note has run yet, and its cell is put right from `ego` all the same."""
    from domvec.obsidian import sidecar
    wrong = '# open the notebook Journals and take its index\nrows = ego.open("Journals").papers'

    def snapped(note):
        body = {"note": note, "cell": wrong, "only": "snap", "vault_root": str(tmp_path / "v")}
        return json.load(urllib.request.urlopen(urllib.request.Request(vault.at + "cell_write", data=json.dumps(body).encode()), timeout=120))["cell"]
    assert 'ego.open("Journals").index' in snapped("new.md")
    monkeypatch.setattr(sidecar, "PLANT_BLIND_FIRST", [True])
    assert ".papers" in snapped("newer.md")


def test_the_names_a_called_notebook_makes_are_its_own(vault):
    """Its kernel was started by the call: what it made is not taken for what every cell has."""
    assert vault('print(ego.open("Journals").index)') == "['Acta', 'Nature']"
    note = "research/Journals and Publications.md"
    assert vault.pool.run(note, "print('ego' in _domvec_boot, 'index' in _domvec_boot)")["stdout"].strip() == "True False"


def test_web_objects_pass_between_notebooks():
    page = fence_api.Page("https://x.example/a", lines=[])
    assert fence_api._unpacked(fence_api._packed(page))["url"] == page["url"]


def test_the_clock_stands_still_while_the_called_notebook_works(vault, tmp_path):
    """Its two cells take 5 s, the calling cell may take 4: it answers. A cell slow by itself is still stopped."""
    (tmp_path / "v" / "Slow.md").write_text("# Slow\n\n" + cell("import time\ntime.sleep(2.5)\na = 1") + "\n" + cell("time.sleep(2.5)\nb = a + 1"), encoding="utf-8")
    assert vault("1") and vault('ego.open("Journals").base')
    vault.pool.timeout = 4
    assert vault('print(ego.open("Slow").b)') == "2"
    assert "exceeded 4s" in vault("import time\ntime.sleep(7)")


def test_nor_does_it_run_while_the_called_notebook_starts(vault, tmp_path, monkeypatch):
    """On a busy machine a kernel takes longer to start than the calling cell may take (seen in a whole run of the tests, 2026-12-29)."""
    import time
    from domvec.obsidian import sidecar
    (tmp_path / "v" / "Late.md").write_text("# Late\n\n" + cell("a = 1"), encoding="utf-8")
    assert vault("1")
    ready = sidecar._Handler._ready
    monkeypatch.setattr(sidecar._Handler, "_ready", lambda self, note, root: (note.endswith("Late.md") and time.sleep(5), ready(self, note, root))[1])
    vault.pool.timeout = 4
    assert vault('print(ego.open("Late").a)') == "1"


def test_nor_does_it_run_while_the_app_opens_a_page(vault):
    """333: five journals' pages took over the 60 s a cell has, though the cell itself only waited for them."""
    import threading
    import time
    from domvec.obsidian import live_asks

    def app():
        for ask in live_asks.take(20):
            time.sleep(5)
            live_asks.answer(ask["id"], {"ok": True, "said": "opened"})
    assert vault("1")
    vault.pool.timeout = 4
    threading.Thread(target=app, daemon=True).start()
    assert vault("import domvec.fence_api as f\nprint(f._domvec_live({'go': 'https://a.org/'}, timeout=20)['said'])") == "opened"


def test_a_reader_waits_for_an_unplayed_cell_though_the_kernel_is_busy(vault):
    """333, take 12: a helper was asking the kernel at that moment, so nobody could say what was made, and a red NameError came."""
    import threading
    import time
    vault("a = 1")
    busy = threading.Thread(target=vault.pool.run, args=("mine.md", "import time; time.sleep(1.5)"))
    busy.start()
    time.sleep(0.3)
    assert vault.pool._kernels["mine.md"].lock.locked()
    text = cell("a = 1") + "\n" + cell("def short():\n    return 2") + "\n" + cell("b = a + short()")
    req = urllib.request.Request(vault.at + "dataflow", headers={"Content-Type": "application/json"}, data=json.dumps({"note": "mine.md", "line": 0, "markdown": text}).encode())
    plan = json.load(urllib.request.urlopen(req, timeout=60))
    busy.join()
    assert plan["rerun"] == [] and [w["needs"] for w in plan["waits"]] == [["short"]]


def test_a_cell_writes_a_notebook_that_another_reads(vault, tmp_path):
    say = "ego.note('new/Venues', 'Venues', rows=[{'Journal': 'Acta', 'n': 1}], best='Acta')"
    vault(say)
    note = tmp_path / "v" / "new" / "Venues.md"
    text = note.read_text(encoding="utf-8")
    assert text.startswith("# Venues\n\n## Rows\n\n| Journal | n |\n| --- | --- |\n| Acta | 1 |\n\n```python\nrows = ")
    assert vault("print(repr(ego.open('Venues').rows), ego.open('Venues').best)") == "[{'Journal': 'Acta', 'n': 1}] Acta"
    vault(say.replace("'n': 1", "'n': 2"))
    assert "| Acta | 2 |" in note.read_text(encoding="utf-8")          # run again, written again
    note.write_text(note.read_text(encoding="utf-8") + "\nmy own words\n", encoding="utf-8")
    assert "is not as a cell left it" in vault(say)                       # planted: before, the reader's words were written over
    assert "my own words" in note.read_text(encoding="utf-8")


def test_a_model_is_written_as_its_card_and_its_example_runs(vault, tmp_path):
    said = vault("m = model.load(model.find()[0]['name'])\nego.note('models/one', 'One', m=m, about='https://a.org/')")
    assert "one.md" in said, said
    text = (tmp_path / "v" / "models" / "one.md").read_text(encoding="utf-8")
    assert "| Model | " in text and "| Runs here | " in text
    assert text.index("about = ") < text.index("m = model.load(")         # the example's answer is what the cell shows
