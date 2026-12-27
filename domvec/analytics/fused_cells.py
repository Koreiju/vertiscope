"""The fused harness on the soup tasks (PLUGIN_GOAL 320): the model types on, a hook stops it at a name the page or the
library does not have, someone chooses among the few that exist, the choice is written in, and it goes on. One pass: the
cell is never run, begun again, or compared with another.

Who chooses: `closest` word, `random` (the control: same lists, blind), the `model` itself (its own next tokens, limited
to the list), `jev`. `none` is the same model with no hook. With `--outline` the opening cell shows what the page holds.

The two models do not fit on the GPU together, so the cells are written in rounds: all up to their next hook, then all
the choices. A cell reads the same either way: nothing in it depends on another.

    python -m domvec.analytics.fused_cells [--outline] [--ways none closest random model jev] [--every 12]
    python -m domvec.analytics.fused_cells --timing       # what a choice written in costs, against reading it all again
"""
from __future__ import annotations

import argparse
import json
import random
import re
import time

from .. import cell_hooks as hooks
from . import soup_control as sc

LIMIT = 200
MOST = 6  # choices in one cell


def _open_at(cell):
    """Where the string or the name still being typed begins; the end of the cell if none is."""
    line = cell.rsplit("\n", 1)[-1]
    spans, unclosed = hooks._strings(line)
    if unclosed:
        end = spans[-1][1] if spans else 0
        return len(cell) - len(line) + end + min(i for i in (line[end:].find(q) for q in "\"'") if i >= 0)
    if spans and spans[-1][1] == len(line):  # just closed: what comes next may tell what it was
        return len(cell) - len(line) + spans[-1][0]
    m = re.search(r"\.\w*$", line)
    return len(cell) - len(line) + m.start() if m else len(cell)


def advance(llm, text, cell, names, look=True):
    """Type on until a hook fires or the cell ends."""
    after, left = len(cell), LIMIT - len(llm.tokenize(cell.encode(), add_bos=False))
    if left <= 0:
        return cell, None
    for piece in llm.create_completion(text + cell, max_tokens=left, temperature=0.0, seed=0, stop=["```", "\n\n\n"], stream=True):
        cell += piece["choices"][0]["text"]
        if look and re.search(r"\W", piece["choices"][0]["text"]):
            got = hooks.hook(cell, names, after)
            if got:
                return cell, got if got.start < len(sc.code_of(cell)) + 2 else None
            after = max(after, _open_at(cell))
    got = hooks.hook(cell + "\n", names, after) if look else None  # a name that ended the cell
    return cell, got if got and got.start < len(sc.code_of(cell)) + 2 else None


def itself(llm, before, options):
    """The model's own next tokens, limited to the options: a walk down their trie."""
    from llama_cpp import LogitsProcessorList
    ways = {o: llm.tokenize((before + o).encode()) for o in options}
    first = list(ways.values())
    at = next((i for i, ids in enumerate(zip(*first)) if len(set(ids)) > 1), min(map(len, first)))
    base, typed = first[0][:at], []
    fits = lambda: [o for o, ids in ways.items() if ids[at:at + len(typed)] == typed]

    def only(ids, scores):
        import numpy as np
        allowed = [ways[o][at + len(typed)] for o in fits() if len(ways[o]) > at + len(typed)]
        out = np.full_like(scores, -np.inf)
        out[..., allowed] = scores[..., allowed]
        return out
    if len(ways) > 1:
        for token in llm.generate(base, temp=0.0, logits_processor=LogitsProcessorList([only])):
            typed.append(token)
            if len(fits()) == 1 or any(len(ways[o]) == at + len(typed) for o in fits()):
                break
    return fits()[0]


def choose(way, llm, job, options, near):
    if way == "closest":
        return next(iter(options)) if near >= 0.6 else None  # not clearly one of them: left as it is
    if way == "random":
        return random.Random(job["task"] * 31 + len(job["chose"])).choice(list(options))
    if len(options) == 1:  # nothing to choose between
        return next(iter(options))
    before = job["text"] + job["cell"][:job["at"].start]
    if way == "model":
        return itself(llm, before, options)
    got = sc._ask(llm, before, "The cell goes on with %s, and there is no such %s. Which of these does its comment mean?" % (job["at"].said, job["at"].what), options)
    return got["choice"]


