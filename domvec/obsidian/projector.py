"""The chunk projector: the one fit the 3D graph is drawn from.

**What was there before, and why it was not the pipeline.** Three unrelated
things decided where a node was drawn:

* the default view fitted UMAP on page MEANS (`build_page_layout`);
* a live capture transformed each new chunk into that page-mean fit -- and
  then threw the transform away, overwriting it with `_local_positions`, a
  small ball fitted around the page's anchor;
* the chunk view was a separate 95-second fit over every chunk
  (`build_layout`), with no transform, no growth rule, and nothing live.

So "chunks embedded and streamed into a fitted projector, refit at 2x
growth" was measured by the profiler and never decided a single position the
reader saw. This module is that projector, and the graph reads positions
from it and nowhere else.

**The model.** One UMAP fit over the drawable chunks' vectors -- a merge
group's lead speaks with its group vector, the 512-token aggregate (`G-27`),
and the 256-token members stay underneath for retrieval. Fitted on a sample
of at most `SAMPLE_CAP` rows, because a fit's cost grows with the rows it is
made of and its QUALITY stops growing long before 16,000; every other row is
placed by `transform`, which is what every chunk that arrives later gets too.

**The stream.** The embed worker hands over every chunk it has just given a
vector, and the capture path every chunk it rewrote or retired. They queue
here; a worker drains the queue in batches, transforms each batch into the
fit, and appends what moved to a log with a sequence number. A pane asks for
`delta(since)` and gets exactly the changes after the last one it saw --
O(delta), not a new layout.

**The refit.** When the corpus's chunk count reaches twice what it was at the
fit, the fit is redone in the background from a fresh sample, every chunk is
re-placed into it, and the `epoch` changes. Until the new fit is complete the
old one keeps answering, so the picture never goes blank or half-moves. A
pane that sees a new epoch reloads positions once; between refits nothing it
has drawn moves unless its own chunk changed.

**Pages** sit where the fit puts what they MEAN: the transform of the mean of
their chunks' vectors -- the same quantity the page-level fit was made of,
now placed into the chunk fit, so the two layers are one picture.

Reads from the trie's projection only through the store: a chunk is keyed by
its cid, which is the hash of its `url : xpath` span, and its url is the page
it hangs from. Nothing here writes to the store.
"""

from __future__ import annotations

import os
import threading
import time
from collections import deque
from contextlib import nullcontext
from typing import Callable, Deque, Dict, Iterable, List, Optional, Tuple

import numpy as np

from ..graphstore import projectable as _projectable

#: The largest sample a fit is made from. Every row beyond it is placed by
#: `transform`, which is how the stream places everything anyway.
SAMPLE_CAP = 4000

#: How many queued chunks one drain of the queue transforms together. A
#: `transform` has a fixed cost per call (the nearest-neighbour search is
#: batched), so small batches waste it and huge ones hold the lock.
BATCH = 256

#: G-13's window -- the queue waiting, from its oldest item, as long as a drain
#: costs -- is OFF: measured 2026-10-24 on four streamed pages a side, it took
#: chunks per drain 90.0 -> 95.6 and no drain away, and put ~240 ms on every
#: chunk's wait (queue wait p50 70 -> 314 ms). A page's chunks arrive in one
#: burst from the embedder, so the queue is batched already. Kept behind this
#: flag so `scripts/check_batch_window.py` can measure it again.
#: `PLANT_FIXED_BATCH` (sidecar `/plant fixed-batch`) stays the window's off
#: switch for that script; the default is off either way.
#:
#: 2026-10-30: the window adapts to the ARRIVALS as well as to the cost. It
#: opens only while the queue is being fed a trickle -- the last drains took
#: fewer than `TRICKLE` chunks each, the case a live page's mutations make --
#: and a woken queue already holding `TRICKLE` or more goes at once. A burst
#: (the measured case above) never waits; a trickle gathers for one drain's
#: cost. Planted `PLANT_WINDOW_ALWAYS` (`/plant window-always`): the window
#: regardless of arrivals, as measured on 2026-10-24.
#:
#: ON again, measured live (G-13's check, the busy feed and a fresh page):
#: a trickle of 2-chunk drains took 62 drains without the window and 51 with
#: it (3.95 -> 4.86 chunks a drain, wait p50 0.8 ms both); a burst waited 0
#: times (wait p50 0.4 ms), where the planted window made it wait (140 ms).
ADAPTIVE_WINDOW = [True]
PLANT_FIXED_BATCH = [False]
#: Planted (2026-11-14): a drain re-places a placed chunk whose vector is
#: unchanged -- a hover's re-ask moves it.
PLANT_REPLACE_UNCHANGED = [False]
PLANT_NO_RECONCILE = [False]
#: Planted (2026-11-15, "the 3D map keeps changing its layout"): the fit is
#: saved after a FULL fit only, as before -- every online update since is
#: lost at a restart, and the reload re-trains them in a new order.
PLANT_NO_ONLINE_SAVE = [False]
#: Planted (326): a page still being scanned is retrained at every drain, as before.
PLANT_TRAIN_WHILE_GROWING = [False]
PLANT_WINDOW_ALWAYS = [False]
#: Planted (G-80): a hovered chunk found without its vector is DROPPED from
#: the queue like any other, as before -- and lost to a race (below).
PLANT_DROP_HOT_WAITING = [False]
#: How long a hovered chunk waiting for its vector is retried, and how often.
HOT_RETRY_S = 6.0
HOT_RETRY_EVERY_S = 0.15
#: Drains averaging fewer chunks than this are a trickle; a queue holding this
#: many is a burst.
TRICKLE = 8
#: The batching window's ceiling: a drain costing more than this still waits
#: no longer for company.
WINDOW_CAP_S = 0.5

#: How many changes the log keeps. A pane further behind than this is told
#: to reload rather than handed a partial history.
LOG_CAP = 50000


#: Planted: a local fit's mean left off zero after `_keep_placed` (EVAL C, cause A).
PLANT_LOCAL_OFF_CENTRE = [False]


def _keep_placed(cids, coords: np.ndarray, old: Dict):
    """A page's refit that moves nothing already placed (PLUGIN_GOAL 110).

    The new fit is laid onto the old one's frame -- scale, rotation and
    translation by least squares (Procrustes/Umeyama) over the chunks both
    hold -- so the new chunks land beside the neighbours they were fitted
    with; then every chunk the old fit held takes back its old place EXACTLY.
    A page that grows as it streams (the web half's results, ten more per
    "More results") then only gains nodes: before, each quarter of growth
    re-ran UMAP from scratch and every chunk on the page jumped (measured live
    on DuckDuckGo: 598 moved in one refit). Returns (coords, kept).
    """
    idx = old.get("index") or {}
    shared = [(i, idx[c]) for i, c in enumerate(cids) if c in idx]
    if not shared:
        return coords, 0
    A = np.asarray([coords[i] for i, _ in shared], dtype=np.float64)
    B = np.asarray([old["coords"][j] for _, j in shared], dtype=np.float64)
    out = np.array(coords, dtype=np.float64, copy=True)
    if len(shared) >= 4:
        ma, mb = A.mean(axis=0), B.mean(axis=0)
        A0, B0 = A - ma, B - mb
        U, S, Vt = np.linalg.svd(A0.T @ B0)
        D = np.eye(3)
        if np.linalg.det(U @ Vt) < 0:
            D[2, 2] = -1.0
        R = U @ D @ Vt
        va = float((A0 ** 2).sum())
        scale = float((S * np.diag(D)).sum()) / va if va > 1e-12 else 1.0
        out = (out - ma) @ R * scale + mb
    for i, j in shared:
        out[i] = old["coords"][j]
    return out, len(shared)


def _next_epoch(previous: int) -> int:
    """An epoch no pane can already hold.

    A counter restarted at 1 in every process, so a fresh fit after a restart
    came back as epoch 1 -- the number the open pane already had from the
    PREVIOUS process's fit. The pane saw no change, kept positions from a
    model that no longer existed, and never re-placed what it had open.
    Milliseconds since the epoch are unique across restarts and still order.
    """
    return max(int(previous) + 1, int(time.time() * 1000))


def _unit(v: np.ndarray) -> np.ndarray:
    norm = float(np.linalg.norm(v))
    return v / norm if norm > 1e-9 else v


#: Planted (`G-2`, through the sidecar's `/plant`): a kept fit in another
#: scope than the process wants is left as it is.
#: Planted (173 b): a new parametric model is fitted on the input as given.
PLANT_NO_DEBIAS = [False]
#: Planted (173 b): a re-fit the reader asks for takes the incremental path.
PLANT_INCREMENTAL_REFIT = [False]
#: Planted (2026-12-05): a page goes wherever its page vector projects, however
#: far from its own chunks (5,900 units off a 70-unit cloud: an empty frame).
PLANT_PAGE_ANYWHERE = [False]
PLANT_NO_SCOPE_SWITCH = [False]



SPECTRUM_BANDS = 16
#: Where the spectrum sits in `hsv`. Slots 6..9 belong to the orbs' PBR pattern channels
#: (pbrglyphs.unpackMaterialChannels: basis, freq, warp, shAmp); writing the spectrum there
#: re-drew every new node's surface and the colours read jumbled and muted (2026-12-12).
SPECTRUM_AT = 10


def _migrate_hsv(hsv: dict) -> dict:
    """States saved while the spectrum sat at 6..21 (22 channels): moved to 10..25."""
    for c, h in hsv.items():
        if isinstance(h, list) and len(h) == 6 + SPECTRUM_BANDS:
            hsv[c] = h[:6] + [None] * (SPECTRUM_AT - 6) + h[6:]
    return hsv


def _spec_slots(v) -> list:
    """The spectrum placed at hsv[SPECTRUM_AT..], with 6..9 left null (glyphs derive them)."""
    sp = embedding_spectrum(v)
    return ([None] * (SPECTRUM_AT - 6) + sp) if sp else []


def embedding_spectrum(v, bands: int = SPECTRUM_BANDS) -> List[float]:
    """PLUGIN_GOAL 268/269: a chunk's sound and texture spectrum IS the Fourier spectrum
    of its embedding -- |rfft(v)| pooled into `bands` equal bands (RMS per band), scaled
    so the loudest band is 1. Placed in `hsv` at positions
    10..25 (6..9 are the glyphs' pattern channels), so every reader of hsv[0..5] is unchanged. 16 floats per chunk
    (271: memory); band pooling averages away per-coordinate quantisation noise."""
    x = np.asarray(v, dtype=np.float64).ravel()
    if x.size < 2 * bands:
        return []
    mag = np.abs(np.fft.rfft(x - x.mean()))[1:]
    edges = np.linspace(0, mag.size, bands + 1).astype(int)
    out = np.array([np.sqrt((mag[a:b] ** 2).mean()) if b > a else 0.0 for a, b in zip(edges[:-1], edges[1:])])
    top = out.max()
    return [round(float(t / top), 4) for t in out] if top > 0 else [0.0] * bands

class _RowMap:
    """Which row of the global model is which chunk (and which page's centroid).

    Scope "global" (`DOMVEC_UMAP_SCOPE=global`) keeps ONE `ParametricUMAP` over
    every drawable chunk and every page centroid. A page's diff retrains only
    that page's rows (`update_subset`), so the model has to say which row a
    chunk is: a chunk id is a key, a page centroid is `"page:" + url`, and the
    url a row belongs to is how a page finds ITS rows.

    A row whose chunk the page no longer holds is retired in the model and its
    slot is reused by the next chunk that arrives, so the model does not grow
    with churn. Pure bookkeeping: no torch, no store, picklable.
    """

    def __init__(self) -> None:
        self.row_of: Dict[str, int] = {}
        self.row_url: Dict[str, str] = {}
        self.of_url: Dict[str, set] = {}
        self.free: List[int] = []

    def copy(self) -> "_RowMap":
        out = _RowMap()
        out.row_of, out.row_url = dict(self.row_of), dict(self.row_url)
        out.of_url = {u: set(s) for u, s in self.of_url.items()}
        out.free = list(self.free)
        return out

    @classmethod
    def build(cls, urls, chunk_ids, url_of) -> "_RowMap":
        """The first fit's layout: the page centroids, then the chunks."""
        out = cls()
        for i, u in enumerate(urls):
            out._set("page:" + u, i, u)
        for j, c in enumerate(chunk_ids):
            out._set(c, len(urls) + j, url_of[c])
        return out

    def _set(self, key: str, row: int, url: str) -> None:
        old = self.row_url.get(key)
        if old is not None and old != url:
            self.of_url.get(old, set()).discard(key)
        self.row_of[key] = int(row)
        self.row_url[key] = url
        self.of_url.setdefault(url, set()).add(key)

    def chunk_ids(self) -> set:
        return {k for k in self.row_of if not k.startswith("page:")}

    def plan(self, n_rows: int, pages: Dict[str, Tuple[Optional[np.ndarray], Dict[str, np.ndarray]]]) -> Dict:
        """Rows to write for these pages: {url: (centroid, {cid: unit vector})}.
        A page with no chunks (centroid None) retires every row it had."""
        keys, urls, vecs = [], [], []
        want_all = set()
        free = list(self.free)
        nxt = int(n_rows)
        idx: List[int] = []
        for u, (cent, chunks) in pages.items():
            want = dict(chunks)
            if cent is not None and chunks:
                want["page:" + u] = cent
            for k, v in want.items():
                row = self.row_of.get(k)
                if row is None:
                    row = free.pop(0) if free else nxt
                    nxt += 0 if row != nxt else 1
                keys.append(k); urls.append(u); vecs.append(v); idx.append(row)
                want_all.add(k)
        drop, remove = [], []
        for u in pages:
            for k in self.of_url.get(u, ()):
                if k not in want_all:
                    drop.append(k)
                    remove.append(self.row_of[k])
        dim = len(vecs[0]) if vecs else 0
        return {"keys": keys, "urls": urls, "idx": np.asarray(idx, dtype=np.int64),
                "X": (np.asarray(vecs, dtype=np.float32) if vecs else np.zeros((0, dim), np.float32)),
                "remove": np.asarray(remove, dtype=np.int64), "drop": drop,
                "free": free, "appended": nxt - int(n_rows)}

    def commit(self, plan: Dict) -> None:
        for k, u, row in zip(plan["keys"], plan["urls"], plan["idx"]):
            self._set(k, int(row), u)
        freed = []
        for k in plan["drop"]:
            u = self.row_url.pop(k, None)
            row = self.row_of.pop(k, None)
            if u is not None:
                self.of_url.get(u, set()).discard(k)
            if row is not None:
                freed.append(row)
        self.free = list(plan["free"]) + freed


def latent_refit_due(quiet_s: float, queued: int, chunks_now: int, fitted_chunks: int,
                     latent_s: float = 120.0, growth: float = 1.25) -> bool:
    """Should the GLOBAL fit refit now, the app being latent? (G-129,
    2026-10-10: "ensure that we still run global umapping when there is
    latent activity in the app that doesn't stream new chunk diffs".) Yes when
    no chunk diff has arrived for `latent_s`, nothing waits to be placed, and
    the corpus has grown by `growth` since the fit -- before the 2x rule."""
    return (quiet_s > latent_s and queued == 0 and fitted_chunks > 0
            and chunks_now >= growth * fitted_chunks)


