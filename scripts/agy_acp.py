"""A local broker for several agy agents over the official ACP server (`agy acp`).

Each named agent is its own `agy acp` subprocess with one session (cwd = the project).
Control is loopback HTTP, so a Claude Code session can talk to all of them from Bash:

    python scripts/agy_acp.py serve --cwd <project> --names a,b,c [--port 8899]
                                                    (--names a=claude-opus-5-5-high,b=gemini-4-neon-xhigh picks the models)
    POST /prompt  {"name": "a", "text": "..."}     -> starts a turn (returns at once)
    GET  /log?name=a&since=0                        -> {"events": [...], "next": n, "busy": bool}
    GET  /status                                    -> per agent: session, busy, turns, last stop reason
    GET  /decisions                                 -> every permission decision taken

Permissions (user, 2026-12-11: "auto approve ruled"): every request is answered `allow_once`,
EXCEPT an edit whose location lies outside --cwd, which is rejected (the brief keeps domvec
read-only for agy). Every decision is logged with the tool call it answered.

Stdlib only. JSON-RPC 2.0, one message per line on stdio (ACP's stdio transport).
"""
from __future__ import annotations

import argparse
import json
import os
import socket
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

AGY = os.environ.get("AGY") or str(Path.home() / "AppData" / "Local" / "agy" / "bin" / "agy.exe")


class Agent:
    def __init__(self, name: str, cwd: str, decisions: list, model: str = ""):
        self.name, self.cwd, self.decisions = name, os.path.abspath(cwd), decisions
        self.proc = subprocess.Popen([AGY, "acp"], cwd=self.cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.DEVNULL, text=True, encoding="utf-8", bufsize=1)
        self.lock = threading.Lock()
        self.next_id = 0
        self.waiting: dict = {}
        self.events: list = []
        self.session = None
        self.busy = False
        self.turns = 0
        self.stop = None
        threading.Thread(target=self._read, daemon=True).start()
        init = self.call("initialize", {"protocolVersion": 1, "clientCapabilities": {},
                                        "clientInfo": {"name": "domvec-agy-broker", "version": "1"}})
        self.info = init.get("result", {}).get("agentInfo")
        got = self.call("session/new", {"cwd": self.cwd, "mcpServers": []})
        if "error" in got:
            raise RuntimeError("%s: session/new failed: %s" % (name, got["error"]))
        self.session = got["result"]["sessionId"]
        if model:
            got = self.call("session/set_model", {"sessionId": self.session, "modelId": model})
            if "error" in got:
                raise RuntimeError("%s: no model %s: %s" % (name, model, got["error"]))

    def _send(self, msg: dict) -> None:
        with self.lock:
            self.proc.stdin.write(json.dumps(msg) + "\n")
            self.proc.stdin.flush()

    def call(self, method: str, params: dict, timeout: float = 120.0) -> dict:
        with self.lock:
            self.next_id += 1
            i = self.next_id
        box = {"ev": threading.Event()}
        self.waiting[i] = box
        self._send({"jsonrpc": "2.0", "id": i, "method": method, "params": params})
        if not box["ev"].wait(timeout):
            return {"error": "timeout after %ss" % timeout}
        return box["msg"]

    def _read(self) -> None:
        for line in self.proc.stdout:
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if "id" in msg and "method" not in msg:                       # a reply to us
                box = self.waiting.pop(msg["id"], None)
                if box:
                    box["msg"] = msg
                    box["ev"].set()
            elif msg.get("method") == "session/update":
                self.events.append({"at": round(time.time(), 2), **msg["params"]["update"]})
            elif msg.get("method") == "session/request_permission":
                self._decide(msg)
            elif "id" in msg:                                             # a request we don't serve
                self._send({"jsonrpc": "2.0", "id": msg["id"], "error": {"code": -32601, "message": "not supported"}})
        self.events.append({"at": round(time.time(), 2), "sessionUpdate": "exited", "code": self.proc.poll()})

    def _decide(self, msg: dict) -> None:
        p = msg["params"]
        call = p.get("toolCall") or {}
        locs = [str(l.get("path", "")) for l in (call.get("locations") or [])]
        outside = [l for l in locs if l and not os.path.abspath(l).lower().startswith(self.cwd.lower())]
        edit = call.get("kind") in ("edit", "delete", "move")
        want = "reject_once" if (edit and outside) else "allow_once"
        opt = next((o for o in p["options"] if o.get("kind") == want), None) or \
            next((o for o in p["options"] if o.get("kind", "").startswith(want.split("_")[0])), None)
        outcome = {"outcome": "selected", "optionId": opt["optionId"]} if opt else {"outcome": "cancelled"}
        self.decisions.append({"at": round(time.time(), 2), "agent": self.name, "kind": call.get("kind"),
                               "title": call.get("title"), "locations": locs, "chose": opt and opt.get("kind")})
        self._send({"jsonrpc": "2.0", "id": msg["id"], "result": {"outcome": outcome}})

    def prompt(self, text: str) -> None:
        def run():
            self.busy = True
            try:
                r = self.call("session/prompt", {"sessionId": self.session, "prompt": [{"type": "text", "text": text}]},
                              timeout=6 * 3600)
                self.stop = r.get("result", {}).get("stopReason") or r.get("error")
            finally:
                self.busy, self.turns = False, self.turns + 1
        self.events.append({"at": round(time.time(), 2), "sessionUpdate": "sent", "text": text})
        threading.Thread(target=run, daemon=True).start()


