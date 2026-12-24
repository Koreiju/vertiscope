"""The conftest guard on global state must catch a leak, or it is not guarding (planted arms)."""
import os

import conftest
from domvec import graphstore

pytest_plugins = ["pytester"]


def test_guard_sees_the_flags():
    assert any(n.startswith("PLANT_") for _o, n, _v, _s in conftest._plant_flags())


def test_planted_in_place_leak_is_caught_and_restored():
    was = list(graphstore.PLANT_LEAD_IN_PYTHON)
    before = conftest._snapshot()
    graphstore.PLANT_LEAD_IN_PYTHON[0] = not was[0]
    leaked = conftest._restore(before)
    assert len(leaked) == 1 and "PLANT_LEAD_IN_PYTHON left [%r]" % (not was[0]) in leaked[0]
    assert graphstore.PLANT_LEAD_IN_PYTHON == was


def test_planted_chdir_leak_is_caught_and_restored(tmp_path):
    before = conftest._snapshot()
    os.chdir(tmp_path)
    assert "cwd left at" in conftest._restore(before)[0] and os.getcwd() == before[1]


def test_nothing_changed_nothing_leaked():
    assert conftest._restore(conftest._snapshot()) == []


def test_in_a_run_the_leaker_is_named_and_monkeypatch_is_not(pytester):
    """The hook itself, in a real inner run: only the raw chdir errors; the monkeypatched one and the next pass."""
    src = os.path.join(os.path.dirname(os.path.abspath(__file__)), "conftest.py")
    pytester.makeconftest(open(src, encoding="utf-8").read())
    os.makedirs(pytester.path / "away", exist_ok=True)
    pytester.makepyfile("""
        import os
        def test_a_monkeypatched(monkeypatch): monkeypatch.chdir("away")
        def test_b_leaks(): os.chdir("away")
        def test_c_after(): assert os.path.isdir("away")
    """)
    r = pytester.runpytest_inprocess("-q", "-p", "no:cacheprovider")
    r.assert_outcomes(passed=3, errors=1)
    r.stdout.fnmatch_lines(["*ERROR*test_b_leaks*"])
