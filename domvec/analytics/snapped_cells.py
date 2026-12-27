"""Snapping, scored on cells a model has already written (PLUGIN_GOAL 320, 6). No model runs and no cell is run to decide
a snap; both versions of a cell are graded once, afterwards.

    python -m domvec.analytics.snapped_cells <file of arms> [--arm "note in four cell"] [--shuffled] [--spelling]
    python -m domvec.analytics.snapped_cells --gold        # the 251 right answers, in both styles: none may break

`--shuffled` is the control: the snaps read another page's names. `--spelling`: no meaning, letters only."""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .. import cell_snaps
from . import soup_control as sc


def _share():
    rows, shuffled, spelling = json.load(sys.stdin)
    world, out = sc.World(), []
    for task, cell in rows:
        name = sc.TASKS[(task + 97) % len(sc.TASKS) if shuffled else task][1]
        out.append(cell_snaps.snap(cell, world.opened(name)[2], None if spelling else cell_snaps.meaning))
    print(json.dumps(out))


def snapped(rows, shuffled=False, spelling=False, workers=3):
    """[(task, cell)] -> [(cell put right, changes)], in processes of their own."""
    def share(part):
        got = subprocess.run([sys.executable, "-X", "utf8", "-m", "domvec.analytics.snapped_cells", "--share"], input=json.dumps([part, shuffled, spelling]), capture_output=True, text=True, encoding="utf-8")
        if got.returncode:
            raise RuntimeError(got.stderr[-800:])
        return json.loads(got.stdout.strip().split("\n")[-1])
    size = -(-len(rows) // workers)
    parts = [rows[i:i + size] for i in range(0, len(rows), size)]
    with ThreadPoolExecutor(workers) as pool:
        return [x for part in pool.map(share, parts) for x in part]


def compare(rows, **how):
    got = snapped(rows, **how)
    n = len(rows)
    score = sc.score_apart([(t, [c]) for t, c in rows] + [(t, [c]) for (t, _), (c, _) in zip(rows, got)])
    return [{"task": t, "cell": c, "snapped": s, "changes": ch, "was": score[i]["right"], "right": score[n + i]["right"], "why": score[n + i]["why"]}
            for i, ((t, c), (s, ch)) in enumerate(zip(rows, got))]


def tell(name, rows, show=False):
    changed = [r for r in rows if r["changes"]]
    mended, broken = [r for r in rows if r["right"] and not r["was"]], [r for r in rows if r["was"] and not r["right"]]
    print("%-34s right %3d -> %3d of %d; %d changed, %d mended, %d broken" % (name, sum(r["was"] for r in rows), sum(r["right"] for r in rows), len(rows), len(changed), len(mended), len(broken)))
    print("   changes by snap: %s" % ", ".join("%s %d" % x for x in Counter(c["snap"] for r in rows for c in r["changes"]).most_common()))
    for word, some in (("BROKEN", broken), ("mended", mended if show else [])):
        for r in some:
            print("   %s %s | %s" % (word, sc.TASKS[r["task"]][2][:44], "; ".join("%s: %r -> %r" % (c["snap"], c["was"][:44], c["now"][:44]) for c in r["changes"])))
    if show:
        for r in changed:
            if not r["right"]:
                print("   still wrong %s | %s | %s" % (sc.TASKS[r["task"]][2][:40], "; ".join("%s: %r -> %r" % (c["snap"], c["was"][:40], c["now"][:50]) for c in r["changes"]), r["why"][:60]))


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("file", nargs="?", type=Path)
    ap.add_argument("--arm", action="append")
    for flag in ("gold", "shuffled", "spelling", "show"):
        ap.add_argument("--" + flag, action="store_true")
    ap.add_argument("--share", action="store_true", help=argparse.SUPPRESS)
    a = ap.parse_args(argv)
    if a.share:
        _share()
        return 0
    if a.gold:
        rows = [(i, sc.answer(i, style)) for style in ("soup", "four") for i in range(len(sc.TASKS))]
        got = compare(rows, shuffled=a.shuffled, spelling=a.spelling)
        tell("the right answers", got, a.show)
        return 1 if any(r["was"] and not r["right"] for r in got) else 0
    arms = json.loads(a.file.read_text(encoding="utf-8"))["arms"]
    for arm in a.arm or arms:
        # the reading of a reply that its own grade used: the cell as typed, or a chat's code block
        rows = [(r["task"], (sc._cells(r["reply"]) or [""])[0]) for r in arms[arm]["rows"]]
        tell(arm + (", another page's names" if a.shuffled else ", letters only" if a.spelling else ""), compare(rows, shuffled=a.shuffled, spelling=a.spelling), a.show)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
