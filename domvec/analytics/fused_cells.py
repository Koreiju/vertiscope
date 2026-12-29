"""The fused harness on the soup tasks (PLUGIN_GOAL 320): the model types on, a hook stops it at a name the page or the
library does not have, someone chooses among the few that exist, the choice is written in, and it goes on. One pass: the
cell is never run, begun again, or compared with another.

Who chooses: `closest` word, `random` (the control: same lists, blind), the `model` itself (its own next tokens, limited
to the list), `jev`, `jev-none` (JEV, which may also say none of these),
`jev-small` (a JEV of 1 GB that stays loaded beside the writer). `none` is the same model with no hook. With `--outline` the opening cell shows what the page holds.
`jev-turned` and `jev-small-turned` list the options backwards: the picks that change were made by place, not by meaning.

The two models do not fit on the GPU together, so the cells are written in rounds: all up to their next hook, then all
the choices. A cell reads the same either way: nothing in it depends on another.

    python -m domvec.analytics.fused_cells [--outline] [--ways none closest random model jev] [--every 12]
    DOMVEC_CELL_STYLE=parts python -m domvec.analytics.fused_cells --style parts    # without and with the helpers
    python -m domvec.analytics.fused_cells --discover [--outline]    # help(x) and a bare name, answered as a notebook does
    DOMVEC_CELL_STYLE=parts python -m domvec.analytics.fused_cells --style parts --way jev --fused --every 4   # then --final, once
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
SMALL_LAYERS = -1  # of the 1 GB JEV, on the graphics card


#: The one plain line of the control arm (320, 5): what a reader of any notebook knows.
LINE = "help(x) says what x can do, and a name alone on a line shows what it holds.\n\n"


def advance(llm, text, cell, names, look=True, ask=False):
    """Type on until a hook fires, a line only looks something up (`ask`), or the cell ends."""
    after, left = len(cell), LIMIT - len(llm.tokenize(cell.encode(), add_bos=False))
    if left <= 0:
        return cell, None
    for piece in llm.create_completion(text + cell, max_tokens=left, temperature=0.0, seed=0, stop=["```", "\n\n\n"], stream=True):
        cell += piece["choices"][0]["text"]
        if ask and "\n" in piece["choices"][0]["text"] and hooks.asked(cell, names):
            return cell, hooks.asked(cell, names)
        if look and re.search(r"\W", piece["choices"][0]["text"]):
            got = hooks.hook(cell, names, after)
            if got:
                return cell, got if got.start < len(sc.code_of(cell)) + 2 else None
            after = max(after, hooks.open_at(cell))
    if ask and hooks.asked(cell, names) and len(llm.tokenize(cell.encode(), add_bos=False)) < LIMIT:
        return cell, hooks.asked(cell, names)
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
    if way == "jev-none":
        options = dict(options, none="none of these: it stays as it was written")
    got = sc._ask(llm, before, "The cell goes on with %s, and there is no such %s. Which of these does its comment mean?" % (job["at"].said, job["at"].what), options)
    return None if got["choice"] == "none" else got["choice"]


def its(world, job):
    """A cell's names, with its own browser standing where its opening cell left it: many cells are open at once."""
    world.at, world.f.web._now = job["browser"]
    return job["names"]


def note(world, style):
    """The five earlier cells of a style, run, each with what it showed."""
    if style == "four":
        return sc.earlier(world, style)
    from . import cell_styles
    names, out = dict(world.names), ""
    world.did, world.at = [], {}
    world.f.web.browsers.clear()
    if style == "verbs":
        names.update(cell_styles.verbs(world.f, names, world._soup))
    for code in cell_styles.NOTES[style]:
        got, _ = sc._run(code, names)
        out += "```python\n%s\n```\n%s\n\n" % (code, {"ok": True} if isinstance(got, dict) else "" if got is None else [c.text for c in got] if isinstance(got, list) and got and isinstance(got[0], world.f.Tag) else got)
    assert [d[0] for d in world.did] == ["type", "press"], (style, world.did)
    return out


