"""The live ask channel (253): a cell's ask is answered while it waits."""
import threading
import time

from domvec.obsidian import live_asks as la


def _plugin(n, delay=0.05, drop=False):
    def run():
        got = 0
        while got < n:
            for item in la.take(wait=0.5):
                got += 1
                if not drop:
                    time.sleep(delay)
                    la.answer(item["id"], {"ok": True, "echo": item["ask"]})
    t = threading.Thread(target=run, daemon=True)
    t.start()
    return t


def test_ask_answered_while_waiting():
    _plugin(1)
    r = la.push({"act": {"address": "a", "value": "trie"}}, timeout=5)
    assert r == {"ok": True, "echo": {"act": {"address": "a", "value": "trie"}}}


def test_asks_in_order_each_answered_once():
    _plugin(3)
    outs = [la.push({"go": str(i)}, timeout=5)["echo"]["go"] for i in range(3)]
    assert outs == ["0", "1", "2"]


def test_planted_no_plugin_times_out_and_says_so():
    # Planted: nothing answers -- the cell is told, it does not hang or get a fake result.
    _plugin(1, drop=True)
    t0 = time.monotonic()
    r = la.push({"go": "x"}, timeout=0.5)
    assert r["ok"] is False and "did not answer" in r["error"]
    assert time.monotonic() - t0 < 2
