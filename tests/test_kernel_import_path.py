"""2026-12-12: a kernel reaches `domvec` by absolute path, so a cell that moves the
working directory (the vault facade does) does not cut the next boot off its API."""
import os
import tempfile

import pytest

pytest.importorskip("jupyter_client")
from domvec.obsidian.kernel import _JupyterKernel


def test_domvec_importable_after_chdir_away():
    k = _JupyterKernel("t.md")
    try:
        away = tempfile.mkdtemp().replace("\\", "/")
        k.run("import os; os.chdir(%r)" % away, 30)
        got = k.run("import importlib, sys; sys.modules.pop('domvec.fence_api', None); "
                    "importlib.import_module('domvec.fence_api').__name__", 30)
        assert "domvec.fence_api" in str(got.get("value")), got
    finally:
        k.shutdown() if hasattr(k, "shutdown") else None
