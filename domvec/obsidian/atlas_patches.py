"""Activation-atlas patches (PLUGIN_GOAL 260).

The atlas server holds points in its own frame: one per chunk and one per
token, each naming its chunk (`cid`). A PATCH is a cell of a regular grid over
that frame; it carries the chunks whose points fall in it, ranked by how many
of their points do. Those chunks are the patch's nearest nodes -- the reader
sees them as PREVIEWS on the patch, not as nodes of their own.

`scope` splits world from ego: a patch is ego when any of its chunks is in the
ego set (`EGO["cids"]`), so the same atlas serves both views.
"""
from __future__ import annotations

import json
import re
import urllib.request
from urllib.parse import urljoin
from collections import Counter, defaultdict
from typing import Dict, Iterable, List, Optional

ATLAS_URL = "http://127.0.0.1:8890"


def fetch_points(url: str = ATLAS_URL, page: int = 20000, timeout: float = 20.0) -> List[dict]:
    out: List[dict] = []
    offset = 0
    while True:
        with urllib.request.urlopen(f"{url}/atlas/points?limit={page}&offset={offset}", timeout=timeout) as r:
            d = json.loads(r.read())
        out.extend(d.get("points") or [])
        if not d.get("has_more"):
            return out
        offset = int(d.get("next_offset") or (offset + page))


_LINK = re.compile(r"!?\[([^\]]*)\]\([^)]*\)?")      # [text](url) -> text
_REST = re.compile(r"\]\([^)\s]*\)?|https?://\S+|[\[\]()#*`|>_]+")
_PCT = re.compile(r"%[0-9A-Fa-f]{2}")


def clean_label(t: str) -> str:
    """A cell's words, not its markdown: links keep their text, urls, brackets and
    percent-escapes go; a label is what a reader would say the cell is about."""
    t = _LINK.sub(lambda m: m.group(1), t or "")
    t = _PCT.sub(" ", _REST.sub(" ", t))
    return " ".join(t.split())


_MODALITY = {"text": "language", "code": "code", "vision": "vision", "audio": "audio"}


def carter_cell(c: dict, extent: float) -> dict:
    """One server cell (contract v1.8) in the drawing's shape: centre in the unit
    frame [-1, 1]^3, the exemplar's modality, text and picture crop."""
    ex = c.get("exemplar") or {}
    box = ex.get("patch_box")
    return {
        "id": c.get("key"), "count": int(c.get("count") or 1),
        "xyz": [float(v) / extent for v in (c.get("centre") or [0, 0, 0])],
        "modality": _MODALITY.get(ex.get("modality"), "language"),
        "cid": ex.get("cid") or "", "text": clean_label(ex.get("text") or ex.get("label") or ""),
        "preview": ex.get("text") or "",
        # Pages write relative src ("/assets/x.svg"): resolve against the exemplar's page.
        "image_url": urljoin(ex.get("url") or ex.get("source") or "", ex["image_url"]) if ex.get("image_url") else None,
        "crop": list(box) if box else None, "scope": c.get("scope"),
        "resolution": int(c.get("level") or 8),
        # 265: the cell as a splat (mean, covariance, latent), in the unit frame like xyz.
        "splat": _unit_splat(c.get("splat"), extent),
        # 265 step 3: the radius field reads how many modalities share the cell.
        "mix": {k: float(v) for k, v in (c.get("modality_mix") or {}).items()},
        # GOALS 2.5: the model's own words for the cell (logit lens of its mean activation).
        "lens": lens_words(c.get("lens")),
    }


def lens_words(lens, k: int = 3) -> list:
    """Readable lens tokens: whole Latin-letter words of 3+ letters, deduplicated, best first.
    Byte fragments, punctuation and sub-word pieces ('ged', '.png') are what a reader cannot read."""
    out, seen = [], set()
    for t in lens or []:
        raw = str(t[0] if isinstance(t, (list, tuple)) else t)
        w = raw.strip()
        if raw[:1] == " " and len(w) >= 3 and w.isascii() and w.isalpha() and w.lower() not in seen:
            seen.add(w.lower()); out.append(w)
    return out[:k]