def compact(events: list) -> list:
    """Consecutive message/thought chunks joined into one text each."""
    out = []
    for e in events:
        k = e.get("sessionUpdate")
        if k in ("agent_message_chunk", "agent_thought_chunk"):
            t = (e.get("content") or {}).get("text", "")
            if out and out[-1].get("sessionUpdate") == k:
                out[-1]["text"] += t
            else:
                out.append({"sessionUpdate": k, "at": e["at"], "text": t})
        elif k in ("tool_call", "tool_call_update"):
            out.append({"sessionUpdate": k, "at": e["at"], "title": e.get("title"), "status": e.get("status"),
                        "kind": e.get("kind")})
        else:
            out.append(e)
    return out


def serve(cwd: str, names: list, port: int) -> None:
    with socket.socket() as s:  # Windows lets two servers share a port, and the other one may get the calls
        if s.connect_ex(("127.0.0.1", port)) == 0:
            raise SystemExit("port %d is taken" % port)
    decisions: list = []
    agents = {n: Agent(n, cwd, decisions, model) for n, _, model in (x.partition("=") for x in names)}

    class H(BaseHTTPRequestHandler):
        def _json(self, code, body):
            b = json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

        def do_GET(self):
            u = urlparse(self.path)
            q = {k: v[0] for k, v in parse_qs(u.query).items()}
            if u.path == "/status":
                return self._json(200, {n: {"session": a.session, "busy": a.busy, "turns": a.turns, "stop": a.stop,
                                            "alive": a.proc.poll() is None, "events": len(a.events)} for n, a in agents.items()})
            if u.path == "/log":
                a = agents.get(q.get("name", ""))
                if not a:
                    return self._json(404, {"error": "no agent"})
                s = int(q.get("since", 0))
                return self._json(200, {"events": compact(a.events[s:]), "next": len(a.events), "busy": a.busy})
            if u.path == "/decisions":
                return self._json(200, decisions)
            self._json(404, {"error": "no route"})

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
            a = agents.get(body.get("name", ""))
            if self.path == "/prompt" and a:
                if a.busy:
                    return self._json(409, {"error": "busy"})
                a.prompt(str(body.get("text", "")))
                return self._json(200, {"sent": True})
            self._json(404, {"error": "no route or agent"})

        def log_message(self, *a):
            pass

    print(json.dumps({"port": port, "agents": {n: a.session for n, a in agents.items()}}), flush=True)
    ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["serve"])
    ap.add_argument("--cwd", required=True)
    ap.add_argument("--names", default="a,b,c")
    ap.add_argument("--port", type=int, default=8899)
    a = ap.parse_args()
    serve(a.cwd, a.names.split(","), a.port)
