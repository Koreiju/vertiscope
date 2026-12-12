"""SEAM-B: Drop-in domvec-facing Activation Atlas projector adapter (pure Python stdlib).

Copy this single file directly into `domvec/obsidian/atlas_projector.py` (zero
third-party dependencies; verified under `python -S`) and instantiate behind
`domvec.obsidian.projector.PROJECTOR` when `DOMVEC_PROJECTOR=atlas`.

Implements the public surface `domvec`'s `PageProjector` exposes to
`domvec/obsidian/sidecar.py` and `domvec/obsidian/layout.py` (cited per method in
`ATLAS_PROJECTOR_EVAL_B.md` and `STATUS_SEAM_B.md`), backed by HTTP+JSON calls to
SEAM-A's Contract v1.7 API on the standalone `activation-atlas` server
(`http://127.0.0.1:8890`, `atlas/server.py:1333-1522`):

  - `GET  /atlas/health`
  - `POST /atlas/place`        (`chunks`, `remove`, `refit`, `transient`)
  - `POST /atlas/place/remove` (`cids`)
  - `GET  /atlas/placement/delta?since=<cursor>&epoch=<epoch>&include_children=1`

Design decisions honored (domvec PLUGIN_GOAL 259, 2026-12-11):
  1. Standalone Atlas server (`127.0.0.1:8890`) via stdlib `http.client` (no proxy).
  2. Hard fallback flag (`fallback`, `fallback_to_legacy`, `fallback_reason`,
     `atlas_reachable`, `mode="fallback_legacy"`, `projection=None`) whenever the
     Atlas server is down/5xx/malformed so `domvec` switches immediately to its
     legacy embedding-UMAP projector (`?source=legacy`).
  3. "Tokens and patches now": token (`kind="token"`) and image-patch (`kind="patch"`)
     points are drawn directly as nodes in `pos`, `layout()`, and `delta()["chunks"]`
     (falling back to `"chunk"` only for chunks that produced no unit children).
"""

from __future__ import annotations

import http.client
import json
import math
import os
import re
import threading
import time
from collections import deque
from typing import Any, Callable, Deque, Dict, Iterable, List, Optional, Sequence, Set, Tuple
from urllib.parse import urlencode, urlparse

DEFAULT_ATLAS_URL: str = "http://127.0.0.1:8890"
DEFAULT_LOG_CAP: int = 20000
DEFAULT_BATCH_SIZE: int = 64
DEFAULT_EXTENT: float = 300.0
_MD_IMG_RE = re.compile(r"!\[[^\]]*\]\(([^)\s]+)")


class AtlasProjectorError(RuntimeError):
    """Raised internally when the standalone Atlas HTTP server fails or is unreachable."""


class FallbackNotReportedError(AssertionError):
    """Raised by the planted-arm guard when a dead Atlas server is NOT surfaced as fallback."""


class _AtlasProjectionHandle:
    """Minimal sentinel matching the `proj.projection` attributes read by `sidecar.py` and `layout.py`.

    Call sites:
      - `domvec/obsidian/sidecar.py:935,938,5590,5593,6658,7161,7180`
      - `domvec/obsidian/layout.py:1644,2284,2737`
    """

    def __init__(self, adapter: "AtlasProjector") -> None:
        self._adapter = adapter

    @property
    def fitted_chunks(self) -> int:
        return self._adapter.fitted_chunks

    @property
    def fitted_n(self) -> int:
        return self._adapter.fitted_points

    def stale(self, n: int) -> bool:
        fc = self._adapter.fitted_chunks
        return fc > 0 and int(n) >= 2 * fc

    def place(self, _vectors: Any) -> Tuple[None, None]:
        return None, None


def _is_valid_xyz(xyz: Any) -> bool:
    return (
        isinstance(xyz, (list, tuple))
        and len(xyz) >= 3
        and all(
            isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(float(v))
            for v in xyz[:3]
        )
    )


def _median(vals: List[float]) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    mid = len(s) // 2
    if len(s) % 2 == 1:
        return float(s[mid])
    return 0.5 * (float(s[mid - 1]) + float(s[mid]))


def _norm3(v: Sequence[float]) -> float:
    return math.sqrt(float(v[0]) ** 2 + float(v[1]) ** 2 + float(v[2]) ** 2)


def _hsv_from_pos(xyz: Sequence[float], kind: str, extent: float = DEFAULT_EXTENT) -> List[float]:
    denom = max(extent, 1.0)
    ang = math.atan2(float(xyz[1]), float(xyz[0]))
    hue = (ang / (2.0 * math.pi)) % 1.0
    z_norm = max(0.0, min(1.0, (float(xyz[2]) / (2.0 * denom)) + 0.5))
    if kind == "patch":
        return [round((hue + 0.15) % 1.0, 4), 0.85, round(0.75 + 0.20 * z_norm, 4)]
    if kind == "token":
        return [round(hue, 4), 0.65, round(0.68 + 0.24 * z_norm, 4)]
    return [round(hue, 4), 0.50, round(0.62 + 0.25 * z_norm, 4)]


def _extract_image_urls(md: str) -> List[str]:
    if not md or "![" not in md:
        return []
    out: List[str] = []
    for m in _MD_IMG_RE.finditer(md):
        u = m.group(1).strip().strip("<>\"'")
        if u and u not in out:
            out.append(u)
    return out


def readout_of(reply: dict) -> dict:
    """270: a cell run's readout, precisely -- what the reservoir's perimeter and the
    atlas receive. `kind` is "error" when the run raised (its readout is the error's
    last line, the exception and message), "value" when it returned something,
    "stdout" when it only printed, "none" otherwise; `text` is that readout verbatim
    (stdout then value for "value"). Never the string "None"."""
    r = reply if isinstance(reply, dict) else {}
    err = r.get("error")
    if err and str(err) != "None":
        lines = [l for l in str(err).strip().splitlines() if l.strip()]
        return {"kind": "error", "text": lines[-1] if lines else str(err)}
    val = r.get("value")
    val = None if val is None or str(val) == "None" else str(val)
    out = str(r.get("stdout") or "").strip()
    if val is not None:
        return {"kind": "value", "text": "\n".join(x for x in (out, val) if x)}
    if out:
        return {"kind": "stdout", "text": out}
    return {"kind": "none", "text": ""}


