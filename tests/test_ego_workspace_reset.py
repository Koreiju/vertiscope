"""The craft's ego notes belong to a workspace: loading another workspace's ego clears them."""
import os
from types import SimpleNamespace

import numpy as np
import pytest

from domvec.obsidian import sidecar as S


def test_switching_workspace_drops_the_craft_notes(tmp_path):
    a, b = tmp_path / "a", tmp_path / "b"
    a.mkdir(); b.mkdir()
    S.EGO.update({"urls": set(), "cids": set(), "loaded": ""})
    S.ego_load(SimpleNamespace(path=str(a)))
    S.EGO["urls"] = {"vault://x/domvec/ego.md"}
    S.ego_save(SimpleNamespace(path=str(a)))
    S.ego_load(SimpleNamespace(path=str(a)))          # same workspace: kept
    assert S.EGO["urls"] == {"vault://x/domvec/ego.md"}
    S.ego_load(SimpleNamespace(path=str(b)))          # another workspace: gone
    assert S.EGO["urls"] == set()
    S.EGO.update({"urls": set(), "cids": set(), "loaded": ""})   # a restart (325: 27 of 28 orbs lost their place)
    S.ego_load(SimpleNamespace(path=str(a)))
    assert S.EGO["urls"] == {"vault://x/domvec/ego.md"}


def _workspace(n, d=64):
    rng = np.random.default_rng(3)
    M = rng.normal(size=(n, d))
    cids = ["c%d" % i for i in range(n)]
    emb = SimpleNamespace(matrix=M, row_of=lambda c: cids.index(c) if c in cids else None)
    return SimpleNamespace(path="mem", index=SimpleNamespace(embeddings=emb, freq=SimpleNamespace(rows=cids)))


def _moved(monkeypatch, cold):
    monkeypatch.setattr(S, "PLANT_EGO_COLD", [cold])
    monkeypatch.setattr(S, "EGO", {"urls": set(), "cids": {"c%d" % i for i in range(28)}, "loaded": "mem%sego.json" % os.sep})
    S._EGO_FIT.clear()
    ws = _workspace(28)
    a = S.ego_projection(ws)["places"]
    ws.index.embeddings.matrix[3] = np.random.default_rng(9).normal(size=64)       # one note rewritten
    b = S.ego_projection(ws)["places"]
    assert a["c3"] != b["c3"]
    return np.mean([np.linalg.norm(np.subtract(a[k], b[k])) for k in a if k != "c3"])


def test_one_note_edited_does_not_reshuffle_the_others(monkeypatch):
    kept, planted = _moved(monkeypatch, False), _moved(monkeypatch, True)
    assert kept == 0 and planted > 0.2, (kept, planted)


@pytest.mark.parametrize("n", [1, 5, 28])
def test_the_ego_is_fitted_as_the_world_is(n, monkeypatch):
    """325: place, colour, material and spectrum for each; the world's own fit is left alone."""
    from domvec.obsidian import layout as L
    monkeypatch.setattr(L, "_LAST_FIT", {"hsv_bands": "the world's"})
    monkeypatch.setattr(S, "EGO", {"urls": set(), "cids": {"c%d" % i for i in range(n)}, "loaded": "mem%sego.json" % os.sep})
    S._EGO_FIT.clear()
    ws = _workspace(n)
    got = S.ego_projection(ws)
    assert len(got["places"]) == len(got["hsv"]) == n and L._LAST_FIT == {"hsv_bands": "the world's"}
    for h in got["hsv"].values():
        assert len(h) == 26 and 0 <= h[0] <= 360 and all(0 <= x <= 1 for x in h[1:6]) and h[6:10] == [None] * 4 and max(h[10:]) == 1
    if n > 1:
        assert len({tuple(h[:6]) for h in got["hsv"].values()}) == n
    assert S.ego_projection(ws)["hsv"] is got["hsv"]          # asked again: not fitted again
    monkeypatch.setattr(L, "PLANT_NO_MATERIAL", [True])       # planted: colour only
    assert all(h[3] is None for h in S.ego_projection(ws)["hsv"].values())
