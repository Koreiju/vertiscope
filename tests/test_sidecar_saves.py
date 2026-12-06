"""The sidecar's saves fail loudly and never leave a torn file (audit, 2026-12-06).

`ego_save` swallowed every error: the reader's ego membership could be lost
with nothing said. Planted: an unwritable target must be REPORTED, and a
write that dies mid-way must leave the old file whole.
"""
from types import SimpleNamespace

from domvec.obsidian import sidecar as sc


def test_ego_save_round_trips_and_clears_the_error(tmp_path):
    ws = SimpleNamespace(path=str(tmp_path))
    sc.EGO["cids"] = {"a", "b"}
    sc.EGO["save_error"] = "stale"
    sc.ego_save(ws)
    assert "save_error" not in sc.EGO
    sc.EGO["loaded"] = ""
    sc.EGO["cids"] = set()
    sc.ego_load(ws)
    assert sc.EGO["cids"] == {"a", "b"}


def test_planted_unwritable_ego_is_reported_not_swallowed(tmp_path, capsys):
    ws = SimpleNamespace(path=str(tmp_path / "missing" / "dir"))
    sc.EGO["cids"] = {"a"}
    sc.ego_save(ws)
    assert sc.EGO.get("save_error")
    assert "ego save failed" in capsys.readouterr().err
    sc.EGO.pop("save_error", None)


def test_planted_torn_write_keeps_the_old_file(tmp_path, monkeypatch):
    f = tmp_path / "ledger.json"
    f.write_text('{"old": 1}', encoding="utf-8")

    def dies(*a, **k):
        raise OSError("disk gone mid-write")
    monkeypatch.setattr(sc.os, "replace", dies)
    try:
        sc._write_atomic(f, '{"new": 2}')
    except OSError:
        pass
    assert f.read_text(encoding="utf-8") == '{"old": 1}'
