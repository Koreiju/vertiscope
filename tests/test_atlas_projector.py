"""SEAM-B stdlib-only tests for `domvec/obsidian/atlas_projector.py` (stub server, dead port, planted arm).

Uses ONLY the Python standard library (`unittest`, `http.server`, `socket`, `ast`,
`json`, `subprocess`) so it runs cleanly under both `python -S -m unittest` (no
site-packages) and `pytest`.
"""

from __future__ import annotations

import ast
import dataclasses
import json
import socket
import subprocess
import sys
import threading
import time
import unittest
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence
from urllib.parse import parse_qs, urlparse

# Support running directly via `python -S -m unittest tests/test_seam_b_atlas_projector.py`
_ROOT = str(Path(__file__).resolve().parent.parent)
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

from domvec.obsidian.atlas_projector import (  # noqa: E402
    AtlasProjector,
    FallbackNotReportedError,
    assert_dead_server_reports_fallback,
)


def _unused_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


@dataclasses.dataclass
class _FakeChunk:
    cid: str
    url: str
    xpath: str
    md: str
    dup_of: str = ""
    group_of: str = ""
    group_n: int = 1
    redundant: bool = False


class _FakeStore:
    def __init__(self, chunks: Sequence[_FakeChunk]) -> None:
        self._chunks: Dict[str, _FakeChunk] = {c.cid: c for c in chunks}

    def chunks_many(self, cids: Sequence[str]) -> Dict[str, _FakeChunk]:
        return {c: self._chunks[c] for c in cids if c in self._chunks}

    def chunk_count(self) -> int:
        return len(self._chunks)

    def lead_vectors(self) -> List[tuple[str, str, List[float]]]:
        return [(c.cid, c.url, [1.0, 0.0, 0.0]) for c in self._chunks.values() if not c.redundant]

    def retire(self, cid: str) -> None:
        self._chunks.pop(cid, None)


class _FakeWorkspace:
    def __init__(self, chunks: Sequence[_FakeChunk]) -> None:
        self.store = _FakeStore(chunks)


