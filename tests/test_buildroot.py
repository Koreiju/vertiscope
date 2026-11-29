"""PLUGIN_GOAL 216 b: build output lives OUTSIDE the vault (the repo root)."""
from pathlib import Path

from domvec import buildroot
from domvec.obsidian import git_mcp


def _inside(child: Path, parent: Path) -> bool:
    try:
        child.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def test_default_build_root_is_outside_the_vault(monkeypatch):
    monkeypatch.delenv("DOMVEC_BUILD_DIR", raising=False)
    root = buildroot.build_root()
    assert not _inside(root, buildroot.REPO_ROOT), root
    assert root.parent == buildroot.REPO_ROOT.parent


def test_writers_resolve_under_the_build_root(monkeypatch):
    monkeypatch.delenv("DOMVEC_BUILD_DIR", raising=False)
    assert _inside(git_mcp._git_vectors_dir(), buildroot.build_root())
    assert not _inside(git_mcp._git_vectors_dir(), buildroot.REPO_ROOT)


def test_env_override(monkeypatch, tmp_path):
    monkeypatch.setenv("DOMVEC_BUILD_DIR", str(tmp_path))
    assert buildroot.build_path("x") == tmp_path / "x"


def test_planted_in_vault_root_is_caught(monkeypatch):
    # Non-vacuity: the old location IS inside the vault, so the check can fail.
    monkeypatch.setenv("DOMVEC_BUILD_DIR", str(buildroot.REPO_ROOT / "build"))
    assert _inside(buildroot.build_root(), buildroot.REPO_ROOT)
