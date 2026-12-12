"""The craft's ego notes belong to a workspace: loading another workspace's ego clears them."""
from types import SimpleNamespace

from domvec.obsidian import sidecar as S


def test_switching_workspace_drops_the_craft_notes(tmp_path):
    a, b = tmp_path / "a", tmp_path / "b"
    a.mkdir(); b.mkdir()
    S.EGO.update({"urls": set(), "cids": set(), "loaded": ""})
    S.ego_load(SimpleNamespace(path=str(a)))
    S.EGO["urls"] = {"vault://x/domvec/ego.md"}
    S.ego_load(SimpleNamespace(path=str(a)))          # same workspace: kept
    assert S.EGO["urls"] == {"vault://x/domvec/ego.md"}
    S.ego_load(SimpleNamespace(path=str(b)))          # another workspace: gone
    assert S.EGO["urls"] == set()
