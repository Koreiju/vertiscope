"""How often the meaning of a comment finds the right call (PLUGIN_GOAL 335; the user, 2026-12-30: "yes, go ahead").

The 144 wishes an outside agent wrote (`soup_control`, the last three sets of 48) are the comments. The calls to choose from are
the lines the notebook already shows: every call of `search, world, ego, web, soup, model` with its few words. The right calls
are read out of the right answers, which stood written before. Nothing is run and no model writes: this only ranks. One pass.

Ways of ranking:
  meaning   the comment against each call's own line, by the app's embedder
  words     the comment against the same line, by the words they share
  lines     the comment against the comments of the lines written before (our own older tasks); a call is as near as its nearest line
  both      meaning and lines, by their places in the two lists
  usual     the calls used most in our older tasks, the same list for every comment: what a list knows without reading the comment
  shuffled  meaning, with every comment given to another wish: the null arm

    python -m domvec.analytics.comment_calls
"""
from __future__ import annotations

import ast
import re
from collections import Counter
from typing import Callable, Dict, List, Set, Tuple

import numpy as np

from .. import tool_panels
from ..fence_api import SHOWN
from . import soup_control as sc

KS = (1, 3, 5, 8)
#: `search` with two of its three places switched off is the search of the place that is left.
PLACES = {frozenset(("world", "web")): "ego.search", frozenset(("web", "ego")): "world.search", frozenset(("world", "ego")): "world.web"}


def offered() -> Dict[str, str]:
    """Call -> the line the notebook shows of it, for the six names a cell knows."""
    calls = tool_panels._calls()
    return {re.sub(r"\([^()]*\)$", "", call): "%s  # %s" % (call, words) for name in SHOWN for call, words in calls[name]}


def used(code: str, calls: Dict[str, str]) -> Set[str]:
    """The offered calls a cell makes. `.text` is left out: nearly every answer ends in it, so it tells nothing."""
    out: Set[str] = set()
    for n in ast.walk(ast.parse(code)):
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id in ("search", "soup"):
            out.add(n.func.id)
            off = frozenset(k.arg for k in n.keywords if isinstance(k.value, ast.Constant) and k.value.value is False)
            out |= {PLACES[off]} if n.func.id == "search" and off in PLACES else set()
        elif isinstance(n, ast.Attribute):
            root = n.value.id if isinstance(n.value, ast.Name) else ""
            name = "%s.%s" % (root, n.attr) if root in SHOWN else "model.load(name).decide" if n.attr == "decide" else "soup(url)." + n.attr
            out |= {name} & set(calls)
    return out - {"soup(url).text"}


def ranks(scores: np.ndarray, names: List[str], answers: List[Set[str]]) -> Tuple[int, int]:
    """The place of the first right call, and the place by which all calls of one right answer have been listed (from 1)."""
    place = {names[i]: r + 1 for r, i in enumerate(np.argsort(-scores, kind="stable"))}
    return min(place[c] for a in answers for c in a), min(max(place[c] for c in _merged(a)) for a in answers)


def _merged(answer: Set[str]) -> Set[str]:
    """`search(...)` and the search of its one place are the same step: only one of them is asked for."""
    return answer - {"search"} if answer & set(PLACES.values()) else answer


def _words(text: str) -> Set[str]:
    return set(re.findall(r"[a-z]{3,}", text.lower().replace("_", " ")))