def _unit_splat(sp: Optional[dict], extent: float) -> Optional[dict]:
    if not sp:
        return None
    e = float(extent) or 1.0
    return {"mean": [float(v) / e for v in sp.get("mean") or [0, 0, 0]],
            "cov": [float(v) / (e * e) for v in sp.get("cov") or [0] * 6],
            "n": int(sp.get("n") or 0), "latent": sp.get("latent"),
            "spread": sp.get("spread")}   # 266: activation spread, latent units (not a length)


def cells(url: str = ATLAS_URL, levels=(8, 16, 32), scope: Optional[str] = None,
          timeout: float = 30.0) -> Dict:
    """The Carter atlas (PLUGIN_GOAL 263): every occupied cell at each zoom level."""
    out, ext = [], 300.0
    for L in levels:
        q = f"{url}/atlas/cells?level={L}" + (f"&scope={scope}" if scope else "")
        with urllib.request.urlopen(q, timeout=timeout) as r:
            d = json.loads(r.read())
        ext = float(d.get("extent") or 300.0)
        out.append({"resolution": L, "cells": [carter_cell(c, ext) for c in d.get("cells") or []]})
    return {"levels": out, "extent": ext}   # paths divide by the same extent


def patches(points: Iterable[dict], grid: int = 6, top: int = 6,
            ego: Optional[set] = None) -> Dict:
    """Bin points into a grid^3 lattice over their bounding box; one patch per
    occupied cell with its centre, size and nearest chunks (most points first)."""
    pts = [p for p in points if p.get("xyz") and p.get("cid")]
    if not pts:
        return {"patches": [], "n_points": 0, "grid": grid}
    lo = [min(p["xyz"][k] for p in pts) for k in range(3)]
    hi = [max(p["xyz"][k] for p in pts) for k in range(3)]
    span = [max(hi[k] - lo[k], 1e-9) for k in range(3)]
    cell = lambda v, k: min(grid - 1, int((v - lo[k]) / span[k] * grid))
    members: Dict[tuple, Counter] = defaultdict(Counter)
    sums: Dict[tuple, List[float]] = defaultdict(lambda: [0.0, 0.0, 0.0, 0])
    for p in pts:
        key = tuple(cell(p["xyz"][k], k) for k in range(3))
        members[key][str(p["cid"])] += 1
        s = sums[key]
        for k in range(3):
            s[k] += p["xyz"][k]
        s[3] += 1
    ego = ego or set()
    out = []
    for key, cnt in members.items():
        s = sums[key]
        # Centres normalised to [-1, 1]: the view scales them into its own frame.
        centre = [((s[k] / s[3]) - lo[k]) / span[k] * 2 - 1 for k in range(3)]
        near = [c for c, _ in cnt.most_common(top)]
        out.append({"id": "patch:%d.%d.%d" % key, "centre": centre, "points": s[3],
                    "near": near, "chunks": len(cnt),
                    "ego": any(c in ego for c in cnt)})
    out.sort(key=lambda p: -p["points"])
    return {"patches": out, "n_points": len(pts), "grid": grid,
            "ego_patches": sum(1 for p in out if p["ego"])}


def rock(points: Iterable[dict], n: int = 3000) -> Dict:
    """PLUGIN_GOAL 261: the atlas as one solid. A deterministic sample of the atlas
    points (every k-th, in the server's own order, so the same atlas gives the same
    rock on every visit), each with its chunk, in the atlas's fixed frame scaled to
    [-1, 1] by the atlas's own bounds -- never by what the view happens to draw."""
    pts = [p for p in points if p.get("xyz") and p.get("cid")]
    if not pts:
        return {"points": [], "n_points": 0}
    lo = [min(p["xyz"][k] for p in pts) for k in range(3)]
    hi = [max(p["xyz"][k] for p in pts) for k in range(3)]
    half = max(max(hi[k] - lo[k] for k in range(3)) / 2, 1e-9)
    mid = [(hi[k] + lo[k]) / 2 for k in range(3)]
    step = max(1, len(pts) // n)
    out = [{"xyz": [round((p["xyz"][k] - mid[k]) / half, 4) for k in range(3)],
            "cid": str(p["cid"]), "kind": p.get("kind", "")} for p in pts[::step]]
    return {"points": out, "n_points": len(pts)}