def line(i, comment, names, how):
    """The line under a comment that says where its words stand (321): in words, as code, or (the control) another comment's words."""
    name = next((k for k in ("page", "site", "table") if isinstance(names.get(k), (hooks._f.Tag, hooks._f._NamedBrowser))), None)
    if not how or name is None or how == "wrong" and not hooks.said(comment, names[name]):
        return ""
    if how == "wrong":  # as long and as true of this page, but about something nobody asked
        for j in range(i + 97, i + 97 + sc.THIRD):
            other = sc.TASKS[j % sc.THIRD][2]
            if not any(w.lower() in comment.lower() for w in hooks.said(other, names[name])) and (got := hooks.said_line(other, names[name], name)):
                return got + "\n"
        return ""
    return "".join(l + "\n" for l in [hooks.said_line(comment, names[name], name, how == "code")] if l)


def placed(above, code, shows, comment, fact, over=False):
    """The note up to the cell to be written. A fact at the cursor is copied: the model writes more such lines (106 right to 65,
    2026-12-27). `over` puts it where a page speaks, under the cell before, so that the model's own cell holds only the comment."""
    if over and fact:
        shows, fact = shows.rstrip() + "\n" + fact.removeprefix("# "), ""
    return above + "```python\n%s\n```\n%s\n\n```python\n# %s\n%s" % (code, shows.rstrip(), comment, fact)


def run(ways, among, outline=False, layers=-1, jev_layers=20, save=lambda out: None, style="four", told=""):
    from .. import models
    world, jobs = sc.World(), []
    above = note(world, style)
    load = lambda jev: sc._load(models.ROLES["jev"]["file"], jev_layers, 4096) if jev else sc._load(sc.MODELS["chat"], layers, 3072)
    llm, holds, out, said = load(False), False, {"model": sc.MODELS["chat"], "arms": {}}, ("outline, " if outline else "") + (told and told + ", ")

    small = []

    def need(jev):
        nonlocal llm, holds
        if jev == "jev-small":  # beside the writer: nothing is swapped
            need(False)
            if not small:
                small.append(sc._load(models.ROLES["jev"]["alt"], SMALL_LAYERS, 4096))
            return small[0]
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
        fact = line(i, comment, names, told.removesuffix("-above"))
        jobs.append({"task": i, "text": placed(above, code, shows, comment, fact, told.endswith("-above")), "names": names, "browser": (world.at, world.f.web._now)})
    t0 = time.time()
    first = [advance(llm, j["text"], "", its(world, j)) for j in jobs]  # the same for every way of choosing
    print("%sto the first hook: %d of %d cells stop, %.0f s" % (said, sum(c is not None for _, c in first), len(jobs), time.time() - t0), flush=True)
    for way in ways:
        t0, doing = time.time(), [dict(j, cell=c, at=at, chose=[], seconds=0.0) for j, (c, at) in zip(jobs, first)]
        if way == "none":
            for j in doing:
                if j["at"]:
                    j["cell"], j["at"] = advance(need(False), j["text"], j["cell"], its(world, j), look=False)
        while any(j["at"] for j in doing):
            for j in (j for j in doing if j["at"]):
                options, near = hooks.few(j["at"], sc.TASKS[j["task"]][2])
                t1 = time.time()
                who = way.removesuffix("-turned")  # the same choice with its options read backwards: a chooser that reads them picks the same
                pick = choose(who, need(who if who == "jev-small" else who != "model") if who in ("jev", "jev-none", "jev-small", "model") else None, j, options if who == way else dict(reversed(options.items())), near)
                j["seconds"] += time.time() - t1
                j["chose"].append({"said": j["at"].said, "what": j["at"].what, "of": list(options), "pick": pick})
                j["go"] = hooks.write_in(j["cell"], j["at"], pick) if pick else j["cell"]
            for j in (j for j in doing if j["at"]):
                j["cell"], j["at"] = advance(need(False), j["text"], j["go"], its(world, j), look=len(j["chose"]) < MOST)
        out["arms"][said + way] = {"rows": [{"task": j["task"], "reply": j["cell"], "chose": j["chose"], "seconds": round(j["seconds"], 2)} for j in doing], "seconds": round(time.time() - t0, 1)}
        print("%s%s: %d choices, %.0f s" % (said, way, sum(len(j["chose"]) for j in doing), time.time() - t0), flush=True)
        save(out)  # a later way that stops takes nothing with it
    for x in [llm, *small]:
        x.close()
    return out