class AtlasProjector:
    """Drop-in replacement for `domvec.obsidian.projector.PageProjector` backed by SEAM-A's HTTP API.

    Public surface matches `PageProjector` / `ChunkProjector` (`domvec/obsidian/projector.py`):
      - Locked state: `lock`, `epoch`, `seq`, `fitting`, `projection`, `pos`, `raw_pos`,
        `hsv`, `page_pos`, `page_hsv`, `by_url`, `url_of`, `log`, `queue`, `batches`,
        `fits`, `fitted_chunks`, `fitted_points`, `chunks_now`, `placed_total`,
        `point_meta`, `points_by_cid`, `chunk_nodes`, `local`, `local_stats`.
      - Hard fallback surface: `fallback`, `fallback_to_legacy`, `fallback_reason`,
        `atlas_reachable`, `fallback_count`, `atlas_url`.
      - Methods: `start`, `stop`, `fit`, `drain`, `delta`, `layout`, `project_transient`,
        `enqueue`, `prioritize`, `enqueue_page`, `chunk_pos`, `page_at`, `status`, `brief`,
        `stats`, `save`, `load`, `save_if_dirty`, `reconcile_drawable`, `page_frame`,
        `neighbourhoods_kept`, `local_quality`, `health_check`, `sync_delta`, `remove_cids`.
    """

    kind: str = "atlas"
    FILE: str = "atlas_projector_state.json"
    LATENT_S: float = 60.0
    LATENT_GROWTH: float = 1.25
    RECONCILE_S: float = 180.0

    def __init__(
        self,
        atlas_url: Optional[str] = None,
        *,
        dims: int = 3,
        timeout_s: float = 5.0,
        poll_interval_s: float = 0.5,
        extent: float = DEFAULT_EXTENT,
        point_kinds: Sequence[str] = ("chunk", "token", "patch"),  # chunks too: the layout reads bare cids
        include_orphan_chunks: bool = True,
        health_path: str = "/atlas/health",
        place_path: str = "/atlas/place",
        remove_path: str = "/atlas/place/remove",
        delta_path: str = "/atlas/placement/delta",
        scope_fn: Optional[Callable[[str, str], str]] = None,
    ) -> None:
        raw_url = (atlas_url or os.environ.get("DOMVEC_ATLAS_URL") or DEFAULT_ATLAS_URL).strip().rstrip("/")
        parsed = urlparse(raw_url)
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            raise ValueError(f"Invalid atlas_url: {raw_url!r}")

        self.atlas_url: str = raw_url
        self._scheme: str = parsed.scheme
        self._host: str = parsed.hostname
        self._port: int = int(parsed.port or (443 if parsed.scheme == "https" else 80))
        self._prefix: str = parsed.path.rstrip("/")

        self.dims: int = int(dims)
        self.timeout_s: float = float(timeout_s)
        self.poll_interval_s: float = max(0.05, float(poll_interval_s))
        self.extent: float = float(extent)
        self.point_kinds: Set[str] = {str(k).strip().lower() for k in point_kinds if str(k).strip()}
        self.include_orphan_chunks: bool = bool(include_orphan_chunks)

        self.health_path: str = health_path
        self.place_path: str = place_path
        self.remove_path: str = remove_path
        self.delta_path: str = delta_path
        self.scope_fn: Optional[Callable[[str, str], str]] = scope_fn

        # Synchronization (`projector.py:300-360`)
        self.lock = threading.RLock()
        self.queue_lock = threading.Lock()
        self.wanted = threading.Event()
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self.work_lock: Any = None
        self.fit_lock: Any = None

        # Projector identity & cursor state
        self.centroid: str = "activations"
        self.engine: str = "atlas_http"
        self.scope: str = "tokens_and_patches"
        self.epoch: int = 0
        self.seq: int = 0
        self._remote_epoch: Optional[int] = None
        self._remote_cursor: int = 0
        self._atlas_mode: str = "atlas"
        self._atlas_layer: str = ""
        self._atlas_model: str = ""
        self._atlas_models: List[str] = []

        self.fitting: bool = False
        self.fit_error: str = ""
        self.fitted_chunks: int = 0
        self.fitted_points: int = 0
        self.fit_sample: int = 0
        self.chunks_now: int = 0
        self.placed_total: int = 0
        self.unchanged_skipped: int = 0
        self.latent_refits: int = 0
        self.scope_switches: int = 0
        self.last_drain_at: float = time.monotonic()
        self.cost_ms: Optional[float] = None
        self.urgent: bool = False

        # Drawn positions (`pos`: token + image-patch nodes; `raw_pos`: unclipped/raw coords)
        self.pos: Dict[str, List[float]] = {}
        self.raw_pos: Dict[str, List[float]] = {}
        self.hsv: Dict[str, List[float]] = {}
        self.url_of: Dict[str, str] = {}
        self.by_url: Dict[str, Set[str]] = {}
        self.page_pos: Dict[str, List[float]] = {}
        self.page_hsv: Dict[str, List[float]] = {}
        self.page_vec: Dict[str, Any] = {}
        self.vec: Dict[str, Any] = {}
        self.page_scale: Dict[str, float] = {}
        self.not_drawable: Set[str] = set()

        # Token/patch metadata + parent chunk registry (for chunk_pos(cid) & removal)
        self.point_meta: Dict[str, Dict[str, Any]] = {}
        self.points_by_cid: Dict[str, Set[str]] = {}
        self.chunk_nodes: Dict[str, Dict[str, Any]] = {}

        # Delta log & queue (`projector.py:324-346`)
        self.log: Deque[Tuple[int, str, str]] = deque(maxlen=DEFAULT_LOG_CAP)
        self.queue: Dict[str, Optional[float]] = {}
        self.recent_sizes: Deque[int] = deque(maxlen=8)
        self.batches: Deque[Dict[str, Any]] = deque(maxlen=64)
        self.fits: List[Dict[str, Any]] = []
        self.window_stats: Dict[str, Any] = {"drains": 0, "placed": 0, "waited_ms": 0.0, "windows": 0}
        self.hot: Dict[str, float] = {}
        self.hot_retry: Dict[str, float] = {}
        self.hot_stats: Dict[str, int] = {"kept": 0, "retried": 0, "expired": 0}
        self.local: Dict[str, Dict[str, Any]] = {}
        self.local_pending: Set[str] = set()
        self.local_stats: Dict[str, Any] = {"fits": 0, "knn_placed": 0, "last": None, "errors": 0}
        self.ood_stats_last: Dict[str, Any] = {}

        # Callbacks (`sidecar.py:7600-7601`)
        self.on_batch: Optional[Callable[[Dict[str, Any]], None]] = None
        self.on_fit: Optional[Callable[[Dict[str, Any]], None]] = None

        # Hard fallback flag (when Atlas server is down -> domvec uses legacy UMAP projector)
        self._projection_handle = _AtlasProjectionHandle(self)
        self.projection: Optional[_AtlasProjectionHandle] = None
        self.fallback: bool = False
        self.fallback_reason: str = ""
        self.atlas_reachable: Optional[bool] = None
        self.fallback_count: int = 0
        self.http_requests: int = 0
        self.http_errors: int = 0
        self.last_http_ms: Optional[float] = None
        self.last_sync_at: Optional[float] = None
        self._dirty: bool = False

    @property
    def fallback_to_legacy(self) -> bool:
        """True whenever `domvec` must fall back to its legacy embedding-UMAP projector."""
        return self.fallback

    # -- stdlib HTTP transport (bypasses proxy env vars) --------------------

    def _connect(self) -> http.client.HTTPConnection:
        if self._scheme == "https":
            return http.client.HTTPSConnection(self._host, self._port, timeout=self.timeout_s)
        return http.client.HTTPConnection(self._host, self._port, timeout=self.timeout_s)

    def _trip_fallback(self, detail: str) -> None:
        reason = f"Atlas server unreachable at {self.atlas_url} ({detail}); falling back to legacy domvec projector."
        with self.lock:
            self.fallback = True
            self.atlas_reachable = False
            self.fallback_reason = reason
            self.fallback_count += 1
            self.http_errors += 1
            self.fit_error = reason
            self.projection = None

    def _mark_healthy(self, elapsed_ms: float) -> None:
        with self.lock:
            self.fallback = False
            self.atlas_reachable = True
            self.fallback_reason = ""
            self.fit_error = ""
            self.last_http_ms = round(elapsed_ms, 2)

    def _http_json(
        self,
        method: str,
        route: str,
        body: Optional[Dict[str, Any]] = None,
    ) -> Tuple[int, Dict[str, Any]]:
        t0 = time.perf_counter()
        raw_in = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"Accept": "application/json"}
        if raw_in is not None:
            headers["Content-Type"] = "application/json"

        conn = self._connect()
        try:
            with self.lock:
                self.http_requests += 1
            conn.request(method, f"{self._prefix}{route}", body=raw_in, headers=headers)
            resp = conn.getresponse()
            raw_out = resp.read()
            status = int(resp.status)
        except (OSError, http.client.HTTPException, TimeoutError) as exc:
            self._trip_fallback(f"{method} {route}: {exc}")
            raise AtlasProjectorError(f"{method} {route} failed: {exc}") from exc
        finally:
            conn.close()

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        if status >= 500:
            self._trip_fallback(f"{method} {route}: HTTP {status}")
            raise AtlasProjectorError(f"{method} {route} returned HTTP {status}")
        if status >= 400:
            text = raw_out.decode("utf-8", errors="replace").strip()[:200]
            self._trip_fallback(f"{method} {route}: HTTP {status} {text}")
            raise AtlasProjectorError(f"{method} {route} returned HTTP {status}: {text}")

        text = raw_out.decode("utf-8", errors="replace").strip()
        if not text:
            self._mark_healthy(elapsed_ms)
            return status, {}
        try:
            parsed = json.loads(text)
        except json.JSONDecodeError as exc:
            self._trip_fallback(f"{method} {route}: invalid JSON ({exc})")
            raise AtlasProjectorError(f"{method} {route} invalid JSON: {exc}") from exc
        if not isinstance(parsed, dict):
            self._trip_fallback(f"{method} {route}: expected JSON object")
            raise AtlasProjectorError(f"{method} {route} returned non-object JSON")
        if parsed.get("error"):
            err = str(parsed["error"])
            self._trip_fallback(f"{method} {route}: {err}")
            raise AtlasProjectorError(f"{method} {route} error: {err}")

        self._mark_healthy(elapsed_ms)
        return status, parsed

    # -- applying SEAM-A Contract v1.7 responses ----------------------------

    def _remove_node_locked(
        self, nid: str, touched_urls: Set[str], *, keep_chunk_node: bool = False
    ) -> bool:
        existed = nid in self.pos
        self.pos.pop(nid, None)
        self.raw_pos.pop(nid, None)
        self.hsv.pop(nid, None)
        old_url = self.url_of.pop(nid, None)
        if old_url:
            members = self.by_url.get(old_url)
            if members is not None:
                members.discard(nid)
            touched_urls.add(old_url)
        meta = self.point_meta.pop(nid, None)
        if meta and meta.get("parent_cid"):
            pc = str(meta["parent_cid"])
            cset = self.points_by_cid.get(pc)
            if cset is not None:
                cset.discard(nid)
                if not cset:
                    self.points_by_cid.pop(pc, None)
        if not keep_chunk_node:
            self.chunk_nodes.pop(nid, None)
        if existed:
            self.seq += 1
            self.log.append((self.seq, "gone", nid))
        return existed

    def _upsert_drawn_node_locked(self, nid: str, entry: Dict[str, Any], touched_urls: Set[str]) -> bool:
        xyz = entry.get("pos") or entry.get("xyz")
        if not _is_valid_xyz(xyz):
            return False
        pos3 = [round(float(xyz[0]), 5), round(float(xyz[1]), 5), round(float(xyz[2]), 5)]
        raw_candidate = entry.get("raw_pos")
        raw3 = (
            [float(raw_candidate[0]), float(raw_candidate[1]), float(raw_candidate[2])]
            if _is_valid_xyz(raw_candidate)
            else list(pos3)
        )
        kind = str(entry.get("kind") or "token").strip().lower()
        url = str(entry.get("url") or entry.get("source_url") or "")
        parent_cid = str(entry.get("parent_cid") or entry.get("cid") or (nid if kind == "chunk" else ""))
        hsv_val = entry.get("hsv")
        hsv3 = (
            [float(hsv_val[0]), float(hsv_val[1]), float(hsv_val[2])]
            if _is_valid_xyz(hsv_val)
            else _hsv_from_pos(pos3, kind, self.extent)
        )

        old_url = self.url_of.get(nid)
        if old_url and old_url != url:
            prev = self.by_url.get(old_url)
            if prev is not None:
                prev.discard(nid)
            touched_urls.add(old_url)

        self.pos[nid] = pos3
        self.raw_pos[nid] = raw3
        self.hsv[nid] = hsv3
        if url:
            self.url_of[nid] = url
            self.by_url.setdefault(url, set()).add(nid)
            touched_urls.add(url)
        self.point_meta[nid] = {
            "kind": kind,
            "label": str(entry.get("label") or ""),
            "parent_cid": parent_cid,
            "unit_index": entry.get("unit_index"),
            "image_url": entry.get("image_url"),
            "xpath": str(entry.get("xpath") or entry.get("source_xpath") or ""),
            "scope": str(entry.get("scope") or ("ego" if url.startswith("vault://") else "world")),
            "model": entry.get("model") or self._atlas_model,
            "layer": entry.get("layer") or self._atlas_layer,
        }
        if parent_cid:
            self.points_by_cid.setdefault(parent_cid, set()).add(nid)
        self.seq += 1
        self.log.append((self.seq, "chunk", nid))
        return True

    def _recompute_pages_locked(
        self,
        touched_urls: Iterable[str],
        server_pages: Optional[Dict[str, Any]] = None,
    ) -> List[str]:
        updated: List[str] = []
        srv_pages = server_pages or {}
        all_urls = set(touched_urls) | set(srv_pages.keys())
        for url in sorted(u for u in all_urls if u):
            pids = [p for p in (self.by_url.get(url) or ()) if p in self.pos]
            if pids:
                inv = 1.0 / len(pids)
                cxyz = [
                    round(sum(self.pos[p][0] for p in pids) * inv, 5),
                    round(sum(self.pos[p][1] for p in pids) * inv, 5),
                    round(sum(self.pos[p][2] for p in pids) * inv, 5),
                ]
                sp = srv_pages.get(url)
                shsv = sp.get("hsv") if isinstance(sp, dict) else None
                self.page_pos[url] = cxyz
                self.page_hsv[url] = (
                    [float(shsv[0]), float(shsv[1]), float(shsv[2])]
                    if _is_valid_xyz(shsv)
                    else _hsv_from_pos(cxyz, "chunk", self.extent)
                )
                updated.append(url)
            elif url in srv_pages and isinstance(srv_pages[url], dict) and _is_valid_xyz(srv_pages[url].get("pos")):
                sp = srv_pages[url]
                p3 = [float(sp["pos"][0]), float(sp["pos"][1]), float(sp["pos"][2])]
                self.page_pos[url] = p3
                shsv = sp.get("hsv")
                self.page_hsv[url] = (
                    [float(shsv[0]), float(shsv[1]), float(shsv[2])]
                    if _is_valid_xyz(shsv)
                    else _hsv_from_pos(p3, "chunk", self.extent)
                )
                updated.append(url)
            elif url in self.page_pos:
                self.page_pos.pop(url, None)
                self.page_hsv.pop(url, None)
                updated.append(url)
        return updated

    def _apply_v17_response(self, resp: Dict[str, Any], *, full_reset: bool = False) -> Dict[str, Any]:
        """Ingest a SEAM-A Contract v1.7 response (`POST /atlas/place`, `/place/remove`, `/placement/delta`).

        Draws token (`kind="token"`) and image-patch (`kind="patch"`) children directly as
        nodes in `self.pos`. Parent `"chunk"` records are kept in `self.chunk_nodes` and
        only added to `self.pos` if `include_orphan_chunks=True` and the chunk has no unit children.
        """
        raw_chunks = resp.get("chunks") if isinstance(resp.get("chunks"), dict) else {}
        raw_children = resp.get("children") if isinstance(resp.get("children"), dict) else {}
        removed_ids = list(resp.get("removed") or resp.get("gone") or [])
        server_pages = resp.get("pages") if isinstance(resp.get("pages"), dict) else {}

        # Separate unit points (token / patch) from parent chunk nodes.
        # Note: `/atlas/placement/delta` merges chunk + child nodes inside `chunks` (with `kind`),
        # while `POST /atlas/place` returns parent chunks in `chunks` and unit points in `children`.
        unit_entries: Dict[str, Dict[str, Any]] = {}
        chunk_entries: Dict[str, Dict[str, Any]] = {}
        cids_with_units: Set[str] = set()

        for chid, entry in raw_children.items():
            if not isinstance(entry, dict):
                continue
            kind = str(entry.get("kind") or "token").strip().lower()
            if kind in self.point_kinds:
                unit_entries[str(chid)] = entry
                pc = str(entry.get("parent_cid") or entry.get("cid") or "")
                if pc:
                    cids_with_units.add(pc)

        for nid, entry in raw_chunks.items():
            if not isinstance(entry, dict):
                continue
            nid_s = str(nid)
            kind = str(entry.get("kind") or "chunk").strip().lower()
            if kind == "chunk":
                chunk_entries[nid_s] = entry
                if "chunk" in self.point_kinds:
                    unit_entries[nid_s] = entry
                for child in entry.get("children") or ():
                    if isinstance(child, dict) and child.get("id"):
                        ck = str(child.get("kind") or "token").strip().lower()
                        if ck in self.point_kinds:
                            unit_entries[str(child["id"])] = child
                            cids_with_units.add(nid_s)
            elif kind in self.point_kinds:
                unit_entries[nid_s] = entry
                pc = str(entry.get("parent_cid") or entry.get("cid") or "")
                if pc:
                    cids_with_units.add(pc)

        touched_urls: Set[str] = set()
        placed = 0
        removed_count = 0

        with self.lock:
            remote_epoch = resp.get("epoch")
            remote_cursor = resp.get("cursor", resp.get("seq"))
            epoch_changed = (
                isinstance(remote_epoch, int)
                and self._remote_epoch is not None
                and int(remote_epoch) != self._remote_epoch
            )
            if full_reset or epoch_changed:
                self.pos.clear()
                self.raw_pos.clear()
                self.hsv.clear()
                self.url_of.clear()
                self.by_url.clear()
                self.page_pos.clear()
                self.page_hsv.clear()
                self.point_meta.clear()
                self.points_by_cid.clear()
                self.chunk_nodes.clear()
                self.log.clear()
                self.epoch = int(remote_epoch) if isinstance(remote_epoch, int) and remote_epoch > 0 else (self.epoch + 1)
            elif self.epoch == 0 and isinstance(remote_epoch, int) and remote_epoch > 0:
                self.epoch = int(remote_epoch)

            if isinstance(remote_epoch, int):
                self._remote_epoch = int(remote_epoch)
            if isinstance(remote_cursor, int) and int(remote_cursor) >= self._remote_cursor:
                self._remote_cursor = int(remote_cursor)
            if resp.get("model"):
                self._atlas_model = str(resp["model"])
            if resp.get("layer"):
                self._atlas_layer = str(resp["layer"])
            if isinstance(resp.get("ood_stats"), dict):
                self.ood_stats_last = dict(resp["ood_stats"])

            for rid in removed_ids:
                if self._remove_node_locked(str(rid), touched_urls):
                    removed_count += 1

            # Store parent chunk records and drop any prior orphan chunk node once unit children arrive
            for cid, centry in chunk_entries.items():
                self.chunk_nodes[cid] = dict(centry)
                if (
                    "chunk" not in self.point_kinds
                    and cid in cids_with_units
                    and cid in self.pos
                    and (self.point_meta.get(cid) or {}).get("kind") == "chunk"
                ):
                    self._remove_node_locked(cid, touched_urls, keep_chunk_node=True)

            # Upsert all token & image-patch nodes into `self.pos`
            for pid, pentry in unit_entries.items():
                if self._upsert_drawn_node_locked(pid, pentry, touched_urls):
                    placed += 1

            # Optional orphan chunk fallback (only if a chunk has zero unit children)
            if self.include_orphan_chunks:
                for cid, centry in chunk_entries.items():
                    if cid not in cids_with_units and not self.points_by_cid.get(cid):
                        if self._upsert_drawn_node_locked(cid, centry, touched_urls):
                            placed += 1

            updated_pages = self._recompute_pages_locked(touched_urls, server_pages=server_pages)
            for u in updated_pages:
                self.seq += 1
                self.log.append((self.seq, "page", u))

            self.fitted_points = len(self.pos)
            self.fitted_chunks = max(len(self.chunk_nodes), len(self.points_by_cid), len(self.pos))
            self.fit_sample = len(self.pos)
            self.placed_total += placed
            if self.atlas_reachable:
                self.projection = self._projection_handle
            self.last_sync_at = round(time.time(), 3)

        return {
            "ok": True,
            "fallback": False,
            "placed": placed,
            "removed": removed_count,
            "pages": len(updated_pages),
            "epoch": self.epoch,
            "seq": self.seq,
            "cursor": self._remote_cursor,
        }

    # -- SEAM-A HTTP operations ---------------------------------------------

    def health_check(self) -> Dict[str, Any]:
        """Probe `GET /atlas/health`; trips hard fallback flag if the server is down."""
        try:
            _, data = self._http_json("GET", self.health_path)
        except AtlasProjectorError:
            return {
                "ok": False,
                "fallback": True,
                "fallback_to_legacy": True,
                "fallback_reason": self.fallback_reason,
                "atlas_reachable": False,
                "atlas_url": self.atlas_url,
            }
        with self.lock:
            self._atlas_mode = str(data.get("mode") or self._atlas_mode)
            self._atlas_layer = str(data.get("layer") or self._atlas_layer)
            if isinstance(data.get("models"), list):
                self._atlas_models = [str(m) for m in data["models"]]
            placement = data.get("placement") if isinstance(data.get("placement"), dict) else {}
            if placement.get("model"):
                self._atlas_model = str(placement["model"])
            if placement.get("layer"):
                self._atlas_layer = str(placement["layer"])
            ep = placement.get("epoch", data.get("epoch"))
            if self.epoch == 0 and isinstance(ep, int) and ep > 0:
                self.epoch = int(ep)
                self._remote_epoch = int(ep)
        return {
            "ok": True,
            "fallback": False,
            "fallback_to_legacy": False,
            "fallback_reason": "",
            "atlas_reachable": True,
            "atlas_url": self.atlas_url,
            "health": data,
        }

    def sync_delta(self, *, since: Optional[int] = None, force_full: bool = False) -> Dict[str, Any]:
        """Pull cursored token+patch delta from `GET /atlas/placement/delta`."""
        t0 = time.perf_counter()
        since_val = 0 if force_full else (self._remote_cursor if since is None else int(since))
        params: Dict[str, Any] = {"since": since_val, "include_children": 1}
        if not force_full and self._remote_epoch is not None:
            params["epoch"] = self._remote_epoch
        route = f"{self.delta_path}?{urlencode(params)}"
        try:
            _, resp = self._http_json("GET", route)
        except AtlasProjectorError:
            return {
                "ok": False,
                "fallback": True,
                "fallback_reason": self.fallback_reason,
                "ms": round((time.perf_counter() - t0) * 1000.0, 2),
            }

        # If remote signaled `reload: true` with empty payload (epoch changed), fetch full snapshot `since=0`
        if resp.get("reload") is True and not resp.get("chunks") and not resp.get("added"):
            try:
                _, resp = self._http_json("GET", f"{self.delta_path}?since=0&include_children=1")
            except AtlasProjectorError:
                return {
                    "ok": False,
                    "fallback": True,
                    "fallback_reason": self.fallback_reason,
                    "ms": round((time.perf_counter() - t0) * 1000.0, 2),
                }
            res = self._apply_v17_response(resp, full_reset=True)
        else:
            res = self._apply_v17_response(resp, full_reset=bool(force_full or since_val <= 0))
        res["ms"] = round((time.perf_counter() - t0) * 1000.0, 2)
        return res

    def remove_cids(self, cids: Sequence[str]) -> Dict[str, Any]:
        """Explicitly retire chunks + their token/patch children via `POST /atlas/place/remove`."""
        clean = [str(c).strip() for c in cids if str(c).strip()]
        if not clean:
            return {"ok": True, "removed": 0, "fallback": self.fallback}
        try:
            _, resp = self._http_json("POST", self.remove_path, {"cids": clean})
        except AtlasProjectorError:
            return {"ok": False, "removed": 0, "fallback": True, "fallback_reason": self.fallback_reason}
        return self._apply_v17_response(resp, full_reset=False)

    # -- PageProjector public surface (`ATLAS_PROJECTOR_EVAL_B.md`) ---------

    def enqueue(self, cids: Iterable[str]) -> int:
        """Queue changed chunk IDs (`sidecar.py:1371,1883,5463`, `projector.py:514`)."""
        now = time.monotonic()
        added = 0
        with self.queue_lock:
            for cid in cids:
                c = str(cid or "").strip()
                if c and c not in self.queue:
                    self.queue[c] = now
                    added += 1
        if added:
            self.wanted.set()
        return added

    def prioritize(self, cids: Iterable[str]) -> int:
        """Prioritize hovered/focused chunks (`sidecar.py:3113`, `projector.py:527`)."""
        now = time.monotonic()
        added = 0
        with self.queue_lock:
            new_q: Dict[str, Optional[float]] = {}
            for cid in cids:
                c = str(cid or "").strip()
                if c:
                    new_q[c] = now
                    self.hot[c] = now + 15.0
                    added += 1
            for k, v in self.queue.items():
                if k not in new_q:
                    new_q[k] = v
            self.queue = new_q
        if added:
            self.urgent = True
            self.wanted.set()
        return added

    def enqueue_page(self, url: str, cids: Iterable[str]) -> int:
        """Queue every chunk on a page (`sidecar.py:1575`, `projector.py:548`)."""
        del url
        return self.enqueue(cids)

    def _take_batch(self, limit: int = DEFAULT_BATCH_SIZE) -> List[str]:
        with self.queue_lock:
            batch = list(self.queue.keys())[:limit]
            for c in batch:
                self.queue.pop(c, None)
        if batch:
            self.recent_sizes.append(len(batch))
        return batch

    def _read_workspace_chunks(
        self, workspace: Any, cids: Sequence[str]
    ) -> Tuple[List[Dict[str, Any]], List[str]]:
        """Read drawable chunk metadata from `workspace.store` (`graphstore.py:2086,2128`)."""
        store = getattr(workspace, "store", None)
        if store is None:
            return [], []

        found: Dict[str, Any] = {}
        if hasattr(store, "chunks_many"):
            found = dict(store.chunks_many(list(cids)) or {})
        elif hasattr(store, "chunks_for_placement"):
            for cid, ch, _vec in store.chunks_for_placement(list(cids)):
                if ch is not None:
                    found[cid] = ch
        elif hasattr(store, "chunk"):
            for cid in cids:
                ch = store.chunk(cid)
                if ch is not None:
                    found[cid] = ch

        live: List[Dict[str, Any]] = []
        retired: List[str] = []
        for cid in cids:
            ch = found.get(cid)
            if ch is None:
                retired.append(cid)
                continue
            redundant = bool(getattr(ch, "redundant", False) or getattr(ch, "dup_of", ""))
            group_of = str(getattr(ch, "group_of", "") or "")
            if redundant or (group_of and group_of != cid):
                retired.append(cid)
                continue
            url = str(getattr(ch, "url", "") or "").strip()
            if not url:
                continue
            md = str(getattr(ch, "md", "") or "")
            img_urls = list(getattr(ch, "image_urls", ()) or ()) or _extract_image_urls(md)
            if self.scope_fn is not None:
                chunk_scope = "ego" if str(self.scope_fn(str(cid), url)).strip().lower() == "ego" else "world"
            else:
                chunk_scope = "ego" if url.startswith("vault://") else "world"
            live.append(
                {
                    "cid": str(cid),
                    "url": url,
                    "xpath": str(getattr(ch, "xpath", "") or f"/chunk/{cid}"),
                    "text": md,
                    "scope": chunk_scope,
                    "image_urls": img_urls,
                }
            )
        return live, retired

    def drain(self, workspace: Any) -> Optional[Dict[str, Any]]:
        """Drain queued cids -> `POST /atlas/place` (`projector.py:805,2344`)."""
        batch = self._take_batch()
        if not batch:
            return None
        started = time.perf_counter()
        live_chunks, retired_cids = self._read_workspace_chunks(workspace, batch)
        t_http = time.perf_counter()

        placed = 0
        removed = 0
        pages_touched = 0
        if live_chunks or retired_cids:
            try:
                if live_chunks:
                    _, resp = self._http_json(
                        "POST",
                        self.place_path,
                        {"chunks": live_chunks, "remove": retired_cids, "transient": False},
                    )
                else:
                    _, resp = self._http_json("POST", self.remove_path, {"cids": retired_cids})
            except AtlasProjectorError:
                record = {
                    "batch": len(batch),
                    "pages": 0,
                    "placed": 0,
                    "gone": 0,
                    "fallback": True,
                    "fallback_reason": self.fallback_reason,
                    "ms_transform": round((time.perf_counter() - t_http) * 1000.0, 1),
                    "ms": round((time.perf_counter() - started) * 1000.0, 1),
                    "queue_after": len(self.queue),
                    "seq": self.seq,
                    "epoch": self.epoch,
                    "at": round(time.time(), 3),
                }
                self.batches.append(record)
                return record

            applied = self._apply_v17_response(resp, full_reset=False)
            placed = int(applied["placed"])
            removed = int(applied["removed"])
            pages_touched = int(applied["pages"])

        ms_http = (time.perf_counter() - t_http) * 1000.0
        total_ms = (time.perf_counter() - started) * 1000.0
        self.last_drain_at = time.monotonic()
        self.cost_ms = round(total_ms if self.cost_ms is None else 0.7 * self.cost_ms + 0.3 * total_ms, 2)
        self.window_stats["drains"] += 1
        self.window_stats["placed"] += placed

        record = {
            "batch": len(batch),
            "pages": pages_touched,
            "placed": placed,
            "gone": removed,
            "fallback": self.fallback,
            "ms_transform": round(ms_http, 1),
            "ms": round(total_ms, 1),
            "queue_after": len(self.queue),
            "seq": self.seq,
            "epoch": self.epoch,
            "at": round(time.time(), 3),
        }
        self.batches.append(record)
        if self.on_batch is not None:
            try:
                self.on_batch(record)
            except Exception:
                pass
        return record

    def place_run(self, note: str, line: int, code: str, readout: str) -> Dict[str, Any]:
        """264: a notebook cell's run feeds the atlas -- its code (modality code, by
        its `code://` url) and its readout (ego, the note's own) placed for good,
        so running a note-program lights the regions its steps occupy. Returns the
        placed ids; the caller records the forward path inputs -> code -> readout."""
        import hashlib as _hl
        key = _hl.sha1(f"{note}:{line}".encode("utf-8")).hexdigest()[:16]
        items = []
        if str(code or "").strip():
            items.append({"cid": "cell_" + key, "url": f"code://note/{note}#L{line}",
                          "xpath": f"/cell/{line}", "text": str(code)[:4000], "scope": "ego", "image_urls": []})
        if str(readout or "").strip():
            items.append({"cid": "out_" + key, "url": f"vault://{note}#out{line}",
                          "xpath": f"/readout/{line}", "text": str(readout)[:4000], "scope": "ego", "image_urls": []})
        if not items:
            return {"placed": []}
        try:
            _, res = self._http_json("POST", self.place_path, {"chunks": items})
        except AtlasProjectorError as exc:
            return {"placed": [], "error": str(exc)}
        got = (res.get("chunks") or {}) if isinstance(res, dict) else {}
        # 265 step 6: where each step landed, so the plugin can draw the readout trail.
        pos = {c: list(got[c]["pos"]) for c in got if isinstance(got[c], dict) and got[c].get("pos")}
        return {"placed": [it["cid"] for it in items], "pos": pos}

    def project_transient(self, url: str, items_or_vec: Any) -> Dict[str, Any]:
        """Transient pre-store placement (`sidecar.py:3265-3308`, `projector.py:1814`)."""
        if isinstance(items_or_vec, (list, tuple)):
            chunks_payload = [
                {
                    "cid": str(it.get("id") or it.get("cid") or f"tmp_{i}"),
                    "url": str(url),
                    "xpath": str(it.get("xpath") or f"/transient/{it.get('id') or i}"),
                    "text": str(it.get("text") or it.get("md") or ""),
                    "image_urls": list(it.get("image_urls") or ()) or _extract_image_urls(str(it.get("text") or "")),
                }
                for i, it in enumerate(items_or_vec)
                if isinstance(it, dict)
            ]
        elif isinstance(items_or_vec, dict):
            chunks_payload = [
                {"cid": str(k), "url": str(url), "xpath": f"/transient/{k}", "text": str(k)}
                for k in items_or_vec.keys()
            ]
        else:
            chunks_payload = []

        if not chunks_payload:
            return {"pos": {}, "hsv": {}, "page": None, "provisional_page": False, "fallback": self.fallback}

        try:
            _, resp = self._http_json(
                "POST",
                self.place_path,
                {"chunks": chunks_payload, "transient": True},
            )
        except AtlasProjectorError:
            return {
                "pos": {},
                "hsv": {},
                "page": None,
                "provisional_page": True,
                "fallback": True,
                "fallback_to_legacy": True,
                "fallback_reason": self.fallback_reason,
                "why": self.fallback_reason,
            }

        pos_out: Dict[str, List[float]] = {}
        hsv_out: Dict[str, List[float]] = {}
        children = resp.get("children") if isinstance(resp.get("children"), dict) else {}
        for chid, entry in children.items():
            if isinstance(entry, dict) and _is_valid_xyz(entry.get("pos")):
                pos_out[str(chid)] = [float(v) for v in entry["pos"][:3]]
                hsv = entry.get("hsv")
                hsv_out[str(chid)] = (
                    [float(v) for v in hsv[:3]]
                    if _is_valid_xyz(hsv)
                    else _hsv_from_pos(pos_out[str(chid)], str(entry.get("kind") or "token"), self.extent)
                )
        if not pos_out:
            for cid, entry in (resp.get("chunks") or {}).items():
                if isinstance(entry, dict) and _is_valid_xyz(entry.get("pos")):
                    pos_out[str(cid)] = [float(v) for v in entry["pos"][:3]]
                    hsv = entry.get("hsv")
                    hsv_out[str(cid)] = (
                        [float(v) for v in hsv[:3]]
                        if _is_valid_xyz(hsv)
                        else _hsv_from_pos(pos_out[str(cid)], "chunk", self.extent)
                    )

        pages = resp.get("pages") if isinstance(resp.get("pages"), dict) else {}
        p_info = pages.get(url) if isinstance(pages.get(url), dict) else {}
        page_xyz = list(p_info["pos"][:3]) if _is_valid_xyz(p_info.get("pos")) else self.page_at(url)
        provisional = bool(p_info.get("provisional_page", url not in self.page_pos))
        return {
            "pos": pos_out,
            "hsv": hsv_out,
            "page": page_xyz,
            "provisional_page": provisional,
            "local": False,
            "fallback": False,
            "fallback_to_legacy": False,
        }

    def fit(self, workspace: Any = None, fresh: bool = False) -> Dict[str, Any]:
        """Initial hydration or explicit `?refit=1` (`sidecar.py:7159`, `projector.py:2143`)."""
        started = time.perf_counter()
        with self.lock:
            self.fitting = True
        try:
            hc = self.health_check()
            if not hc["ok"]:
                return {
                    "ok": False,
                    "fallback": True,
                    "fallback_to_legacy": True,
                    "fallback_reason": self.fallback_reason,
                    "ms": round((time.perf_counter() - started) * 1000.0, 2),
                }
            if (fresh or not self.pos) and workspace is not None and getattr(workspace, "store", None) is not None:
                # Hydrate drawable chunks in 256-chunk batches; first batch sets `refit=True`.
                store = workspace.store
                cids: List[str] = []
                if hasattr(store, "lead_vectors"):
                    cids = [str(r[0]) for r in store.lead_vectors()]
                live, _ = self._read_workspace_chunks(workspace, cids) if cids else ([], [])
                if live:
                    try:
                        was_t, self.timeout_s = self.timeout_s, max(self.timeout_s, 600.0)
                        try:
                            for k in range(0, len(live), 256):
                                prev_ep = self._remote_epoch
                                _, resp = self._http_json(
                                    "POST",
                                    self.place_path,
                                    {"chunks": live[k : k + 256], "refit": k == 0, "transient": False},
                                )
                                self._apply_v17_response(resp, full_reset=(k == 0))
                                # Guard against older servers that bump `epoch` on refit without returning
                                # earlier batches in `resp["chunks"]`.
                                if (
                                    k > 0
                                    and prev_ep is not None
                                    and resp.get("epoch") != prev_ep
                                    and len(resp.get("chunks") or {}) < k + min(256, len(live) - k)
                                ):
                                    self.sync_delta(force_full=True)
                        finally:
                            self.timeout_s = was_t
                    except AtlasProjectorError:
                        return {
                            "ok": False,
                            "fallback": True,
                            "fallback_to_legacy": True,
                            "fallback_reason": self.fallback_reason,
                            "ms": round((time.perf_counter() - started) * 1000.0, 2),
                        }
                else:
                    synced = self.sync_delta(force_full=True)
                    if not synced.get("ok"):
                        return synced
            else:
                synced = self.sync_delta(force_full=True)
                if not synced.get("ok"):
                    return synced

            if workspace is not None and getattr(workspace, "store", None) is not None:
                try:
                    self.chunks_now = int(workspace.store.chunk_count())
                except Exception:
                    pass
            rec = {
                "ok": True,
                "fallback": False,
                "epoch": self.epoch,
                "seq": self.seq,
                "points": len(self.pos),
                "pages": len(self.page_pos),
                "fresh": bool(fresh),
                "ms": round((time.perf_counter() - started) * 1000.0, 1),
                "at": round(time.time(), 3),
            }
            self.fits.append(rec)
            if self.on_fit is not None:
                try:
                    self.on_fit(rec)
                except Exception:
                    pass
            return rec
        finally:
            with self.lock:
                self.fitting = False

    def delta(self, since: int, epoch: int) -> Dict[str, Any]:
        """O(delta) feed for `GET /projector/delta` (`sidecar.py:6511`, `projector.py:1088`)."""
        with self.lock:
            if self.fallback:
                return {
                    "epoch": self.epoch,
                    "seq": self.seq,
                    "reload": False,
                    "fallback": True,
                    "fallback_to_legacy": True,
                    "fallback_reason": self.fallback_reason,
                    "status": self.brief(),
                    "chunks": {},
                    "gone": [],
                    "pages": {},
                }
            if epoch != self.epoch:
                return {
                    "epoch": self.epoch,
                    "seq": self.seq,
                    "reload": True,
                    "fallback": False,
                    "fallback_to_legacy": False,
                    "fallback_reason": "",
                    "status": self.brief(),
                }
            if self.log and since < self.log[0][0] - 1:
                return {
                    "epoch": self.epoch,
                    "seq": self.seq,
                    "reload": True,
                    "fallback": False,
                    "fallback_to_legacy": False,
                    "fallback_reason": "",
                    "status": self.brief(),
                }
            chunks: Dict[str, None] = {}
            gone: Set[str] = set()
            pages: Set[str] = set()
            for s, op, key in self.log:
                if s <= since:
                    continue
                if op == "chunk":
                    chunks[key] = None
                    gone.discard(key)
                elif op == "gone":
                    gone.add(key)
                    chunks.pop(key, None)
                else:
                    pages.add(key)

            out_chunks: Dict[str, Dict[str, Any]] = {}
            for pid in chunks:
                if pid not in self.pos:
                    continue
                meta = self.point_meta.get(pid) or {}
                out_chunks[pid] = {
                    "pos": self.pos[pid],
                    "raw_pos": self.raw_pos.get(pid),
                    "hsv": self.hsv.get(pid),
                    "url": self.url_of.get(pid),
                    "kind": meta.get("kind", "token"),
                    "label": meta.get("label", ""),
                    "parent_cid": meta.get("parent_cid", ""),
                    "unit_index": meta.get("unit_index"),
                    "image_url": meta.get("image_url"),
                    "xpath": meta.get("xpath", ""),
                }
            out_pages = {
                u: {
                    "pos": self.page_pos.get(u),
                    "hsv": self.page_hsv.get(u),
                    "projected": len(self.by_url.get(u) or ()),
                }
                for u in pages
            }
            return {
                "epoch": self.epoch,
                "seq": self.seq,
                "reload": False,
                "fallback": False,
                "fallback_to_legacy": False,
                "fallback_reason": "",
                "status": self.brief(),
                "chunks": out_chunks,
                "gone": sorted(gone),
                "pages": out_pages,
            }

    def layout(self, *, level: str = "chunk", workspace: Any = None) -> Dict[str, Any]:
        """Build `GET /layout`-compatible payload directly from token/patch nodes or page centroids (`layout.py:2362-2566`)."""
        with self.lock:
            if self.fallback:
                return {
                    "nodes": [],
                    "edges": [],
                    "n": 0,
                    "level": level,
                    "dims": self.dims,
                    "source": "fallback_legacy",
                    "fallback": True,
                    "fallback_to_legacy": True,
                    "fallback_reason": self.fallback_reason,
                    "epoch": self.epoch,
                    "seq": self.seq,
                    "projector": self.status(workspace),
                }
            epoch, seq = self.epoch, self.seq
            if level == "page":
                nodes = [
                    {
                        "cid": "page:" + url,
                        "url": url,
                        "title": url,
                        "level": "page",
                        "kind": "page",
                        "members": len(self.by_url.get(url) or ()),
                        "projected": len(self.by_url.get(url) or ()),
                        "val": round(max(1.0, math.sqrt(max(len(self.by_url.get(url) or ()), 1))), 4),
                        "pos": list(self.page_pos[url]),
                        "hsv": list(self.page_hsv[url]) if url in self.page_hsv else None,
                        "source": "atlas",
                    }
                    for url in sorted(self.page_pos)
                ]
            else:
                nodes = []
                for pid in sorted(self.pos):
                    meta = self.point_meta.get(pid) or {}
                    nodes.append(
                        {
                            "cid": pid,
                            "parent_cid": meta.get("parent_cid", ""),
                            "url": self.url_of.get(pid, ""),
                            "xpath": meta.get("xpath", ""),
                            "title": meta.get("label") or pid,
                            "label": meta.get("label") or "",
                            "level": "chunk",
                            "kind": meta.get("kind", "token"),
                            "unit_index": meta.get("unit_index"),
                            "image_url": meta.get("image_url"),
                            "model": meta.get("model"),
                            "layer": meta.get("layer"),
                            "members": 1,
                            "val": 1.0,
                            "pos": list(self.pos[pid]),
                            "raw_pos": list(self.raw_pos[pid]) if pid in self.raw_pos else None,
                            "hsv": list(self.hsv[pid]) if pid in self.hsv else None,
                            "source": "atlas",
                        }
                    )
            st = self.status(workspace)
        return {
            "nodes": nodes,
            "edges": [],
            "spaces": ["activations"],
            "space": "euclidean",
            "n": len(nodes),
            "level": level,
            "dims": self.dims,
            "hsv": True,
            "fitted_dims": self.dims,
            "source": "atlas",
            "fallback": False,
            "fallback_to_legacy": False,
            "epoch": epoch,
            "seq": seq,
            "projector": st,
            "fitted_chunks": st.get("fitted_chunks"),
            "chunks_now": st.get("chunks_now"),
            "stale": False,
            "from_store": False,
        }

    # -- position accessors & status/stats (`projector.py:1045-1196`) -------

    def chunk_pos(self, cid: str) -> Optional[List[float]]:
        """3D position for a token/patch ID or parent chunk ID (`projector.py:1192`)."""
        with self.lock:
            if cid in self.pos:
                return list(self.pos[cid])
            kids = [p for p in (self.points_by_cid.get(cid) or ()) if p in self.pos]
            if kids:
                inv = 1.0 / len(kids)
                return [
                    round(sum(self.pos[p][0] for p in kids) * inv, 5),
                    round(sum(self.pos[p][1] for p in kids) * inv, 5),
                    round(sum(self.pos[p][2] for p in kids) * inv, 5),
                ]
            cn = self.chunk_nodes.get(cid)
            if cn and _is_valid_xyz(cn.get("pos")):
                return [float(v) for v in cn["pos"][:3]]
            return None

    def page_at(self, url: str) -> Optional[List[float]]:
        """3D page centroid (`projector.py:1195`)."""
        with self.lock:
            at = self.page_pos.get(url)
            return list(at) if at is not None else None

    def batching_status(self) -> Dict[str, Any]:
        return {
            "cost_ms": self.cost_ms,
            "queue": len(self.queue),
            "recent_sizes": list(self.recent_sizes),
            **self.window_stats,
        }

    def brief(self) -> Dict[str, Any]:
        """Compact state polled with every delta (`projector.py:1078,2479`)."""
        with self.lock:
            return {
                "kind": self.kind,
                "centroid": self.centroid,
                "mode": "fallback_legacy" if self.fallback else self._atlas_mode,
                "fallback": self.fallback,
                "fallback_to_legacy": self.fallback,
                "fallback_reason": self.fallback_reason,
                "atlas_reachable": self.atlas_reachable,
                "epoch": self.epoch,
                "seq": self.seq,
                "fitting": self.fitting,
                "fitted_chunks": self.fitted_chunks,
                "fit_sample": self.fit_sample,
                "refit_at": 2 * self.fitted_chunks if self.fitted_chunks else None,
                "chunks_now": self.chunks_now,
                "projected": len(self.pos),
                "pages": len(self.page_pos),
                "queue": len(self.queue),
                "placed_total": self.placed_total,
            }

    def status(self, workspace: Any = None, url: str = "") -> Dict[str, Any]:
        """Full status served on `GET /projector` (`sidecar.py:6514`, `projector.py:1045,2458`)."""
        total = self.chunks_now
        if workspace is not None and getattr(workspace, "store", None) is not None:
            try:
                total = int(workspace.store.chunk_count())
            except Exception:
                pass
        with self.lock:
            n_tok = sum(1 for m in self.point_meta.values() if m.get("kind") == "token")
            n_patch = sum(1 for m in self.point_meta.values() if m.get("kind") == "patch")
            n_chunk = sum(1 for m in self.point_meta.values() if m.get("kind") == "chunk")
            out: Dict[str, Any] = {
                "kind": self.kind,
                "centroid": self.centroid,
                "engine": self.engine,
                "scope": self.scope,
                "mode": "fallback_legacy" if self.fallback else self._atlas_mode,
                "atlas_url": self.atlas_url,
                "atlas_reachable": self.atlas_reachable,
                "fallback": self.fallback,
                "fallback_to_legacy": self.fallback,
                "fallback_reason": self.fallback_reason,
                "fallback_count": self.fallback_count,
                "epoch": self.epoch,
                "seq": self.seq,
                "remote_cursor": self._remote_cursor,
                "remote_epoch": self._remote_epoch,
                "model": self._atlas_model,
                "models": list(self._atlas_models),
                "layer": self._atlas_layer,
                "fitted": (self.projection is not None and not self.fallback),
                "fitting": self.fitting,
                "fit_error": self.fit_error,
                "fitted_chunks": self.fitted_chunks,
                "fit_sample": self.fit_sample,
                "chunks_now": total,
                "projected": len(self.pos),
                "pages": len(self.page_pos),
                "chunks_held": len(self.pos),
                "parent_chunks": len(self.chunk_nodes),
                "points_by_kind": {"token": n_tok, "patch": n_patch, "chunk": n_chunk},
                "queue": len(self.queue),
                "placed_total": self.placed_total,
                "ood_stats": dict(self.ood_stats_last),
                "http_requests": self.http_requests,
                "http_errors": self.http_errors,
                "last_http_ms": self.last_http_ms,
                "last_sync_at": self.last_sync_at,
                "last_batch": self.batches[-1] if self.batches else None,
                "last_fit": self.fits[-1] if self.fits else None,
                "batching": self.batching_status(),
                "local": {"fitted_urls": 0, "pending": 0, **self.local_stats},
            }
            if url:
                out["page"] = {
                    "url": url,
                    "chunks": len(self.by_url.get(url) or ()),
                    "projected": len(self.by_url.get(url) or ()),
                    "pos": self.page_pos.get(url),
                }
            return out

    def stats(self, workspace: Any = None, url: str = "") -> Dict[str, Any]:
        """Alias for `status()`."""
        return self.status(workspace=workspace, url=url)

    def page_frame(self, seed: int = 2) -> Dict[str, Any]:
        """Own-page alignment metric (`sidecar.py:6518`, `projector.py:1151`)."""
        del seed
        with self.lock:
            pages = sorted(u for u in self.page_pos if len(self.by_url.get(u) or ()) >= 2)
            if len(pages) < 2:
                return {"pages": len(pages), "fallback": self.fallback}
            p_coords = [self.page_pos[u] for u in pages]
            c_coords = []
            for u in pages:
                pts = [self.pos[p] for p in self.by_url[u] if p in self.pos]
                inv = 1.0 / len(pts)
                c_coords.append(
                    [sum(x[0] for x in pts) * inv, sum(x[1] for x in pts) * inv, sum(x[2] for x in pts) * inv]
                )
        ranks = []
        for i, p in enumerate(p_coords):
            d_self = _norm3([c_coords[i][k] - p[k] for k in range(3)])
            r = 1 + sum(
                1 for j, c in enumerate(c_coords) if j != i and _norm3([c[k] - p[k] for k in range(3)]) < d_self
            )
            ranks.append(r)
        return {
            "pages": len(pages),
            "fit": {
                "own_rank_p50": int(_median([float(r) for r in ranks])),
                "rank_1": round(sum(1 for r in ranks if r == 1) / len(ranks), 3),
            },
            "fallback": self.fallback,
        }

    def neighbourhoods_kept(self, sample: int = 2000, k: int = 8, seed: int = 0) -> Dict[str, Any]:
        """Compatibility stub (`sidecar.py:6516`, `projector.py:1122`)."""
        del sample, k, seed
        with self.lock:
            return {"n": len(self.pos), "source": "atlas", "fallback": self.fallback}

    def local_quality(self, url: str, k: int = 10, seed: int = 0) -> Dict[str, Any]:
        """Compatibility stub (`sidecar.py:5915`, `projector.py:2047`)."""
        del k, seed
        with self.lock:
            return {"url": url, "n": len(self.by_url.get(url) or ()), "source": "atlas", "fallback": self.fallback}

    def reconcile_drawable(self, workspace: Any) -> int:
        """Retire held chunks no longer drawable in `workspace.store` (`projector.py:957`)."""
        store = getattr(workspace, "store", None)
        if store is None or not hasattr(store, "chunks_many"):
            return 0
        with self.lock:
            cids = list(set(self.chunk_nodes.keys()) | set(self.points_by_cid.keys()))
        if not cids:
            return 0
        present = store.chunks_many(cids)
        gone_cids = [
            c
            for c in cids
            if present.get(c) is None
            or bool(getattr(present.get(c), "redundant", False))
            or (bool(getattr(present.get(c), "group_of", "")) and getattr(present.get(c), "group_of", "") != c)
        ]
        if not gone_cids:
            return 0
        res = self.remove_cids(gone_cids)
        return int(res.get("removed", 0))

    # -- persistence & background lifecycle (`sidecar.py:3039,7602`) --------

    def load(self, workspace: Any = None) -> bool:
        """Hydrate initial state from standalone Atlas (`projector.py:754`)."""
        del workspace
        hc = self.health_check()
        if not hc["ok"]:
            return False
        synced = self.sync_delta(force_full=True)
        return bool(synced.get("ok"))

    def save(self, workspace: Any = None) -> bool:
        """Persistence lives in `atlas/server.py` (WAL + mmap snapshots)."""
        del workspace
        return False

    def mark_dirty(self) -> None:
        self._dirty = True

    def save_if_dirty(
        self,
        workspace: Any = None,
        force: bool = False,
        *,
        min_quiet_s: float = 0.0,
        min_interval_s: float = 0.0,
    ) -> bool:
        """Compatible shutdown hook (`sidecar.py:3039`, `projector.py:933`)."""
        del workspace, force, min_quiet_s, min_interval_s
        self._dirty = False
        return False

    def start(self, workspace: Any, *, work_lock: Any = None, fit_lock: Any = None) -> None:
        """Start background drain + Atlas delta sync thread (`sidecar.py:7602`, `projector.py:745`)."""
        if self._thread is not None and self._thread.is_alive():
            return
        self.work_lock = work_lock
        self.fit_lock = fit_lock
        self._stop.clear()

        def _run() -> None:
            self.load(workspace)
            while not self._stop.is_set():
                self.wanted.wait(timeout=self.poll_interval_s)
                self.wanted.clear()
                while self.queue and not self._stop.is_set():
                    if self.drain(workspace) is None:
                        break
                    time.sleep(0.01)
                if not self._stop.is_set():
                    self.sync_delta()

        self._thread = threading.Thread(target=_run, name="domvec-atlas-projector", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        """Stop background thread cleanly (`projector.py:1040`)."""
        self._stop.set()
        self.wanted.set()
        if self._thread is not None:
            self._thread.join(timeout=3.0)
            self._thread = None


# Canonical alias matching `ATLAS_PROJECTOR_EVAL_B.md`
AtlasProjectorAdapter = AtlasProjector


def assert_dead_server_reports_fallback(proj: AtlasProjector) -> Dict[str, Any]:
    """Planted-arm guard: FAILS visibly if a projector pointed at a dead Atlas server hides fallback."""
    hc = proj.health_check()
    st = proj.status()
    d = proj.delta(since=0, epoch=proj.epoch)
    lay = proj.layout(level="chunk")
    failures: List[str] = []

    if hc.get("ok") is not False:
        failures.append(f"health_check().ok expected False on dead port, got {hc.get('ok')!r}")
    if hc.get("fallback") is not True:
        failures.append(f"health_check().fallback expected True on dead port, got {hc.get('fallback')!r}")
    if getattr(proj, "fallback", None) is not True:
        failures.append(f"proj.fallback expected True on dead port, got {getattr(proj, 'fallback', None)!r}")
    if getattr(proj, "fallback_to_legacy", None) is not True:
        failures.append(
            f"proj.fallback_to_legacy expected True on dead port, got {getattr(proj, 'fallback_to_legacy', None)!r}"
        )
    if getattr(proj, "atlas_reachable", None) is not False:
        failures.append(
            f"proj.atlas_reachable expected False on dead port, got {getattr(proj, 'atlas_reachable', None)!r}"
        )
    if not str(getattr(proj, "fallback_reason", "") or "").strip():
        failures.append("proj.fallback_reason must be non-empty on dead port")
    if st.get("fallback") is not True or st.get("mode") != "fallback_legacy":
        failures.append(
            f"status() must report fallback=True & mode='fallback_legacy', "
            f"got fallback={st.get('fallback')!r}, mode={st.get('mode')!r}"
        )
    if d.get("fallback") is not True:
        failures.append(f"delta() must report fallback=True on dead port, got {d.get('fallback')!r}")
    if lay.get("fallback") is not True or lay.get("source") != "fallback_legacy":
        failures.append(
            f"layout() must report fallback=True & source='fallback_legacy', "
            f"got fallback={lay.get('fallback')!r}, source={lay.get('source')!r}"
        )
    if proj.projection is not None:
        failures.append("proj.projection must be None on hard fallback so domvec switches to legacy projector")

    if failures:
        raise FallbackNotReportedError("Dead Atlas server NOT reported as fallback: " + " ; ".join(failures))

    return {
        "dead_url": proj.atlas_url,
        "fallback": proj.fallback,
        "atlas_reachable": proj.atlas_reachable,
        "mode": st.get("mode"),
        "fallback_reason": proj.fallback_reason,
        "delta_fallback": d.get("fallback"),
        "layout_source": lay.get("source"),
    }
