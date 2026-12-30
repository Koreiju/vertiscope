"""PLUGIN_GOAL 320, 12: the editor's grey text asks the note's own kernel, with the list the model's hooks choose from."""
import threading
import time

import pytest

pytest.importorskip("ipykernel")
from domvec import cell_hooks as h  # noqa: E402
from domvec import code_intel as ci  # noqa: E402
from domvec.analytics import soup_control as sc  # noqa: E402
from domvec.obsidian.kernel import KernelPool  # noqa: E402

OPEN = "from domvec.analytics import soup_control as sc\nw = sc.World()\ntable = w.opened('iccv')[2]['table']"


@pytest.fixture(scope="module")
def pool():
    p = KernelPool(timeout=60)
    yield p
    p.shutdown()


def ask(pool, note, code):
    rows = code.split("\n")
    return ci.handle({"op": "offers", "cells": ["zzz", code], "cell_index": 1, "line": len(rows), "col": len(rows[-1]), "note": note}, kernel_pool=pool)["offers"]


def test_a_note_without_a_kernel_is_offered_nothing_and_gets_none(pool):
    assert ask(pool, "quiet.md", "x.") is None and "quiet.md" not in {k["note"] for k in pool.status()["kernels"]}


@pytest.mark.skipif(not sc.PAGES.exists(), reason="the frozen pages are not on this machine")
def test_the_same_list_the_model_s_hooks_choose_from(pool):
    assert pool.run("a.md", OPEN)["ok"]
    ns = sc.World().opened("iccv")[2]
    for cell in ("table.lo", "rows = table.location.", 'table["Y'):
        got = ask(pool, "a.md", cell)
        assert got == h.offers(cell, ns) and got["options"], cell
    assert "kyoto_japan_18" in ask(pool, "a.md", "rows = table.location.")["options"]
    assert ask(pool, "a.md", "nothing.") is None and ask(pool, "a.md", "table") is None


def test_asking_leaves_the_cell_count_and_the_names_alone(pool):
    pool.run("b.md", "kept = 41")
    first = pool.run("b.md", "1")["count"]
    pool.peek("b.md", "print(1)")
    assert pool.run("b.md", "2")["count"] == first + 1
    pool.run("b.md", "print(1)")  # planted: asked as a cell is run, the count moves
    assert pool.run("b.md", "3")["count"] == first + 3


def test_a_running_cell_is_never_waited_for(pool):
    t = threading.Thread(target=pool.run, args=("b.md", "import time; time.sleep(2)"))
    t.start()
    time.sleep(0.5)
    t0 = time.time()
    assert pool.peek("b.md", "print(1)") is None and time.time() - t0 < 0.5
    t.join()
    assert pool.peek("b.md", "print(1)")["stdout"].strip() == "1"


def test_a_short_question_in_front_is_waited_for(pool):
    """Live, 2026-12-27: a card that opened was listing its functions, and the grey text never came."""
    t = threading.Thread(target=pool.run, args=("b.md", "import time; time.sleep(0.15)"))
    t.start()
    time.sleep(0.05)
    assert pool.peek("b.md", "print(1)")["stdout"].strip() == "1"  # planted: with blocking=False this is None
    t.join()


def test_one_that_takes_too_long_is_given_up_and_the_state_stays(pool):
    assert pool.peek("b.md", "while True: pass", timeout=0.5) is None
    assert pool.run("b.md", "kept + 1")["value"] == "42"


def test_a_quote_never_lists_the_server_s_own_folders():
    for code in ('model.load("', 'ego.open("', 'x["'):
        got = ci.handle({"op": "complete", "cells": [code], "cell_index": 0, "line": 1, "col": len(code), "note": "new.md"})["items"]
        assert not [i for i in got if i["type"] == "path" or i["label"].rstrip('"').endswith(("\\", "/")) or i["label"].startswith(".git")], code