def run(ways, among, outline=False, layers=-1, jev_layers=20, save=lambda out: None):
    from .. import models
    world, jobs = sc.World(), []
    above = sc.earlier(world, "four")
    load = lambda jev: sc._load(models.ROLES["jev"]["file"], jev_layers, 4096) if jev else sc._load(sc.MODELS["chat"], layers, 3072)
    llm, holds, out, said = load(False), False, {"model": sc.MODELS["chat"], "arms": {}}, "outline, " if outline else ""

    def need(jev):
        nonlocal llm, holds
        if holds != jev:
            llm.close()
            llm, holds = load(jev), jev
        return llm
    for i in among:
        _, name, comment, _ = sc.TASKS[i]
        code, shows, names = world.opened(name)
        if outline:
            opened = next((names[k] for k in ("page", "site", "table") if k in names and isinstance(names[k], (hooks._f.Tag, hooks._f._NamedBrowser))), None)
            shows += "\n" + hooks.outline(opened)
        jobs.append({"task": i, "text": above + "```python\n%s\n```\n%s\n\n```python\n# %s\n" % (code, shows.rstrip(), comment), "names": names})
    t0 = time.time()
    first = [advance(llm, j["text"], "", j["names"]) for j in jobs]  # the same for every way of choosing
    print("%sto the first hook: %d of %d cells stop, %.0f s" % (said, sum(c is not None for _, c in first), len(jobs), time.time() - t0), flush=True)
    for way in ways:
        t0, doing = time.time(), [dict(j, cell=c, at=at, chose=[], seconds=0.0) for j, (c, at) in zip(jobs, first)]
        if way == "none":
            for j in doing:
                if j["at"]:
                    j["cell"], j["at"] = advance(need(False), j["text"], j["cell"], j["names"], look=False)
        while any(j["at"] for j in doing):
            for j in (j for j in doing if j["at"]):
                options, near = hooks.few(j["at"], sc.TASKS[j["task"]][2])
                t1 = time.time()
                pick = choose(way, need(way == "jev") if way in ("jev", "model") else None, j, options, near)
                j["seconds"] += time.time() - t1
                j["chose"].append({"said": j["at"].said, "what": j["at"].what, "of": list(options), "pick": pick})
                j["go"] = hooks.write_in(j["cell"], j["at"], pick) if pick else j["cell"]
            for j in (j for j in doing if j["at"]):
                j["cell"], j["at"] = advance(need(False), j["text"], j["go"], j["names"], look=len(j["chose"]) < MOST)
        out["arms"][said + way] = {"rows": [{"task": j["task"], "reply": j["cell"], "chose": j["chose"], "seconds": round(j["seconds"], 2)} for j in doing], "seconds": round(time.time() - t0, 1)}
        print("%s%s: %d choices, %.0f s" % (said, way, sum(len(j["chose"]) for j in doing), time.time() - t0), flush=True)
        save(out)  # a later way that stops takes nothing with it
    llm.close()
    return out


def timing(layers=-1):
    """A choice written in, then the next piece: with the words before it kept, and with all of it read again."""
    world, llm = sc.World(), sc._load(sc.MODELS["chat"], layers, 3072)
    text = sc.notebook(world, "scholar", "publications with an h5-median over 700", sc.earlier(world, "four"))
    kept, again, size = [], [], len(llm.tokenize(text.encode()))
    for n in range(12):
        for took, forget in ((kept, False), (again, True)):
            llm.create_completion(text + '[row["Publication"] for row in table.rows if row["median %d"' % n, max_tokens=1, temperature=0.0)
            if forget:
                llm.reset()
                llm.input_ids[:] = 0
            t0 = time.time()
            llm.create_completion(text + '[row["Publication"] for row in table.rows if row["h5-median"', max_tokens=1, temperature=0.0)
            took.append(time.time() - t0)
    llm.close()
    print("a choice written in: %.0f ms with the cache kept, %.0f ms with all of it read again (medians of 12; %d tokens before it)" % (1000 * sorted(kept)[6], 1000 * sorted(again)[6], size))


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--ways", nargs="+", default=["none", "closest", "random", "model", "jev"])
    ap.add_argument("--outline", action="store_true")
    ap.add_argument("--timing", action="store_true")
    ap.add_argument("--every", type=int, default=1, help="only each nth task")
    a = ap.parse_args(argv)
    if a.timing:
        timing()
        return 0
    file = sc.OUT.parent / "fused_cells" / ("outline.json" if a.outline else "plain.json")
    file.parent.mkdir(parents=True, exist_ok=True)
    run(a.ways, range(0, len(sc.TASKS), a.every), a.outline, save=lambda out: file.write_text(json.dumps(out, indent=1, ensure_ascii=False), encoding="utf-8"))
    sc.grade(file)
    got = json.loads(file.read_text(encoding="utf-8"))["arms"]
    base = {r["task"]: r["right"] for r in got.get(("outline, " if a.outline else "") + "none", {"rows": []})["rows"]}
    for arm, x in got.items():
        rows = x["rows"]
        print("%-20s right %3d of %d; mended %d, broken %d; %d cells helped" % (
            arm, sum(r["right"] for r in rows), len(rows), sum(r["right"] and not base.get(r["task"], r["right"]) for r in rows),
            sum(base.get(r["task"], False) and not r["right"] for r in rows), sum(bool(r["chose"]) for r in rows)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
