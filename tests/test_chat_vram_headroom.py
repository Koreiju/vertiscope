"""The sidecar leaves the GPU headroom for the renderer (2026-12-06: it held 7,662 of
8,188 MiB and Obsidian's frames froze 0.6-4 s with no JavaScript behind them)."""
import time

from domvec import chat_cuda as cc


class _Fake:
    def __init__(self):
        self.closed = False
        self._llm = self

    def close(self):
        self.closed = True


def _arm(monkeypatch, free_mib, plant=False):
    m = _Fake()
    monkeypatch.setattr(cc, "_MODEL", [m])
    monkeypatch.setattr(cc, "_IN_USE", [0])
    monkeypatch.setattr(cc, "_LAST_USE", [time.time()])          # used just now: not idle
    monkeypatch.setattr(cc, "PLANT_NO_HEADROOM", [plant])
    monkeypatch.setattr(cc, "free_vram_mib", lambda: float("inf") if plant else free_mib)
    return m, cc.release_if_idle()


def test_short_vram_keeps_a_model_used_moments_ago(monkeypatch):
    # Mid-conversation: released, every turn would reload it (2026-12-07).
    m, released = _arm(monkeypatch, free_mib=500)
    assert not released and not m.closed


def test_short_vram_releases_after_the_grace(monkeypatch):
    m = _Fake()
    monkeypatch.setattr(cc, "_MODEL", [m]); monkeypatch.setattr(cc, "_IN_USE", [0])
    monkeypatch.setattr(cc, "_LAST_USE", [time.time() - cc.SHORT_GRACE_S - 1])
    monkeypatch.setattr(cc, "free_vram_mib", lambda: 500.0)
    assert cc.release_if_idle() and m.closed


def test_planted_no_grace_releases_mid_conversation(monkeypatch):
    monkeypatch.setattr(cc, "PLANT_NO_GRACE", [True])
    m, released = _arm(monkeypatch, free_mib=500)
    assert released and m.closed


def test_enough_vram_keeps_a_recently_used_model(monkeypatch):
    m, released = _arm(monkeypatch, free_mib=4000)
    assert not released and not m.closed


def test_planted_no_headroom_keeps_it_while_the_gpu_is_full(monkeypatch):
    m, released = _arm(monkeypatch, free_mib=500, plant=True)
    assert not released and not m.closed


def test_a_turn_in_flight_is_never_released(monkeypatch):
    m = _Fake()
    monkeypatch.setattr(cc, "_MODEL", [m])
    monkeypatch.setattr(cc, "_IN_USE", [1])
    monkeypatch.setattr(cc, "free_vram_mib", lambda: 100.0)
    assert not cc.release_if_idle() and not m.closed
