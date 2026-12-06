"""The sidecar's FRONT process (PLUGIN_GOAL 143/148, step 1 of the split).

"Youll have to fix the way the sidecar is run too" (2026-11-08); the shape
the reader approved (148): "one small process always answers the plugin and
never waits; separate worker processes own the store, the embedding encoder,
and the UMAP fit".

This is that small process. It runs INSIDE the supervisor, which already
outlives every crash and restart of the working process, and it owns the
public port. The working process (`serve`) listens on an internal port.

- `/health` is answered at once from the last health the front read from
  the worker (a poller thread, every few seconds). While the worker is
  starting, restarting or stuck behind the store, the plugin still gets an
  answer -- marked `backend: starting|busy` -- instead of a refused port or a
  20 s timeout, and the launch it reports is the SUPERVISOR's (so the plugin
  never records the internal port as the sidecar to restart).
- Everything else is passed through to the worker unchanged and streamed
  back as it arrives. A worker that is down answers 503 at once.

Writes nothing, reads no store: a proxy and a cache.
"""
from __future__ import annotations

from collections import deque
import http.client
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Dict, Optional

#: The worker's port, relative to the public one.
BACKEND_OFFSET = 100

_HOP = {"connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
        "te", "trailers", "transfer-encoding", "upgrade"}


class _State:
    def __init__(self, backend_port: int, launch: Dict) -> None:
        self.backend_port = backend_port
        self.launch = launch
        self.health: Optional[Dict] = None
        self.health_at = 0.0
        self.backend = "starting"
        self.stop_requested = False
        self.stats = {
            "proxied": 0, "health_served": 0, "refused": 0, "polls": 0,
            "client_disconnects": 0, "backend_errors": 0, "slow_500ms": 0,
        }
        self._req_seq = 0
        self._lock = threading.Lock()
        self.in_flight: Dict[int, Dict] = {}
        self.slow_or_failed: "deque" = deque(maxlen=80)
        self.plugin_lag: Dict = {}
        self.worker_lag: Optional[Dict] = None
        self.worker_lag_at = 0.0
        self.plant_no_lag = False


def _poll_worker_lag(state: _State, timeout: float = 1.5) -> Optional[Dict]:
    try:
        c = http.client.HTTPConnection("127.0.0.1", state.backend_port, timeout=timeout)
        c.request("GET", "/lag_state")
        r = c.getresponse()
        raw = r.read() or b"{}"
        c.close()
        if r.status == 200:
            got = json.loads(raw)
            state.worker_lag = got
            state.worker_lag_at = time.time()
            return got
    except Exception:                               # noqa: BLE001
        pass
    return None


def _poll(state: _State, stop: threading.Event, every: float = 3.0) -> None:
    while not stop.is_set():
        state.stats["polls"] += 1
        try:
            c = http.client.HTTPConnection("127.0.0.1", state.backend_port, timeout=30)
            c.request("GET", "/health")
            r = c.getresponse()
            body = json.loads(r.read() or b"{}")
            c.close()
            state.health, state.health_at, state.backend = body, time.time(), "up"
            _poll_worker_lag(state, timeout=2.0)
        except ConnectionRefusedError:
            state.backend = "starting"
        except Exception:                               # noqa: BLE001 -- a timeout: up, busy
            state.backend = "busy" if state.health is not None else "starting"
        stop.wait(every)


def health_body(state: _State) -> Dict:
    """The /health the front answers: the worker's last, marked with what the
    front knows now. `backend: dead` when the supervisor has seen the worker's
    fatal dump (`supervise.WORKER`) and the worker has not answered since --
    a cached `ok` from before the crash otherwise read "busy" for twenty
    minutes (2026-11-14). Planted `DOMVEC_PLANT_NO_FATAL_WATCH=1`: as before."""
    body = dict(state.health or {"ok": True})
    backend = state.backend
    from . import supervise as _sv
    w = dict(_sv.WORKER)
    fatal_at = w.get("fatal_at")
    if fatal_at and backend != "up" and state.health_at <= fatal_at and os.environ.get("DOMVEC_PLANT_NO_FATAL_WATCH") != "1":
        backend = "dead"
        body["ok"] = False
        body["worker"] = {"pid": w.get("pid"), "fatal_s_ago": round(time.time() - fatal_at, 1),
                          "unkillable": bool(w.get("unkillable_at"))}
    body.update({"backend": backend, "front": True,
                 "front_age_s": round(time.time() - state.health_at, 1) if state.health_at else None,
                 "launch": state.launch})
    return body