def measure(embed: Callable[[List[str]], np.ndarray], seed: int = 0) -> Dict:
    calls = offered()
    names = list(calls)
    old = [(say, used(code, calls)) for _, _, say, code in sc.TASKS[:sc.FIFTH]]
    old = [(say, got) for say, got in old if got]
    wishes, none = [], []
    for i, (family, _page, say, code) in enumerate(sc.TASKS[sc.FIFTH:]):
        answers = [a for a in (used(c, calls) for c in [code, *sc.EITHER.get(say, [])]) if a]
        (wishes if answers else none).append((family, i // 48, say, answers))
    v = np.asarray(embed([w[2] for w in wishes] + list(calls.values()) + [say for say, _ in old]), dtype=float)
    v /= np.linalg.norm(v, axis=1, keepdims=True)
    w, c, o = v[:len(wishes)], v[len(wishes):len(wishes) + len(names)], v[len(wishes) + len(names):]
    meaning = w @ c.T
    holds = np.array([[n in got for n in names] for _, got in old])
    lines = np.where(holds[None], (w @ o.T)[:, :, None], -1.0).max(1)
    place = lambda s: np.argsort(np.argsort(-s, axis=1, kind="stable"), axis=1, kind="stable")
    shared = [_words(calls[n]) for n in names]
    often = Counter(n for _, got in old for n in got)
    ways = {
        "meaning": meaning,
        "words": np.array([[len(_words(x[2]) & s) for s in shared] for x in wishes], dtype=float),
        "lines": lines,
        "both": 1 / (10 + place(meaning)) + 1 / (10 + place(lines)),
        "usual": np.tile([float(often[n]) for n in names], (len(wishes), 1)),
        "shuffled": meaning[np.roll(np.random.default_rng(seed).permutation(len(wishes)), 1)],
    }
    got = {way: [ranks(s, names, x[3]) for s, x in zip(scores, wishes)] for way, scores in ways.items()}
    near, other = w @ o.T, np.roll(np.random.default_rng(seed).permutation(len(wishes)), 1)
    whole = {way: [_whole(s, old, x[3]) for s, x in zip(scores, wishes)] for way, scores in (("lines", near), ("shuffled", near[other]))}
    return {"calls": names, "wishes": wishes, "none": none, "old": len(old), "ranks": got, "scores": ways, "whole": whole}


def _whole(near: np.ndarray, old: List, answers: List[Set[str]]) -> int:
    """The place of the first older line whose calls are exactly those of a right answer; lines with the same calls count once."""
    kinds = list(dict.fromkeys(frozenset(_merged(old[i][1])) for i in np.argsort(-near, kind="stable")))
    return min([kinds.index(a) + 1 for a in (frozenset(_merged(x)) for x in answers) if a in kinds], default=len(old) + 1)


def table(r: Dict, keep: Callable = lambda x: True, which: int = 0) -> str:
    at = [i for i, x in enumerate(r["wishes"]) if keep(x)]
    rows = ["%-10s" % way + "".join("%6d%%" % round(100 * np.mean([got[i][which] <= k for i in at])) for k in KS) for way, got in r["ranks"].items()]
    return "\n".join(["%-10s" % ("n=%d" % len(at)) + "".join("%7s" % ("top %d" % k) for k in KS), *rows])


def main() -> None:
    import torch
    torch.set_num_threads(4)
    from ..core.embedding_service import EmbeddingService
    r = measure(EmbeddingService(device="cpu").embed_texts)
    print("%d calls to choose from, %d wishes, %d with no call of ours in the answer, %d older lines\n" % (len(r["calls"]), len(r["wishes"]), len(r["none"]), r["old"]))
    print("a right call is listed\n" + table(r))
    print("\nevery call of a right answer is listed\n" + table(r, which=1))
    print("\nan older line with exactly the calls of a right answer is listed (there is one for %d%%)" % round(100 * np.mean([g <= r["old"] for g in r["whole"]["lines"]])))
    for way, got in r["whole"].items():
        print("%-10s" % way + "".join("%6d%%" % round(100 * np.mean([g <= k for g in got])) for k in KS))
    for family in sorted({x[0] for x in r["wishes"]}):
        print("\n%s, a right call is listed\n%s" % (family, table(r, lambda x: x[0] == family)))
    for s in range(3):
        print("\nset %d, a right call is listed\n%s" % (s + 1, table(r, lambda x: x[1] == s)))
    print("\nwhat meaning put first where it was furthest off")
    for i in sorted(range(len(r["wishes"])), key=lambda i: -r["ranks"]["meaning"][i][0])[:12]:
        x = r["wishes"][i]
        print("  %2d  %s -> %s; first: %s" % (r["ranks"]["meaning"][i][0], x[2], " or ".join(sorted(x[3][0])), r["calls"][int(np.argmax(r["scores"]["meaning"][i]))]))


if __name__ == "__main__":
    main()
