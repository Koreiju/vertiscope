"""What was done and what can be done next, for a small model's context (`G-514`, PLUGIN_GOAL 301).

After each step the model sees the steps taken and at most 6 calls open next, within 250 tokens, never the whole tool
list. The calls and their few words come from the kernel (`tool_panels.purposes`); a control's label comes from the
open page and is only ever a quoted value.

Measured on 20 fixed tasks (`analytics/rollout_tasks.py`, 2026-12-23), right on the first try: no list 3, the full list
16, this 18, this with the name limited by a grammar 18. So there is no grammar. 315 prompt tokens, against 810.

In trie terms: reads the labels `sidecar.page_labels` takes from the page's trie; writes nothing.
"""
from __future__ import annotations

import json
import math
import re
from collections import Counter
from typing import Dict, Iterable, List, Sequence, Tuple

from . import tokens, tool_panels

BUDGET = 250
NEXT = 6
#: Said by another panel already, so never offered twice (the ego's cards leave the same ones out).
_TWICE = ("WebBrowser.", "Agent.", "Chat.", "ego.", "Search.last", "Search.query")
#: What stands when the task names nothing: read on, look around.
_FIRST = ("browser.next_chunk", "browser.controls", "browser.chunks", "search", "browser.search", "notes.add")

PLANT_WHOLE_LIST = [False]  #: planted: every call is offered, no budget


def calls() -> Dict[str, str]:
    """Call as typed -> its few words."""
    out = {}
    for rows in tool_panels._calls().values():
        for call, words in rows:
            if not call.startswith(_TWICE):
                name = call if call.startswith("Database.") else call[:1].lower() + call[1:]
                out[name] = words
    return out


def _stems(text: str) -> List[str]:
    return [w[:5] for w in re.findall(r"[a-z0-9]{3,}", text.lower())]


def press(said: str, field: bool) -> str:
    """A cell's own call on one control."""
    return "browser.fill(%s, value)" % said if field else "browser.click(%s)" % said


def open_calls(task: str, labels: Sequence[Dict[str, str]] = (), known: Dict[str, str] | None = None,
               k: int = NEXT, act=press) -> List[Tuple[str, str]]:
    """The `k` calls that fit the task best: rarer shared words count more; nothing shared falls back to `_FIRST`."""
    rows = list((calls() if known is None else known).items())
    for r in labels:
        field = r["kind"] in ("field", "slider")
        rows.append((act(json.dumps(r["label"], ensure_ascii=False), field), "Type into this field" if field else "Press this " + r["kind"]))
    if PLANT_WHOLE_LIST[0]:
        return rows
    words = [set(_stems(call + " " + does)) for call, does in rows]
    df = Counter(w for s in words for w in s)
    want = set(_stems(task))
    def rank(i: int):
        name = rows[i][0].split("(")[0]
        return (-sum(math.log(1 + len(rows) / df[w]) for w in want & words[i]),
                _FIRST.index(name) if name in _FIRST else len(_FIRST), i)
    return [rows[i] for i in sorted(range(len(rows)), key=rank)[:k]]


def render(taken: Iterable[Tuple[str, str]], nexts: Sequence[Tuple[str, str]], budget: int = BUDGET) -> str:
    """Steps taken with what each gave, then the calls open next. Oldest steps go first when it does not fit."""
    done = ["%s  # done: %s" % (" ".join(c.split())[:120], " ".join(str(g).split())[:60]) for c, g in taken]
    ahead = ["# next, any of:"] + ["%s  # %s" % row for row in nexts]
    while done and not PLANT_WHOLE_LIST[0] and tokens.count("\n".join(done + ahead)) > budget:
        done.pop(0)
    while len(ahead) > 2 and not PLANT_WHOLE_LIST[0] and tokens.count("\n".join(done + ahead)) > budget:
        ahead.pop()
    return "\n".join(done + ahead)
