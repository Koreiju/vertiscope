"""A stop ends the cell that waits, not only the one that counts (PLUGIN_GOAL 276; the goal of 324, 8), and its names stay."""
import socket
import threading
import time

import pytest

pytest.importorskip("jupyter_client")
from domvec.obsidian import kernel as k

ASLEEP = "import time; time.sleep(9)"
WAITING = "import urllib.request as u; u.urlopen('http://127.0.0.1:%d/', timeout=9).read()"


@pytest.fixture()
def silent():
    """A server that takes a call and never answers."""
    with socket.create_server(("127.0.0.1", 0)) as s:
        yield s.getsockname()[1]


def stopped_after(cell, silent):
    kernel = k._JupyterKernel("t.md")
    try:
        kernel.run("kept = 7", 30)
        got = []
        t = threading.Thread(target=lambda: got.append(kernel.run(cell.replace("%d", str(silent)), 40)))
        t.start()
        time.sleep(1.5)
        t0 = time.time()
        kernel.km.interrupt_kernel()
        t.join(30)
        took = time.time() - t0
        assert kernel.run("kept", 30)["value"] == "7"   # what the notebook built is still there
        return took, got[0]["error"] or ""
    finally:
        kernel.close()


@pytest.mark.parametrize("cell", [ASLEEP, WAITING])
def test_a_stop_ends_a_cell_that_waits(cell, silent):
    took, error = stopped_after(cell, silent)
    assert took < 3 and "KeyboardInterrupt" in error


@pytest.mark.skipif(__import__("sys").platform != "win32", reason="elsewhere a signal ends a wait by itself")
@pytest.mark.parametrize("cell", [ASLEEP, WAITING])
def test_planted_without_it_the_cell_waits_to_its_end(cell, silent, monkeypatch):
    monkeypatch.setattr(k, "STOPPABLE", "pass")
    assert stopped_after(cell, silent)[0] > 4


def test_an_answer_that_comes_is_read_whole_and_a_late_one_still_times_out(silent):
    kernel = k._JupyterKernel("t.md")
    try:
        code = """
import http.server, threading, time, urllib.request as u
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200); self.end_headers()
        for i in range(3): self.wfile.write(b"x" * 70000); time.sleep(0.3)
    def log_message(self, *a): pass
s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H); threading.Thread(target=s.serve_forever, daemon=True).start()
print(len(u.urlopen("http://127.0.0.1:%d/" % s.server_port, timeout=9).read()))
try: u.urlopen("http://127.0.0.1:PORT/", timeout=1).read()
except TimeoutError as e: print("late:", e)
"""
        assert kernel.run(code.replace("PORT", str(silent)), 30)["stdout"].split("\n")[:2] == ["210000", "late: timed out"]
    finally:
        kernel.close()
