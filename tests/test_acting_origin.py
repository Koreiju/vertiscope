"""A web page cannot drive the sidecar's acting routes (the audit, 2026-12-06).

`kernel` runs Python. With `Access-Control-Allow-Origin: *` and the body read
as JSON whatever its content type, any page the reader opened could POST code
to 127.0.0.1 as a simple request and have it run. A page always sends its
Origin; Obsidian's window sends app://obsidian.md; the plugin's Node side and
the MCP tools send none. Planted: the guard switched off lets the page in.
"""
import json
import urllib.error
import urllib.request

import pytest

from domvec.obsidian import sidecar as sc


def _post(port, route, origin=None, body=None):
    headers = {"Content-Type": "text/plain"}  # a "simple" cross-origin request: no preflight
    if origin:
        headers["Origin"] = origin
    req = urllib.request.Request("http://127.0.0.1:%d/%s" % (port, route),
                                 data=json.dumps(body or {"code": "1+1"}).encode(), headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers)


@pytest.fixture
def port(tmp_path):
    from domvec.workspace import Workspace
    with Workspace(tmp_path / "ws") as ws:
        srv = sc.serve(ws, port=0, block=False)
        try:
            yield srv.server_address[1]
        finally:
            srv.shutdown(); srv.server_close()


@pytest.mark.parametrize("route", ["kernel", "shell", "enact", "capture"])
def test_a_web_page_is_refused_before_the_route_runs(port, route):
    code, _ = _post(port, route, origin="https://evil.example")
    assert code == 403


def test_obsidian_and_originless_callers_pass_the_guard(port):
    # Past the guard, the route's own answer: kernel is off in this server, so 403 "kernel is off"
    # -- not the guard's refusal. Read the body to tell them apart.
    for origin in ("app://obsidian.md", None):
        req = urllib.request.Request("http://127.0.0.1:%d/kernel" % port, data=b"{}",
                                     headers={"Content-Type": "application/json", **({"Origin": origin} if origin else {})})
        try:
            urllib.request.urlopen(req, timeout=60)
        except urllib.error.HTTPError as e:
            assert "web pages" not in json.load(e).get("error", "")


def test_answers_are_readable_only_by_obsidian(port):
    _, headers = _post(port, "kernel", origin="https://evil.example")
    assert headers.get("Access-Control-Allow-Origin") != "*"


def _error_of(port, origin):
    req = urllib.request.Request("http://127.0.0.1:%d/kernel" % port, data=b"{}",
                                 headers={"Content-Type": "text/plain", "Origin": origin})
    try:
        urllib.request.urlopen(req, timeout=60); return ""
    except urllib.error.HTTPError as e:
        return json.load(e).get("error", "")


def test_planted_no_guard_lets_the_page_through_to_the_route(port, monkeypatch):
    assert "web pages" in _error_of(port, "https://evil.example")
    cls = next(v for v in vars(sc).values() if isinstance(v, type) and hasattr(v, "_acting_caller_ok"))
    monkeypatch.setattr(cls, "_acting_caller_ok", lambda self: True)
    # Unguarded, the page reaches the kernel route itself (off here, so it says so).
    assert "web pages" not in _error_of(port, "https://evil.example")


def test_the_sidecar_listens_on_loopback_only(tmp_path):
    # R-H2 "completely private": no other machine can reach the store at all.
    from domvec.workspace import Workspace
    with Workspace(tmp_path / "ws2") as ws:
        srv = sc.serve(ws, port=0, block=False)
        try:
            assert srv.server_address[0] == "127.0.0.1"
        finally:
            srv.shutdown(); srv.server_close()
