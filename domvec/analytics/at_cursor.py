"""Grey text at the cursor: the small code model against the plain lists (PLUGIN_GOAL 324 e, 5), on the notebooks' own cells.

    python -m domvec.analytics.at_cursor <vault> <note>... [--sidecar http://127.0.0.1:8797] [--show]

Every line of a cell is asked for once from its start and once from its first `=`, bracket or keyword, and every name after a dot once, with what stands above it: the note's
words and cells, then the cell so far. One pass, no words of ours in the prompt. Four ways to a name: the list's first
(`cell_hooks.offers`, asked of the note's kernel, whose cells must have run), the model on its own, the model choosing in the
list, and with the note left out, to see what reading it is worth. `--shifted` is the control: each answer is held against the
next question's."""
from __future__ import annotations

import argparse
import json
import re
import statistics
import time
import urllib.request
from pathlib import Path

from .. import cell_writer, dataflow
from ..at_cursor import Near


def questions(note, md):
    cells = [c for c in dataflow.cells_of(md) if c.kind == "python"]
    lines = md.split("\n")
    for n, c in enumerate(cells):
        above, src = "\n".join(lines[:c.line - 1]) + "\n", c.source.split("\n")
        for i, text in enumerate(src):
            if not text.strip() or text.strip().startswith("#"):
                continue
            indent = text[:len(text) - len(text.lstrip())]
            so_far = "\n".join(src[:i] + [indent])
            at = {"note": note, "cell": n, "row": i, "above": above, "cells": [x.source for x in cells]}
            yield {**at, "kind": "line", "before": so_far, "right": text.strip()}
            begun = re.match(r"\s*(?:[\w, ]+ = |(?:for|if|while|with|return|from|import) |[\w.]+\()", text)
            if begun and text[begun.end():].strip():
                yield {**at, "kind": "rest", "before": so_far[:len(so_far) - len(indent)] + begun[0], "right": text[begun.end():].strip()}
            quoted = [m.span() for m in re.finditer(r"([\"'])(?:(?!\1).)*\1", text)]
            for m in re.finditer(r"(?<=[\w\])])\.([A-Za-z_]\w*)", text):
                if not any(a < m.start() < b for a, b in quoted):
                    yield {**at, "kind": "name", "before": so_far[:len(so_far) - len(indent)] + text[:m.start() + 1], "right": m[1], "col": m.start() + 1}


def listed(sidecar, q):
    body = {"op": "offers", "cells": q["cells"], "cell_index": q["cell"], "line": q["row"] + 1, "col": q["col"], "note": q["note"], "above": q["above"]}
    req = urllib.request.Request(sidecar + "/code_intel", data=json.dumps(body).encode(), headers={"Content-Type": "application/json", "X-Domvec-Client": "obsidian-plugin"})
    t = time.perf_counter()
    with urllib.request.urlopen(req, timeout=60) as r:
        got = (json.load(r) or {}).get("offers") or {}
    return list(got.get("options") or {}), (time.perf_counter() - t) * 1000


def bare(s):
    return re.sub(r"\s+", "", str(s or "")).replace("'", '"')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("vault", type=Path)
    ap.add_argument("notes", nargs="+")
    ap.add_argument("--sidecar", default="")
    ap.add_argument("--model", default="Qwen2.5-Coder-1.5B.Q4_K_M.gguf")
    ap.add_argument("--most", type=int, default=2000, help="how much of the note above it reads, in letters")
    ap.add_argument("--shifted", action="store_true")
    ap.add_argument("--show", action="store_true")
    a = ap.parse_args()
    from .. import models
    near = Near(models.find(a.model))
    qs = [q for n in a.notes for q in questions(n, (a.vault / n).read_text(encoding="utf-8").replace("\r\n", "\n"))]
    for q in qs:
        whole = cell_writer.notebook(q["above"], most=a.most) + q["before"]
        alone = "```python\n" + q["before"]
        for arm, text in (("model", whole), ("model, no note", alone)):
            t = time.perf_counter()
            q[arm], q[arm + " sure"] = near.line(text, stop="\n" if q["kind"] != "name" else r"\W")
            q[arm + " ms"] = (time.perf_counter() - t) * 1000
        if q["kind"] == "name" and a.sidecar:
            names, q["list ms"] = listed(a.sidecar, q)
            q["options"], q["list"] = [n.rstrip("(") for n in names], names[0].rstrip("(") if names else ""
            t = time.perf_counter()
            q["model in the list"] = near.choose(whole[:-1], names).rstrip("(") if names else q["model"]
            q["model in the list ms"] = (time.perf_counter() - t) * 1000 + q["list ms"]
    for kind in ("line", "rest", "name"):
        some = [q for q in qs if q["kind"] == kind]
        rights = [q["right"] for q in some]
        if a.shifted:
            rights = rights[1:] + rights[:1]
        print("\n%d: %s%s" % (len(some), {"line": "whole lines", "rest": "the rest of a line", "name": "names after a dot"}[kind], ", shifted" if a.shifted else ""))
        for arm in ("list", "model", "model, no note", "model in the list"):
            if not any(arm in q for q in some):
                continue
            ok = [bare(q.get(arm)) == bare(r) for q, r in zip(some, rights)]
            ms = sorted(q[arm + " ms"] for q in some if arm + " ms" in q)
            print("  %-18s right %3d of %d   ms p50 %4.0f  p90 %4.0f" % (arm, sum(ok), len(ok), statistics.median(ms), ms[int(len(ms) * .9)]))
        sure = [bare(q["model"]) == bare(r) for q, r in zip(some, rights) if q["model sure"] > -0.7]
        print("  %-18s right %3d of %d" % ("model, when sure", sum(sure), len(sure)))
        if kind == "name" and a.sidecar:
            print("  a list was offered at %d; the right name was in it at %d" % (sum(bool(q["options"]) for q in some), sum(r in q["options"] for q, r in zip(some, rights))))
        if a.show:
            for q in some:
                print("   %s%s | %s | right %r | model %r%s" % ("+" if bare(q["model"]) == bare(q["right"]) else " ", Path(q["note"]).stem[:10], q["before"].split("\n")[-1][-40:], q["right"][:90], q["model"][:90],
                                                                "" if "list" not in q else " | list %r | in the list %r" % (q["list"], q["model in the list"])))


if __name__ == "__main__":
    main()
