"""The notebooks' own cells, each put as a question to the chat model (PLUGIN_GOAL 324 b, layer 2; 324 c, d).

A notebook's real cells are played once. Then each question is written where its real cell stands, with the note above it as it
is: one pass, the cell run once in names of its own, its answer held against the real cell's. Nothing of it stays behind.
Four arms from two writings: the writer alone, with snapping, with JEV, and all together. `--null` takes the question away
("# the next step"): what the note above gives by itself.

    python -X utf8 -m domvec.analytics.notebook_cells C:/path/to/vault [--port 8797] [--null] [--only 3,7]
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

from .. import dataflow

CDP = Path(__file__).resolve().parents[2] / "obsidian-plugin" / "cdp.mjs"
OPENED = "https://scholar.google.com/citations?view_op=top_venues&hl=en"
FOUND = "any(isinstance(v, list) and len(v) > 2 and any(%r in str(u.get('href', '')) for u in v if hasattr(u, 'get')) for v in all_)"

#: (notebook, a line of the real cell, the question, what its answer must be). `all_`: every value the cell made, showed or
#: changed; `out`: what it printed; the names are the real notebook's, as they stand after the real cell.
TASKS = [
    ("a small code model", "found = world.web", "search the web for Qwen2.5-Coder-1.5B GGUF on huggingface", FOUND % "huggingface.co"),
    ("a small code model", "hub = web.browser", "open https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B in a browser and show its section Introduction", "any('latest series of Code-Specific' in text(v) and len(text(v)) < 6000 for v in all_)"),
    ("a small code model", "coder = model.load", "load the model qwen2.5-coder", "any('qwen2.5-coder' in repr(v).lower() and callable(v) for v in all_)"),
    ("a small code model", "card = ego.open", "open the note Qwen2.5 Coder and print its example", "str(card.example).strip() in out or any(text(v).strip() == str(card.example).strip() for v in all_)"),
    ("an atlas that generates", "found.update", "the links in found that lead to arxiv.org, once each, sorted", "any(isinstance(v, list) and v and all('arxiv.org' in str(x) for x in v) and len(set(map(str, v))) == len(v) and {str(x).replace('/pdf/', '/abs/') for x in v} == set(papers) for v in all_)"),
    ("an atlas that generates", "abstracts = [p", "the papers whose link has /abs/ in it", "abstracts in all_"),
    ("an atlas that generates", "read = {u", "read the page of each link in abstracts and print its title", "all(p.title in out or any(p.title in text(v) for v in all_) for p in read.values())"),
    ("Journals and Publications", "lists = world.web", "search the web for directories of peer-reviewed journals", "any(isinstance(v, list) and len(v) > 2 and any('journal' in text(u).lower() for u in v) for v in all_)"),
    ("Journals and Publications", "jev = model.load", "keep the pages in lists that are a directory of many publishers, let jev decide", "any(isinstance(v, list) and 'decide(' in cell and ' for ' in cell and v and all(any(x is l or x == l for l in lists) for x in v) for v in all_)"),
    ("Journals and Publications", "scholar = web.browser", "open %s in a browser and take its table" % OPENED, "any(getattr(v, 'name', '') == 'table' and len(v.find_all('tr')) > 90 for v in all_)"),
    ("Journals and Publications", "median_500 =", "the publications whose h5-median is over 500", "any(isinstance(v, list) and [text(r) for r in v] in ([text(r) for r in median_500], [text(r['Publication']) for r in median_500]) for v in all_)"),
    ("Journals and Publications", "cited = []", "the names in the second column of ranking, as a list", "any(isinstance(v, list) and [text(x) for x in v][-len(cited):] == cited for v in all_)"),
    ("Journals and Publications", "def short(name)", "a function short(name) that takes The, IEEE/CVF and Conference on off the front of a name", "any(callable(v) and [v(n) for n in ('The Lancet', 'IEEE/CVF Conference on Vision', 'Nature')] == ['Lancet', 'Vision', 'Nature'] for v in all_)"),
    ("Journals and Publications", "listed = {}", "a dictionary of the entries, each under the short form of its text", "any(isinstance(v, dict) and set(v) == set(listed) for v in all_)"),
    ("Journals and Publications", "places = []", "a table of the names in cited whose short form is in listed: Journal and Page", "any(isinstance(v, list) and [r.get('Journal') for r in v if isinstance(r, dict)] == [p['Journal'] for p in places] and all(r.get('Page') for r in v) for v in all_)"),
    ("Journals and Publications", "for place in places:", "read the page of each place and put its first paragraph into the place as About", "any(isinstance(v, list) and v and all(isinstance(r, dict) and r.get('About') is not None and len(text(r['About'])) > 20 for r in v) for v in fresh)"),
    ("Journals and Publications", "index = []", "a table of the places: Journal, the first sentence of its About, and its Website", "any(isinstance(v, list) and len(v) == len(places) and all(isinstance(r, dict) and len(r) >= 3 for r in v) and sum(any(25 < len(tight(c)) < len(tight(p['About'])) and tight(p['About']).startswith(tight(c)[:40]) for c in r.values()) for r, p in zip(v, places)) * 2 >= len(places) for v in all_)"),
    ("papers to read", "found = world.web", "search the web for arxiv papers on sparse autoencoder features of language models", FOUND % "arxiv.org"),
    ("papers to read", "arxiv_number =", "a function arxiv_number(link) that gives the arXiv number in a link, like 2309.08600, or an empty string", "any(callable(v) and [v(n) for n in ('https://arxiv.org/abs/2309.08600', 'https://a.org')] == ['2309.08600', ''] for v in all_)"),
    ("papers to read", "papers = [{", "a table of found: each Paper and its arXiv number", "any(isinstance(v, list) and all(isinstance(r, dict) and len(r) > 1 for r in v) and [n for r in v for n in [next((c for c in r.values() if c in numbers and c), '')] if n] == [n for n in numbers if n] for numbers in [[arxiv_number(f['href']) for f in found]] for v in all_)"),
    ("papers to read", "chat = model.load", "the abstract of the first paper in papers, from its page on arxiv.org", "any(text(v).strip() and text(v).strip()[:200] in ' '.join(soup('https://arxiv.org/abs/' + papers[0]['arXiv']).text.split()) and 300 < len(text(v)) < 4000 for v in all_)"),
    ("papers to read", "chat = model.load", "load the chat model and ask it in one sentence what a sparse autoencoder is", "any(isinstance(v, str) and 30 < len(v) < 1500 and 'autoencoder' in v.lower() for v in [*all_, out])"),
    ("venues for the atlas", "journals = ego.open", "open the notebook Journals and Publications and take its index", "any(isinstance(v, list) and len(v) == len(index) and [r['Journal'] for r in v] == [r['Journal'] for r in index] for v in all_)"),
    ("venues for the atlas", "jev = model.load", "keep the rows of index that are about machine learning or computing, let jev decide", "any(isinstance(v, list) and 'decide(' in cell and 0 < len(v) < len(index) and all(r in index for r in v) for v in all_)"),
    ("venues for the atlas", "ego.note(", "the names of the journals in venues, one string with commas", "any(isinstance(v, str) and v.replace(', ', ',') == ','.join(r['Journal'] for r in venues).replace(', ', ',') for v in [*all_, out.strip()])"),
]

#: Runs a cell in a copy of the names, two lists deep, so that the note's own stay as they are.
JUDGE = '''
def _judge(cell, test, before, after):
    import ast, contextlib, io, json, linecache, domvec.fence_api as _dfa
    deep = lambda v: [dict(r) if type(r) is dict else r for r in v] if type(v) is list else dict(v) if type(v) is dict else v
    text = lambda v: " ".join(str(v if isinstance(v, str) else getattr(v, "text", v)).split())
    _dfa._stand(before)
    names = {k: deep(v) for k, v in globals().items()}
    for r in names.get("places") or [] if "About" in test and "fresh" in test else []:
        r.pop("About", None), r.pop("Website", None)  # the real cell put them into the rows themselves
    had, was, out, last, wrong = dict(names), {k: repr(v) for k, v in names.items() if type(v) is list and not k.startswith("_")}, io.StringIO(), [], ""
    writes = _dfa._Ego.note
    _dfa._Ego.note = lambda self, path, title="", **fields: path  # a cell that is judged writes no note into the vault
    try:
        linecache.cache["cell"] = (len(cell), None, [l + "\\n" for l in cell.split("\\n")], "cell")  # a browser reads its name off its line
        tree = ast.parse(cell)
        end = ast.Expression(tree.body.pop().value) if tree.body and isinstance(tree.body[-1], ast.Expr) else None
        with contextlib.redirect_stdout(out):
            exec(compile(tree, "cell", "exec"), names)
            if end is not None:
                last = [eval(compile(end, "cell", "eval"), names)]
    except Exception as e:
        wrong = "%s: %s" % (type(e).__name__, str(e).split("\\n")[0][:140])
    finally:
        _dfa._Ego.note = writes
    fresh = [v for k, v in names.items() if not k.startswith("_") and (k not in had or v is not had[k] or k in was and repr(v) != was[k])]
    _dfa._stand(after)
    ok = False
    if not wrong:
        try:
            ok = bool(eval(test, {**globals(), "all_": last + fresh, "fresh": fresh, "out": out.getvalue(), "text": text, "cell": cell, "tight": lambda v: text(v).replace(" ", "")}))
            wrong = "" if ok else "another answer: " + text(last[0] if last else out.getvalue() or fresh)[:140]
        except Exception as e:
            wrong = "another kind of answer (%s)" % type(e).__name__
    print("__JUDGED__" + json.dumps({"ok": ok, "wrong": wrong}))
'''


class Bench:
    def __init__(self, vault, port):
        self.vault, self.at = Path(vault), "http://127.0.0.1:%d/" % port

    def post(self, route, **body):
        r = urllib.request.Request(self.at + route, json.dumps(body).encode(), {"Content-Type": "application/json"})
        with urllib.request.urlopen(r, timeout=300) as got:
            return [json.loads(l) for l in got.read().decode("utf-8").splitlines() if l.strip()]

    def app(self, code):
        """Something said to the running plugin, through the harness's own door."""
        at = Path(tempfile.gettempdir()) / "domvec_notebook_cells.js"
        at.write_text("(async () => JSON.stringify(await (async () => { const pl = app.plugins.getPlugin('domvec-bridge'); %s })()))()" % code, encoding="utf-8")
        got = subprocess.run(["node", str(CDP), "--file", str(at)], capture_output=True, text=True, encoding="utf-8", timeout=300)
        if got.returncode:
            raise SystemExit("the app: " + (got.stderr or got.stdout).strip()[-300:])
        return json.loads(got.stdout or "null")

    def up(self):
        """The server, once it answers again after a crash of the store."""
        for _ in range(60):
            try:
                with urllib.request.urlopen(self.at + "health", timeout=5):
                    return
            except OSError:
                time.sleep(2)
        raise SystemExit("the server did not come back")

    def run(self, note, code, line):
        """A cell run as the plugin runs it, with its browsers."""
        return self.app("const g = await pl.onRunFence({ lang: 'python', code: %s, line: %d, path: %s, quiet: true }); return { ok: g?.ok, stdout: g?.stdout, error: g?.error };"
                        % (json.dumps(code), line, json.dumps(note)))

    def note(self, title):
        """The notebook's own text, and the path of the copy it is played in."""
        return "domvec-checks/bench %s.md" % title, (self.vault / "research" / (title + ".md")).read_text(encoding="utf-8").replace("\r\n", "\n")

    def close(self, title):
        self.app("const p = %s; for (const l of app.workspace.getLeavesOfType('markdown')) if (l.view.file?.path === p) l.detach(); const f = app.vault.getAbstractFileByPath(p); if (f) await app.vault.delete(f); return 1;" % json.dumps(self.note(title)[0]))

    def play(self, title):
        """The notebook's own cells, from the top."""
        note, md = self.note(title)
        self.close(title)
        self.app("const f = await app.vault.create(%s, %s); const l = app.workspace.getLeaf('tab'); await l.openFile(f, { state: { mode: 'source' } }); await new Promise((r) => setTimeout(r, 1500)); return 1;" % (json.dumps(note), json.dumps(md)))
        self.post("kernel", note=note, op="restart")
        self.post("cell_write", note=note, cell="# x", only="snap", vault_root=str(self.vault))   # as the app: a first cell is written knowing the vault
        self.played = []
        self.left = [c for c in dataflow.cells_of(md) if c.kind == "python" and "ego.note(" not in c.source]

    def until(self, title, line):
        """The real cells above `line`, those that have not run yet."""
        note, _ = self.note(title)
        while self.left and self.left[0].line < line:
            c = self.left.pop(0)
            got = self.run(note, c.source, self.stands(note, c))
            why = str((got or {}).get("error") or "")
            if not (got or {}).get("ok") and (not why or "NameError" in why and self.played):  # the server died, under this cell or before it: from the top again
                self.up()
                for d in self.played + [c]:
                    got = self.run(note, d.source, self.stands(note, d))
            self.played.append(c)
            if not got or not got.get("ok"):
                raise SystemExit("%s, line %d: %s" % (title, c.line, str((got or {}).get("error")).strip().split("\n")[-1]))

    def stands(self, note, cell):
        """The line of a cell's fence in the copy, which outputs have moved."""
        md = self.app("return app.workspace.getLeavesOfType('markdown').find((l) => l.view.file?.path === %s).view.editor.getValue();" % json.dumps(note))
        return next(c.line for c in dataflow.cells_of(md) if c.kind == "python" and c.source == cell.source) - 1

    def others(self, title):
        """A vault whose ego.md keeps the real cells of the other notebooks as cells that worked (324 g)."""
        at = Path(tempfile.gettempdir()) / "domvec_worked" / title
        (at / "domvec").mkdir(parents=True, exist_ok=True)
        cells = ["```python\n# %s\n%s\n```" % (wish, self.real(t, begins)[2].source) for t, begins, wish, _ in TASKS if t != title]
        (at / "domvec" / "ego.md").write_text("# ego\n\n## Cells that worked\n\n%s\n" % "\n\n".join(cells), encoding="utf-8")
        return str(at)

    def write(self, title, begins, wish, where, worked=False, writer="", values=None):
        note, md, real = self.real(title, begins)
        self.until(title, real.line)
        above = "\n".join(md.split("\n")[:real.line - 1])
        t0, last = time.time(), self.post("cell_write", note=note, above=above, cell="# " + wish, where=where, **({"vault_root": self.others(title)} if worked else {}), **({"writer": writer} if writer else {}), **({"values": values} if values is not None else {}))[-1]
        if "cell" not in last:
            raise SystemExit("the writer: %s" % last)
        return note, md, real, last, time.time() - t0

    def real(self, title, begins):
        note, md = self.note(title)
        return note, md, next(c for c in dataflow.cells_of(md) if c.kind == "python" and any(l.startswith(begins) for l in c.source.split("\n")))

    def judge(self, note, md, real, cell, test):
        at = dataflow.place(md, real.line - 1)
        before, after = at["seen"], dataflow.below(at)["seen"]
        code = JUDGE.strip() + "\n_judge(%r, %r, %r, %r)" % (cell, test, before, after)
        # a browser opens below a cell that stands in the note: this one does, at its foot, while it runs
        foot = "const ed = app.workspace.getLeavesOfType('markdown').find((l) => l.view.file?.path === %s).view.editor; const end = () => ({ line: ed.lastLine(), ch: ed.getLine(ed.lastLine()).length });" % json.dumps(note)
        line = self.app(foot + "window.__domvecBenchWas = ed.getValue(); ed.replaceRange(%s, end()); return ed.getValue().split('\\n').lastIndexOf('```python');" % json.dumps("\n\n```python\n" + code + "\n```\n"))
        got = self.run(note, code, line) or {}
        self.app(foot + "ed.setValue(window.__domvecBenchWas); delete window.__domvecBenchWas; return 1;")
        said = re.search(r"__JUDGED__(.*)", str(got.get("stdout") or ""))
        return json.loads(said.group(1)) if said else {"ok": False, "wrong": "the kernel: " + str(got.get("error") or "")[-140:]}


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("vault")
    p.add_argument("--port", type=int, default=8797)
    p.add_argument("--null", action="store_true")
    p.add_argument("--real", action="store_true", help="the real cells against the tests: each must pass")
    p.add_argument("--only", default="")
    p.add_argument("--worked", action="store_true", help="written with the other notebooks' cells kept as cells that worked")
    p.add_argument("--writer", default="", help="the file of another model on this computer, to write in the chat model's place")
    p.add_argument("--values", choices=("on", "off"), help="each name's value beside the line that made it, or not; as the app has it when left out")
    a = p.parse_args()
    b, played, tally = Bench(a.vault, a.port), None, {}
    for n, (title, begins, wish, test) in enumerate(TASKS, 1):
        if a.only and str(n) not in a.only.split(","):
            continue
        if title != played:
            if played:
                b.close(played)
            b.play(title)
            played = title
        row = {"n": n, "question": wish}
        if a.real:
            note, md, real = b.real(title, begins)
            arms = {"real": (note, md, real, '", ".join(r["Journal"] for r in venues)' if "ego.note(" in real.source and n > 4 else real.source.split("\nego.note(")[0], 0)}
        else:
            arms = {}
            for where, bare, snapped in (("none", "alone", "snaps"), ("misses", "jev", "fused")):
                note, md, real, last, s = b.write(title, begins, "the next step" if a.null else wish, where, a.worked, a.writer, a.values and a.values == "on")
                arms[bare] = (note, md, real, last["written"], s)
                arms[snapped] = (note, md, real, last["cell"], s)
        b.until(title, real.line + 1)
        cells = {}
        for arm, (note, md, real, cell, s) in arms.items():
            got = cells.get(cell) or b.judge(note, md, real, cell, test)
            cells[cell] = got
            tally.setdefault(arm, []).append((got["ok"], s))
            row[arm] = "right" if got["ok"] else got["wrong"]
        row["cell"] = arms[list(arms)[-1]][3]
        print(json.dumps(row, ensure_ascii=False), flush=True)
    if played:
        b.close(played)
    for arm, got in tally.items():
        print("%s%s: %d of %d right, %.1f s a cell" % (arm, " null" * a.null, sum(ok for ok, _ in got), len(got), sum(s for _, s in got) / len(got)))


if __name__ == "__main__":
    main()
