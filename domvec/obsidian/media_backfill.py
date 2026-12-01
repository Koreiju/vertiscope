"""Backfill: old chunk notes' remote image links -> the workspace media store.

PLUGIN_GOAL 239 (5), 2026-11-30, on rewriting the remote image links in chunk
notes written before the media rewrite: "as long as we keep images in the end,
ok."

So the one invariant is that every image a note drew before is still drawn
after. A link is rewritten to `<sidecar>/media/<sha1(url)>` ONLY when the
store holds that picture's bytes -- already cached, or fetched now and saved.
A picture that cannot be stored keeps its remote link, so nothing is dropped.

In trie terms: a chunk note is the markdown projection of a trie leaf; this
rewrites the image destinations in that projection and writes the bytes into
the workspace's media store keyed by the url the trie recorded. The trie
itself is not touched.

    python -m domvec.obsidian.media_backfill --workspace .domvec/workspaces/the-fit \
        --notes domvec/chunks [--fetch] [--write]

Without `--write` it reports what it would do. Planted `PLANT_DROP_UNSTORED`:
an unstorable picture's link is rewritten anyway, and the image is lost -- the
test checks that is caught.
"""
from __future__ import annotations

import argparse
import json
import re
import urllib.request
from pathlib import Path
from types import SimpleNamespace
from typing import Callable, Dict, Optional, Tuple

from domvec.obsidian import snapshots

PLANT_DROP_UNSTORED = [False]

# ![alt](url) / ![alt](<url>) with a remote (http, https or protocol-relative) url.
IMG = re.compile(r"(!\[[^\]]*\]\()(<?)((?:https?:)?//[^)>\s]+)(>?)(\))")


LOCAL = re.compile(r"^https?://(?:127[.]0[.]0[.]1|localhost|\[::1\])(?::[0-9]+)?/media/")


def _abs(u: str) -> str:
    return "https:" + u if u.startswith("//") else u


def http_fetch(url: str, timeout: float = 15.0) -> Optional[Tuple[bytes, str]]:
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "domvec-media-backfill"})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = r.read(snapshots.MEDIA_MAX + 1)
            return data, r.headers.get("Content-Type", "")
    except Exception:
        return None


def rewrite_text(text: str, workspace, base: str, fetch: Optional[Callable] = None,
                 stats: Optional[Dict] = None) -> str:
    st = stats if stats is not None else {}
    for k in ("links", "cached", "fetched", "kept_remote", "rewritten"):
        st.setdefault(k, 0)
    base = base.rstrip("/")

    def swap(m):
        if LOCAL.match(m.group(3)):
            return m.group(0)
        st["links"] += 1
        u = _abs(m.group(3))
        if snapshots.has_media(workspace, u):
            st["cached"] += 1
        else:
            got = fetch(u) if fetch else None
            ok = bool(got) and snapshots.save_media(workspace, u, got[0], got[1]).get("saved")
            if ok:
                st["fetched"] += 1
            elif not PLANT_DROP_UNSTORED[0]:
                st["kept_remote"] += 1
                return m.group(0)
        st["rewritten"] += 1
        return m.group(1) + "<" + base + "/media/" + snapshots.media_key(u) + ">" + m.group(5)

    return IMG.sub(swap, text)


def images_kept(before: str, after: str, workspace, base: str) -> Tuple[int, int]:
    """(images before, images still drawable after): a rewritten link counts
    only if the store holds its bytes."""
    n0 = len(re.findall(r"!\[[^\]]*\]\(<?([^)>\s]+)>?\)", before))
    kept = 0
    for m in re.finditer(r"!\[[^\]]*\]\(<?([^)>\s]+)>?\)", after):
        u = m.group(1)
        mm = re.match(r"^https?://[^/]+/media/([0-9a-f]{40})$", u) if LOCAL.match(u) else None
        if mm:
            kept += 1 if snapshots.load_media(workspace, mm.group(1)) is not None else 0
        else:
            kept += 1
    return n0, kept


def run(workspace_path: str, notes: str, base: str, fetch: bool, write: bool) -> Dict:
    ws = SimpleNamespace(path=workspace_path)
    out = {"notes": 0, "changed": 0, "images_before": 0, "images_after": 0}
    st: Dict = {}
    for p in sorted(Path(notes).glob("*.md")):
        t = p.read_text(encoding="utf-8")
        if not any(not LOCAL.match(m.group(3)) for m in IMG.finditer(t)):
            continue
        out["notes"] += 1
        new = rewrite_text(t, ws, base, http_fetch if fetch else None, st)
        b, a = images_kept(t, new, ws, base)
        out["images_before"] += b
        out["images_after"] += a
        if new != t:
            out["changed"] += 1
            if write:
                p.write_text(new, encoding="utf-8", newline="")
    out.update(st)
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--workspace", required=True)
    ap.add_argument("--notes", required=True)
    ap.add_argument("--sidecar", default="http://127.0.0.1:8795")
    ap.add_argument("--fetch", action="store_true")
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args()
    print(json.dumps(run(a.workspace, a.notes, a.sidecar, a.fetch, a.write), indent=1))


if __name__ == "__main__":
    main()