def _handler(state: _State):
    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a) -> None:          # the worker keeps the request log
            pass

        def _json(self, code: int, body: Dict) -> None:
            raw = json.dumps(body).encode("utf-8")
            try:
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("Access-Control-Allow-Origin", "app://obsidian.md")  # only Obsidian may read answers cross-origin (the audit, 2026-12-06)
                self.end_headers()
                self.wfile.write(raw)
            except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
                pass

        def _cors_preflight(self) -> None:
            try:
                self.send_response(204)
                self.send_header("Access-Control-Allow-Origin", "app://obsidian.md")  # only Obsidian may read answers cross-origin (the audit, 2026-12-06)
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Domvec-Client")
                self.send_header("Access-Control-Max-Age", "600")
                self.send_header("Content-Length", "0")
                self.end_headers()
            except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
                pass

        def _lag_state_body(self) -> Dict:
            if state.plant_no_lag:
                return {
                    "ok": True,
                    "planted_off": True,
                    "front": {"in_flight": [], "slow_or_failed": [], "stats": {}},
                    "worker": {},
                    "plugin": {},
                }
            now_mono = time.perf_counter()
            now_wall = time.time()
            in_flight = [
                {
                    "id": item["id"],
                    "method": item["method"],
                    "route": item["route"],
                    "path": item["path"][:140],
                    "at": item["at"],
                    "elapsed_ms": round((now_mono - item["mono"]) * 1000, 1),
                }
                for item in list(state.in_flight.values())
            ]
            fresh_worker = _poll_worker_lag(state, timeout=1.2)
            worker_data = dict(fresh_worker or state.worker_lag or {})
            if fresh_worker is None:
                worker_data["worker_lag_timeout"] = state.backend != "starting"
                worker_data["cached_age_s"] = (
                    round(now_wall - state.worker_lag_at, 1) if state.worker_lag_at else None
                )
            return {
                "ok": True,
                "at": round(now_wall, 3),
                "backend": health_body(state).get("backend"),
                "front": {
                    "in_flight": in_flight,
                    "slow_or_failed": list(state.slow_or_failed)[-30:],
                    "stats": dict(state.stats),
                },
                "worker": worker_data,
                "plugin": dict(state.plugin_lag) if state.plugin_lag else {},
            }

        def _proxy(self) -> None:
            route = self.path.split("?", 1)[0].rstrip("/")
            if self.command == "OPTIONS":
                self._cors_preflight()
                return
            if route in ("", "/health") and self.command == "GET":
                state.stats["health_served"] += 1
                from .session_lock import lock_status
                self._json(200, dict(health_body(state), session_lock=lock_status()))
                return
            if route == "/lag_events" and self.command == "POST":
                n_b = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(n_b) or b"{}") if n_b > 0 else {}
                if not state.plant_no_lag and isinstance(body, dict):
                    state.plugin_lag = dict(body, received_at=round(time.time(), 3))
                self._json(200, {"ok": True, "front": True})
                return
            if route == "/lag_state" and self.command == "GET":
                if "reset=1" in self.path:
                    state.slow_or_failed.clear()
                    state.plugin_lag = {}
                    try:
                        c_rst = http.client.HTTPConnection("127.0.0.1", state.backend_port, timeout=1.5)
                        c_rst.request("GET", "/lag_state?reset=1")
                        c_rst.getresponse().read()
                        c_rst.close()
                    except Exception:               # noqa: BLE001
                        pass
                self._json(200, self._lag_state_body())
                return
            if route == "/session_lock":
                from .session_lock import lock_status, run_contention_selftest
                if self.command == "GET":
                    self._json(200, {"ok": True, "session_lock": lock_status()})
                    return
                if self.command == "POST":
                    n_b = int(self.headers.get("Content-Length") or 0)
                    body = json.loads(self.rfile.read(n_b) or b"{}") if n_b > 0 else {}
                    if body.get("action") == "selftest":
                        self._json(200, {
                            "live_lock": lock_status(),
                            "selftest": run_contention_selftest(plant_no_lock=bool(body.get("plant_no_lock"))),
                        })
                        return
                    self._json(200, {"ok": True, "session_lock": lock_status()})
                    return
            if route == "/shutdown" and self.command == "POST" and ("stop=1" in self.path or "stop=true" in self.path):
                state.stop_requested = True
            n = int(self.headers.get("Content-Length") or 0)
            data = self.rfile.read(n) if n else None
            if route == "/plant" and self.command == "POST" and data:
                try:
                    pbody = json.loads(data)
                    if pbody.get("name") == "no-lag-state":
                        raw_on = pbody.get("on") if "on" in pbody else pbody.get("value")
                        state.plant_no_lag = bool(raw_on)
                except Exception:                   # noqa: BLE001
                    pass
            # A worker the supervisor saw die: refused at once, not proxied into
            # a socket the kernel still accepts on and nothing answers (a
            # verification run's /cypher waited out this proxy's 900 s).
            if health_body(state).get("backend") == "dead":
                if state.stop_requested:
                    self._json(200, {"shutting_down": True, "stop": True, "stopped_front": True})
                    return
                state.stats["refused"] += 1
                if not state.plant_no_lag:
                    state.slow_or_failed.append({
                        "at": round(time.time(), 3), "method": self.command, "route": route or "/",
                        "ms": 0.0, "status": 503, "why": "backend_dead",
                    })
                self._json(503, {"error": "sidecar worker died", "backend": "dead"})
                return
            headers = {k: v for k, v in self.headers.items() if k.lower() not in _HOP and k.lower() != "host"}
            if self.headers.get("Host"):
                headers["X-Forwarded-Host"] = self.headers.get("Host")

            with state._lock:
                state._req_seq += 1
                req_id = state._req_seq
            t0_mono = time.perf_counter()
            t0_wall = round(time.time(), 3)
            if not state.plant_no_lag:
                state.in_flight[req_id] = {
                    "id": req_id, "method": self.command, "route": route or "/",
                    "path": self.path, "at": t0_wall, "mono": t0_mono,
                }
            status_out: object = "pending"
            why_out: Optional[str] = None
            client_disc = False
            try:
                try:
                    c = http.client.HTTPConnection("127.0.0.1", state.backend_port, timeout=900)
                    c.request(self.command, self.path, body=data, headers=headers)
                    r = c.getresponse()
                except ConnectionRefusedError:
                    if state.stop_requested:
                        status_out = 200
                        self._json(200, {"shutting_down": True, "stop": True, "stopped_front": True})
                        return
                    state.stats["refused"] += 1
                    status_out = 503
                    why_out = "backend_starting"
                    self._json(503, {"error": "sidecar worker starting", "backend": "starting"})
                    return
                except Exception as exc:            # noqa: BLE001
                    state.stats["backend_errors"] += 1
                    status_out = 502
                    why_out = f"backend_error:{type(exc).__name__}"
                    self._json(502, {"error": f"sidecar proxy error: {exc}"})
                    return

                state.stats["proxied"] += 1
                status_out = r.status
                try:
                    self.send_response(r.status)
                    length = r.getheader("Content-Length")
                    for k, v in r.getheaders():
                        if k.lower() not in _HOP:
                            self.send_header(k, v)
                    if length is None:
                        self.send_header("Connection", "close")
                        self.close_connection = True
                    self.end_headers()
                    while True:
                        chunk = r.read1(65536) if hasattr(r, "read1") else r.read(65536)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        self.wfile.flush()
                except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
                    client_disc = True
                    state.stats["client_disconnects"] += 1
                    why_out = "client_disconnected_or_timed_out"
                finally:
                    c.close()
            finally:
                state.in_flight.pop(req_id, None)
                ms = round((time.perf_counter() - t0_mono) * 1000, 1)
                if ms >= 500:
                    state.stats["slow_500ms"] += 1
                if not state.plant_no_lag and (
                    ms >= 400 or client_disc or why_out is not None
                    or (isinstance(status_out, int) and status_out >= 500)
                ):
                    state.slow_or_failed.append({
                        "id": req_id,
                        "at": t0_wall,
                        "method": self.command,
                        "route": route or "/",
                        "ms": ms,
                        "status": "client_timeout_or_abort" if client_disc else status_out,
                        "client_disconnected": client_disc,
                        **({"why": why_out} if why_out else {}),
                    })

        do_GET = do_POST = do_PUT = do_DELETE = _proxy

        def do_OPTIONS(self) -> None:
            self._proxy()

    return H


def start_front(public_port: int, backend_port: int, launch: Dict) -> _State:
    """Serve the public port from a thread of the calling (supervisor) process."""
    state = _State(backend_port, launch)
    stop = threading.Event()
    threading.Thread(target=_poll, args=(state, stop), name="domvec-front-poll", daemon=True).start()
    srv = ThreadingHTTPServer(("127.0.0.1", public_port), _handler(state))
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, name="domvec-front", daemon=True).start()
    state.server = srv  # type: ignore[attr-defined]
    return state


def supervisor_launch(workspace: str) -> Dict:
    return {"python": sys.executable, "argv": list(sys.argv[1:]), "cwd": os.getcwd(),
            "workspace": workspace, "supervised": True, "front": True}