class ChunkProjector:
    """Positions for every drawable chunk, kept current by a stream."""

    def __init__(self, dims: int = 3, *, sample_cap: int = SAMPLE_CAP,
                 seed: int = 0) -> None:
        self.dims = dims
        self.sample_cap = int(sample_cap)
        self.seed = seed
        self.lock = threading.RLock()
        #: Held chunks found no longer drawable (G-270), reported gone by the drain.
        self.not_drawable: set = set()
        self.unchanged_skipped = 0
        self.projection = None
        #: Planted: the drain takes the work lock, as before (placement waits for captures).
        self.plant_drain_locks = False
        #: When the stream last delivered chunks (monotonic), and how many
        #: global refits ran because the app went latent.
        self.last_drain_at = time.monotonic()
        self.latent_refits = 0
        self.epoch = 0
        self.seq = 0
        #: cid -> [x, y, z]; the answer to "where is this chunk drawn".
        self.pos: Dict[str, List[float]] = {}
        self.hsv: Dict[str, List[float]] = {}
        self.url_of: Dict[str, str] = {}
        self.by_url: Dict[str, set] = {}
        #: The vector each position was made from, kept so a page's mean can
        #: be re-derived in memory when one of its chunks changes.
        self.vec: Dict[str, np.ndarray] = {}
        self.page_pos: Dict[str, List[float]] = {}
        self.page_hsv: Dict[str, List[float]] = {}
        #: (seq, kind, id) -- kind is "chunk", "gone" or "page".
        self.log: Deque[Tuple[int, str, str]] = deque(maxlen=LOG_CAP)
        self.queue: Dict[str, Optional[float]] = {}
        self.queue_lock = threading.Lock()
        #: G-13: what a drain costs (moving average, ms), whether the next
        #: drain is wanted at once (a hover), and what the window did.
        self.cost_ms: Optional[float] = None
        self.urgent = False
        self.window_stats: Dict = {"drains": 0, "placed": 0, "waited_ms": 0.0, "windows": 0}
        #: Chunks taken by each recent drain: what the arrivals look like.
        self.recent_sizes: Deque[int] = deque(maxlen=8)
        #: Hovered chunks (`prioritize`) -> until when a drain that finds one
        #: without its vector keeps it, retried, instead of dropping it.
        self.hot: Dict[str, float] = {}
        self.hot_retry: Dict[str, float] = {}
        self.hot_stats = {"kept": 0, "retried": 0, "expired": 0}
        self.wanted = threading.Event()
        self.fitted_chunks = 0
        self.fitted_points = 0
        self.fit_sample = 0
        self.fitting = False
        self.fit_error = ""
        self.fits: List[Dict] = []
        self.batches: Deque[Dict] = deque(maxlen=64)
        self.placed_total = 0
        #: The store's chunk count as of the worker's last growth check.
        self.chunks_now = 0
        self._thread: Optional[threading.Thread] = None
        self._stop = threading.Event()
        #: The sidecar's locks: `work_lock` around every store read (an
        #: ingest may be writing the same rows), `fit_lock` around the fit's
        #: stages (`layout._LAST_FIT` is one shelf shared by every fit).
        self.work_lock = None
        self.fit_lock = None
        #: Called with each batch record, so the sidecar's profile rings see
        #: the stream without this module importing the sidecar.
        self.on_batch: Optional[Callable[[Dict], None]] = None
        self.on_fit: Optional[Callable[[Dict], None]] = None

    # -- the fit ------------------------------------------------------------
    def fit(self, workspace, fresh: bool = False) -> Dict:
        """Fit on a sample of the drawable chunks and place every one of them.

        Runs off the request path. The previous fit (if any) keeps answering
        until the new one has placed every chunk; the swap is one assignment
        under the lock.
        """
        from . import layout as L

        started = time.perf_counter()
        with self.lock:
            if self.fitting:
                return {"skipped": "already fitting"}
            self.fitting = True
        try:
            t = time.perf_counter()
            with (self.work_lock or nullcontext()):
                rows = workspace.store.lead_vectors()
                chunks_at_fit = int(workspace.store.chunk_count())
            ms_read = (time.perf_counter() - t) * 1000
            if len(rows) < 8:
                return {"skipped": "too few chunks", "n": len(rows)}
            cids = [r[0] for r in rows]
            urls = [r[1] for r in rows]
            block = np.asarray([r[2] for r in rows], dtype=np.float32)
            rng = np.random.default_rng(self.seed)
            n = len(rows)
            take = (np.arange(n) if n <= self.sample_cap
                    else np.sort(rng.choice(n, self.sample_cap, replace=False)))
            sample = L._unit_rows(block[take])

            t = time.perf_counter()
            # `_LAST_FIT` is the module's shelf for fitted stages; the fit
            # lock keeps a page fit from interleaving its stages with these.
            with (self.fit_lock or nullcontext()):
                L._LAST_FIT.clear()
                width = int(min(sample.shape[1], max(2, sample.shape[0] - 1),
                                L._LONE_TARGET))
                reduced = L._unit_rows(L._reduce(sample, width, self.seed))
                want = self.dims + 3 + L.material_n()
                coords = L._umap(reduced, dims=want, seed=self.seed,
                                 neighbors=15, min_dist=0.25)
                got = int(coords.shape[1])
                colours = (L._hsv(coords[:, self.dims:want])
                           if got >= want else None)
                coords = L._spread(coords, self.dims)
                coords = L._framed(coords, self.dims)
                projection = L.Projection.of(
                    dims=self.dims, hsv=colours is not None,
                    fitted_n=len(take),
                    fitted_chunks=chunks_at_fit)
            ms_fit = (time.perf_counter() - t) * 1000
            if projection is None:
                self.fit_error = "the fit produced no transformable reducer"
                return {"error": self.fit_error}

            pos: Dict[str, List[float]] = {}
            hsv: Dict[str, List[float]] = {}
            for j, i in enumerate(take):
                pos[cids[i]] = [float(v) for v in coords[j][:self.dims]]
                if colours is not None:
                    hsv[cids[i]] = [float(v) for v in colours[j]]
            t = time.perf_counter()
            rest = np.setdiff1d(np.arange(n), take)
            for lo in range(0, len(rest), 2048):
                idx = rest[lo:lo + 2048]
                where, colour = projection.place(block[idx])
                if where is None:
                    continue
                for j, i in enumerate(idx):
                    pos[cids[i]] = [float(v) for v in where[j][:self.dims]]
                    if colour is not None:
                        hsv[cids[i]] = [float(v) for v in colour[j]]
            ms_transform = (time.perf_counter() - t) * 1000
            # 137(6): the WHOLE placed cloud relaxed once, not only the fit
            # sample -- `_spread` sees `sample_cap` points and the other ~60k
            # are placed by `transform`, so relaxing the sample alone left the
            # served picture exactly as clumped (28.9% of nodes inside half
            # the median gap, before and after, live).
            t = time.perf_counter()
            if pos and not L.PLANT_NO_DECLUMP[0]:
                keys = list(pos)
                arr = np.asarray([pos[c] for c in keys], dtype=np.float32)
                arr, _ = L._declump(arr, self.dims)
                for i, c in enumerate(keys):
                    pos[c] = [float(v) for v in arr[i][:self.dims]]
            ms_declump = (time.perf_counter() - t) * 1000

            by_url: Dict[str, set] = {}
            for cid, url in zip(cids, urls):
                by_url.setdefault(url, set()).add(cid)
            vec = {cid: block[i] for i, cid in enumerate(cids)}
            t = time.perf_counter()
            page_pos, page_hsv = self._pages(projection, by_url, vec)
            ms_pages = (time.perf_counter() - t) * 1000

            with self.lock:
                self.projection = projection
                self.pos, self.hsv, self.vec = pos, hsv, vec
                self.url_of = dict(zip(cids, urls))
                self.by_url = by_url
                self.page_pos, self.page_hsv = page_pos, page_hsv
                self.fitted_chunks = projection.fitted_chunks
                self.fitted_points = n
                self.fit_sample = len(take)
                self.epoch = _next_epoch(self.epoch)
                self.log.clear()
                self.fit_error = ""
            record = {
                "epoch": self.epoch, "chunks": n, "sample": int(len(take)),
                #: Rows are (page, chunk) pairs; a chunk reachable from two
                #: Page rows is one point. This is the denominator for
                #: "every drawable chunk is projected".
                "distinct": len(set(cids)),
                "pages": len(page_pos), "fitted_chunks": self.fitted_chunks,
                "ms_read": round(ms_read, 1), "ms_fit": round(ms_fit, 1),
                "ms_transform": round(ms_transform, 1),
                "ms_declump": round(ms_declump, 1),
                "ms_pages": round(ms_pages, 1),
                "ms": round((time.perf_counter() - started) * 1000, 1),
                "at": round(time.time(), 3),
            }
            self.fits.append(record)
            del self.fits[:-8]
            record["saved"] = self.save(workspace)
            if self.on_fit:
                try:
                    self.on_fit(record)
                except Exception:                   # noqa: BLE001
                    pass
            return record
        except Exception as exc:                    # noqa: BLE001
            self.fit_error = "%s: %s" % (type(exc).__name__, exc)
            return {"error": self.fit_error}
        finally:
            with self.lock:
                self.fitting = False

    def _pages(self, projection, by_url, vec):
        """Each page at the transform of its chunks' mean vector."""
        urls = [u for u, cs in by_url.items() if cs]
        if not urls:
            return {}, {}
        means = np.asarray([_unit(np.mean([vec[c] for c in by_url[u]], axis=0))
                            for u in urls], dtype=np.float32)
        where, colour = projection.place(means)
        if where is None:
            return {}, {}
        pos = {u: [float(v) for v in where[i][:self.dims]]
               for i, u in enumerate(urls)}
        hsv = ({u: [float(v) for v in colour[i]] for i, u in enumerate(urls)}
               if colour is not None else {})
        return pos, hsv

    # -- the stream ---------------------------------------------------------
    def enqueue(self, cids: Iterable[str]) -> int:
        """Queue chunks whose vector or existence may have changed."""
        added = 0
        now = time.monotonic()
        with self.queue_lock:
            for cid in cids:
                if cid and cid not in self.queue:
                    self.queue[cid] = now
                    added += 1
        if added:
            self.wanted.set()
        return added

    def prioritize(self, cids: Iterable[str]) -> int:
        """Queue these chunks at the FRONT (`G-80`, hover-first): the next
        batch transforms them before anything that was waiting."""
        wanted = [c for c in dict.fromkeys(cids) if c]
        if not wanted:
            return 0
        now = time.monotonic()
        with self.queue_lock:
            rest = {c: t for c, t in self.queue.items() if c not in set(wanted)}
            self.queue = {**{c: self.queue.get(c) or now for c in wanted}, **rest}
            # A hover is waiting on these: no batching window.
            self.urgent = True
            mono = time.monotonic()
            until = mono + HOT_RETRY_S
            if len(self.hot) > 256:
                self.hot = {c: t for c, t in self.hot.items() if t > mono}
            for c in wanted:
                self.hot[c] = until
        self.wanted.set()
        return len(wanted)

    def enqueue_page(self, url: str, cids: Iterable[str]) -> int:
        """Queue a page's current chunks AND any this projector still holds
        for it that the page no longer has -- they are gone, and nothing else
        will say so."""
        now = set(cids)
        with self.lock:
            held = set(self.by_url.get(url) or ())
        return self.enqueue(list(now | held))

    def _take_batch(self) -> List[str]:
        """The next batch off the queue, each item's wait noted (G-13)."""
        now = time.monotonic()
        with self.queue_lock:
            batch = list(self.queue)[:BATCH]
            self.window_stats["batched"] = self.window_stats.get("batched", 0) + len(batch)
            if batch:
                self.recent_sizes.append(len(batch))
            for cid in batch:
                t = self.queue.pop(cid, None)
                if t:
                    w = self.window_stats.setdefault("waits_ms", [])
                    w.append(round((now - t) * 1000, 1))
                    self.window_stats["waits_seen"] = self.window_stats.get("waits_seen", 0) + 1
                    if len(w) > 2000:
                        del w[:1000]
        return batch

    def batching_status(self) -> Dict:
        """The G-13 window: what a drain costs, the window it sets, and how
        long queued chunks waited for their drain."""
        ws = self.window_stats
        waits = sorted(ws.get("waits_ms") or [])
        q = lambda p: waits[min(len(waits) - 1, int(p * len(waits)))] if waits else None  # noqa: E731
        return {"cost_ms": self.cost_ms, "window_ms": round(self.batch_window_s() * 1000, 1),
                "fixed": bool(PLANT_FIXED_BATCH[0]), "drains": ws["drains"], "placed": ws["placed"],
                "adaptive": bool(ADAPTIVE_WINDOW[0]), "trickling": self.trickling(),
                "recent_sizes": list(self.recent_sizes),
                "hot": dict(self.hot_stats),
                # A re-cluster's re-queue (sidecar `_project_regrouped`): what
                # it queued against the page's whole chunk set.
                "regroups": ws.get("regroups", 0), "regroup_queued": ws.get("regroup_queued", 0),
                "regroup_page_chunks": ws.get("regroup_page_chunks", 0),
                "per_drain": round(ws["placed"] / ws["drains"], 2) if ws["drains"] else None,
                "batched": ws.get("batched", 0),
                "chunks_per_drain": round(ws.get("batched", 0) / ws["drains"], 2) if ws["drains"] else None,
                "windows": ws["windows"], "waited_ms": ws["waited_ms"],
                "wait_p50_ms": q(0.5), "wait_p95_ms": q(0.95), "waits": len(waits),
                "waits_seen": ws.get("waits_seen", 0), "waits_tail": (ws.get("waits_ms") or [])[-1500:]}

    def batch_window_s(self) -> float:
        """How long a woken queue waits for company: what a drain has been
        costing (G-13, the verbatim: "batched in a queue at a latency that
        adapts to match the time scaling of the umap updates"). Cheap
        updates go at once; dear ones gather what arrives meanwhile, so
        their fixed cost is paid once for more chunks."""
        if not ADAPTIVE_WINDOW[0] or PLANT_FIXED_BATCH[0] or not self.cost_ms:
            return 0.0
        if not PLANT_WINDOW_ALWAYS[0] and not self.trickling():
            return 0.0
        return min(self.cost_ms / 1000.0, WINDOW_CAP_S)

    def trickling(self) -> bool:
        """The queue is being fed a few chunks at a time: the recent drains
        averaged fewer than `TRICKLE` each. Waiting can only gather company
        when company is arriving one by one."""
        sizes = list(self.recent_sizes)
        return len(sizes) >= 3 and sum(sizes) / len(sizes) < TRICKLE

    def drain(self, workspace) -> Optional[Dict]:
        """Transform one batch from the queue into the fit."""
        if not self.queue:
            return None
        batch = self._take_batch()
        projection = self.projection
        if projection is None:
            # Nothing to place into yet; they wait for the first fit, which
            # places every chunk anyway.
            return None
        started = time.perf_counter()
        t = time.perf_counter()
        read = workspace.store.chunks_for_placement(batch)
        ms_read = (time.perf_counter() - t) * 1000
        keep, gone, waiting = [], [], []
        for cid, chunk, vector in read:
            if chunk is None or chunk.redundant or (
                    chunk.group_of and chunk.group_of != cid) or cid in self.not_drawable or not _projectable(chunk.url):
                gone.append((cid, chunk.url if chunk is not None else None))
            elif not vector or not any(vector):
                waiting.append(cid)
                # A HOVERED chunk is kept and retried (G-80, 2026-10-30). The
                # drain a hover asks for at once can read the chunk a moment
                # before the embedder's vector is committed -- the embedder
                # had already handed it over, so nothing queued it again, and
                # the hovered chunk reached the graph LAST (8.6 s, against
                # 1.1 s with no hover-first at all). Planted
                # `PLANT_DROP_HOT_WAITING`: dropped like any other.
                until = self.hot.get(cid)
                if until and time.monotonic() < until and not PLANT_DROP_HOT_WAITING[0]:
                    self.hot_retry[cid] = time.monotonic() + HOT_RETRY_EVERY_S
                    self.hot_stats["kept"] += 1
            else:
                v = np.asarray(vector, dtype=np.float32)
                old = self.vec.get(cid)
                if (not PLANT_REPLACE_UNCHANGED[0] and old is not None and cid in self.pos
                        and self.url_of.get(cid) == chunk.url and old.shape == v.shape and np.array_equal(old, v)):
                    self.unchanged_skipped += 1      # placed, unchanged: stays (see PageProjector.drain)
                    continue
                keep.append((cid, chunk.url, v))
        ms_transform = 0.0
        where = colour = None
        if keep:
            t = time.perf_counter()
            where, colour = projection.place(
                np.asarray([k[2] for k in keep], dtype=np.float32))
            ms_transform = (time.perf_counter() - t) * 1000
        pages = set()
        with self.lock:
            if projection is not self.projection:
                # A refit landed while this batch was in flight: its
                # coordinates are in the old frame. Requeue rather than mix.
                self.enqueue(batch)
                return None
            for cid, url in gone:
                # The reconcile's mark is spent once acted on: a content
                # address stored again later is drawable again.
                self.not_drawable.discard(cid)
                if cid in self.pos:
                    self.pos.pop(cid, None)
                    self.hsv.pop(cid, None)
                    self.vec.pop(cid, None)
                    was = self.url_of.pop(cid, url)
                    if was:
                        self.by_url.get(was, set()).discard(cid)
                        pages.add(was)
                    self.seq += 1
                    self.log.append((self.seq, "gone", cid))
            if where is not None:
                for i, (cid, url, v) in enumerate(keep):
                    self.pos[cid] = [float(x) for x in where[i][:self.dims]]
                    if colour is not None:
                        self.hsv[cid] = [float(x) for x in colour[i]] + _spec_slots(v)
                    self.vec[cid] = v
                    self.url_of[cid] = url
                    self.by_url.setdefault(url, set()).add(cid)
                    pages.add(url)
                    self.seq += 1
                    self.log.append((self.seq, "chunk", cid))
                self.placed_total += len(keep)
            if pages:
                live = {u: cs for u, cs in self.by_url.items()
                        if u in pages and cs}
                pp, ph = self._pages(projection, live, self.vec)
                for u in pages:
                    if u in pp:
                        self.page_pos[u] = self._anchored(u, pp[u])
                        if u in ph:
                            self.page_hsv[u] = ph[u]
                    elif not self.by_url.get(u):
                        self.page_pos.pop(u, None)
                        self.page_hsv.pop(u, None)
                    self.seq += 1
                    self.log.append((self.seq, "page", u))
        record = {
            "batch": len(batch), "placed": len(keep), "gone": len(gone),
            "waiting": len(waiting), "pages": len(pages),
            "ms_read": round(ms_read, 1), "ms_transform": round(ms_transform, 1),
            "ms": round((time.perf_counter() - started) * 1000, 1),
            "queue_after": len(self.queue), "seq": self.seq, "epoch": self.epoch,
            "at": round(time.time(), 3),
        }
        self.batches.append(record)
        if self.on_batch:
            try:
                self.on_batch(record)
            except Exception:                       # noqa: BLE001
                pass
        return record

    #: Latent refits made because the kept fit is in the wrong scope.
    scope_switches = 0

    def scope_switch_due(self) -> bool:
        """True when the fit held is not in the scope this process wants."""
        return False

    def stale(self, workspace) -> bool:
        return bool(self.fitted_chunks) and (
            workspace.store.chunk_count() >= 2 * self.fitted_chunks)

    #: Seconds without chunk diffs before the app counts as latent, and the
    #: growth since the global fit at which a latent app refits.
    #: The Verifier's own test sidecar shortens the window
    #: (`DOMVEC_LATENT_S`) so `G-129`'s live check waits seconds, not minutes;
    #: the reader's sidecar is started without it.
    LATENT_S = float(os.environ.get("DOMVEC_LATENT_S") or 120.0)
    LATENT_GROWTH = 1.25

    def start(self, workspace, *, work_lock=None, fit_lock=None) -> None:
        """The worker: fit once, then drain the queue; refit at 2x growth."""
        if self._thread is not None:
            return
        self.work_lock, self.fit_lock = work_lock, fit_lock

        def run():
            # A kept fit comes back in seconds and is reconciled against the
            # store; only a missing or unreadable one is refitted.
            if not self.load(workspace):
                self.fit(workspace)
            if hasattr(self, "_load_local"):
                try:
                    self.local_stats["loaded"] = self._load_local(workspace)
                except Exception:                   # noqa: BLE001
                    pass
            checked = 0.0
            while not self._stop.is_set():
                # A hovered chunk awaiting a retry wakes the loop when it is due.
                nxt = min(self.hot_retry.values()) - time.monotonic() if self.hot_retry else 1.0
                self.wanted.wait(timeout=max(0.02, min(1.0, nxt)))
                self.wanted.clear()
                # The batching window (G-13): a small queue waits, from its
                # OLDEST item, as long as a drain has been costing -- unless a
                # hover asked for these chunks.
                window = self.batch_window_s()
                small = len(self.queue) < (BATCH if PLANT_WINDOW_ALWAYS[0] else TRICKLE)
                if window > 0 and self.queue and not self.urgent and small:
                    with self.queue_lock:
                        oldest = min((t for t in self.queue.values() if t), default=time.monotonic())
                    rest = oldest + window - time.monotonic()
                    if rest > 0:
                        self._stop.wait(rest)
                        self.window_stats["windows"] += 1
                        self.window_stats["waited_ms"] = round(self.window_stats["waited_ms"] + rest * 1000, 1)
                self.urgent = False
                # Hovered chunks a drain found waiting for their vector, due.
                if self.hot_retry:
                    now_m = time.monotonic()
                    due = [c for c, t in list(self.hot_retry.items()) if t <= now_m]
                    for c in due:
                        self.hot_retry.pop(c, None)
                        if self.hot.get(c, 0) > now_m:
                            self.enqueue([c])
                            self.hot_stats["retried"] += 1
                        else:
                            self.hot_stats["expired"] += 1

                # The drain only READS -- chunk rows and vectors, on the store's
                # own read connection -- and with the semantic centroid it
                # touches no shared in-memory index a capture mutates. So it
                # does not wait out a capture's write (2026-10-10: "ensure
                # everything is processing async"): it took the work lock and
                # every placement queued behind the store write in progress.
                lockfree = (getattr(self, "centroid", "") == "semantic"
                            and getattr(workspace.store, "_read_conn", None) is not None
                            and not self.plant_drain_locks)
                while self.queue and not self._stop.is_set():
                    try:
                        with (nullcontext() if lockfree else (self.work_lock or nullcontext())):
                            got = self.drain(workspace)
                    except Exception:               # noqa: BLE001
                        break
                    if got is None:
                        break
                    self.last_drain_at = time.monotonic()
                    ms = float(got.get("ms") or 0.0)
                    self.cost_ms = round(ms if self.cost_ms is None else 0.7 * self.cost_ms + 0.3 * ms, 2)
                    self.window_stats["drains"] += 1
                    self.window_stats["placed"] += int(got.get("placed") or 0)
                    if got.get("placed") or got.get("gone"):
                        self.mark_dirty()
                    # Let a waiting request in between batches. Releasing the
                    # work lock and taking it straight back starves every
                    # request thread -- Python's locks are not FIFO: a 5,132-
                    # chunk backlog after a restart held /pages past 30 s and
                    # every hover's placement with it, so the camera stopped
                    # flying to hovered chunks (2026-10-10).
                    time.sleep(0.02)
                # G-270: held but no longer drawable (a copy, a retired or
                # page-less chunk) -- reconciled every few minutes while idle,
                # reported gone by the drain. Planted PLANT_NO_RECONCILE.
                if (not PLANT_NO_RECONCILE[0] and not self.fitting and not self.queue
                        and time.monotonic() - self.reconciled_at > self.RECONCILE_S):
                    self.reconciled_at = time.monotonic()
                    try:
                        self.reconcile_drawable(workspace)
                    except Exception:               # noqa: BLE001
                        pass
                try:
                    self.save_if_dirty(workspace)
                except Exception:                   # noqa: BLE001
                    pass
                if time.monotonic() - checked > 5.0:
                    checked = time.monotonic()
                    try:
                        with (self.work_lock or nullcontext()):
                            self.chunks_now = int(workspace.store.chunk_count())
                            due = self.projection is None or (
                                bool(self.fitted_chunks)
                                and self.chunks_now >= 2 * self.fitted_chunks)
                            # LATENT: no chunk diffs for a while, and the
                            # corpus has grown since the global fit -- refit
                            # now, while nothing streams, rather than wait for
                            # 2x (2026-10-10: "ensure that we still run global
                            # umapping when there is latent activity in the
                            # app that doesn't stream new chunk diffs").
                            if not due and latent_refit_due(
                                    time.monotonic() - self.last_drain_at, len(self.queue),
                                    self.chunks_now, self.fitted_chunks,
                                    self.LATENT_S, self.LATENT_GROWTH):
                                due = True
                                self.latent_refits += 1
                            # A kept fit made in another scope than this
                            # process wants (the default became global on
                            # 2026-10-25; a stored page fit would otherwise
                            # hold until the corpus grew 25%): refit once,
                            # latent, the same as growth would.
                            if (not due and self.scope_switch_due()
                                    and not self.queue
                                    and time.monotonic() - self.last_drain_at >= self.LATENT_S):
                                due = True
                                self.scope_switches += 1
                    except Exception:               # noqa: BLE001
                        due = False
                    if due and not self.fitting:
                        # Off this thread, so the stream keeps draining into
                        # the old fit while the new one is made.
                        threading.Thread(target=self.fit, args=(workspace,),
                                         name="domvec-refit",
                                         daemon=True).start()

        self._thread = threading.Thread(target=run, name="domvec-projector",
                                        daemon=True)
        self._thread.start()

    # -- persistence ----------------------------------------------------------
    #: Written beside the store. A pickle, because the UMAP model is a
    #: Python object with fitted numba state and has no other serialisation;
    #: it is read back only by this process's own code, from the workspace's
    #: own directory.
    FILE = "projector.pkl"

    def _file(self, workspace):
        from pathlib import Path
        base = getattr(workspace, "path", None)
        return Path(base) / self.FILE if base else None

    def save(self, workspace) -> bool:
        import pickle
        path = self._file(workspace)
        if path is None:
            return False
        with self.lock:
            state = {"version": 1, "dims": self.dims, "projection": self.projection,
                     "pos": self.pos, "hsv": self.hsv, "url_of": self.url_of,
                     "vec": self.vec, "page_pos": self.page_pos,
                     "page_hsv": self.page_hsv, "fitted_chunks": self.fitted_chunks,
                     "fitted_points": self.fitted_points,
                     "fit_sample": self.fit_sample, "epoch": self.epoch,
                     "fits": self.fits}
        try:
            tmp = path.with_suffix(".tmp")
            with open(tmp, "wb") as fh:
                pickle.dump(state, fh, protocol=pickle.HIGHEST_PROTOCOL)
            tmp.replace(path)
            return True
        except Exception as exc:                    # noqa: BLE001
            self.fit_error = "save failed: %s: %s" % (type(exc).__name__, exc)
            return False

    #: The online state kept across a restart (2026-11-15). Measured live: a
    #: sidecar restart moved 1,012 of 1,039 pages (median 38 units, p90 83,
    #: max 333; a link is ~62), against 0 of 1,039 over two idle minutes with
    #: no restart. `projector.pkl` was written by full fits only, so a restart
    #: reloaded a fit weeks old, queued every page changed since (59,261
    #: positions) and re-trained them online in a new order, each update
    #: sampling its own landmarks. Saved instead once the online work has
    #: been quiet `SAVE_QUIET_S`, at most every `SAVE_MIN_S`.
    SAVE_QUIET_S = 20.0
    SAVE_MIN_S = 120.0
    _dirty_at = 0.0
    _saved_at = 0.0
    save_stats: Dict = {}

    def mark_dirty(self) -> None:
        self._dirty_at = time.monotonic()

    def save_if_dirty(self, workspace, force: bool = False) -> bool:
        """Persist the projector once its online work has gone quiet."""
        if PLANT_NO_ONLINE_SAVE[0] or not self._dirty_at:
            return False
        now = time.monotonic()
        if not force and (self.fitting or self.queue or getattr(self, "_pending_online", None)
                          or now - self._dirty_at < self.SAVE_QUIET_S
                          or now - self._saved_at < self.SAVE_MIN_S):
            return False
        dirty = self._dirty_at
        t = time.perf_counter()
        ok = self.save(workspace)
        self._saved_at = time.monotonic()
        if ok and self._dirty_at == dirty:
            self._dirty_at = 0.0
        self.save_stats = {"ok": ok, "ms": round((time.perf_counter() - t) * 1000, 1),
                           "at": round(time.time(), 3), "pages": len(getattr(self, "page_pos", {}) or {})}
        return ok

    #: Seconds between idle reconciles of held vs drawable (G-270).
    RECONCILE_S = 180.0
    reconciled_at = 0.0
    reconcile_stats: Dict = {}

    def reconcile_drawable(self, workspace) -> int:
        """Queue every held chunk the store no longer counts as drawable;
        the drain reports them gone. Returns how many."""
        rows = workspace.store.lead_vectors()
        now = {c for c, _u, _v in rows}
        with self.lock:
            stale = [c for c in self.pos if c not in now]
        if stale:
            self.not_drawable.update(stale)
            self.enqueue(stale)
        self.reconcile_stats = {"at": round(time.time(), 3), "held": len(self.pos), "drawable": len(now), "queued_gone": len(stale)}
        return len(stale)

    def load(self, workspace) -> bool:
        """Restore a kept fit and reconcile it against the store, O(delta).

        Every drawable chunk whose vector differs from the one its position
        was made from -- or that the kept fit never saw -- is queued for the
        stream; every one the store no longer has is queued too, and the
        drain reports it gone. Nothing already placed moves.
        """
        import pickle
        path = self._file(workspace)
        if path is None or not path.exists():
            return False
        started = time.perf_counter()
        try:
            with open(path, "rb") as fh:
                state = pickle.load(fh)
            if state.get("version") != 1 or state.get("dims") != self.dims                     or state.get("projection") is None:
                return False
        except Exception as exc:                    # noqa: BLE001
            self.fit_error = "load failed: %s: %s" % (type(exc).__name__, exc)
            return False
        ms_load = (time.perf_counter() - started) * 1000
        with self.lock:
            self.projection = state["projection"]
            self.pos, self.hsv = state["pos"], _migrate_hsv(state["hsv"])
            self.url_of, self.vec = state["url_of"], state["vec"]
            self.by_url = {}
            for cid, url in self.url_of.items():
                self.by_url.setdefault(url, set()).add(cid)
            self.page_pos, self.page_hsv = state["page_pos"], state["page_hsv"]
            self.fitted_chunks = state["fitted_chunks"]
            self.fitted_points = state["fitted_points"]
            self.fit_sample = state["fit_sample"]
            # A new number, so a pane from before this process reloads.
            self.epoch = _next_epoch(int(state["epoch"]))
            self.fits = list(state.get("fits") or [])
            self.log.clear()
        t = time.perf_counter()
        # A read, on the store's read connection: no work lock (it held every
        # capture for 16.7 s at start, 2026-10-29).
        rows = workspace.store.lead_vectors()
        now = {}
        changed = []
        for cid, url, vector in rows:
            now[cid] = url
            kept = self.vec.get(cid)
            if kept is None or self.url_of.get(cid) != url or not np.allclose(
                    kept, np.asarray(vector, dtype=np.float32), atol=1e-5):
                changed.append(cid)
        gone = [c for c in self.pos if c not in now]
        self.enqueue(changed + gone)
        record = {"epoch": self.epoch, "loaded": True,
                  "chunks": len(rows), "distinct": len(now),
                  "changed": len(changed), "gone": len(gone),
                  "ms_load": round(ms_load, 1),
                  "ms_reconcile": round((time.perf_counter() - t) * 1000, 1),
                  "fitted_chunks": self.fitted_chunks, "sample": self.fit_sample,
                  "at": round(time.time(), 3)}
        self.fits.append(record)
        if self.on_fit:
            try:
                self.on_fit(record)
            except Exception:                       # noqa: BLE001
                pass
        return True

    def stop(self) -> None:
        self._stop.set()
        self.wanted.set()

    # -- reading ------------------------------------------------------------
    def status(self, workspace=None, url: str = "") -> Dict:
        total = None
        if workspace is not None:
            try:
                total = int(workspace.store.chunk_count())
            except Exception:                       # noqa: BLE001
                total = None
        last = self.batches[-1] if self.batches else None
        out = {
            "epoch": self.epoch, "seq": self.seq,
            "fitted": self.projection is not None,
            "fitting": self.fitting, "fit_error": self.fit_error,
            "fitted_chunks": self.fitted_chunks,
            "fit_sample": self.fit_sample,
            "chunks_now": total,
            "growth": (round(total / self.fitted_chunks, 3)
                       if total and self.fitted_chunks else None),
            "refit_at": 2 * self.fitted_chunks if self.fitted_chunks else None,
            "projected": len(self.pos), "pages": len(self.page_pos),
            "queue": len(self.queue), "placed_total": self.placed_total,
            "last_batch": last, "last_fit": self.fits[-1] if self.fits else None,
            "latent_refits": self.latent_refits, "scope_switches": self.scope_switches,
            "latent_s": round(time.monotonic() - self.last_drain_at, 1),
            "latent_window_s": self.LATENT_S,
            "latent_refit_at": (round(self.LATENT_GROWTH * self.fitted_chunks)
                                if self.fitted_chunks else None),
            "batching": self.batching_status(),
        }
        if hasattr(self, "local"):
            out["local"] = {"fitted_urls": len(self.local), "pending": len(self.local_pending),
                            **{k: v for k, v in self.local_stats.items()}}
        if url:
            out["page"] = {"url": url,
                           "projected": len(self.by_url.get(url) or ()),
                           "pos": self.page_pos.get(url)}
        return out

    def brief(self) -> Dict:
        """The state a pane polls with every delta: no store query."""
        return {"epoch": self.epoch, "fitting": self.fitting,
                "fitted_chunks": self.fitted_chunks,
                "fit_sample": self.fit_sample,
                "refit_at": 2 * self.fitted_chunks if self.fitted_chunks else None,
                "chunks_now": self.chunks_now,
                "projected": len(self.pos), "queue": len(self.queue),
                "placed_total": self.placed_total}

    def delta(self, since: int, epoch: int) -> Dict:
        """What changed after `since`, or `reload` when that cannot be said."""
        with self.lock:
            if epoch != self.epoch:
                return {"epoch": self.epoch, "seq": self.seq, "reload": True,
                        "status": self.brief()}
            if self.log and since < self.log[0][0] - 1:
                return {"epoch": self.epoch, "seq": self.seq, "reload": True,
                        "status": self.brief()}
            chunks, gone, pages = {}, set(), set()
            for seq, kind, key in self.log:
                if seq <= since:
                    continue
                if kind == "chunk":
                    chunks[key] = None
                    gone.discard(key)
                elif kind == "gone":
                    gone.add(key)
                    chunks.pop(key, None)
                else:
                    pages.add(key)
            return {
                "epoch": self.epoch, "seq": self.seq, "reload": False,
                "status": self.brief(),
                "chunks": {c: {"pos": self.pos[c], "hsv": self.hsv.get(c),
                               "url": self.url_of.get(c)}
                           for c in chunks if c in self.pos},
                "gone": sorted(gone),
                "pages": {u: {"pos": self.page_pos.get(u),
                              "hsv": self.page_hsv.get(u),
                              "projected": len(self.by_url.get(u) or ())}
                          for u in pages},
            }

    def neighbourhoods_kept(self, sample: int = 2000, k: int = 8,
                            seed: int = 0) -> Dict:
        """How much of each chunk's k-NN in the ENCODER's space survives in
        the drawn 3D space -- the measure the old local layout was justified
        by (0.078 kept, random 0.030, for chunks transformed into the
        page-mean fit). Computed on a sample, with its own random baseline.
        """
        with self.lock:
            cids = [c for c in self.pos if c in self.vec]
            if len(cids) <= k + 1:
                return {"n": len(cids)}
            V = np.asarray([self.vec[c] for c in cids], dtype=np.float32)
            X = np.asarray([self.pos[c] for c in cids], dtype=np.float32)
        V /= np.maximum(np.linalg.norm(V, axis=1, keepdims=True), 1e-9)
        rng = np.random.default_rng(seed)
        pick = rng.choice(len(cids), min(sample, len(cids)), replace=False)
        kept = []
        for i in pick:
            sim = V @ V[i]
            sim[i] = -np.inf
            near_v = set(np.argpartition(-sim, k)[:k])
            d = np.linalg.norm(X - X[i], axis=1)
            d[i] = np.inf
            near_x = set(np.argpartition(d, k)[:k])
            kept.append(len(near_v & near_x) / k)
        return {"n": len(cids), "sample": int(len(pick)), "k": k,
                "kept": round(float(np.mean(kept)), 4),
                "random": round(k / (len(cids) - 1), 5)}

    def page_frame(self, seed: int = 2) -> Dict:
        """`G-2`: are pages and chunks ONE fit? Read in the model's own
        coordinates, not the drawn ones -- `pos` puts each chunk at its page
        by construction (`_place_chunks`), so a drawn page sits at its
        chunks' centroid whatever the fit. `raw_pos` is each chunk's own
        transform through the model the page rows were trained in.

        For every page with >= 3 raw chunks: the rank of its own chunks' raw
        centroid among all pages' raw centroids by distance from the page's
        fitted position (1 = its own is nearest). Null arm, same numbers:
        page positions shuffled among pages. Two frames (pages fitted, chunks
        transformed apart) put 36% of chunks nearest their page (2026-09-27).
        """
        with self.lock:
            by: Dict[str, List[List[float]]] = {}
            for c, xyz in (getattr(self, "raw_pos", None) or {}).items():
                u = self.url_of.get(c)
                if u in self.page_pos:
                    by.setdefault(u, []).append(xyz[:self.dims])
            pages = sorted(u for u, xs in by.items() if len(xs) >= 3)
            P = np.asarray([self.page_pos[u][:self.dims] for u in pages], dtype=np.float64)
        if len(pages) < 3:
            return {"pages": len(pages)}
        C = np.asarray([np.mean(by[u], axis=0) for u in pages], dtype=np.float64)

        def ranks(Q):
            r = []
            for i in range(len(pages)):
                d = np.linalg.norm(C - Q[i], axis=1)
                r.append(int((d < d[i]).sum()) + 1)
            r = np.asarray(r)
            return {"own_rank_p50": int(np.median(r)), "own_rank_p90": int(np.percentile(r, 90)),
                    "rank_1": round(float((r == 1).mean()), 3), "top_5": round(float((r <= 5).mean()), 3)}
        spread = float(np.sqrt(((C - C.mean(0)) ** 2).sum(1).mean()))
        gap = np.linalg.norm(P - C, axis=1)
        return {"pages": len(pages), "raw_chunks": int(sum(len(by[u]) for u in pages)),
                "fit": ranks(P),
                "null_shuffled": ranks(P[np.random.default_rng(seed).permutation(len(pages))]),
                "page_to_own_centroid_p50": round(float(np.median(gap)) / max(spread, 1e-9), 4),
                "centroid_cloud_rms": round(spread, 3)}

    def chunk_pos(self, cid: str) -> Optional[List[float]]:
        return self.pos.get(cid)

    def page_at(self, url: str) -> Optional[List[float]]:
        return self.page_pos.get(url)

    def _anchored(self, url: str, xyz):
        """A page's place, kept among its own chunks (2026-12-05).

        A page vector is an aggregate of its chunks' vectors, and the fit can
        throw an aggregate well outside where any of them land: a re-visited
        forum page was placed 5,900 units from a cloud 70 across, and since
        the frame must keep every node on screen (G-5) the whole world drew
        as specks. A page projected farther from its chunks' centroid than
        three times their spread (or 10 units, when they are tight) is placed
        at that centroid. Caller holds the lock. Planted PLANT_PAGE_ANYWHERE.
        """
        if PLANT_PAGE_ANYWHERE[0]:
            return xyz
        pts = [self.pos[c][:self.dims] for c in (self.by_url.get(url) or ()) if c in self.pos]
        if len(pts) < 2:
            return xyz
        P = np.asarray(pts, dtype=np.float64)
        c = P.mean(axis=0)
        spread = float(np.sqrt(((P - c) ** 2).sum(axis=1).mean()))
        if float(np.linalg.norm(np.asarray(xyz[:self.dims], dtype=np.float64) - c)) <= max(10.0, 3.0 * spread):
            return xyz
        self.anchored_pages = getattr(self, "anchored_pages", 0) + 1
        return [float(v) for v in c]