def certainty(among):
    """How sure JEV has to be, read once off the choices of one `landing` run on `among` (328). A choice is right when the task's own
    answer holds it; what the writer had typed is right by the same rule. Printed for each floor: what JEV puts right, what it spoils."""
    rows = json.loads((sc.OUT.parent / "fused_cells" / "landing.chat.json").read_text(encoding="utf-8"))["arms"]["everywhere"]["rows"]
    has = lambda word, i: bool(word) and str(word).strip("\"'() ") in sc.TASKS[i][3]
    seen = [(c["sure"], has(c["meant"], r["task"]), has(c["said"], r["task"])) for r in rows if r["task"] in set(among) for c in r["chose"] if c.get("sure") is not None and c["meant"] != "none"]
    print("%d choices; JEV right %d, the writer's own word right %d" % (len(seen), sum(j for _, j, _ in seen), sum(w for _, _, w in seen)))
    for floor in [x / 20 for x in range(0, 20)]:
        took = [(j, w) for s, j, w in seen if s >= floor]
        print("sure %.2f: %3d taken, put right %3d, spoiled %3d, net %+d" % (floor, len(took), sum(j and not w for j, w in took), sum(w and not j for j, w in took), sum(j - w for j, w in took)))
    return 0


def landing(role, wheres, among):
    """The notebook's own writer (`cell_writer.write`, 324) on the tasks: JEV picks at a miss only, at quotes and brackets too, or
    after a dot as well; `alone` is the same writer under the same facts with nobody picking, `bare` has no facts either. One pass each;
    a cell is graded as the model wrote it too, before it was snapped."""
    from .. import cell_writer, models
    world = sc.World()
    whole = among[0] >= sc.FOURTH   # these need the notebook's own names, as the app tells them
    above, llm = cell_writer.ego() if whole else sc.earlier(world, "four"), sc._load(sc.MODELS[role], -1, 4096 if whole else 3072)
    jev = sc._load(models.ROLES["jev"]["alt"], SMALL_LAYERS, 4096)
    out = {"model": sc.MODELS[role], "arms": {}}
    file = sc.OUT.parent / "fused_cells" / ("landing.%s.json" % role)
    file.parent.mkdir(parents=True, exist_ok=True)
    for arm in wheres:
        where, _, floor = arm.partition(":")   # "everywhere:0.4": JEV's choice is taken from that certainty on
        cell_writer.SURE = float(floor or 0)
        rows, t0 = [], time.time()
        for i in among:
            _, name, comment, _ = sc.TASKS[i]
            world.whole = whole
            code, shows, names = world.opened(name)
            side, chose, done = cell_writer.Here(names), [], {}
            text = above + "```python\n%s\n```\n%s\n\n```python\n" % (code, "\n".join(x for x in (shows.rstrip(), where != "bare" and side.facts(comment)) if x))
            for done in cell_writer.write(llm, jev, text, "# " + comment, side, "misses" if where in ("alone", "bare") else where, choose=(lambda *a: None) if where in ("alone", "bare") else None):
                chose += [done["choice"]] if "choice" in done else []
            rows.append({"task": i, "reply": done["cell"].split("\n", 1)[-1], "changes": done["changes"], "chose": chose, "written": done["written"].split("\n", 1)[-1]})
        out["arms"][arm] = {"rows": rows, "seconds": round(time.time() - t0, 1)}
        out["arms"][arm + ", not snapped"] = {"rows": [dict(r, reply=r["written"], changes=[]) for r in rows]}
        file.write_text(json.dumps(out, indent=1, ensure_ascii=False), encoding="utf-8")
        print("%s: %d choices, %d taken, %.1f s a cell" % (arm, sum(len(r["chose"]) for r in rows), sum(bool(c["took"]) for r in rows for c in r["chose"]), (time.time() - t0) / len(rows)), flush=True)
    llm.close(), jev.close()
    sc.grade(file)
    for arm, x in json.loads(file.read_text(encoding="utf-8"))["arms"].items():
        print("%-22s right %3d of %d" % (arm, sum(r["right"] for r in x["rows"]), len(x["rows"])), flush=True)
    return 0


