"""Unit tests for G-495 lag, lock-wait, and client-timeout observability."""

from __future__ import annotations

import json
import socket
import threading
import time
import urllib.request
from http.server import ThreadingHTTPServer

from domvec.obsidian import front, sidecar


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def test_held_lock_records_live_waiters_and_slow_waits():
    lk = sidecar._HeldLock()
    entered = threading.Event()
    waiter_started = threading.Event()
    snapshots = []

    def holder():
        with lk:
            entered.set()
            waiter_started.wait(timeout=2.0)
            time.sleep(0.22)

    def waiter():
        entered.wait(timeout=2.0)
        tid = threading.get_ident()
        sidecar._THREAD_LOCK_WAIT[tid] = 0.0
        waiter_started.set()
        with lk:
            time.sleep(0.005)
        snapshots.append(sidecar._THREAD_LOCK_WAIT.pop(tid, 0.0))

    t1 = threading.Thread(target=holder, name="holder-t")
    t2 = threading.Thread(target=waiter, name="waiter-t")
    t1.start()
    t2.start()
    waiter_started.wait(timeout=2.0)
    time.sleep(0.05)
    mid = lk.report()
    t1.join(timeout=3.0)
    t2.join(timeout=3.0)
    after = lk.report()

    assert mid["holder"] is not None
    assert len(mid["waiters"]) == 1
    assert mid["waiters"][0]["thread"] == "waiter-t"
    assert snapshots and snapshots[0] >= 160.0
    assert any(w["waited_ms"] >= 150.0 and w["thread"] == "waiter-t" for w in after["slow_waits"])