# ---------------------------------------------------------------------------
# Addendum VII: UMAP over one centroid per PAGE.
# ---------------------------------------------------------------------------

def _default_engine() -> str:
    """"parametric" where torch sees a CUDA device, else "umap".
    DOMVEC_PAGE_ENGINE overrides."""
    import os
    forced = os.environ.get("DOMVEC_PAGE_ENGINE", "")
    if forced in ("parametric", "umap"):
        return forced
    try:
        import torch
        return "parametric" if torch.cuda.is_available() else "umap"
    except Exception:                               # noqa: BLE001
        return "umap"


class PageProjector(ChunkProjector):
    """UMAP over each page's centroid, streamed and refitted like the chunks'.

    **Why pages, again.** Addendum V fitted every chunk (14,382 points, 40 s
    of fit plus 34 s of transform) and drew each at its own position, so a
    page's chunks were scattered across the cloud -- 43.4% nearer their own
    page than any other. Addendum VII keeps UMAP for what it is good at here,
    placing PAGES by what they mean, and gives the inside of a page to the
    force-directed patricia tree instead.

    **The centroid** (`centroid=`):

    * ``"triple"`` -- the retrieval mechanism's own three signals: each
      chunk's quantized embedding and its frequency (tf-idf) row, weighted by
      the chunk's PageRank, averaged over the page; the frequency centroid is
      reduced by an SVD fitted on the pages, and the two halves are unit-
      normalised and concatenated.
    * ``"semantic"`` -- the plain mean of the quantized embeddings.

    Both are computed and timed at every fit, whichever one is drawn, so the
    choice rests on measured milliseconds rather than on a guess.

    The stream is the chunk projector's: a changed chunk re-derives only its
    PAGE's centroid and transforms that one point into the fit.
    """

    def __init__(self, dims: int = 3, *, centroid: str = "triple",
                 seed: int = 0, engine: str = "", umap_scope: str = "") -> None:
        super().__init__(dims, sample_cap=10 ** 9, seed=seed)
        import os
        #: "global" -- ONE model over every chunk and page centroid (`G-2`),
        #: a page's diff retrains only that page's rows; "auto" -- the scope
        #: chosen by what an update costs (G-106), which on this store is
        #: page centroids alone. Global by default since 2026-10-25, measured
        #: live on 1,301 pages / 98,959 chunks, both arms refitted fresh:
        #: a 193-chunk page trained in 1.63 s (pages: 12.2 s, and its chunks
        #: only transformed), 8-NN kept 0.132 either way, first fit 56 s
        #: (pages: 25 s). Only the parametric engine can take it.
        self.umap_scope = (umap_scope or os.environ.get("DOMVEC_UMAP_SCOPE", "global")).strip().lower()
        self.rows = _RowMap()
        self.centroid = centroid if centroid in ("triple", "semantic") else "triple"
        #: "parametric" -- the online GPU model (`pumap.py`): a refit trains on
        #: the NEW pages only, earlier ones held where they were. "umap" --
        #: umap-learn, refitted whole. Default: parametric when CUDA is here.
        self.engine = engine or _default_engine()
        self.pumap = None
        #: Pages the online model has been TRAINED on (not just transformed).
        self.trained: set = set()
        self._pending_online: set = set()
        self._online_asked = 0.0
        self._online_thread = None
        self.online_updates: List[Dict] = []
        self.svd_f = None
        self.page_vec: Dict[str, np.ndarray] = {}
        #: Each chunk's true UMAP coordinates through the page fit, and each
        #: page's drawing scale (see `_place_chunks`).
        self.raw_pos: Dict[str, List[float]] = {}
        self.page_scale: Dict[str, float] = {}
        self.centroid_ms: Dict[str, float] = {}
        #: G-106: what the online model TRAINS on -- "chunks" (every chunk's
        #: vector, and the page centroids) or "pages" (centroids only) --
        #: decided per fit from what an update costs on this GPU
        #: (`refitscope`). Drawing does not change with it.
        from .refitscope import RefitCost
        self.scope = "pages"
        self.scope_record: Dict = {}
        self.refit_cost = RefitCost()
        #: Chunks the online model has been trained on (chunk scope only).
        self.trained_chunks: set = set()
        #: Per-url LOCAL fits (2026-10-10, PLUGIN_GOAL 47-49): a UMAP over one
        #: url's own chunks, centred, p90 radius 1, persisted beside the store.
        #: It decides how a page's chunks sit relative to each other; the page
        #: fit decides where the page is. `_local_positions` measured why on
        #: RFC 9110 (300 chunks, 10-NN kept): a fit on the page's own chunks
        #: 0.507, a transform into the page-level fit 0.086, random 0.035 --
        #: and the shipped path was the 0.086 one.
        self.local: Dict[str, Dict] = {}
        self.local_pending: set = set()
        self.local_stats: Dict = {"fits": 0, "knn_placed": 0, "last": None, "errors": 0}
        self._local_thread = None
        self._local_workspace_path = None
        #: Planted by the local-fit check: every chunk placed by the page fit's
        #: transform, as before.
        self.plant_no_local = False

    FILE = "page_projector.pkl"
    #: What one online update may cost before the scope falls back to pages.
    SCOPE_BUDGET_MS = 5000.0
    #: Read by `layout` to pick the tree path over the chunk-position path.
    kind = "page"

    # -- the centroids ------------------------------------------------------
    def _signals(self, workspace):
        """PageRank per chunk and the tf-idf matrix, from the query index."""
        try:
            index = workspace.index
            ranks = np.asarray(index.ranks, dtype=np.float64)
            tfidf = workspace.freq.tfidf()
            return ranks, tfidf, workspace.freq
        except Exception:                            # noqa: BLE001
            return None, None, None

    def _weights(self, cids, ranks, freq):
        rows = [freq.row_of(c) if freq is not None else None for c in cids]
        w = np.array([ranks[r] if (ranks is not None and r is not None
                                   and r < len(ranks)) else 0.0 for r in rows])
        if not np.isfinite(w).all() or w.sum() <= 0:
            w = np.ones(len(cids))
        return w / w.sum(), rows

    def _semantic_centroid(self, cids, vec, w=None):
        block = np.asarray([vec[c] for c in cids], dtype=np.float32)
        c = block.mean(axis=0) if w is None else (w[:, None] * block).sum(axis=0)
        return _unit(c.astype(np.float32))

    def _freq_centroid(self, rows, w, tfidf):
        """The weighted tf-idf centroid, still sparse (1 x vocabulary)."""
        from scipy import sparse
        keep = [(i, r) for i, r in enumerate(rows) if r is not None and r < tfidf.shape[0]]
        if not keep:
            return sparse.csr_matrix((1, tfidf.shape[1]), dtype=np.float32)
        idx = [r for _i, r in keep]
        ww = np.asarray([w[i] for i, _r in keep], dtype=np.float32)
        return sparse.csr_matrix(ww.reshape(1, -1)) @ tfidf[idx]

    def _page_rows(self, workspace, by_url, vec, fit: bool):
        """(urls, features) for these pages, in the configured centroid, and
        how long each kind took. At fit time the frequency SVD is (re)fitted."""
        import time as _t
        from scipy import sparse
        urls = [u for u, cs in by_url.items() if any(c in vec for c in cs)]
        if not urls:
            return [], None
        members = {u: [c for c in by_url[u] if c in vec] for u in urls}
        t = _t.perf_counter()
        semantic = np.asarray([self._semantic_centroid(members[u], vec) for u in urls],
                              dtype=np.float32)
        self.centroid_ms["semantic"] = round((_t.perf_counter() - t) * 1000, 2)
        t = _t.perf_counter()
        # The triple centroid only when it is the one drawn: computing it
        # alongside the semantic one cost ~6 s of every fit (2026-09-27), and
        # the semantic centroid is the one chunks can be transformed through.
        ranks, tfidf, freq = (self._signals(workspace) if self.centroid == "triple"
                              else (None, None, None))
        triple = None
        if tfidf is not None:
            sem_w, freq_rows = [], []
            for u in urls:
                w, rows = self._weights(members[u], ranks, freq)
                sem_w.append(self._semantic_centroid(members[u], vec, w))
                freq_rows.append(self._freq_centroid(rows, w, tfidf))
            F = sparse.vstack(freq_rows).tocsr()
            if fit or self.svd_f is None:
                from sklearn.decomposition import TruncatedSVD
                k = int(max(2, min(64, F.shape[0] - 1, F.shape[1] - 1)))
                self.svd_f = TruncatedSVD(n_components=k, random_state=self.seed).fit(F)
            fr = self.svd_f.transform(F).astype(np.float32)
            fr = np.asarray([_unit(r) for r in fr], dtype=np.float32)
            sw = np.asarray(sem_w, dtype=np.float32)
            triple = np.hstack([sw, fr]) / np.sqrt(2.0)
        self.centroid_ms["triple"] = round((_t.perf_counter() - t) * 1000, 2)
        use = triple if (self.centroid == "triple" and triple is not None) else semantic
        return urls, use

    #: PLUGIN_GOAL 173 (b): dominant input directions removed before the net
    #: (`pumap.ParametricUMAP.debias`). OFF, measured: on the-fit with THIS
    #: model (`analytics.layout_shape --parametric`) a fresh fit of the input as
    #: given is already 2.55:1 against the live 21:1 -- the stick was the
    #: model's incremental history -- and de-biasing 2 directions rounds it to
    #: 1.77:1 but costs 10-NN kept 0.384 -> 0.329 (chunks), 0.604 -> 0.470
    #: (pages). umap-learn kept them (0.410 both); the parametric net does not.
    #: The reader decides; 2 turns it on for the next fresh fit.
    #: 2026-11-22, PLUGIN_GOAL 175 (c): "On" -- two directions removed by
    #: default, accepting the neighbour cost measured above. Planted
    #: `PLANT_NO_DEBIAS`: off, as before.
    DEBIAS = 2

    #: A first fit over every chunk of a large corpus would run epochs x
    #: edges/batch steps (60,000 at 15,000 rows); the global scope caps it.
    GLOBAL_FIT_STEPS = 4000

    def scope_switch_due(self) -> bool:
        # Once per process: a fit that still lands elsewhere (no CUDA, the
        # triple centroid) must not be retried every idle five seconds.
        if self.scope_switches or self.fitting or self.projection is None:
            return False
        return (self.umap_scope == "global" and self.scope != "global"
                and self.engine == "parametric" and self.centroid == "semantic"
                and not PLANT_NO_SCOPE_SWITCH[0])

    def _first_fit(self, L, X, want: int, n_pages: int, max_steps=None):
        """The first fit of the page layout, by the configured engine."""
        if self.engine == "parametric":
            try:
                from .pumap import ParametricUMAP, Whitened
                self.pumap = ParametricUMAP(n_components=want,
                                            n_neighbors=min(15, n_pages - 1),
                                            min_dist=0.25, seed=self.seed,
                                            debias=None if PLANT_NO_DEBIAS[0] else self.DEBIAS)
                raw = np.asarray(self.pumap.fit(X, max_steps=max_steps).embedding_, dtype=np.float32)
                # Decorrelate the drawn axes once; replayed for every point.
                self._whiten = Whitened(self.pumap, dims=self.dims)
                coords = self._whiten.fit_whitening(raw)
                L._LAST_FIT["reducer"] = self._whiten
                return coords
            except Exception as exc:                # noqa: BLE001
                # No torch, no GPU memory: umap-learn, and say why.
                self.fit_error = "parametric fit failed, umap used: %s" % exc
                self.pumap = None
                self.engine = "umap"
        return L._umap(X, dims=want, seed=self.seed,
                       neighbors=min(15, n_pages - 1), min_dist=0.25)

    #: Quiet time before the stream's new pages are trained on (they are
    #: already drawn through `transform`; this is the training that follows).
    ONLINE_DEBOUNCE_S = 2.0

    def _schedule_online(self, urls) -> None:
        """Queue pages the stream placed but the model never trained on; one
        background worker trains on them, on the GPU, after a short quiet."""
        with self.lock:
            self._pending_online.update(urls)
            self._online_asked = time.monotonic()
            if self._online_thread is not None and self._online_thread.is_alive():
                return
            import threading
            self._online_thread = threading.Thread(target=self._online_worker,
                                                   name="domvec-online-umap", daemon=True)
            self._online_thread.start()

    def _still_growing(self) -> bool:
        """Whether the waiting pages are still arriving, and none has doubled since it was trained on. What arrives is drawn
        at once by the model as it stands; a search of 1,900 results retrained all of them at every 16 added, 1.5 s of the
        whole GPU, 10 s of placing and 1,876 nodes sent to the view each time, under the reader's drift (326). Call under
        `self.lock`."""
        if PLANT_TRAIN_WHILE_GROWING[0] or time.monotonic() - self._online_asked >= 4 * self.ONLINE_DEBOUNCE_S:
            return False
        for u in self._pending_online:
            held = self.by_url.get(u) or ()
            new = sum(1 for c in held if c not in self.trained_chunks)
            if new and new >= len(held) - new:
                return False
        return True

    def _online_worker(self) -> None:
        import copy
        while True:
            time.sleep(self.ONLINE_DEBOUNCE_S)
            with self.lock:
                if self._pending_online and self._still_growing():
                    continue
                glob = self.scope == "global"
                todo = [u for u in self._pending_online
                        if u in self.page_vec or (glob and u in self.rows.of_url)]
                self._pending_online.clear()
                wrapper = self.projection.reducer if self.projection is not None else None
                if not todo or self.pumap is None or getattr(wrapper, "model", None) is not self.pumap:
                    self._online_thread = None
                    return
                X = np.asarray([self.page_vec[u] for u in todo if u in self.page_vec], dtype=np.float32)
                plan = None
                if glob:
                    # The page's rows, whatever changed in them: a mutated
                    # chunk keeps its row and is retrained there, a new one
                    # takes a free row or appends, a retired one is dropped.
                    plan = self.rows.plan(len(self.pumap._raw), self._global_pages(todo))
                # Chunk scope: the untrained chunks of these pages join the
                # update, so every chunk is a point the model LEARNED.
                new_chunks = ([c for u in todo for c in sorted(self.by_url.get(u) or ())
                               if c in self.vec and c not in self.trained_chunks]
                              if self.scope == "chunks" else [])
                if new_chunks:
                    from . import layout as _L
                    C = _L._unit_rows(np.asarray([self.vec[c] for c in new_chunks], dtype=np.float32))
                    X = np.vstack([X, C])
                model = copy.deepcopy(self.pumap)
            started = time.perf_counter()
            try:
                if plan is not None:
                    model.update_subset(plan["X"], plan["idx"], remove=plan["remove"],
                                        measure_drift=False)
                else:
                    model.update(X)
            except Exception as exc:                # noqa: BLE001
                self.fit_error = "online update failed: %s" % exc
                continue
            ms_train = (time.perf_counter() - started) * 1000
            if plan is None:
                # The global update's cost is the page's, not the rows': it
                # would flatten the line `choose_scope` extrapolates.
                self.refit_cost.observe(int(model.stats.get("rows") or 0), ms_train)
            t = time.perf_counter()
            with self.lock:
                projection = copy.copy(self.projection)
                whiten = copy.copy(self.projection.reducer)
                whiten.model = model
                projection.reducer = whiten
                # ONLY the pages just trained on are re-placed: "assume
                # previous fits are fixed". Re-placing every page moved all
                # 149 pages and 15,212 chunks by the model's tiny drift on
                # each update -- the whole picture shifting for one page
                # learned (2026-09-27).
                urls = [u for u in todo if u in self.page_vec
                        and (not glob or self.by_url.get(u))]
                P = np.asarray([self.page_vec[u] for u in urls], dtype=np.float32)
            where, colour = projection.place(P) if len(P) else (None, None)
            new_pos = {u: [float(v) for v in where[i][:self.dims]] for i, u in enumerate(urls)} if where is not None else {}
            with self.lock:
                if self.pumap is not getattr(self.projection.reducer, "model", None):
                    continue                        # a full refit landed meanwhile
                old_pos = dict(self.page_pos)
                self.projection, self.pumap = projection, model
                self.trained.update(todo)
                self.trained_chunks.update(new_chunks)
                if plan is not None:
                    self.rows.commit(plan)
                    self.trained_chunks = self.rows.chunk_ids()
                moved_pages = []
                for u, xyz in new_pos.items():
                    was = old_pos.get(u)
                    xyz = self._anchored(u, xyz)
                    self.page_pos[u] = xyz
                    if colour is not None:
                        self.page_hsv[u] = [float(v) for v in colour[urls.index(u)]]
                    if was is None or float(np.linalg.norm(np.asarray(xyz) - np.asarray(was))) > 0.25:
                        moved_pages.append(u)
                # Chunks re-placed for the pages that moved (and the trained
                # ones); only those whose drawn position changed are streamed.
                again = {c: self.vec[c] for u in set(todo)
                         for c in (self.by_url.get(u) or ()) if c in self.vec}
            cpos, chsv = self._place_chunks(projection, again)
            with self.lock:
                moved_chunks = 0
                for c, xyz in cpos.items():
                    was = self.pos.get(c)
                    self.pos[c] = xyz
                    if c in chsv:
                        self.hsv[c] = chsv[c]
                    if was is None or float(np.linalg.norm(np.asarray(xyz) - np.asarray(was))) > 0.25:
                        self.seq += 1
                        self.log.append((self.seq, "chunk", c))
                        moved_chunks += 1
                for u in moved_pages:
                    self.seq += 1
                    self.log.append((self.seq, "page", u))
            record = {"pages_trained": len(todo),
                      "chunks_trained": (len(plan["keys"]) if plan is not None else len(new_chunks)),
                      "scope": self.scope, "rows": int(model.stats.get("rows") or 0),
                      "global": ({k: model.stats.get(k) for k in
                                  ("update_rows", "trained_rows", "landmarks", "steps", "graphed",
                                   "ms_select", "ms_graph", "ms_train", "ms_place", "select_peak_mb")}
                                 if plan is not None else None),
                      "ms_train": round(ms_train, 1),
                      "ms_place": round((time.perf_counter() - t) * 1000, 1),
                      "pages_moved": len(moved_pages), "chunks_moved": moved_chunks,
                      "old_drift_p50": model.stats.get("old_drift_p50"),
                      "device": model.stats.get("device"), "at": round(time.time(), 3)}
            self.online_updates.append(record)
            del self.online_updates[:-20]
            self.mark_dirty()
            if self.on_batch:
                try:
                    self.on_batch(dict(record, kind="online"))
                except Exception:                   # noqa: BLE001
                    pass

    def _global_pages(self, urls) -> Dict[str, Tuple[Optional[np.ndarray], Dict[str, np.ndarray]]]:
        """{url: (centroid, {cid: unit vector})} for these pages as the stream
        holds them now (call under `self.lock`). A page with no chunks left
        maps to (None, {}): every row it had is retired."""
        from . import layout as _L
        out = {}
        for u in urls:
            cids = sorted(c for c in (self.by_url.get(u) or ()) if c in self.vec)
            if not cids or u not in self.page_vec:
                out[u] = (None, {})
                continue
            C = _L._unit_rows(np.asarray([self.vec[c] for c in cids], dtype=np.float32))
            out[u] = (np.asarray(self.page_vec[u], dtype=np.float32),
                      {c: C[i] for i, c in enumerate(cids)})
        return out

    #: Active rows one `update_subset` takes: past this a refit's many changed
    #: pages go in groups, so no single update leaves the landmark regime.
    GLOBAL_GROUP_ROWS = 1500

    def _refit_global(self, urls, X, chunks_at_fit, chunk_ids, C, vec, url_of):
        """`_refit_online` for the global model: every page that is new, or whose
        chunks or centroid are not what the model holds, retrains ITS rows
        (`update_subset`); every other page is held by landmarks. Row maps are
        built on a copy and returned with the new model, so nothing the stream
        reads changes until the swap."""
        wrapper = self.projection.reducer if self.projection is not None else None
        if (self.engine != "parametric" or self.pumap is None or C is None
                or getattr(wrapper, "model", None) is not self.pumap):
            return None
        import copy
        model = copy.deepcopy(self.pumap)
        rows = self.rows.copy()
        members: Dict[str, Dict[str, np.ndarray]] = {}
        for j, c in enumerate(chunk_ids):
            members.setdefault(url_of[c], {})[c] = C[j]
        todo: Dict[str, Tuple[Optional[np.ndarray], Dict[str, np.ndarray]]] = {}
        for i, u in enumerate(urls):
            mem = members.get(u, {})
            keys = set(mem) | {"page:" + u}
            same = rows.of_url.get(u, set()) == keys
            if same:
                r = [rows.row_of[k] for k in sorted(keys)]
                now = np.asarray([X[i] if k == "page:" + u else mem[k] for k in sorted(keys)],
                                 dtype=np.float32)
                same = float(np.abs(model._raw[r] - now).max()) <= 1e-4
            if not same:
                todo[u] = (X[i], mem)
        for u in list(rows.of_url):
            if u not in set(urls) and rows.of_url[u]:
                todo[u] = (None, {})
        t = time.perf_counter()
        batch: Dict[str, Tuple[Optional[np.ndarray], Dict[str, np.ndarray]]] = {}
        size = 0
        groups = []
        for u, v in todo.items():
            batch[u] = v
            size += len(v[1]) + 1
            if size >= self.GLOBAL_GROUP_ROWS:
                groups.append(batch); batch, size = {}, 0
        if batch:
            groups.append(batch)
        for g in groups:
            plan = rows.plan(len(model._raw), g)
            model.update_subset(plan["X"], plan["idx"], remove=plan["remove"], measure_drift=False)
            rows.commit(plan)
        self._global_refit = {"pages": len(todo), "groups": len(groups),
                              "ms": round((time.perf_counter() - t) * 1000, 1)}
        projection = copy.copy(self.projection)
        whiten = copy.copy(wrapper)
        whiten.model = model
        projection.reducer = whiten
        projection.fitted_chunks = int(chunks_at_fit)
        projection.fitted_n = int(len(urls))
        self._next_pumap, self._next_rows = model, rows
        where, colour = projection.place(X)
        if where is None:
            return None
        page_pos = {u: [float(v) for v in where[i][:self.dims]] for i, u in enumerate(urls)}
        page_hsv = ({u: [float(v) for v in colour[i]] for i, u in enumerate(urls)}
                    if colour is not None else {})
        return projection, page_pos, page_hsv

    def _refit_online(self, urls, X, chunks_at_fit, chunk_ids=(), C=None):
        """A refit that TRAINS ON THE DIFF (2026-09-27): the pages new since
        the last fit, with every page placed before held where it was.

        They were already drawn through `transform` as they arrived; this is
        the training that follows. The projection object -- its spread, its
        frame, its colour bands -- is kept, so an old page's position is the
        same function of the same (barely moved) network output. None when
        there is nothing to update online (first fit, other engine)."""
        wrapper = self.projection.reducer if self.projection is not None else None
        if (self.engine != "parametric" or self.pumap is None
                or getattr(wrapper, "model", None) is not self.pumap):
            return None
        import copy
        # New pages, and pages whose centroid moved since they were trained
        # (their content changed): the diff the refit trains on.
        def changed(i, u):
            old = self.page_vec.get(u)
            return old is None or float(np.dot(old, X[i])) < 0.98
        new = [i for i, u in enumerate(urls) if u not in self.trained or changed(i, u)]
        # Trained on a COPY: the stream keeps transforming through the model
        # that is live until the new one is swapped in (`G-74`).
        model = copy.deepcopy(self.pumap)
        rows = X[new]
        # Chunk scope: every chunk not yet trained on joins this refit.
        fresh = [j for j, c in enumerate(chunk_ids) if c not in self.trained_chunks]
        if C is not None and fresh:
            rows = np.vstack([rows, C[fresh]]) if len(rows) else C[fresh]
        if len(rows):
            t = time.perf_counter()
            model.update(rows)
            self.refit_cost.observe(int(model.stats.get("rows") or 0),
                                    (time.perf_counter() - t) * 1000)
        projection = copy.copy(self.projection)
        whiten = copy.copy(wrapper)
        whiten.model = model
        projection.reducer = whiten
        projection.fitted_chunks = int(chunks_at_fit)
        projection.fitted_n = int(len(urls))
        self._next_pumap = model
        where, colour = projection.place(X)
        if where is None:
            return None
        page_pos = {u: [float(v) for v in where[i][:self.dims]] for i, u in enumerate(urls)}
        page_hsv = ({u: [float(v) for v in colour[i]] for i, u in enumerate(urls)}
                    if colour is not None else {})
        return projection, page_pos, page_hsv

    def _place_chunks(self, projection, vec: Dict[str, np.ndarray],
                      page_pos: Optional[Dict[str, List[float]]] = None,
                      url_of: Optional[Dict[str, str]] = None):
        """Chunk vectors through the page fit, in batches: (pos, hsv).

        **Relative to the chunk's page, in ONE frame.** UMAP's `transform`
        does not reproduce its own `fit_transform` positions, so a chunk
        transformed on its own and its page taken from the fit sit in two
        frames: only 36% of chunks landed nearest their own page (test,
        2026-09-27). Each chunk goes to its page's fitted position plus its
        offset from the page centroid's OWN transform -- both terms from the
        same transform, so what survives is where the chunk sits relative to
        what its page means.
        """
        pos: Dict[str, List[float]] = {}
        hsv: Dict[str, List[float]] = {}
        if self.centroid != "semantic" or projection is None or not vec:
            return pos, hsv
        page_pos = self.page_pos if page_pos is None else page_pos
        url_of = self.url_of if url_of is None else url_of
        # The transform of each involved page's centroid (the fitted space's
        # own point for the page), for the offset.
        pages = sorted({url_of.get(c) for c in vec if url_of.get(c) in page_pos})
        anchor: Dict[str, np.ndarray] = {}
        if pages:
            # Each page's members once, from every vector known (the fit's
            # and this batch's), so a centroid is the page's whole mean.
            known = dict(self.vec)
            known.update(vec)
            wanted = set(pages)
            members: Dict[str, List[str]] = {}
            for c, u in url_of.items():
                if u in wanted and c in known:
                    members.setdefault(u, []).append(c)
            cents = [self._semantic_centroid(members[u], known) for u in pages]
            where, _col = projection.place(np.asarray(cents, dtype=np.float32))
            if where is not None:
                anchor = {u: where[i][:self.dims] for i, u in enumerate(pages)}
        cids = list(vec)
        offsets: Dict[str, List[Tuple[str, np.ndarray]]] = {}
        for lo in range(0, len(cids), 2048):
            part = cids[lo:lo + 2048]
            where, colour = projection.place(
                np.asarray([vec[c] for c in part], dtype=np.float32))
            if where is None:
                continue
            for j, c in enumerate(part):
                u = url_of.get(c)
                xyz = np.asarray(where[j][:self.dims], dtype=np.float64)
                # The chunk's true UMAP coordinates, kept (Addendum IX:
                # "UMAP coordinates for projected chunks are saved").
                self.raw_pos[c] = [float(v) for v in xyz]
                if u in anchor and u in page_pos:
                    offsets.setdefault(u, []).append((c, xyz - anchor[u]))
                else:
                    pos[c] = [float(v) for v in xyz]
                if colour is not None:
                    hsv[c] = [float(v) for v in colour[j]] + _spec_slots(vec[c])
        # **Drawn in the page's neighbourhood.** Measured on the corpus
        # (14,382 chunks, 126 pages, 2026-09-27): a chunk's own transform lands
        # nearest its OWN page only 19-23% of the time, at a median offset of
        # 40% of the page spacing -- a nav block or a reference list means
        # something nearer other pages than its page's mean. Drawn raw, every
        # page scatters across the map: the jumble. So each page's chunks keep
        # their UMAP DIRECTION from the page and are scaled into a radius a
        # fraction of the way to the nearest other page; the true coordinates
        # stay in `raw_pos`.
        if offsets:
            rooms = self._rooms(page_pos, list(offsets))
            for u, items in offsets.items():
                items = self._local_offsets(u, items)
                here = np.asarray(page_pos[u], dtype=np.float64)
                norms = np.asarray([np.linalg.norm(o) for _c, o in items])
                reach = float(np.percentile(norms, 90)) if len(norms) else 0.0
                room = rooms[u]
                if u in self.page_scale and len(items) < 8:
                    scale = self.page_scale[u]          # a few streamed chunks
                else:
                    scale = min(1.0, room / reach) if reach > 1e-9 else 1.0
                self.page_scale[u] = scale
                for c, o in items:
                    # Clipped to the neighbourhood, direction kept: scaling
                    # by the p90 left the top tenth -- page furniture like
                    # "Contents", "Views", "References", whose vectors are the
                    # SITE's chrome rather than the article -- up to 14.6x the
                    # nearest-page distance away, drawn as long links across
                    # the picture (2026-09-27).
                    d = o * scale
                    norm = float(np.linalg.norm(d))
                    if norm > room > 0:
                        d = d * (room / norm)
                    pos[c] = [float(v) for v in here + d]
        return pos, hsv

    def project_transient(self, url: str, vec: Dict[str, np.ndarray]) -> Dict:
        """Streamed chunks placed BEFORE the store holds them (2026-10-10,
        PLUGIN_GOAL 48: "async projections and fits for streamed deltas so that
        we don't wait with grey force-directed while hierarchical fits are
        happening"). Through the same placement every stored chunk takes --
        the page's local fit by nearest neighbours where it has one, else the
        page fit's transform -- around the page's fitted position, or around
        the transform of these chunks' own centroid for a page the fit has
        not met yet. Nothing is kept: the ids are the stream's, not the
        store's, and the stored chunks replace them when the capture lands."""
        with self.lock:
            projection = self.projection
            page_pos = dict(self.page_pos)
            url_of = dict(self.url_of)
        if projection is None or not vec or self.centroid != "semantic":
            return {"pos": {}, "hsv": {}, "page": None, "why": "no fit yet"}
        provisional = url not in page_pos
        if provisional:
            cent = self._semantic_centroid(list(vec), vec)
            where, _c = projection.place(np.asarray([cent], dtype=np.float32))
            if where is None:
                return {"pos": {}, "hsv": {}, "page": None, "why": "the fit could not place the page"}
            page_pos[url] = [float(v) for v in where[0][:self.dims]]
        for c in vec:
            url_of[c] = url
        had_raw = set(self.raw_pos)
        had_scale = self.page_scale.get(url)
        pos, hsv = self._place_chunks(projection, vec, page_pos, url_of)
        with self.lock:
            for c in vec:
                if c not in had_raw:
                    self.raw_pos.pop(c, None)
            if had_scale is None:
                self.page_scale.pop(url, None)
            else:
                self.page_scale[url] = had_scale
        return {"pos": pos, "hsv": hsv, "page": page_pos[url], "provisional_page": provisional,
                "local": url in self.local}

    # -- per-url local fits (PLUGIN_GOAL 47-49) ------------------------------
    #: A page needs this many chunks before a local fit means anything.
    LOCAL_MIN = 8
    #: Refit when this share of a page's chunks is new since its fit.
    LOCAL_REFIT_GROWTH = 0.25
    LOCAL_FILE = "local_fits.pkl"
    #: Planted (PLUGIN_GOAL 110): a refit replaces every chunk's local
    #: position -- the page jumbles each time it grows by a quarter.
    plant_local_jumble = False

    #: The nearest page a neighbourhood is measured to is never nearer than
    #: this share of the cloud's median page spacing.
    ROOM_FLOOR = 0.25
    #: Planted: the room is the raw nearest-page distance (G-94's collapse).
    PLANT_ROOM_RAW_NEAREST = [False]
    #: The room is capped at ROOM_CAP x the cloud's median nearest-page distance.
    #: Uncapped, a page that drifted out found its nearest neighbour farther,
    #: so its room grew, so the next step out was longer: bandcamp.com walked
    #: from x=+144 to x=+3,261 in 17 minutes while UMAP placed it at x=-128
    #: (agy EVAL C, cause A, 2026-12-11). Planted `PLANT_ROOM_UNCAPPED`.
    ROOM_CAP = 3.0
    PLANT_ROOM_UNCAPPED = [False]

    def _rooms(self, page_pos: Dict[str, List[float]], urls) -> Dict[str, float]:
        """{url: how far its chunks may reach}: NEIGHBOURHOOD x the distance
        to its nearest other page -- floored at ROOM_FLOOR x the median
        nearest-page distance of the whole cloud.

        **A page drawn on top of this one is not a neighbour to keep clear
        of.** A copy of a page -- a re-capture under a query string, a
        check's `?d36=` fixture, a mirror -- has its centroid and so its
        fitted position; unfloored, the room went to ~0 and BOTH pages'
        clouds were drawn as one point: Radix_tree's 40 chunks and its page
        within 0.045 units, every `?d35=`/`?g80=`/`?d37=` page under 0.5,
        against a median of 4.2 (G-94, 2026-11-15). The restart's fit, with
        the copies purged, read 2.08 at a room of 7.3: the cap, not the fit.
        Two near-identical pages overlap as their content does. Cost: one
        tree over the page positions per call, O(P log P) for P pages.
        Planted `PLANT_ROOM_RAW_NEAREST`.
        """
        names = [n for n in page_pos if page_pos[n]]
        out: Dict[str, float] = {}
        if len(names) < 2:
            return {u: 45.0 for u in urls}
        P = np.asarray([page_pos[n][:self.dims] for n in names], dtype=np.float64)
        from scipy.spatial import cKDTree
        tree = cKDTree(P)
        dd, _ = tree.query(P, k=2)
        nn = dd[:, 1]
        nn = nn[nn > 1e-9]
        floor = (float(np.median(nn)) * self.ROOM_FLOOR) if len(nn) else 0.0
        if self.PLANT_ROOM_RAW_NEAREST[0]:
            floor = 0.0
        k = int(min(len(names), 8))
        for u in urls:
            here = np.asarray(page_pos[u][:self.dims], dtype=np.float64)
            d, _ = tree.query(here, k=k)
            d = np.atleast_1d(d)
            d = d[d > 1e-9]
            near = float(d.min()) if len(d) else 0.0
            room = max(near, floor) * self.NEIGHBOURHOOD if (near > 0 or floor > 0) else 45.0
            cap = float(np.median(nn)) * self.ROOM_CAP * self.NEIGHBOURHOOD if len(nn) else room
            out[u] = room if self.PLANT_ROOM_UNCAPPED[0] else min(room, max(cap, 1e-6))
        return out

    def _local_offsets(self, u: str, items):
        """`items` ([(cid, offset in the page fit)]) with each offset replaced
        by the url's LOCAL fit position, at the same overall reach, so the
        neighbourhood scaling that follows is unchanged. A chunk the local fit
        has not seen is placed by its nearest fitted neighbours (immediate --
        nothing waits on a fit); a page with no local fit yet keeps the page
        fit's offsets and is queued for one."""
        members = self.by_url.get(u) or set()
        lf = self.local.get(u)
        if len(members) >= self.LOCAL_MIN and not self.plant_no_local:
            unseen = sum(1 for c in members if not lf or c not in lf["index"])
            if lf is None or unseen > self.LOCAL_REFIT_GROWTH * max(1, len(lf["cids"])):
                self._schedule_local(u)
        if lf is None or self.plant_no_local or not items:
            return items
        norms = np.asarray([np.linalg.norm(o) for _c, o in items])
        reach = float(np.percentile(norms, 90)) if len(norms) else 0.0
        if reach <= 1e-9:
            return items
        out = []
        for c, o in items:
            i = lf["index"].get(c)
            if i is not None:
                loc = lf["coords"][i]
            else:
                loc = self._local_knn(lf, self.vec.get(c))
                if loc is not None:
                    self.local_stats["knn_placed"] += 1
            out.append((c, o if loc is None else np.asarray(loc, dtype=np.float64) * reach))
        return out

    def _local_knn(self, lf, v, k: int = 5):
        """Where an unseen chunk sits in a local fit: the weighted mean of its
        k most similar fitted chunks' positions (cosine, weights sim^2)."""
        if v is None or lf.get("V") is None or not len(lf["V"]):
            return None
        x = np.asarray(v, dtype=np.float32)
        n = float(np.linalg.norm(x))
        if n <= 1e-9:
            return None
        sims = lf["V"] @ (x / n)
        k = min(k, len(sims))
        top = np.argpartition(-sims, k - 1)[:k]
        w = np.clip(sims[top], 0.0, None) ** 2
        if float(w.sum()) <= 1e-12:
            w = np.ones(k)
        return (lf["coords"][top] * w[:, None]).sum(axis=0) / w.sum()

    def _schedule_local(self, u: str) -> None:
        with self.lock:
            self.local_pending.add(u)
            if self._local_thread is not None and self._local_thread.is_alive():
                return
            import threading
            self._local_thread = threading.Thread(target=self._local_worker, name="domvec-local-umap",
                                                  daemon=True)
            self._local_thread.start()

    def _fit_local(self, u: str) -> Optional[Dict]:
        from . import layout as L
        with self.lock:
            cids = sorted(c for c in (self.by_url.get(u) or ()) if c in self.vec)
            if len(cids) < self.LOCAL_MIN:
                return None
            X = np.asarray([self.vec[c] for c in cids], dtype=np.float32)
            old = self.local.get(u)
        V = L._unit_rows(X)
        t = time.perf_counter()
        with (self.fit_lock or nullcontext()):
            got = L._umap(V, dims=3, seed=0, neighbors=min(15, max(2, len(cids) - 1)), min_dist=0.25)
        coords = np.asarray(got, dtype=np.float64)[:, :3]
        coords = coords - coords.mean(axis=0, keepdims=True)
        r = np.linalg.norm(coords, axis=1)
        p90 = float(np.percentile(r, 90)) if len(r) else 0.0
        if p90 > 1e-9:
            coords = coords / p90
        kept = 0
        if old is not None and not self.plant_local_jumble:
            coords, kept = _keep_placed(cids, coords, old)
            # Re-centred: the kept rows pull the mean off zero, and a page's chunks are
            # drawn at page_pos + offset, so a non-zero mean walks the page outward every
            # refit (EVAL C, cause A: 36 of 89 stored fits off-centre). Planted
            # `PLANT_LOCAL_OFF_CENTRE`.
            if not PLANT_LOCAL_OFF_CENTRE[0]:
                coords = coords - coords.mean(axis=0, keepdims=True)
        return {"cids": cids, "coords": coords, "V": V, "index": {c: i for i, c in enumerate(cids)},
                "at": time.time(), "ms": round((time.perf_counter() - t) * 1000, 1), "kept": kept}

    def _local_worker(self) -> None:
        while True:
            with self.lock:
                if not self.local_pending:
                    self._local_thread = None
                    return
                u = self.local_pending.pop()
            try:
                lf = self._fit_local(u)
            except Exception as exc:                # noqa: BLE001
                self.local_stats["errors"] += 1
                self.local_stats["last_error"] = "%s: %s" % (type(exc).__name__, str(exc)[:160])
                continue
            if lf is None:
                continue
            with self.lock:
                prev = self.local.get(u)
                self.local[u] = lf
                again = {c: self.vec[c] for c in (self.by_url.get(u) or ()) if c in self.vec}
                projection = self.projection
                # Placed chunks whose local place the refit KEPT stay where
                # they are drawn (PLUGIN_GOAL 110): the page's anchor and
                # scale are recomputed as it grows, and re-placing them slid
                # every chunk of a growing page on each refit -- 24 of 24 on
                # an infinite-scroll page while 18 had kept their local place
                # (2026-10-12). Planted (`plant_local_jumble`): all re-placed.
                stay = set()
                if prev is not None and not self.plant_local_jumble:
                    for c in again:
                        i, j = lf["index"].get(c), prev["index"].get(c)
                        if (i is not None and j is not None and c in self.pos
                                and np.allclose(lf["coords"][i], prev["coords"][j])):
                            stay.add(c)
            # Re-placed through the same path every placement takes, and
            # streamed to the pane like an online update: a glide, not a jump.
            moved = 0
            if projection is not None and again:
                cpos, chsv = self._place_chunks(projection, again)
                with self.lock:
                    for c, xyz in cpos.items():
                        if c in stay:
                            continue
                        was = self.pos.get(c)
                        self.pos[c] = xyz
                        if c in chsv:
                            self.hsv[c] = chsv[c]
                        if was is None or float(np.linalg.norm(np.asarray(xyz) - np.asarray(was))) > 0.25:
                            self.seq += 1
                            self.log.append((self.seq, "chunk", c))
                            moved += 1
            self.local_stats["fits"] += 1
            self.local_stats["last"] = {"url": u, "n": len(lf["cids"]), "ms": lf["ms"], "moved": moved,
                                        "kept": lf.get("kept", 0), "stayed": len(stay),
                                        "at": round(time.time(), 3)}
            self._save_local()

    def local_quality(self, url: str, k: int = 10, seed: int = 0) -> Dict:
        """How much of a page's embedding neighbourhoods each placement keeps
        (G-128): for every chunk, the share of its k nearest in embedding space
        (cosine) that are among its k nearest in (a) the url's LOCAL fit,
        (b) the page fit's transform (`raw_pos`, the old placement), (c)
        random positions -- the floor any placement must beat. The measure
        `_local_positions` used on RFC 9110 (0.507 / 0.086 / 0.035)."""
        with self.lock:
            lf = self.local.get(url)
            cids = [c for c in (lf["cids"] if lf else sorted(self.by_url.get(url) or ())) if c in self.vec]
            if len(cids) <= k + 1:
                return {"url": url, "n": len(cids), "why": "too few chunks"}
            V = np.asarray([self.vec[c] for c in cids], dtype=np.float64)
            local = (np.asarray([lf["coords"][lf["index"][c]] for c in cids], dtype=np.float64)
                     if lf else None)
            raw = [self.raw_pos.get(c) for c in cids]
        V = V / np.maximum(np.linalg.norm(V, axis=1, keepdims=True), 1e-12)
        S = V @ V.T
        np.fill_diagonal(S, -np.inf)
        truth = np.argsort(-S, axis=1)[:, :k]

        def kept(P):
            D = ((P[:, None, :] - P[None, :, :]) ** 2).sum(-1)
            np.fill_diagonal(D, np.inf)
            near = np.argsort(D, axis=1)[:, :k]
            return round(float(np.mean([len(set(truth[i]) & set(near[i])) / k for i in range(len(P))])), 3)

        out = {"url": url, "n": len(cids), "k": k}
        if local is not None:
            out["local_fit"] = kept(local)
        if all(r is not None for r in raw):
            out["page_fit_transform"] = kept(np.asarray(raw, dtype=np.float64))
        out["random"] = kept(np.random.default_rng(seed).normal(size=(len(cids), 3)))
        return out

    def _save_local(self) -> None:
        import pickle
        from pathlib import Path
        base = self._local_workspace_path
        if base is None:
            return
        path = Path(base) / self.LOCAL_FILE
        with self.lock:
            state = {u: {"cids": lf["cids"], "coords": lf["coords"].astype(np.float32), "at": lf["at"],
                         "ms": lf.get("ms")} for u, lf in self.local.items()}
        try:
            tmp = path.with_suffix(".tmp")
            with open(tmp, "wb") as fh:
                pickle.dump({"version": 1, "local": state}, fh, protocol=pickle.HIGHEST_PROTOCOL)
            tmp.replace(path)
        except Exception:                           # noqa: BLE001
            pass

    def _load_local(self, workspace) -> int:
        """The persisted local fits, kept only for chunks the projector still
        holds; written by this process's own code beside the store."""
        import pickle
        from pathlib import Path
        from . import layout as L
        base = getattr(workspace, "path", None)
        self._local_workspace_path = base
        if base is None:
            return 0
        path = Path(base) / self.LOCAL_FILE
        if not path.exists():
            return 0
        try:
            with open(path, "rb") as fh:
                state = pickle.load(fh)
        except Exception:                           # noqa: BLE001
            return 0
        n = 0
        with self.lock:
            for u, lf in (state.get("local") or {}).items():
                keep = [i for i, c in enumerate(lf["cids"]) if c in self.vec]
                if len(keep) < self.LOCAL_MIN:
                    continue
                cids = [lf["cids"][i] for i in keep]
                coords = np.asarray(lf["coords"], dtype=np.float64)[keep]
                V = L._unit_rows(np.asarray([self.vec[c] for c in cids], dtype=np.float32))
                self.local[u] = {"cids": cids, "coords": coords, "V": V,
                                 "index": {c: i for i, c in enumerate(cids)}, "at": lf.get("at"),
                                 "ms": lf.get("ms")}
                n += 1
        return n

    #: How far toward the nearest other page an expanded page's chunks may
    #: reach (their p90), as a share of that distance.
    #: 0.45 (2026-09-27): a chunk must stay nearer its own page than any
    #: other, and a point r from its page is nearer that page than a
    #: neighbour D away only while r < D/2 -- 0.8 put chunks among the
    #: neighbours (the unit test caught it). At 0.4 an open page's chunks were
    #: packed so tight that 63% of their discs overlapped on screen.
    NEIGHBOURHOOD = 0.45

    # -- the fit ------------------------------------------------------------
    def fit(self, workspace, fresh: bool = False) -> Dict:
        from . import layout as L
        started = time.perf_counter()
        with self.lock:
            if self.fitting:
                return {"skipped": "already fitting"}
            self.fitting = True
        try:
            t = time.perf_counter()
            with (self.work_lock or nullcontext()):
                rows = workspace.store.lead_vectors()
                chunks_at_fit = int(workspace.store.chunk_count())
            ms_read = (time.perf_counter() - t) * 1000
            vec = {c: np.asarray(v, dtype=np.float32) for c, _u, v in rows}
            url_of = {c: u for c, u, _v in rows}
            by_url: Dict[str, set] = {}
            for c, u in url_of.items():
                by_url.setdefault(u, set()).add(c)
            t = time.perf_counter()
            urls, X = self._page_rows(workspace, by_url, vec, fit=True)
            ms_centroids = (time.perf_counter() - t) * 1000
            # **Fewer than 4 pages: fit the CHUNKS** (2026-10-04, the user story
            # from an empty workspace: the first page's 31 chunks were stored
            # and vectorised, the page fit refused to run under 4 pages, and
            # the 3D view could show nothing but the streaming root -- a click
            # on it unfolded nothing). A page UMAP needs pages; a chunk UMAP
            # (G-106's chunk scope) needs only chunks.
            few = len(urls) < 4
            n_chunks = sum(1 for c in vec if url_of.get(c) in set(urls))
            # Either engine: a FIRST fit over chunks needs no update(); only
            # the online updates that follow do (umap-learn refits whole).
            if few and not (urls and self.centroid == "semantic" and n_chunks >= 8):
                self.fit_skip = {"skipped": "too few pages", "n": len(urls), "chunks": n_chunks,
                                 "engine": self.engine, "centroid": self.centroid, "at": round(time.time(), 3)}
                return dict(self.fit_skip)
            t = time.perf_counter()
            X = L._unit_rows(np.asarray(X, dtype=np.float32))
            # G-106: every chunk, or page centroids -- by what an update costs.
            from .refitscope import choose_scope
            fitted = set(urls)
            chunk_ids = sorted(c for c in vec if url_of.get(c) in fitted)
            decision = choose_scope(len(urls), len(chunk_ids), self.refit_cost,
                                    self.SCOPE_BUDGET_MS, self.engine, self.centroid,
                                    want_global=(self.umap_scope == "global"))
            if few and decision["scope"] != "global":
                decision = dict(decision, scope="chunks",
                                why="%d page(s), fewer than the 4 a page fit needs: the fit is over its %d chunks"
                                    % (len(urls), len(chunk_ids)))
            scope = decision["scope"]
            C = (L._unit_rows(np.asarray([vec[c] for c in chunk_ids], dtype=np.float32))
                 if scope in ("chunks", "global") and chunk_ids else None)
            # A model that learned chunks cannot shed them by updating: its
            # every later update trains on every row it ever saw. Falling back
            # to pages is a fresh fit.
            # Moving into or out of the global scope is a fresh fit: its
            # model is one over rows the others never held.
            switched = scope != self.scope and "global" in (scope, self.scope)
            # PLUGIN_GOAL 173 (b): a re-fit the reader ASKS for starts over --
            # a new model, a new axis scaling, a new de-bias. The incremental
            # paths below retrain only what changed and hold the rest by
            # landmarks, so a re-fit with no new pages moved nothing ("re-fits
            # seem like they don't do anything", 2026-11-22), and the shape the
            # first fit drew -- 21:1 on the-fit -- was kept for ever.
            # Planted PLANT_INCREMENTAL_REFIT: the old behaviour.
            if fresh and not PLANT_INCREMENTAL_REFIT[0]:
                online = None
                self.fresh_fits = getattr(self, "fresh_fits", 0) + 1
            elif (scope == "pages" and self.scope == "chunks") or switched:
                online = None
            elif scope == "global":
                online = self._refit_global(urls, X, chunks_at_fit, chunk_ids, C, vec, url_of)
            else:
                online = self._refit_online(urls, X, chunks_at_fit,
                                            chunk_ids if C is not None else (), C)
            if online is not None:
                projection, page_pos, page_hsv = online
                colours = page_hsv or None
                ms_fit = (time.perf_counter() - t) * 1000
            with (self.fit_lock or nullcontext()):
                if online is None:
                    L._LAST_FIT.clear()
                want = self.dims + 3 + L.material_n()
                Xtrain = X if C is None else np.vstack([X, C])
                coords = (None if online is not None else
                          self._first_fit(L, Xtrain, want, len(Xtrain),
                                          self.GLOBAL_FIT_STEPS if scope == "global" else None))
                if online is None:
                    # The pages are the first rows; chunk rows (chunk scope)
                    # were trained on and are placed below through `place`.
                    # Under 4 pages the frame is fitted over EVERY row: a
                    # spread and a frame fitted to one or two points are
                    # degenerate. Otherwise over the pages, as before.
                    whole = few and C is not None
                    if C is not None and not whole:
                        coords = coords[:len(urls)]
                    got = int(coords.shape[1])
                    colours = (L._hsv(coords[:, self.dims:want])
                               if got >= want else None)
                    coords = L._spread(coords, self.dims)
                    coords = L._framed(coords, self.dims)
                    if whole:
                        coords = coords[:len(urls)]
                        colours = colours[:len(urls)] if colours is not None else None
                    projection = L.Projection.of(dims=self.dims, hsv=colours is not None,
                                                 fitted_n=len(urls),
                                                 fitted_chunks=chunks_at_fit)
            if online is None:
                ms_fit = (time.perf_counter() - t) * 1000
                if projection is None:
                    self.fit_error = "the fit produced no transformable reducer"
                    return {"error": self.fit_error}
                page_pos = {u: [float(v) for v in coords[i][:self.dims]]
                            for i, u in enumerate(urls)}
                page_hsv = ({u: [float(v) for v in colours[i]] for i, u in enumerate(urls)}
                            if colours is not None else {})
            # **Every chunk through the PAGE fit** (Addendum IX): "compute the
            # subchunk centroid and project it over the currently fitted
            # UMAP", and "all coordinates ... for all 512-chunks are
            # re-projected ... upon a new re-fit". With the semantic centroid
            # a page is a unit mean of its chunks' vectors, so a chunk's own
            # vector is a point of the space the fit was made in, and
            # `place` sends it through the same stages the pages went
            # through. (The triple centroid concatenates a frequency half a
            # chunk vector has no counterpart for; there chunks stay the
            # tree's.)
            t = time.perf_counter()
            self.vec = vec
            self.page_scale, self.raw_pos = {}, {}
            pos, hsv = self._place_chunks(projection, vec, page_pos, url_of)
            ms_chunks = (time.perf_counter() - t) * 1000
            # 137(6): the placed chunk cloud relaxed once -- this is the fit
            # that serves the 3D view (the page-centroid one), and relaxing
            # only the other fit changed nothing served (29.8% clean, 29.6%
            # planted, live). Planted `no-declump`.
            t = time.perf_counter()
            if pos and not L.PLANT_NO_DECLUMP[0]:
                keys = list(pos)
                arr = np.asarray([pos[c] for c in keys], dtype=np.float32)
                arr, _ = L._declump(arr, self.dims)
                for i, c in enumerate(keys):
                    pos[c] = [float(v) for v in arr[i][:self.dims]]
            ms_declump = (time.perf_counter() - t) * 1000
            with self.lock:
                self.projection = projection
                if getattr(self, "_next_pumap", None) is not None:
                    self.pumap, self._next_pumap = self._next_pumap, None
                if getattr(self, "_next_rows", None) is not None:
                    self.rows, self._next_rows = self._next_rows, None
                elif scope == "global" and C is not None and self.engine == "parametric":
                    self.rows = _RowMap.build(urls, chunk_ids, url_of)
                elif scope != "global":
                    self.rows = _RowMap()
                if self.engine == "parametric":
                    self.trained = set(urls)
                    self.trained_chunks = (self.rows.chunk_ids() if scope == "global"
                                           else set(chunk_ids) if C is not None else set())
                self.scope, self.scope_record = scope, decision
                self.pos, self.hsv = pos, hsv
                self.vec, self.url_of, self.by_url = vec, url_of, by_url
                self.page_pos, self.page_hsv = page_pos, page_hsv
                self.page_vec = {u: X[i] for i, u in enumerate(urls)}
                self.fitted_chunks = projection.fitted_chunks
                self.fitted_points = len(urls)
                self.fit_sample = len(urls)
                self.epoch = _next_epoch(self.epoch)
                self.log.clear()
                self.fit_error = ""
            record = {
                "epoch": self.epoch, "kind": "page", "centroid": self.centroid,
                "pages": len(urls), "chunks": len(rows), "fitted_chunks": self.fitted_chunks,
                "ms_read": round(ms_read, 1), "ms_centroids": round(ms_centroids, 1),
                "centroid_ms": dict(self.centroid_ms), "dims_in": int(X.shape[1]),
                "ms_fit": round(ms_fit, 1), "ms_chunks": round(ms_chunks, 1), "ms_declump": round(ms_declump, 1),
                "engine": self.engine, "online": online is not None,
                "scope": decision,
                # Which input directions this fit removed (PLUGIN_GOAL 175 c):
                # a layout reading names the setting it was made under.
                "debias": getattr(self.pumap, "debias", None) if self.pumap is not None else None,
                "pumap": dict(self.pumap.stats) if self.pumap is not None else None,
                "global_refit": getattr(self, "_global_refit", None) if scope == "global" and online is not None else None,
                "chunks_placed": len(pos),
                "ms": round((time.perf_counter() - started) * 1000, 1),
                "at": round(time.time(), 3),
            }
            self.fits.append(record)
            del self.fits[:-8]
            record["saved"] = self.save(workspace)
            if self.on_fit:
                try:
                    self.on_fit(record)
                except Exception:                   # noqa: BLE001
                    pass
            return record
        except Exception as exc:                    # noqa: BLE001
            self.fit_error = "%s: %s" % (type(exc).__name__, exc)
            return {"error": self.fit_error}
        finally:
            with self.lock:
                self.fitting = False

    # -- the stream -----------------------------------------------------------
    def drain(self, workspace) -> Optional[Dict]:
        """A batch of changed chunks re-derives the centroid of each PAGE they
        belong to, and only those pages are transformed into the fit."""
        if not self.queue:
            return None
        batch = self._take_batch()
        projection = self.projection
        if projection is None:
            return None
        started = time.perf_counter()
        read = workspace.store.chunks_for_placement(batch)
        pages = set()
        changed = set()
        with self.lock:
            for cid, chunk, vector in read:
                drawable = (chunk is not None and not chunk.redundant
                            and not (chunk.group_of and chunk.group_of != cid)
                            and _projectable(chunk.url)
                            and vector and any(vector))
                was = self.url_of.get(cid)
                if drawable:
                    new = np.asarray(vector, dtype=np.float32)
                    old = self.vec.get(cid)
                    # A placed chunk whose vector has not changed stays where
                    # it is: a hover's `/focus` re-queued it, and the model
                    # an online update has since moved would otherwise put it
                    # 2-7 units elsewhere -- every first hover on a page made
                    # its chunks jump (2026-11-14). UMAP is the authority over
                    # a placement, not over a re-ask. Planted
                    # PLANT_REPLACE_UNCHANGED.
                    if (not PLANT_REPLACE_UNCHANGED[0] and old is not None and cid in self.pos
                            and was == chunk.url and old.shape == new.shape and np.array_equal(old, new)):
                        self.unchanged_skipped += 1
                        continue
                    self.vec[cid] = new
                    self.url_of[cid] = chunk.url
                    self.by_url.setdefault(chunk.url, set()).add(cid)
                    pages.add(chunk.url)
                    changed.add(cid)
                    if was and was != chunk.url:
                        self.by_url.get(was, set()).discard(cid)
                        pages.add(was)
                elif was is not None and (chunk is None or chunk.redundant or
                                          (chunk.group_of and chunk.group_of != cid)
                                          or not _projectable(chunk.url)):
                    self.vec.pop(cid, None)
                    self.url_of.pop(cid, None)
                    self.by_url.get(was, set()).discard(cid)
                    pages.add(was)
            live = {u: set(self.by_url.get(u) or ()) for u in pages}
        t = time.perf_counter()
        urls, X = self._page_rows(workspace, {u: cs for u, cs in live.items() if cs},
                                  self.vec, fit=False)
        where, colour = (projection.place(np.asarray(X, dtype=np.float32))
                         if urls else (None, None))
        # The chunks of this batch, through the same fit (Addendum IX).
        mine = {c: self.vec[c] for c, _ch, _v in read if c in self.vec and (c in changed or c not in self.pos)}
        cpos, chsv = self._place_chunks(projection, mine)
        ms_transform = (time.perf_counter() - t) * 1000
        with self.lock:
            if projection is not self.projection:
                self.enqueue(batch)
                return None
            for i, u in enumerate(urls):
                if where is None:
                    break
                self.page_pos[u] = self._anchored(u, [float(v) for v in where[i][:self.dims]])
                if colour is not None:
                    self.page_hsv[u] = [float(v) for v in colour[i]]
                self.page_vec[u] = X[i]
            for u in pages - set(urls):
                self.page_pos.pop(u, None)
                self.page_hsv.pop(u, None)
            for c, xyz in cpos.items():
                self.pos[c] = xyz
                if c in chsv:
                    self.hsv[c] = chsv[c]
                self.seq += 1
                self.log.append((self.seq, "chunk", c))
            for c, _ch, _v in read:
                if c not in self.vec and c in self.pos:
                    self.pos.pop(c, None)
                    self.hsv.pop(c, None)
                    self.seq += 1
                    self.log.append((self.seq, "gone", c))
            for u in pages:
                self.seq += 1
                self.log.append((self.seq, "page", u))
            self.placed_total += len(urls)
        if self.engine == "parametric" and self.pumap is not None:
            untrained = [u for u in urls if u not in self.trained]
            if self.scope == "global":
                # Every page the batch touched, trained before or not: a
                # mutated chunk is a diff the model has to learn too (the
                # chunk scope retrains only chunks it has never seen).
                untrained = sorted(pages)
            elif self.scope == "chunks":
                untrained += sorted({self.url_of[c] for c in mine
                                     if c not in self.trained_chunks and c in self.url_of})
            if untrained:
                self._schedule_online(sorted(set(untrained)))
        record = {"batch": len(batch), "pages": len(pages), "placed": len(urls),
                  "ms_transform": round(ms_transform, 1),
                  "ms": round((time.perf_counter() - started) * 1000, 1),
                  "queue_after": len(self.queue), "seq": self.seq, "epoch": self.epoch,
                  "at": round(time.time(), 3)}
        self.batches.append(record)
        if self.on_batch:
            try:
                self.on_batch(record)
            except Exception:                       # noqa: BLE001
                pass
        return record

    def status(self, workspace=None, url: str = "") -> Dict:
        out = super().status(workspace, url)
        out.update({"kind": "page", "centroid": self.centroid,
                    # Chunks placed through the page fit, and the pages it fitted.
                    "projected": len(self.pos) if self.pos else len(self.page_pos),
                    "pages": len(self.page_pos),
                    "chunks_held": len(self.vec), "centroid_ms": dict(self.centroid_ms),
                    "engine": self.engine, "trained_pages": len(self.trained),
                    "pending_online": len(self._pending_online),
                    "saved": dict(self.save_stats or {}),
                    "last_online": self.online_updates[-1] if self.online_updates else None,
                    "scope": self.scope, "scope_why": self.scope_record.get("why"),
                    "scope_decision": {k: v for k, v in self.scope_record.items() if k != "why"},
                    "trained_chunks": len(self.trained_chunks),
                    "global_rows": len(self.rows.row_of) if self.scope == "global" else None,
                    "device": (self.pumap.stats.get("device") if self.pumap is not None else None)})
        if url:
            out["page"] = {"url": url, "chunks": len(self.by_url.get(url) or ()),
                           "pos": self.page_pos.get(url)}
        return out

    def brief(self) -> Dict:
        out = super().brief()
        out.update({"kind": "page", "centroid": self.centroid,
                    "projected": len(self.page_pos)})
        return out

    # -- persistence: the chunk projector's, plus the page-only state ----------
    def save(self, workspace) -> bool:
        import pickle
        path = self._file(workspace)
        if path is None:
            return False
        with self.lock:
            state = {"version": 2, "kind": "page", "dims": self.dims,
                     "centroid": self.centroid, "projection": self.projection,
                     "svd_f": self.svd_f, "url_of": self.url_of, "vec": self.vec,
                     "page_pos": self.page_pos, "page_hsv": self.page_hsv,
                     "pos": self.pos, "hsv": self.hsv, "raw_pos": self.raw_pos,
                     "engine": self.engine,
                     "page_scale": self.page_scale,
                     "page_vec": self.page_vec, "fitted_chunks": self.fitted_chunks,
                     "fitted_points": self.fitted_points, "fit_sample": self.fit_sample,
                     "epoch": self.epoch, "fits": self.fits,
                     "scope": self.scope, "scope_record": self.scope_record,
                     "trained": set(self.trained), "trained_chunks": set(self.trained_chunks),
                     "rows": self.rows if self.scope == "global" else None,
                     "refit_cost": list(self.refit_cost.observed)}
            # Serialised under the lock: the online worker and the drain mutate
            # these dicts in place, and a save now runs while they may be live.
            try:
                blob = pickle.dumps(state, protocol=pickle.HIGHEST_PROTOCOL)
            except Exception as exc:                # noqa: BLE001
                self.fit_error = "save failed: %s: %s" % (type(exc).__name__, exc)
                return False
        try:
            tmp = path.with_suffix(".tmp")
            with open(tmp, "wb") as fh:
                fh.write(blob)
            tmp.replace(path)
            return True
        except Exception as exc:                    # noqa: BLE001
            self.fit_error = "save failed: %s: %s" % (type(exc).__name__, exc)
            return False

    def load(self, workspace) -> bool:
        import pickle
        path = self._file(workspace)
        if path is None or not path.exists():
            return False
        try:
            with open(path, "rb") as fh:
                state = pickle.load(fh)
            if (state.get("version") != 2 or state.get("kind") != "page"
                    or state.get("dims") != self.dims
                    or state.get("centroid") != self.centroid
                    or state.get("projection") is None):
                return False
        except Exception as exc:                    # noqa: BLE001
            self.fit_error = "load failed: %s: %s" % (type(exc).__name__, exc)
            return False
        with self.lock:
            self.projection = state["projection"]
            self.svd_f = state["svd_f"]
            self.url_of, self.vec = state["url_of"], state["vec"]
            self.by_url = {}
            for cid, u in self.url_of.items():
                self.by_url.setdefault(u, set()).add(cid)
            self.page_pos, self.page_hsv = state["page_pos"], state["page_hsv"]
            self.pos, self.hsv = dict(state.get("pos") or {}), _migrate_hsv(dict(state.get("hsv") or {}))
            self.raw_pos = dict(state.get("raw_pos") or {})
            reducer = getattr(self.projection, "reducer", None)
            if type(reducer).__name__ == "Whitened":
                self.pumap, self.engine = reducer.model, "parametric"
            self.page_scale = dict(state.get("page_scale") or {})
            self.page_vec = state["page_vec"]
            self.fitted_chunks = state["fitted_chunks"]
            self.fitted_points = state["fitted_points"]
            self.fit_sample = state["fit_sample"]
            self.epoch = _next_epoch(int(state["epoch"]))
            self.fits = list(state.get("fits") or [])
            self.scope = state.get("scope") or "pages"
            self.scope_record = dict(state.get("scope_record") or {})
            self.trained = set(state.get("trained") or ())
            self.trained_chunks = set(state.get("trained_chunks") or ())
            self.rows = state.get("rows") or _RowMap()
            self.refit_cost.observed = list(state.get("refit_cost") or [])
            self.log.clear()
        # A read, on the store's read connection: no work lock (it held every
        # capture for 16.7 s at start, 2026-10-29).
        rows = workspace.store.lead_vectors()
        changed = [c for c, u, v in rows
                   if c not in self.vec or self.url_of.get(c) != u
                   or not np.allclose(self.vec[c], np.asarray(v, dtype=np.float32), atol=1e-5)]
        held = {c for c, _u, _v in rows}
        gone = [c for c in self.vec if c not in held]
        self.enqueue(changed + gone)
        self.fits.append({"epoch": self.epoch, "loaded": True, "kind": "page",
                          "changed": len(changed), "gone": len(gone),
                          "at": round(time.time(), 3)})
        return True


#: The sidecar's one projector. `None` until `serve()` makes it.
PROJECTOR: Optional[ChunkProjector] = None


def projector() -> Optional[ChunkProjector]:
    return PROJECTOR