def discover(among, outline=False, layers=-1):
    """A line that looks something up is answered as a notebook answers it, under its cell, and the model goes on in the next
    one. Three arms: nothing; the answers; the answers and one plain line that says help() is there."""
    world = sc.World()
    above, llm = sc.earlier(world, "four"), sc._load(sc.MODELS["chat"], layers, 3072)
    out = {"model": sc.MODELS["chat"], "arms": {}}
    for arm, ask, line in (("nothing", False, ""), ("answered", True, ""), ("answered, and the line", True, LINE), ("the line alone", False, LINE)):
        rows, t0 = [], time.time()
        for i in among:
            _, name, comment, _ = sc.TASKS[i]
            code, shows, names = world.opened(name)
            if outline:
                shows += "\n" + hooks.outline(next((names[k] for k in ("page", "site", "table") if k in names), None))
            text = line + above + "```python\n%s\n```\n%s\n\n```python\n# %s\n" % (code, shows.rstrip(), comment)
            cells, asks = [], []
            while True:
                cell, got = advance(llm, text, "", names, look=False, ask=ask and len(asks) < 2)
                if got is None:
                    cells.append(cell)
                    break
                asks.append(cell.strip().rsplit("\n", 1)[-1])
                kept = cell.rstrip().rsplit("\n", 1)  # the looking up is no part of the answer; what stood before it is
                cells += [kept[0]] if len(kept) > 1 else []
                text += "%s\n```\n%s\n\n```python\n" % (cell.rstrip(), got)
            rows.append({"task": i, "reply": "\n".join(cells), "asks": asks})
        name = ("outline, " if outline else "") + arm
        out["arms"][name] = {"rows": rows, "seconds": round(time.time() - t0, 1)}
        print("%s: %d cells ask, %.0f s; e.g. %s" % (name, sum(bool(r["asks"]) for r in rows), time.time() - t0, [r["asks"][0] for r in rows if r["asks"]][:5]), flush=True)
    llm.close()
    return out


