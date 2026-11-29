"""Where build output goes: OUTSIDE the vault (PLUGIN_GOAL 216 b).

The repository root is the Obsidian vault. A `build/` inside it held 264k
files and cost ~1 minute of Obsidian's startup, because the metadata cache
walks every file in the vault. Output now goes to a sibling directory,
`<repo>_build`, or to `$DOMVEC_BUILD_DIR` when that is set.

The TypeScript side mirrors this in `obsidian-plugin/src/buildroot.ts`.
"""
from __future__ import annotations

import os
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


def build_root() -> Path:
    """The build directory, outside the vault. Not created here."""
    env = os.environ.get("DOMVEC_BUILD_DIR")
    if env:
        return Path(env)
    return REPO_ROOT.parent / (REPO_ROOT.name + "_build")


def build_path(*parts: str) -> Path:
    """A path under the build root."""
    return build_root().joinpath(*parts)
