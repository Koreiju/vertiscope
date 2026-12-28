"""A page still being scanned is not retrained at every drain (326: "major lag still in drift effects")."""
import time

import pytest

from domvec.obsidian import projector as P
from domvec.obsidian.projector import PageProjector


def _proj(held, trained):
    p = PageProjector.__new__(PageProjector)
    p.by_url, p.trained_chunks = {"u": set(range(held))}, set(range(trained))
    p._pending_online, p._online_asked = {"u"}, time.monotonic()
    return p


@pytest.mark.parametrize("held,trained,growing", [(1900, 1884, True), (1900, 1000, True), (1900, 950, False), (40, 0, False)])
def test_waits_while_it_grows_and_trains_when_it_doubled(held, trained, growing):
    assert _proj(held, trained)._still_growing() is growing


def test_trains_once_the_page_is_quiet():
    p = _proj(1900, 1884)
    p._online_asked -= 4 * p.ONLINE_DEBOUNCE_S
    assert p._still_growing() is False


def test_planted_trains_at_every_drain(monkeypatch):
    monkeypatch.setattr(P, "PLANT_TRAIN_WHILE_GROWING", [True])
    assert _proj(1900, 1884)._still_growing() is False