def styled(style, among, way):
    """A style without helpers, and with them all: the outline, the hook and the snaps."""
    from . import snapped_cells
    if sc.DRESS != style:
        raise SystemExit("set DOMVEC_CELL_STYLE=%s: the scoring processes need it too" % style)
    arms = {"without": run(["none"], among, style=style)["arms"]["none"]}
    arms["with"] = run([way], among, outline=True, style=style)["arms"]["outline, " + way]
    file = sc.OUT.parent / "fused_cells" / ("style.%s.json" % style)
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(json.dumps({"model": sc.MODELS["chat"], "arms": arms}, indent=1, ensure_ascii=False), encoding="utf-8")  # kept before the snaps, which may fail
    for r, (cell, changes) in zip(arms["with"]["rows"], snapped_cells.snapped([(r["task"], (sc._cells(r["reply"]) or [""])[0]) for r in arms["with"]["rows"]])):
        r.update(typed=r["reply"], reply=cell, changes=changes)
    file.write_text(json.dumps({"model": sc.MODELS["chat"], "arms": arms}, indent=1, ensure_ascii=False), encoding="utf-8")
    sc.grade(file)
    from llama_cpp import Llama
    from .. import models
    words = Llama(str(models.find(sc.MODELS["chat"])), vocab_only=True, verbose=False)
    for arm, x in json.loads(file.read_text(encoding="utf-8"))["arms"].items():
        size = sorted(len(words.tokenize(sc.code_of(r["reply"]).encode(), add_bos=False)) for r in x["rows"])
        print("%-10s %-8s right %3d of %d; %d tokens an answer (median)" % (style, arm, sum(r["right"] for r in x["rows"]), len(x["rows"]), size[len(size) // 2]), flush=True)
    return 0


def final(style, way, among, name="final"):
    """320, 11: everything together, soup with no helper, and each part left out in turn. Each arm is written once.

    `snapping off` is the same cells before the snaps; `choices off` takes the closest word at a hook; `hooks off` never stops."""
    from . import snapped_cells
    file = sc.OUT.parent / "fused_cells" / ("%s.json" % name)
    if name == "final" and file.exists():
        raise SystemExit("the last test was already run: %s" % file)
    arms, off = {}, "closest" if way != "closest" else "random"

    def add(arm, got, snap=True):
        rows = [dict(r) for r in got["rows"]]
        if snap:
            for r, (cell, changes) in zip(rows, snapped_cells.snapped([(r["task"], (sc._cells(r["reply"]) or [""])[0]) for r in rows])):
                r.update(typed=r["reply"], reply=cell, changes=changes)
        arms[arm] = {"rows": rows, "seconds": got["seconds"]}
    if sc.DRESS != style:
        raise SystemExit("set DOMVEC_CELL_STYLE=%s: the scoring processes need it too" % style)
    lit = run(["none", off, way], among, outline=True, style=style)["arms"]
    add("all of it", lit["outline, " + way])
    add("outline off", run([way], among, style=style)["arms"][way])
    add("hooks off", lit["outline, none"])
    add("choices off", lit["outline, " + off])
    add("snapping off", lit["outline, " + way], snap=False)
    add("best syntax off", run([way], among, outline=True, style="soup")["arms"]["outline, " + way])
    add("soup, no helper", run(["none"], among, style="soup")["arms"]["none"], snap=False)
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(json.dumps({"model": sc.MODELS["chat"], "style": style, "way": way, "arms": arms}, indent=1, ensure_ascii=False), encoding="utf-8")
    sc.grade(file)
    tell_final(json.loads(file.read_text(encoding="utf-8"))["arms"])


def tell_final(arms):
    base = {r["task"]: r["right"] for r in arms["soup, no helper"]["rows"]}
    for arm, x in arms.items():
        rows = x["rows"]
        print("%-16s right %3d of %d; against soup with no helper: %2d mended, %2d broken" % (
            arm, sum(r["right"] for r in rows), len(rows), sum(r["right"] and not base[r["task"]] for r in rows), sum(base[r["task"]] and not r["right"] for r in rows)))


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


def staging(ways=(0,)):
    """One model right after the other, both kept loaded: how long a choice takes when JEV has already read the notebook and
    reads only what is new, for the small JEV and the big one, beside the whole of Mistral; and what a swap costs."""
    from .. import models
    world = sc.World()
    above = sc.earlier(world, "four")
    asks = []
    for i in (24, 27, 38, 60, 132, 161):  # tasks of one note after another: their words are new, the note above them is not
        _, name, comment, _ = sc.TASKS[i]
        code, shows, _ = world.opened(name)
        asks.append(above + "```python\n%s\n```\n%s\n\n```python\n# %s\n" % (code, shows.rstrip()[:600], comment))
    options = {'find("p", "%s")' % w: "a paragraph" for w in ("Kant", "stollen", "Science", "light", "IPv6", "Contributions")}
    mid = lambda x: sorted(x)[len(x) // 2]

    def spent(do):
        t0 = time.time()
        got = do()
        return time.time() - t0, got
    for file, layers in [(models.ROLES["jev"]["alt"], n) for n in (0, -1)] + [(models.ROLES["jev"]["file"], n) for n in ways]:
        both, llm = [], None
        try:
            llm = sc._load(sc.MODELS["chat"], -1, 3072)
            took, jev = spent(lambda: sc._load(file, layers, 4096))
            both.append(jev)
            llm.create_completion(asks[0], max_tokens=1, temperature=0.0)
            first, _ = spent(lambda: sc._ask(jev, asks[0], "Which of these does its comment mean?", options))
            pick, write = [], []
            for text in asks[1:]:
                pick.append(spent(lambda: sc._ask(jev, text, "Which of these does its comment mean?", options))[0])
                write.append(spent(lambda: llm.create_completion(text, max_tokens=12, temperature=0.0))[0])
            print("both loaded, %s, %s: loads in %.1f s, first choice %.1f s, then %.2f s a choice; Mistral's next 12 tokens %.2f s" % (file[:14], "on the GPU" if layers else "in memory", took, first, mid(pick), mid(write)), flush=True)
        except (ValueError, RuntimeError) as e:
            print("both loaded, %s, %s: does not fit (%s)" % (file[:14], "on the GPU" if layers else "in memory", str(e)[:80]), flush=True)
        finally:
            for x in both + [llm]:
                if x is not None:
                    x.close()
    swap = []
    for _ in range(3):
        a, jev = spent(lambda: sc._load(models.ROLES["jev"]["file"], 20, 4096))
        b, _ = spent(lambda: sc._ask(jev, asks[0], "Which of these does its comment mean?", options))
        jev.close()
        c, llm = spent(lambda: sc._load(sc.MODELS["chat"], -1, 3072))
        d, _ = spent(lambda: llm.create_completion(asks[0], max_tokens=1, temperature=0.0))
        llm.close()
        swap.append((a + b + c + d, a, b, c, d))
    print("swapped in and out: %.1f s a choice (JEV loads %.1f, reads and chooses %.1f; Mistral loads %.1f, reads again %.1f)" % mid(swap))


def main(argv=None):
    from ..qos import full_speed
    full_speed()   # Windows runs a background process 3 times slower after a while
    ap = argparse.ArgumentParser()
    ap.add_argument("--ways", nargs="+", default=["none", "closest", "random", "model", "jev", "jev-none"])
    ap.add_argument("--outline", action="store_true")
    ap.add_argument("--style", help="one of cell_styles.NOTES; run with DOMVEC_CELL_STYLE set to it")
    ap.add_argument("--way", default="closest", help="with --style: who chooses at a hook")
    ap.add_argument("--told", nargs="+", help="with the outline: where the comment's words stand, as words, as code, or wrong (the control); with -above, in the output over the cell")
    ap.add_argument("--landing", nargs="+", metavar="WHERE", help="the notebook's own writer: bare, alone, misses, arguments, everywhere")
    ap.add_argument("--whole", action="store_true", help="with --landing: the tasks of the whole harness (search, models, tools, notebooks)")
    ap.add_argument("--wishes", type=int, choices=(1, 2, 3), help="with --landing: the wishes somebody else wrote, one of its three sets")
    ap.add_argument("--certainty", action="store_true", help="how sure JEV has to be, from the last --landing everywhere")
    ap.add_argument("--from", dest="first", type=int, default=0, help="with --every: the first task")
    ap.add_argument("--writer", default="chat", help="with --landing: chat, or a code model's role")
    ap.add_argument("--timing", action="store_true")
    ap.add_argument("--staging", action="store_true", help="Mistral and JEV both loaded, or swapped: seconds a choice")
    ap.add_argument("--discover", action="store_true", help="help(x) and a bare name are answered while the model writes")
    ap.add_argument("--every", type=int, default=1, help="only each nth task")
    ap.add_argument("--fused", action="store_true", help="with --style: all parts together, then each left out, on the old tasks")
    ap.add_argument("--final", action="store_true", help="the same on the last test's own tasks; once")
    a = ap.parse_args(argv)
    if a.landing:
        return landing(a.writer, a.landing, range(*[(sc.FIFTH, sc.SIXTH), (sc.SIXTH, sc.SEVENTH), (sc.SEVENTH, len(sc.TASKS))][a.wishes - 1], a.every) if a.wishes else range(sc.FOURTH, sc.FIFTH, a.every) if a.whole else range(a.first, sc.THIRD, a.every))
    if a.certainty:
        return certainty(range(a.first, sc.THIRD, a.every))
    if a.final or a.fused:
        among = range(sc.THIRD, sc.FOURTH) if a.final else range(0, sc.THIRD, a.every)
        return final(a.style, a.way, among, "final" if a.final else "fused.%s" % a.style)
    if a.style:
        return styled(a.style, range(0, sc.THIRD, a.every), a.way)
    if a.discover:
        file = sc.OUT.parent / "fused_cells" / ("discover.outline.json" if a.outline else "discover.json")
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(json.dumps(discover(range(0, sc.THIRD, a.every), a.outline), indent=1, ensure_ascii=False), encoding="utf-8")
        sc.grade(file)
        for arm, x in json.loads(file.read_text(encoding="utf-8"))["arms"].items():
            print("%-34s right %3d of %d; %d cells ask" % (arm, sum(r["right"] for r in x["rows"]), len(x["rows"]), sum(bool(r["asks"]) for r in x["rows"])))
        return 0
    if a.staging:
        staging()
        return 0
    if a.timing:
        timing()
        return 0
    file = sc.OUT.parent / "fused_cells" / ("told.json" if a.told else "outline.json" if a.outline else "plain.json")
    file.parent.mkdir(parents=True, exist_ok=True)
    if a.told:
        out = {"arms": {}}
        for told in ["", *a.told]:
            got = run(a.ways, range(0, sc.THIRD, a.every), True, told=told)
            out = {**got, "arms": {**out["arms"], **got["arms"]}}
            file.write_text(json.dumps(out, indent=1, ensure_ascii=False), encoding="utf-8")
        a.outline = True
    else:
        run(a.ways, range(0, sc.THIRD, a.every), a.outline, save=lambda out: file.write_text(json.dumps(out, indent=1, ensure_ascii=False), encoding="utf-8"))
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