def test_front_and_worker_lag_state_and_planted_arm():
    backend_port = _free_port()
    public_port = _free_port()
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    srv = ThreadingHTTPServer(("127.0.0.1", backend_port), sidecar._Handler)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    fstate = front.start_front(public_port, backend_port, {"supervised": True, "front": True})
    try:
        # Wait briefly for front poller
        time.sleep(0.2)
        sidecar.PLANT_NO_LAG_STATE[0] = False

        # 1. Push plugin lag event through front
        req_ev = urllib.request.Request(
            f"http://127.0.0.1:{public_port}/lag_events",
            data=json.dumps({
                "seq": 7,
                "totals": {"interactions": 1, "timeouts": 1, "errors": 1, "episodes": 1},
                "frames_10s": {"frames": 60, "hitches_100ms": 1, "max_ms": 185.0},
                "slow_or_failed_calls": [{"route": "/lag_probe_hold", "timed_out": True, "ms": 115.0}],
            }).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with opener.open(req_ev, timeout=3.0) as r:
            assert json.load(r)["ok"] is True

        # 2. Trigger real _WORK_LOCK contention on worker via front
        def do_hold(ms: int):
            req = urllib.request.Request(
                f"http://127.0.0.1:{public_port}/lag_probe_hold",
                data=json.dumps({"hold_lock_ms": ms}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with opener.open(req, timeout=5.0) as r:
                return json.load(r)

        t_hold = threading.Thread(target=do_hold, args=(320,))
        t_hold.start()
        time.sleep(0.04)
        do_hold(10)
        t_hold.join(timeout=3.0)

        with opener.open(f"http://127.0.0.1:{public_port}/lag_state", timeout=3.0) as r:
            clean = json.load(r)

        assert clean["ok"] is True
        assert clean["plugin"]["seq"] == 7
        assert any(w["waited_ms"] >= 150 for w in clean["worker"]["work_lock"]["slow_waits"])
        assert any(sr["lock_wait_ms"] >= 150 for sr in clean["worker"]["slow_requests"])

        # 3. Planted arm (`no-lag-state`) suppresses lag telemetry on both front and worker
        req_plant = urllib.request.Request(
            f"http://127.0.0.1:{public_port}/plant",
            data=json.dumps({"name": "no-lag-state", "on": True}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with opener.open(req_plant, timeout=3.0) as r:
            assert json.load(r)["on"] is True

        with opener.open(f"http://127.0.0.1:{public_port}/lag_state", timeout=3.0) as r:
            planted = json.load(r)
        assert planted.get("planted_off") is True
        assert planted["plugin"] == {}
        assert planted["worker"] == {}
    finally:
        sidecar.PLANT_NO_LAG_STATE[0] = False
        fstate.plant_no_lag = False
        fstate.server.shutdown()
        srv.shutdown()


def test_front_answers_options_preflight_on_any_route_even_without_backend():
    unused_backend = _free_port()
    public_port = _free_port()
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    fstate = front.start_front(public_port, unused_backend, {"supervised": True, "front": True})
    try:
        for route in ("/ego/tag", "/note", "/search", "/project"):
            req = urllib.request.Request(f"http://127.0.0.1:{public_port}{route}", method="OPTIONS")
            t0 = time.perf_counter()
            with opener.open(req, timeout=2.0) as r:
                assert r.status in (200, 204)
            assert (time.perf_counter() - t0) < 0.25
    finally:
        fstate.server.shutdown()


def test_ego_hits_scores_pinned_cids_beyond_page_k_and_requeue_skips_when_idle(tmp_path):
    class _Hit:
        def __init__(self, cid: str, score: float):
            self.cid = cid
            self.score = score

    class _Chunk:
        def __init__(self, cid: str, url: str):
            self.cid = cid
            self.url = url

    class _Store:
        def __init__(self, chunks):
            self._chunks = chunks

        def chunk(self, cid: str):
            return self._chunks.get(cid)

    class _FakeWorkspace:
        def __init__(self, path):
            self.path = path
            self.requeue_calls = 0
            self.store = _Store({
                "pinned_rank_40": _Chunk("pinned_rank_40", "https://example.org/big"),
                "pinned_other": _Chunk("pinned_other", "https://other.org/doc"),
            })

        def search(self, query: str, k: int = 20, scope_url: str = ""):
            if scope_url == "https://example.org/big":
                # Put 39 unpinned chunks ahead of `pinned_rank_40` so k=20 would miss it!
                rows = [_Hit(f"unpinned_{i}", 1.0 - i * 0.01) for i in range(39)]
                rows.append(_Hit("pinned_rank_40", 0.55))
                return rows[:k]
            if scope_url == "https://other.org/doc":
                return [_Hit("pinned_other", 0.72)][:k]
            return []

        def requeue_unembedded(self):
            self.requeue_calls += 1
            return {"found": 0, "requeued": 0}

    ws = _FakeWorkspace(tmp_path)
    prev_ego = dict(loaded=sidecar.EGO["loaded"], urls=set(sidecar.EGO["urls"]), cids=set(sidecar.EGO["cids"]))
    prev_req_at = sidecar._REQUEUED_AT[0]
    prev_req_w = sidecar._REQUEUED_WRITE_AT[0]
    prev_lw = sidecar._LAST_WRITE[0]
    try:
        sidecar.EGO["loaded"] = str(tmp_path / "ego.json")
        sidecar.EGO["urls"] = set()
        sidecar.EGO["cids"] = {"pinned_rank_40", "pinned_other"}

        sidecar.PLANT_PIN_NOT_IN_EGO[0] = False
        clean_hits = sidecar._ego_hits(ws, "ergonomics", want=10)
        assert [h.cid for h in clean_hits] == ["pinned_other", "pinned_rank_40"]

        sidecar.PLANT_PIN_NOT_IN_EGO[0] = True
        planted_hits = sidecar._ego_hits(ws, "ergonomics", want=10)
        assert planted_hits == []
        sidecar.PLANT_PIN_NOT_IN_EGO[0] = False

        # Idle requeue gating (`G-502`)
        sidecar.PLANT_ALWAYS_REQUEUE_SCAN[0] = False
        sidecar._REQUEUED_AT[0] = 0.0
        sidecar._REQUEUED_WRITE_AT[0] = -1.0
        sidecar._LAST_WRITE[0] = 100.0
        sidecar._requeue_unembedded_due(ws, every=0.0)
        assert ws.requeue_calls == 1
        # Second idle tick with no new writes skips scanning completely
        sidecar._REQUEUED_AT[0] = 0.0
        sidecar._requeue_unembedded_due(ws, every=0.0)
        assert ws.requeue_calls == 1
        # Planted arm scans even when no writes occurred
        sidecar.PLANT_ALWAYS_REQUEUE_SCAN[0] = True
        sidecar._REQUEUED_AT[0] = 0.0
        sidecar._requeue_unembedded_due(ws, every=0.0)
        assert ws.requeue_calls == 2
        # Clean arm scans again once _LAST_WRITE advances
        sidecar.PLANT_ALWAYS_REQUEUE_SCAN[0] = False
        sidecar._LAST_WRITE[0] = 101.0
        sidecar._REQUEUED_AT[0] = 0.0
        sidecar._requeue_unembedded_due(ws, every=0.0)
        assert ws.requeue_calls == 3
    finally:
        sidecar.PLANT_PIN_NOT_IN_EGO[0] = False
        sidecar.PLANT_ALWAYS_REQUEUE_SCAN[0] = False
        sidecar.EGO.update(prev_ego)
        sidecar._REQUEUED_AT[0] = prev_req_at
        sidecar._REQUEUED_WRITE_AT[0] = prev_req_w
        sidecar._LAST_WRITE[0] = prev_lw
