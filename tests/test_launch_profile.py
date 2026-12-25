"""A second Obsidian on a profile of its own never touches the one already open (2026-12-25: only `close_existing` could open the
test vault with its debug port, and that closes every Obsidian, the specgraph window included)."""
import json

from domvec.obsidian import controls


class _Proc:
    pid = 1


def _launch(monkeypatch, tmp_path, **kw):
    seen = {"closed": 0, "cmd": None}
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    exe = tmp_path / "Programs" / "Obsidian" / "Obsidian.exe"; exe.parent.mkdir(parents=True); exe.write_bytes(b"")
    up = iter([False])
    def answer(*a, **k):
        if next(up, True) is False:
            raise OSError("no port yet")
        return type("R", (), {"status": 200, "__enter__": lambda s: s, "__exit__": lambda *a: None})()
    monkeypatch.setattr(controls.urllib.request, "urlopen", answer)
    monkeypatch.setattr(controls, "close_obsidian", lambda **k: seen.__setitem__("closed", seen["closed"] + 1) or {"ok": True})
    monkeypatch.setattr(controls, "setup_vault", lambda *a, **k: seen.__setitem__("registered", k["register_in_obsidian"]))
    monkeypatch.setattr(controls.subprocess, "Popen", lambda cmd, **k: seen.__setitem__("cmd", cmd) or _Proc())
    return controls.launch_obsidian(vault_path=tmp_path / "vault", **kw), seen


def test_own_profile_leaves_the_open_one_alone(monkeypatch, tmp_path):
    out, seen = _launch(monkeypatch, tmp_path, profile=tmp_path / "p")
    assert out["ok"] and seen["closed"] == 0 and seen["registered"] is False
    assert any(c.startswith("--user-data-dir=") for c in seen["cmd"])
    assert [v["path"] for v in json.loads((tmp_path / "p" / "obsidian.json").read_text())["vaults"].values()] == [str(tmp_path / "vault")]


def test_planted_close_existing_does_close_it(monkeypatch, tmp_path):
    _, seen = _launch(monkeypatch, tmp_path, close_existing=True)
    assert seen["closed"] == 1 and not any(c.startswith("--user-data-dir=") for c in seen["cmd"])


def test_profile_refuses_to_close_anything(monkeypatch, tmp_path):
    out, seen = _launch(monkeypatch, tmp_path, profile=tmp_path / "p", close_existing=True)
    assert not out["ok"] and seen["closed"] == 0 and seen["cmd"] is None
