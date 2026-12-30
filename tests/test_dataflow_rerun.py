"""G-380: the re-run plan -- running a cell re-runs the cells that read its names.

Planted arm: PLANT_NO_READERS leaves the readers stale.
"""

from domvec import dataflow as df

F = "`" * 3
NOTE = "\n".join([
    "# a note", "",
    F + "python", "x = 21", F, "",                       # 2
    F + "python", "y = x * 2", F, "",                    # 6
    F + "python", "print('Y', y)", F, "",                # 10
    F + "python", "z = 5", F, "",                        # 14
])


def test_readers_rerun_in_order_and_unrelated_cells_do_not():
    plan = df.rerun_plan(NOTE, 2)
    assert [r["open_line"] for r in plan["rerun"]] == [6, 10]
    assert plan["rerun"][0]["reads"] == ["x"] and plan["rerun"][0]["source"] == "y = x * 2"
    assert df.rerun_plan(NOTE, 14)["rerun"] == []


def test_planted_no_readers_is_caught(monkeypatch):
    monkeypatch.setattr(df, "PLANT_NO_READERS", [True])
    assert df.rerun_plan(NOTE, 2)["rerun"] == []


def test_a_second_maker_below_does_not_stop_or_steal_the_readers():
    twice = NOTE + "\n" + F + "python\nx = 3\n" + F + "\n"
    assert [r["open_line"] for r in df.rerun_plan(twice, 2)["rerun"]] == [6, 10]
    assert df.rerun_plan(twice, 19)["rerun"] == []   # it stands below every reader: nothing above it runs again


def test_a_reader_waits_for_a_cell_nobody_has_played():
    """The journals film: `names` reads `entries` and `short`; playing `entries` must not run it before `short` is there."""
    note = "\n".join([F + "python", "entries = [1]", F, "", F + "python", "def short(x): return x", F, "",
                      F + "python", "names = [short(e) for e in entries]", F, "", F + "python", "len(names)", F, ""])
    lines = lambda made: [r["open_line"] for r in df.rerun_plan(note, 0, made=made)["rerun"]]
    assert lines([]) == [] and df.rerun_plan(note, 0, made=[])["waits"][0] == {"open_line": 8, "needs": ["short"]}
    assert lines(["short"]) == [8, 12]           # made before: both follow
    assert lines(["names"]) == []                # what reads a waiting cell waits too, though an old value is there
    assert lines(None) == [8, 12]                # nobody could say: as before, the planted arm


def test_no_cell_at_the_line():
    assert df.rerun_plan(NOTE, 0)["error"]


def test_the_route_answers_the_same_plan(tmp_path):
    import json
    import urllib.request
    from domvec.obsidian import sidecar as sc
    from domvec.workspace import Workspace
    with Workspace(tmp_path / "ws") as ws:
        srv = sc.serve(ws, port=0, block=False)
        try:
            req = urllib.request.Request("http://127.0.0.1:%d/dataflow" % srv.server_address[1],
                                         data=json.dumps({"markdown": NOTE, "line": 2}).encode(),
                                         headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=30) as r:
                got = json.load(r)
        finally:
            srv.shutdown(); srv.server_close()
    assert [x["open_line"] for x in got["rerun"]] == [6, 10]


def test_a_renamed_name_is_found_where_it_is_still_read():
    cell = lambda *s: "%spython\n%s\n%s\n" % (F, "\n".join(s), F)
    text = "\n".join([cell("papers = [1]", "found"), cell("# found: words", "é = 'found'; n = len(found)", "print(f'{found}', x.found, dict(found=2))"),
                      cell("def f(found):", "    return found", "[found for found in n]"), cell("found = found + [2]"), cell("found")])
    at = [(u["line"], u["col"]) for u in df.uses(text, 1, "found")]
    rows = text.split("\n")
    assert [rows[l][c:c + 5] for l, c in at] == ["found"] * 4 and [l for l, _ in at] == [2, 7, 8, 18]
    assert at[1][1] == rows[7].index("(found") + 1                       # a letter outside ASCII before it moves nothing
    assert df.uses(text, 2, "found") and df.uses(text, 18, "found") == []  # that cell still makes it
    assert df.uses(text, 0, "found") == []                               # not in a cell


def test_a_chats_names_are_not_offered_to_the_note():
    cell = lambda s: "%spython\n%s\n%s\n\n" % (F, s, F)
    text = "> **You** one\n\n" + cell("papers = 1") + "# The note's own\n\n" + cell("found")
    assert df.uses(text, 3, "found") == [] and len(df.uses(text.replace("# The note's own\n\n", ""), 3, "found")) == 1
