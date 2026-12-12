"""The empty-store reply says WHY nothing is placed (426407e): each projector state
gets its own true reason, so the plugin can tell "fitting" from "refused" from "no projector"."""
from types import SimpleNamespace

import domvec.obsidian.projector as projector_mod
from domvec.obsidian.layout import _not_fitted_why


def _with(p, monkeypatch):
    monkeypatch.setattr(projector_mod, "projector", lambda: p)
    return _not_fitted_why()


def test_each_state_has_its_own_reason(monkeypatch):
    assert _with(None, monkeypatch) == "no projector"
    assert _with(SimpleNamespace(fitting=True), monkeypatch) == "the projector is fitting"
    empty = SimpleNamespace(fitting=False, fit_skip={"skipped": "too few pages", "n": 0, "chunks": 0})
    assert _with(empty, monkeypatch) == "not fitted yet: too few pages (0 page(s), 0 chunk(s))"
    assert _with(SimpleNamespace(fitting=False, fit_skip=None, fit_error="boom"), monkeypatch) == "not fitted: boom"


def test_planted_fitting_claim_is_caught(monkeypatch):
    # The old defect: an empty store that refused to fit was reported as "fitting".
    empty = SimpleNamespace(fitting=False, fit_skip={"skipped": "too few pages", "n": 0, "chunks": 0})
    assert _with(empty, monkeypatch) != "the projector is fitting"
