"""Asks a running cell makes of the app, carried out WHILE it runs (253).

A cell's asks (`fill`, `click`, `go` on the reader's browser cell) used to be
queued and drained only after the cell ended, so code could not fill a search
field, press search and read the results in one routine. Here the kernel posts
an ask and waits; the plugin long-polls `pending`, carries it out through the
trie address in the reader's own browser cell, and posts the result back.

In trie terms: the ask names a trie address (`act`) or a page (`go`); the
result is what the plugin read back after the page's next drain.
"""
from __future__ import annotations

import itertools
import threading
import time

_cv = threading.Condition()
_ids = itertools.count(1)
_pending: dict[int, tuple] = {}
_results: dict[int, dict] = {}
STATS = {"pushed": 0, "answered": 0, "timeouts": 0, "taken": 0}


def push(ask: dict, timeout: float = 20.0, note: str = "") -> dict:
    """Queue `ask` for the plugin and wait for its result. `note`: whose cell asks (two can run at once)."""
    with _cv:
        i = next(_ids)
        _pending[i] = (ask, note)
        STATS["pushed"] += 1
        _cv.notify_all()
        end = time.monotonic() + max(0.1, timeout)
        while i not in _results:
            left = end - time.monotonic()
            if left <= 0:
                _pending.pop(i, None)
                STATS["timeouts"] += 1
                return {"ok": False, "error": "the app did not answer in %.0f s (is the plugin running?)" % timeout}
            _cv.wait(left)
        return _results.pop(i)


def take(wait: float = 1.0) -> list:
    """Every pending ask, waiting up to `wait` s for one to arrive."""
    with _cv:
        if not _pending:
            _cv.wait(max(0.0, wait))
        out = [{"id": i, "ask": a, "note": n} for i, (a, n) in _pending.items()]
        _pending.clear()
        STATS["taken"] += len(out)
        return out


def answer(i: int, result: dict) -> None:
    with _cv:
        _results[int(i)] = result if isinstance(result, dict) else {"ok": True, "result": result}
        STATS["answered"] += 1
        _cv.notify_all()
