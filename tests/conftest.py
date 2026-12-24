import os
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

FIXTURES = ROOT / "tests" / "fixtures"


@pytest.fixture(scope="session")
def catalog_html() -> str:
    return (FIXTURES / "catalog.html").read_text(encoding="utf-8")


@pytest.fixture()
def cfg(tmp_path):
    """A Config rooted in a throwaway dir so tests never touch ~/.domvec."""
    from domvec.config import load_config

    return load_config(tmp_path / "home")


@pytest.fixture()
def store(cfg):
    from domvec.store import Store

    with Store(cfg) as st:
        yield st


def _plant_flags():
    """Every planted-defect flag (`PLANT_*` one-element lists) on a loaded domvec module or class."""
    out = []
    for mname, mod in list(sys.modules.items()):
        if not (mname == "domvec" or mname.startswith("domvec.")) or mod is None:
            continue
        for owner in [mod] + [v for v in vars(mod).values() if isinstance(v, type) and v.__module__ == mname]:
            for name, val in list(vars(owner).items()):
                if "PLANT" in name and isinstance(val, list):
                    out.append((owner, name, val, list(val)))
    return out


def _snapshot():
    return _plant_flags(), os.getcwd()


def _restore(before):
    """Put back what a test left changed; name it."""
    flags, cwd = before
    leaked = []
    if os.getcwd() != cwd:  # 162 fixture-path failures came from a test that chdir'd and stayed
        leaked.append("cwd left at %s" % os.getcwd()); os.chdir(cwd)
    for owner, name, obj, snap in flags:
        # in-place flips of the ORIGINAL list only: a rebound name is monkeypatch's to undo
        if obj != snap:
            left = list(obj); obj[:] = snap
            leaked.append("%s.%s left %r" % (getattr(owner, "__name__", owner), name, left))
    return leaked


@pytest.hookimpl(wrapper=True, tryfirst=True)
def pytest_runtest_setup(item):
    item._globals_before = _snapshot()
    return (yield)


@pytest.hookimpl(wrapper=True, tryfirst=True)
def pytest_runtest_teardown(item, nextitem):
    """A test that flips a planted flag in place (`FLAG[0] = True`) or changes directory and misses its reset
    poisons every later test. Restore it and fail THIS test, so the leak is named where it happens.

    A hook, not an autouse fixture: a fixture's teardown can run BEFORE monkeypatch and the test's own
    fixtures undo theirs, which reported 55 + 1 leaks that were none (2026-12-21, 2026-12-23)."""
    got = yield
    leaked = _restore(item._globals_before)
    if leaked:
        pytest.fail("global state not restored: " + "; ".join(leaked), pytrace=False)
    return got