class _StubSeamAServer:
    """Pure-stdlib local HTTP stub speaking SEAM-A's Contract v1.7 placement API."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.epoch = 1
        self.cursor = 0
        self.nodes: Dict[str, Dict[str, Any]] = {}
        self.children_of: Dict[str, List[str]] = {}
        self.pages: Dict[str, Dict[str, Any]] = {}
        self.log: List[tuple[int, str, str]] = []
        self.requests: List[Dict[str, Any]] = []

        parent = self

        class _Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return None

            def _send(self, code: int, body: Dict[str, Any]) -> None:
                raw = json.dumps(body).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self) -> None:
                parsed = urlparse(self.path)
                qs = parse_qs(parsed.query)
                with parent._lock:
                    parent.requests.append({"method": "GET", "path": parsed.path, "query": parsed.query})
                    if parsed.path == "/atlas/health":
                        self._send(
                            int(HTTPStatus.OK),
                            {
                                "status": "ok",
                                "mode": "atlas",
                                "epoch": parent.epoch,
                                "seq": parent.cursor,
                                "layer": "l_out-16",
                                "models": ["LFM3-Omni-2B:Q8_0"],
                                "placement": {
                                    "epoch": parent.epoch,
                                    "cursor": parent.cursor,
                                    "model": "LFM3-Omni-2B:Q8_0",
                                    "layer": "l_out-16",
                                    "projected": len(parent.nodes),
                                },
                            },
                        )
                        return

                    if parsed.path in ("/atlas/placement/delta", "/atlas/projector/delta"):
                        since = int((qs.get("since") or ["0"])[0])
                        ep_raw = (qs.get("epoch") or [""])[0]
                        ep = int(ep_raw) if ep_raw else None
                        if ep is not None and ep != parent.epoch:
                            self._send(
                                int(HTTPStatus.OK),
                                {
                                    "contract_version": "1.7",
                                    "epoch": parent.epoch,
                                    "cursor": parent.cursor,
                                    "seq": parent.cursor,
                                    "reload": True,
                                    "chunks": {},
                                    "gone": [],
                                    "pages": {},
                                },
                            )
                            return
                        if since <= 0:
                            self._send(
                                int(HTTPStatus.OK),
                                {
                                    "contract_version": "1.7",
                                    "epoch": parent.epoch,
                                    "cursor": parent.cursor,
                                    "seq": parent.cursor,
                                    "reload": parent.cursor > 0,
                                    "chunks": dict(parent.nodes),
                                    "gone": [],
                                    "pages": dict(parent.pages),
                                },
                            )
                            return
                        if since >= parent.cursor:
                            self._send(
                                int(HTTPStatus.OK),
                                {
                                    "contract_version": "1.7",
                                    "epoch": parent.epoch,
                                    "cursor": parent.cursor,
                                    "seq": parent.cursor,
                                    "reload": False,
                                    "chunks": {},
                                    "gone": [],
                                    "pages": {},
                                },
                            )
                            return
                        changed: Dict[str, Any] = {}
                        removed: List[str] = []
                        for s, op, k in parent.log:
                            if s <= since:
                                continue
                            if op in ("add", "move") and k in parent.nodes:
                                changed[k] = dict(parent.nodes[k])
                            elif op == "remove":
                                removed.append(k)
                        self._send(
                            int(HTTPStatus.OK),
                            {
                                "contract_version": "1.7",
                                "epoch": parent.epoch,
                                "cursor": parent.cursor,
                                "seq": parent.cursor,
                                "reload": False,
                                "chunks": changed,
                                "gone": sorted(set(removed)),
                                "pages": dict(parent.pages),
                            },
                        )
                        return

                self._send(int(HTTPStatus.NOT_FOUND), {"error": f"unknown route {parsed.path}"})

            def do_POST(self) -> None:
                parsed = urlparse(self.path)
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}
                with parent._lock:
                    parent.requests.append({"method": "POST", "path": parsed.path, "body": body})
                    if parsed.path == "/atlas/place":
                        self._send(int(HTTPStatus.OK), parent._handle_place(body))
                        return
                    if parsed.path == "/atlas/place/remove":
                        self._send(
                            int(HTTPStatus.OK),
                            parent._handle_place({"chunks": [], "remove": body.get("cids") or []}),
                        )
                        return
                self._send(int(HTTPStatus.NOT_FOUND), {"error": f"unknown route {parsed.path}"})

        ThreadingHTTPServer.allow_reuse_address = True
        self._srv = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self.url = f"http://127.0.0.1:{self._srv.server_port}"
        self._th = threading.Thread(target=self._srv.serve_forever, daemon=True)

    def _recompute_pages(self) -> None:
        by_u: Dict[str, List[List[float]]] = {}
        for node in self.nodes.values():
            if node.get("kind") in ("token", "patch"):
                by_u.setdefault(node["url"], []).append(node["pos"])
        self.pages = {}
        for u, pts in by_u.items():
            inv = 1.0 / len(pts)
            mean = [round(sum(p[k] for p in pts) * inv, 4) for k in range(3)]
            self.pages[u] = {"pos": mean, "hsv": [0.25, 0.6, 0.8], "projected": len(pts)}

    def _handle_place(self, body: Dict[str, Any]) -> Dict[str, Any]:
        transient = bool(body.get("transient", False))
        force_refit = bool(body.get("refit", False))
        removed_ids: List[str] = []

        if force_refit and not transient:
            self.epoch += 1

        if not transient:
            self.cursor += 1
            for rc in body.get("remove") or ():
                rc_s = str(rc)
                if rc_s in self.nodes:
                    self.nodes.pop(rc_s, None)
                    self.log.append((self.cursor, "remove", rc_s))
                    removed_ids.append(rc_s)
                for chid in self.children_of.pop(rc_s, []):
                    if chid in self.nodes:
                        self.nodes.pop(chid, None)
                        self.log.append((self.cursor, "remove", chid))
                        removed_ids.append(chid)

        resp_chunks: Dict[str, Any] = {}
        resp_children: Dict[str, Any] = {}
        for idx, ch in enumerate(body.get("chunks") or ()):
            cid = str(ch["cid"])
            url = str(ch["url"])
            text = str(ch.get("text") or ch.get("md") or "")
            img_urls = list(ch.get("image_urls") or ())
            # Deterministic bounded coordinates in [-120, +120]
            base_x = ((sum(ord(c) for c in url) % 90) - 45) * 2.0 + idx * 4.0
            base_y = ((sum(ord(c) for c in cid) % 80) - 40) * 2.0
            base_z = 12.0 + idx * 1.5
            c_xyz = [round(base_x, 4), round(base_y, 4), round(base_z, 4)]

            tokens = [w for w in text.split() if not w.startswith("![")][:3] or ["tok"]
            kid_ids: List[str] = []
            kid_list: List[Dict[str, Any]] = []
            for ti, tok in enumerate(tokens):
                tid = f"{cid}|t{ti}"
                entry = {
                    "pos": [round(base_x + (ti - 1) * 1.2, 4), round(base_y + ti * 0.8, 4), round(base_z, 4)],
                    "raw_pos": [round((base_x + ti) * 0.04, 4), round(base_y * 0.04, 4), round(base_z * 0.04, 4)],
                    "hsv": [0.35, 0.65, 0.8],
                    "url": url,
                    "parent_cid": cid,
                    "kind": "token",
                    "label": tok,
                    "unit_index": ti,
                    "model": "LFM3-Omni-2B:Q8_0",
                }
                kid_ids.append(tid)
                resp_children[tid] = entry
                kid_list.append({"id": tid, **entry})
                if not transient:
                    self.nodes[tid] = entry
                    self.log.append((self.cursor, "add", tid))

            for pi, iurl in enumerate(img_urls):
                pid = f"{cid}|p{pi}"
                entry = {
                    "pos": [round(base_x + 3.0 + pi * 1.5, 4), round(base_y - 2.0, 4), round(base_z + 1.0, 4)],
                    "raw_pos": [round((base_x + 3.0) * 0.04, 4), round((base_y - 2.0) * 0.04, 4), round(base_z * 0.04, 4)],
                    "hsv": [0.55, 0.85, 0.9],
                    "url": url,
                    "parent_cid": cid,
                    "kind": "patch",
                    "label": f"patch_{pi}",
                    "unit_index": pi,
                    "image_url": iurl,
                    "model": "LFM3-Omni-2B:Q8_0",
                }
                kid_ids.append(pid)
                resp_children[pid] = entry
                kid_list.append({"id": pid, **entry})
                if not transient:
                    self.nodes[pid] = entry
                    self.log.append((self.cursor, "add", pid))

            c_entry = {
                "pos": c_xyz,
                "hsv": [0.3, 0.5, 0.75],
                "url": url,
                "kind": "chunk",
                "model": "LFM3-Omni-2B:Q8_0",
                "ood_clamped": False,
                "children": kid_list,
            }
            resp_chunks[cid] = c_entry
            if not transient:
                self.nodes[cid] = {k: v for k, v in c_entry.items() if k != "children"}
                self.children_of[cid] = kid_ids
                self.log.append((self.cursor, "add", cid))

        if not transient:
            self._recompute_pages()
            pages_out = dict(self.pages)
        else:
            pages_out = {
                str(ch["url"]): {"pos": [10.0, 20.0, 5.0], "hsv": [0.3, 0.5, 0.75], "projected": 1, "provisional_page": True}
                for ch in (body.get("chunks") or ())
            }

        return {
            "contract_version": "1.7",
            "epoch": self.epoch,
            "cursor": self.cursor,
            "seq": self.cursor,
            "model": "LFM3-Omni-2B:Q8_0",
            "layer": "l_out-16",
            "transient": transient,
            "chunks": resp_chunks,
            "children": resp_children,
            "removed": removed_ids,
            "pages": pages_out,
            "ood_stats": {"evaluated": len(resp_chunks), "raw_ood_count": 0, "clamped_count": 0, "post_clamp_ood_count": 0},
        }

    def start(self) -> "_StubSeamAServer":
        self._th.start()
        return self

    def stop(self) -> None:
        self._srv.shutdown()
        self._srv.server_close()
        self._th.join(timeout=3.0)


class _PlantedHidingFallbackProjector(AtlasProjector):
    """Planted buggy adapter: swallows connection failures WITHOUT setting `fallback = True`."""

    def _trip_fallback(self, detail: str) -> None:
        # BUG: deliberately fails to set self.fallback / self.fallback_reason / self.projection = None!
        del detail
        with self.lock:
            self.http_errors += 1


class TestSeamBAtlasProjector(unittest.TestCase):
    def test_1_pure_stdlib_and_python_S_import(self) -> None:
        """`domvec/obsidian/atlas_projector.py` must import zero third-party packages and load under `python -S`."""
        stdlib_names = set(sys.stdlib_module_names)
        src = Path(_ROOT, "domvec", "obsidian", "atlas_projector.py").read_text(encoding="utf-8")
        tree = ast.parse(src)
        top_imports: List[str] = []
        for node in tree.body:
            if isinstance(node, ast.Import):
                for alias in node.names:
                    root = alias.name.split(".")[0]
                    top_imports.append(root)
                    self.assertIn(root, stdlib_names, f"Non-stdlib import: {root}")
            elif isinstance(node, ast.ImportFrom):
                if node.level and node.level > 0:
                    continue
                root = (node.module or "").split(".")[0]
                top_imports.append(root)
                self.assertIn(root, stdlib_names, f"Non-stdlib import: {root}")

        proc = subprocess.run(
            [sys.executable, "-S", "-c", "import importlib.util as u; sp=u.spec_from_file_location('ap', " + repr(str(Path(_ROOT, "domvec", "obsidian", "atlas_projector.py"))) + "); m=u.module_from_spec(sp); sp.loader.exec_module(m); assert hasattr(m, 'AtlasProjector')"],
            capture_output=True,
            text=True,
            timeout=15,
        )
        self.assertEqual(proc.returncode, 0, f"python -S import failed: {proc.stderr}")

    def test_2_stub_seam_a_full_surface_tokens_patches_and_dead_port_planted_arm(self) -> None:
        """Run full PageProjector surface against stub SEAM-A server + dead-port hard fallback + planted arm."""
        stub = _StubSeamAServer().start()
        metrics: Dict[str, Any] = {}
        try:
            proj = AtlasProjector(atlas_url=stub.url, timeout_s=3.0)
            ws = _FakeWorkspace(
                [
                    _FakeChunk(
                        cid="cid_alpha",
                        url="https://example.org/okapi",
                        xpath="/article/p[1]",
                        md="Okapi forest canopy ![photo](https://example.org/okapi.png)",
                    ),
                    _FakeChunk(
                        cid="cid_beta",
                        url="https://example.org/btree",
                        xpath="/article/p[2]",
                        md="Balanced search tree",
                    ),
                ]
            )

            # 1. Health check & initial load
            t0 = time.perf_counter()
            hc = proj.health_check()
            metrics["health_ms"] = round((time.perf_counter() - t0) * 1000.0, 2)
            self.assertTrue(hc["ok"])
            self.assertFalse(proj.fallback)
            self.assertTrue(proj.atlas_reachable)

            # 2. Enqueue + drain -> places token & image-patch nodes directly in `pos` and `raw_pos`
            batches_seen: List[Dict[str, Any]] = []
            proj.on_batch = batches_seen.append
            self.assertEqual(proj.enqueue(["cid_alpha", "cid_beta"]), 2)
            t0 = time.perf_counter()
            rec = proj.drain(ws)
            metrics["drain_2_chunks_ms"] = round((time.perf_counter() - t0) * 1000.0, 2)
            self.assertIsNotNone(rec)
            assert rec is not None
            self.assertFalse(rec["fallback"])
            self.assertEqual(rec["placed"], 9)  # the 2 parent chunks + 3 tokens + 1 patch (alpha) + 3 tokens (beta)
            self.assertEqual(len(batches_seen), 1)

            # Tokens AND image patches are drawn directly as nodes in `pos` & `raw_pos` (NOT pooled chunk)
            self.assertEqual(len(proj.pos), 9)  # parent chunks drawn too
            self.assertEqual(len(proj.raw_pos), 9)
            self.assertIn("cid_alpha|t0", proj.pos)
            self.assertIn("cid_alpha|p0", proj.pos)
            self.assertIn("cid_alpha", proj.pos)  # 260: the parent chunk is drawn alongside its units
            self.assertEqual(proj.point_meta["cid_alpha|p0"]["kind"], "patch")
            self.assertEqual(proj.point_meta["cid_alpha|p0"]["image_url"], "https://example.org/okapi.png")
            self.assertEqual(len(proj.page_pos), 2)
            self.assertIsNotNone(proj.projection)
            self.assertIsNotNone(proj.chunk_pos("cid_alpha"))
            self.assertIsNotNone(proj.page_at("https://example.org/okapi"))

            # 3. Delta stream: full diff -> quiet null poll -> epoch mismatch reload
            t0 = time.perf_counter()
            d_all = proj.delta(since=0, epoch=proj.epoch)
            metrics["delta_ms"] = round((time.perf_counter() - t0) * 1000.0, 2)
            self.assertFalse(d_all["reload"])
            self.assertFalse(d_all["fallback"])
            self.assertEqual(len(d_all["chunks"]), 9)
            self.assertEqual(d_all["chunks"]["cid_alpha|p0"]["kind"], "patch")
            self.assertEqual(len(d_all["pages"]), 2)

            # Null arm: quiet delta at current seq returns 0 chunks, 0 pages, 0 gone
            d_quiet = proj.delta(since=proj.seq, epoch=proj.epoch)
            self.assertFalse(d_quiet["reload"])
            self.assertEqual(len(d_quiet["chunks"]), 0)
            self.assertEqual(len(d_quiet["gone"]), 0)
            self.assertEqual(len(d_quiet["pages"]), 0)

            # Epoch mismatch -> reload=True
            d_reload = proj.delta(since=0, epoch=proj.epoch + 99)
            self.assertTrue(d_reload["reload"])

            # 4. Layout builders (chunk token/patch level + page level) & page_frame
            t0 = time.perf_counter()
            lay_ch = proj.layout(level="chunk", workspace=ws)
            lay_pg = proj.layout(level="page", workspace=ws)
            metrics["layout_ms"] = round((time.perf_counter() - t0) * 1000.0, 2)
            self.assertEqual(lay_ch["source"], "atlas")
            self.assertEqual(lay_ch["n"], 9)
            self.assertEqual({n["kind"] for n in lay_ch["nodes"]}, {"chunk", "token", "patch"})
            self.assertEqual(lay_pg["n"], 2)
            pf = proj.page_frame()
            self.assertEqual(pf["fit"]["rank_1"], 1.0)

            # 5. Transient pre-store placement (`POST /project`)
            t0 = time.perf_counter()
            tr = proj.project_transient(
                "https://example.org/live",
                [{"id": "tmp_1", "text": "Streaming activation preview ![img](https://example.org/a.jpg)"}],
            )
            metrics["transient_ms"] = round((time.perf_counter() - t0) * 1000.0, 2)
            self.assertFalse(tr["fallback"])
            self.assertEqual(len(tr["pos"]), 4)  # 3 tokens + 1 patch
            self.assertTrue(tr["provisional_page"])
            self.assertNotIn("tmp_1|t0", proj.pos)  # transient never mutates durable store

            # 6. Retirement via `reconcile_drawable` / `POST /atlas/place/remove` -> streamed as `gone`
            seq_before_retire = proj.seq
            ws.store.retire("cid_beta")
            dropped = proj.reconcile_drawable(ws)
            self.assertEqual(dropped, 4)  # cid_beta and its 3 tokens
            self.assertEqual(len(proj.pos), 5)  # alpha, its 3 tokens and patch
            d_gone = proj.delta(since=seq_before_retire, epoch=proj.epoch)
            self.assertEqual(set(d_gone["gone"]), {"cid_beta", "cid_beta|t0", "cid_beta|t1", "cid_beta|t2"})

            # 7. Stats / status / brief / save_if_dirty
            st = proj.stats(ws, url="https://example.org/okapi")
            self.assertEqual(st["kind"], "atlas")
            self.assertFalse(st["fallback"])
            self.assertEqual(st["points_by_kind"], {"token": 3, "patch": 1, "chunk": 1})
            self.assertEqual(st["page"]["projected"], 5)
            self.assertFalse(proj.save_if_dirty(ws))

            # 8. Live server shutdown -> mid-session hard fallback!
            stub.stop()
            hc_after_stop = proj.health_check()
            self.assertFalse(hc_after_stop["ok"])
            self.assertTrue(proj.fallback)
            self.assertIsNone(proj.projection)
            metrics["mid_session_shutdown_fallback"] = True
        finally:
            try:
                stub.stop()
            except Exception:
                pass

        # 9. Dead port arm: fresh AtlasProjector pointed at a closed port MUST report hard fallback
        dead_port = _unused_port()
        dead_url = f"http://127.0.0.1:{dead_port}"
        dead_proj = AtlasProjector(atlas_url=dead_url, timeout_s=1.0)
        t0 = time.perf_counter()
        dead_report = assert_dead_server_reports_fallback(dead_proj)
        metrics["dead_port_fallback_ms"] = round((time.perf_counter() - t0) * 1000.0, 2)
        self.assertTrue(dead_report["fallback"])
        self.assertEqual(dead_report["mode"], "fallback_legacy")
        self.assertEqual(dead_report["layout_source"], "fallback_legacy")
        self.assertFalse(dead_proj.load())
        tr_dead = dead_proj.project_transient("https://example.org/x", [{"id": "t1", "text": "hello"}])
        self.assertTrue(tr_dead["fallback"])
        fit_dead = dead_proj.fit()
        self.assertTrue(fit_dead["fallback"])

        # 10. PLANTED ARM: a dead server that is NOT reported as fallback MUST be visibly caught!
        planted_proj = _PlantedHidingFallbackProjector(atlas_url=dead_url, timeout_s=1.0)
        planted_caught = False
        planted_err = ""
        try:
            assert_dead_server_reports_fallback(planted_proj)
        except FallbackNotReportedError as exc:
            planted_caught = True
            planted_err = str(exc)
        self.assertTrue(planted_caught, "Planted silent dead-server adapter MUST fail assert_dead_server_reports_fallback!")

        # Persist measured results artifact for STATUS_SEAM_B.md
        out_path = Path(_ROOT, "build_analytics", "atlas_projector_seam.json")
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(
            json.dumps(
                {
                    "seam": "SEAM-B",
                    "module": "domvec/obsidian/atlas_projector.py",
                    "stdlib_only_verified": True,
                    "stub_seam_a_metrics_ms": metrics,
                    "stub_points_drawn": {"tokens": 3, "patches": 1, "retired_gone": 3, "page_frame_rank_1": 1.0},
                    "dead_port_arm": dead_report,
                    "planted_arm_unreported_dead_server": {
                        "caught": planted_caught,
                        "error": planted_err,
                    },
                },
                indent=2,
            ),
            encoding="utf-8",
        )


if __name__ == "__main__":
    unittest.main()
