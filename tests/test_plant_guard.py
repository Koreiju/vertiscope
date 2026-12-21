"""The conftest guard on planted flags must catch a leak, or it is not guarding (planted arm)."""
import pytest

import conftest
from domvec import graphstore


def _run_guard(body):
    gen = conftest._plant_flags_restored.__wrapped__(None)
    next(gen)
    body()
    with pytest.raises(BaseException) as e:  # pytest.fail raises Failed (a BaseException)
        next(gen)
    return e


def test_guard_sees_the_flags():
    assert any(n.startswith("PLANT_") for _o, n, _v, _s in conftest._plant_flags())


def test_planted_in_place_leak_is_caught_and_restored():
    was = list(graphstore.PLANT_LEAD_IN_PYTHON)
    e = _run_guard(lambda: graphstore.PLANT_LEAD_IN_PYTHON.__setitem__(0, not was[0]))
    assert "PLANT_LEAD_IN_PYTHON" in str(e.value)
    assert graphstore.PLANT_LEAD_IN_PYTHON == was


def test_planted_chdir_leak_is_caught_and_restored(tmp_path):
    import os
    here = os.getcwd()
    e = _run_guard(lambda: os.chdir(tmp_path))
    assert "cwd left at" in str(e.value) and os.getcwd() == here


def test_clean_test_passes_the_guard():
    gen = conftest._plant_flags_restored.__wrapped__(None)
    next(gen)
    with pytest.raises(StopIteration):
        next(gen)
