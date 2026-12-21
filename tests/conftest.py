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


@pytest.fixture(autouse=True)
def _plant_flags_restored(request):
    """A test that flips a planted flag in place (`FLAG[0] = True`) and misses its reset poisons
    every later test in the run. Restore it and fail THIS test, so the leak is named where it happens
    (2026-12-21: ~160 render/reading-order tests failed only after some earlier file)."""
    before, cwd = _plant_flags(), __import__("os").getcwd()
    yield
    leaked = []
    if __import__("os").getcwd() != cwd:  # 162 fixture-path failures came from a test that chdir'd and stayed
        leaked.append("cwd left at %s" % __import__("os").getcwd()); __import__("os").chdir(cwd)
    for owner, name, obj, snap in before:
        # a rebound flag is monkeypatch's (undone after this teardown, 55 false reports on 2026-12-21): only an
        # in-place flip of the ORIGINAL list is a leak nothing else will undo
        if obj != snap:
            obj[:] = snap; leaked.append("%s.%s left %r" % (getattr(owner, "__name__", owner), name, list(obj)))
    if leaked:
        pytest.fail("global state not restored: " + "; ".join(leaked), pytrace=False)
