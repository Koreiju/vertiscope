"""A small model writes a notebook cell, and JEV chooses for it where a name is not there (PLUGIN_GOAL 318, 324 item 2).

    for step in write(writer, jev, above, "# the publishers in this table", side):
        ...   # {"cell": all of it so far}, "asks" or "choice" with it where a list stood; then {"cell", "written", "changes", "done": True}

The writer types. As soon as it names something that is not there (`cell_hooks.hook`), JEV picks one of the few nearest to the comment,
or none. It can be asked wherever the notebook's helpers offer a list (`where`: at a quote, a bracket, a dot; `cell_hooks.offers`, the
list the person sees too), and is not: with Qwen3.5-4B, in 386 choices where the writer's word was there, JEV's change spoiled 90 and
put 3 right (2026-12-28). On 84 tasks not looked at before: 55 right so, 54 with nobody picking, 38 with JEV at quotes and brackets. The pick is written in place and the writer goes on:
its cache holds everything before it. A wish answered with another comment is held to code: that line is taken back and the writer
goes on with no `#` to begin it. At the end the cell is snapped (`cell_snaps`). One pass: never run, begun again or
compared with another.

`side` answers for the live objects of the note, which are in the note's own kernel, not here: `Here` when they are in this
process (the test bench), `Kernel` for a note."""

from __future__ import annotations

import ast
import json
import re
from collections import Counter
from pathlib import Path
from typing import Any, Dict, Iterator, Optional

from . import cell_hooks as hooks

LIMIT = 200  # tokens in one cell
LINES = 10  # lines of code in one cell, the comment not counted; five or fewer is the aim (324 a: "loose")
MOST = 6  # choices in one cell
FEW = 6  # options in one choice
SHOWN = 600  # characters of each output that the writer reads
#: Where a choice is made: only at a name that is not there; also at a quote or a bracket; also after a dot.
WHERE = ("none", "misses", "arguments", "everywhere")
#: Whether the writer reads each name's value beside the line that made it.
VALUES = False
LEAVE = "none of these: the writer goes on by itself"
TYPED = "what the writer typed"


def comment(cell: str) -> str:
    return " ".join(m.strip() for m in re.findall(r"(?m)^[ \t]*#(.*)$", cell))


def _places(cell: str, after: int, dots: bool):
    """Where a list opens at or after `after`: right after a quote that opens, or after a dot outside quotes."""
    at = 0
    for line in cell.split("\n"):
        if not line.lstrip().startswith("#"):
            spans, unclosed = hooks._strings(line)
            opens = [s + 1 for s, _ in spans]
            if unclosed:
                end = spans[-1][1] if spans else 0
                opens.append(end + min(i for i in (line[end:].find(q) for q in "\"'") if i >= 0) + 1)
            inside = lambda i: any(s <= i < e for s, e in spans) or unclosed and i >= opens[-1] - 1
            found = opens + ([m.end() for m in re.finditer(r"\.", line) if not inside(m.start())] if dots else [])
            yield from (at + i for i in sorted(found) if at + i >= after)
        at += len(line) + 1


@hooks.still
def look(names: Dict[str, Any], cell: str, after: int, where: str) -> Optional[Dict[str, Any]]:
    """The first choice at or after `after`: {start, end, said, what, options: {code: a few words}, near}, or None."""
    if where == "none":  # the writer alone, for measuring
        return None
    miss = hooks.hook(cell, names, after)
    for at in _places(cell, after, where == "everywhere") if where != "misses" else ():
        if miss and miss.start <= at:   # what is not there: the ones nearest to it and to the wish, not the first of the list
            break
        quote = cell[at - 1] if cell[at - 1] in "\"'" else ""
        said = re.match(r"[^%s\n]*" % quote if quote else r"\w*", cell[at:]).group(0)
        end = at + len(said)
        if end == len(cell) or quote and cell[end] != quote:
            break  # still being typed
        end += bool(quote) or cell[end] == "("
        got, own = hooks.offers(cell[:at], names, FEW), cell[at:end]
        if not got or not got["options"] or not said:
            continue
        options = {o.replace("\\", "").replace(quote, "") + quote if quote else o: d for o, d in got["options"].items()}
        if own in options and len(said) > 3 and re.search(r"\b%s\b" % re.escape(said), comment(cell), re.I):
            continue   # it is there, and the wish itself says it
        # JEV sees what the writer means, beside what the page has: asked before the word was typed, it chose blind (1 right of 11, alone 6)
        options = {own: ("%s; " % options[own] if own in options else "") + TYPED, **{o: d for o, d in options.items() if o != own}}
        if len(options) > 1:
            return {"start": at, "end": end, "said": said, "what": got["trigger"], "near": 1.0, "options": options}
    if miss is None:
        return None
    options, near = hooks.few(miss, comment(cell) or cell)
    return {"start": miss.start, "end": miss.end, "said": miss.said, "what": "no such " + miss.what, "options": options, "near": near}


@hooks.still
def stopped(names: Dict[str, Any], cell: str, error: str) -> Optional[Dict[str, Any]]:
    """Where a cell that failed asked for something that is not there, and the few that are: {line, said, options: {code: a few
    words}}, nearest first. None when the error is about something else. No error: the cell showed nothing, and the first word
    in it that is not there is why."""
    if not error:
        miss = hooks.hook(cell, names)
        error = miss and "line %d: \nLookupError: " % (cell.count("\n", 0, miss.start) + 1) or ""
    at = re.search(r"(?m)^(?:line|-+>) ?(\d+)", error)
    if not at or int(at[1]) > cell.count("\n") + 1:
        return None
    n, lines = int(at[1]), cell.split("\n")
    begin = sum(len(l) + 1 for l in lines[:n - 1])
    gone = re.search(r"NameError: name '(\w+)' is not defined\s*$", error)
    if gone:
        import difflib
        own = lambda k, v: isinstance(v, (hooks._f.Tag, hooks._f._NamedBrowser, list, dict, str, int, float)) and names.get("_domvec_boot", {}).get(k) != id(v)
        there = {k: v for k, v in names.items() if not k.startswith("_") and k not in ("In", "Out", "exit", "quit", "get_ipython")}
        there.update((k, there.get(k, "made in this cell")) for k in re.findall(r"(?m)^\s*(\w+)\s*=[^=]", cell[:begin]))
        near = difflib.get_close_matches(gone[1], there, FEW, 0.6)
        used = set(re.findall(r"\b%s\.(\w+)" % gone[1], cell))
        if not near and used and "open: %tb" not in error:   # spelled like none: those that can do what is asked of it, newest first
            near = [k for k in reversed(list(there)) if k in names and own(k, names[k]) and all(hasattr(names[k], u) for u in used)][:FEW]
            return {"line": n, "said": gone[1], "options": {k: hooks.short(names[k]) for k in near}} if near else None
        return {"line": n, "said": gone[1], "options": {k: there[k] if isinstance(there[k], str) and k not in names else type(there[k]).__name__ for k in near}} if near else None
    many = re.search(r"LookupError: [1-9]\d* things here say .+: there is no number", error)
    call = many and re.search(r"""\b(\w+)\.(?:click|press)\((("[^"\n]*"|'[^'\n]*'), *\d+)\)""", lines[n - 1])
    if call:   # 324 e: a trace played again where several things match stops and picks
        page = hooks._page(names.get(call[1]))
        return page and {"line": n, "said": call[2], "ask": True, "options": {"%s, %d" % (call[3], i): where for i, (_, where) in enumerate(hooks._f._which(page, call[3][1:-1]), 1)}}
    if not re.search(r"(?m)^(?:KeyError|AttributeError|LookupError|TypeError|ValueError)\b|^NameError: .* makes no `", error):
        return None
    miss = hooks.hook(cell, names, begin)
    if miss is None or miss.start >= begin + len(lines[n - 1]):
        return mended(names, cell, n)
    options, _ = hooks.few(miss, comment(cell) or cell)
    return {"line": n, "said": cell[miss.start:miss.end], "options": {o: d for o, d in options.items() if o != cell[miss.start:miss.end]}}


def mended(names: Dict[str, Any], cell: str, line: int) -> Optional[Dict[str, Any]]:
    """The quick fix at a stopped line (328): the slips that snapping knows, looked for again now that the values made before the
    stop are there. {line, said, options}, as `stopped`; None when the line holds none of them."""
    from . import cell_snaps
    for c in cell_snaps.snap(cell, names, None, [s for s in cell_snaps.SNAPS if s is not cell_snaps.show])[1][:1]:
        if c["was"].strip() and "\n" not in c["was"] + c["now"] and cell.count("\n", 0, c["at"]) + 1 == line:
            return {"line": line, "said": c["was"], "options": {c["now"]: c["why"]}}
    return None


@hooks.still
def beside(names: Dict[str, Any], cell: str, seen: Any = ()) -> Dict[int, str]:
    """{line: what the name it makes holds, in a few words}, for the names a cell's own lines make: the person sees it in grey at
    the end of the line, the writer as a comment there (328, "values beside lines"). Not where the line says it itself (n = 5), nor
    where the cell's last line shows it. `seen`: names a later cell makes anew, whose value is that cell's."""
    try:
        tree = ast.parse(re.sub(r"(?m)^([ \t]*)[%!?].*$", r"\1pass", cell))
    except (SyntaxError, ValueError):
        return {}
    made: Dict[str, int] = {}
    for st in tree.body:
        for t in st.targets if isinstance(st, ast.Assign) else [st.target] if isinstance(st, (ast.AugAssign, ast.AnnAssign)) else []:
            for n in t.elts if isinstance(t, ast.Tuple) else [t]:
                if isinstance(n, ast.Name):
                    made[n.id] = 0 if isinstance(st.value, ast.Constant) else st.end_lineno
    last = tree.body[-1].value if tree.body and isinstance(tree.body[-1], ast.Expr) else None
    lines: Dict[int, list] = {}
    for name, at in made.items():
        said = hooks.short(names[name]) if at and name in names and name not in seen and getattr(last, "id", None) != name else ""
        if said:
            lines.setdefault(at, []).append(said)
    return {at: "; ".join(s) for at, s in lines.items()}


@hooks.still
def valued(names: Dict[str, Any], md: str) -> str:
    """The note above a cell with what each name holds beside the line that made it, as a comment."""
    seen, out = set(), []
    for part in re.split(r"(?ms)(^```py\w*[^\n]*\n.*?^```)", md)[::-1]:
        head = re.match(r"```py\w*[^\n]*\n", part)
        if head:
            code = part[head.end():-3].split("\n")
            for at, said in beside(names, "\n".join(code), seen).items():
                code[at - 1] += "  # " + said
            seen |= set(made(part))
            part = part[:head.end()] + "\n".join(code) + "```"
        out.append(part)
    return "".join(out[::-1])


def noted(names: Dict[str, Any], task: str) -> str:
    """What a comment names that is no page: another notebook, with the names it has, and the places to search in as switches."""
    out, ego, where = [], names.get("ego"), hooks.places(task)
    for path in ego.pages() if ego is not None and re.search(r"(?i)\bnote(?:book)?s?\b", task) else ():
        title = path.rsplit("/", 1)[-1].removesuffix(".md")
        if len(title) > 3 and re.search(r"(?<!\w)%s(?!\w)" % re.escape(title), task, re.I):
            try:
                has = ego.open(title)
                out.append("%s is a notebook: ego.open(%s) has %s" % (title, hooks._quote(title), ", ".join("%s(%s)" % (n, has._calls[n]) if n in has._calls else n for n in has._names[:12]) or "nothing yet"))
            except Exception:  # noqa: BLE001 -- a note that cannot be read says nothing
                continue
    if where and "search" in names:
        out.append('to look there: search("...", %s)' % where)
    return "\n".join(out)


@hooks.still
def facts(names: Dict[str, Any], task: str, made: Optional[list] = None) -> str:
    """What the page, browser or table meant holds, and where the comment's own words stand on it. It goes under the cell above,
    where output stands: the same lines at the cursor are copied by the writer (320, 2026-12-27). `made`: the names the cells
    above make, in order; what a later cell made is not known yet. Meant is one the comment names, else the newest that says
    its words, else the newest."""
    f = hooks._f
    more = noted(names, task)
    of = [(k, names[k]) for k in (list(names) if made is None else made) if k in names and not k.startswith("_")]
    of = [(k, v) for k, v in of if isinstance(v, f._NamedBrowser) and hooks._page(v) is not None or isinstance(v, f.Page) or getattr(v, "name", "") == "table"][::-1][:4]
    if not of:
        return more
    asked = [(k, v) for k, v in of if re.search(r"\b%s\b" % re.escape(k), task)]
    name, x = next(iter(asked), None) or next(((k, v) for k, v in of if hooks.said(task, v)), of[0])
    return "\n".join(s for s in ("%s: %s" % (name, hooks.outline(x)), hooks.said_line(task, x, name).replace("# ", ""), more) if s.strip())


def made(md: str) -> list:
    """The names the cells of a note give values to, in order, each at its last place."""
    code = "\n".join(re.findall(r"(?ms)^```py\w*[^\n]*\n(.*?)^```", md))
    return list(dict.fromkeys(re.findall(r"(?m)^([A-Za-z_]\w*)\s*=[^=]", code)[::-1]))[::-1]


_OUTPUT = re.compile(r"<!-- nb-output[^>]*-->\n(.*?)<!-- /nb-output -->", re.S)


def notebook(md: str, facts: str = "", most: int = 6000) -> str:
    """The note above a cell as the writer reads it: its words, its cells, each with the start of what it showed, and the facts
    as the last output. The end of a long note is kept, from the start of a line."""
    md = re.sub(r"\A---\n.*?\n---\n", "", md.replace("\r\n", "\n"), flags=re.S)
    md = _OUTPUT.sub(lambda m: re.sub(r"(?m)^`{3,}.*\n?", "", re.sub(r"\]\([^)]*\)", "]", m.group(1))).strip()[:SHOWN] + "\n", md).rstrip()
    out = "%s\n%s\n\n" % (md, facts) if facts else md + "\n\n" if md else ""
    return (out if len(out) <= most else out[-most:].split("\n", 1)[-1]) + "```python\n"


def ego() -> str:
    """What a notebook starts from (`ego.md`, shared with the chat): the names it has and a cell for each. Without it the writer
    of a new note reaches for the libraries it knows: requests, transformers, open('x.ipynb') (324, 2026-12-28)."""
    from . import tool_cells
    # shortcut: the text as shipped; the vault's own ego.md, once a reader has changed it and the writer should follow
    return "# ego\n\nSix names" + tool_cells.DEFAULT_EGO_SYSTEM_PROMPT.partition("Six names")[2] + "\n\n"


WORKED = "## Cells that worked"


def worked(vault: Optional[str], wish: str, most: int = 2) -> str:
    """The cells kept in the vault's ego.md, a chat's that ran clean and were left as they were (324 g), whose comments share the
    most words with `wish`, two at least; the nearest last, where a small model looks first. A rare word counts for more."""
    try:
        kept = (Path(vault) / "domvec" / "ego.md").read_text(encoding="utf-8").replace("\r\n", "\n").partition("\n%s\n" % WORKED)[2] if vault else ""
    except OSError:
        return ""
    words = lambda s: set(re.findall(r"\w{4,}", s.lower()))
    cells = [(c, words(comment(c))) for c in re.findall(r"(?ms)^```python\n(.*?)\n```", kept.partition("\n## ")[0])]
    often = Counter(w for _, said in cells for w in said)
    near = sorted((sum(1 / often[w] for w in said & words(wish)), i) for i, (_, said) in enumerate(cells) if len(said & words(wish)) > 1)
    return "".join("```python\n%s\n```\n\n" % cells[i][0] for _, i in near[-most:])


def in_note(pool, note: str, above: str, cell: str, where: str = "misses", said: Optional[str] = None,
            place: Optional[dict] = None, vault: Optional[str] = None, by: Optional[str] = None, values: bool = VALUES) -> Iterator[Dict[str, Any]]:
    """`write` for a cell of an open note: the chat model types, JEV picks, the note's kernel answers for its objects. `said`: the
    chat's words that led to the cell; `above` is then its conversation, and the cell runs next, so its kernel may start now."""
    from . import chat, chat_cuda, models
    side = Kernel(pool, note, place)
    if said is not None and side.facts("") == "" and pool.peek(note, "0") is None:
        pool.run(note, "0")
    with chat.GEN_LOCK, chat_cuda.typing(by) as writer, models.JEV_LOCK:
        jev = models._jev_llm()
        if said is None:
            yield from write(writer, jev, ego() + worked(vault, comment(cell)) + notebook(side.valued(above) if values else above, side.facts(comment(cell), made(above))), cell, side, where)
        else:  # a cell with no comment of its own: the chat's last words are its wish
            wish = next((" ".join(l.split()) for l in reversed(said.split("\n")) if l.strip() and "```" not in l), "")
            yield from write(writer, jev, above, cell, side, where, choose=lambda before, at: pick(
                jev, "```python\n" + ("" if comment(seen(before)) else "# %s\n" % wish) + seen(before), at))


@hooks.still
def snapped(names: Dict[str, Any], cell: str) -> list:
    from . import cell_snaps
    full = sum(bool(l.strip()) and not l.lstrip().startswith("#") for l in cell.split("\n")) >= LINES  # no room for a line that shows the result
    return list(cell_snaps.snap(cell, names, snaps=[s for s in cell_snaps.SNAPS if not (full and s is cell_snaps.show)]))


class Here:
    """The names are in this process."""

    def __init__(self, names):
        self.names = names

    def look(self, *a):
        return look(self.names, *a)

    def facts(self, *a):
        return facts(self.names, *a)

    def snapped(self, *a):
        return snapped(self.names, *a)


class Kernel:
    """The names are in a note's kernel, as they stand at `place`: it is asked there, and nothing is run, pressed or typed. A note
    without a kernel has none."""

    def __init__(self, pool, note, place=None):
        self.pool, self.note, self.place = pool, note, place

    def _ask(self, what, *a, timeout=3.0):
        code = "import json as _dj, domvec.cell_writer as _dw\nprint('__DOMVEC_WRITER__' + _dj.dumps(_dw.%s(globals(), *_dj.loads(%r))))" % (what, json.dumps(a))
        got = self.pool.peek(self.note, code, timeout, self.place)
        for line in ((got or {}).get("stdout") or "").splitlines():
            if line.startswith("__DOMVEC_WRITER__"):
                return json.loads(line[len("__DOMVEC_WRITER__"):])
        return None

    def look(self, *a):
        return self._ask("look", *a)

    def facts(self, *a):
        return self._ask("facts", *a, timeout=8.0) or ""

    def valued(self, md):
        return self._ask("valued", md, timeout=8.0) or md

    def beside(self, *a):
        return self._ask("beside", *a) or {}

    def stopped(self, *a):
        return self._ask("stopped", *a)

    def snapped(self, cell):
        from . import cell_snaps
        return self._ask("snapped", cell, timeout=30.0) or list(cell_snaps.snap(cell, {}, None, cell_snaps.ALONE))


def seen(before: str) -> str:
    """The comment and the cell so far. The latest output reaches a small JEV as the list, whose names and kinds are what it
    holds; as text in front of the question it only distracts: 10 of 11 right words kept without, 4 to 7 with (2026-12-27)."""
    return before.rpartition("```python\n")[2]


#: How certain JEV must be for its choice to be written over a word that is there (328: "Silent when unsure"); below it the writer's
#: own stays. Where the word is not there, JEV may say "none of these", and its choice must be more likely than all else together:
#: at 0.37 it wrote "h5-index" for the names of the venues, a quiet wrong answer where the cell would have stopped and offered
#: the columns there are (2026-12-29).
SURE = 0.85
SURE_MISS = 0.5


def pick(jev, before: str, at: Dict[str, Any]) -> Optional[str]:
    """JEV's choice, from the comment, the cell so far and the list; None leaves it to the writer."""
    from . import models
    before = seen(before)
    miss = at["what"].startswith("no such")
    ask = ("The cell goes on with %s, and there is %s. Which of these does its comment mean?" % (at["said"], at["what"])
           if miss else "The cell goes on with %s. Is that what its comment needs here, or one of the others?" % at["said"])
    got = models.run_jev(before, {"q": {"type": "choice", "instructions": ask, "criteria": {**at["options"], **({"none": LEAVE} if miss else {})}}}, llm=jev)
    got = got.value["answers"]["q"]
    at.update(meant=got["choice"], sure=got["confidence"])
    return None if got["choice"] == "none" or got["confidence"] < (SURE_MISS if miss else SURE) else got["choice"]


def _over(cell: str, begun: int, lines: int) -> Optional[int]:
    """Where the cell has gone past its end: a second comment at the margin, which begins another wish, or one line too many."""
    n, at = 0, begun
    for line in cell[begun:].split("\n")[:-1]:
        code = line.strip()
        if n and line.startswith("#"):
            return at
        n += bool(code) and not code.startswith("#")
        at += len(line) + 1
        if n >= lines:
            return at
    return None


def reads(cell: str) -> bool:
    """Whether a cell can be read as code at all; one still being typed is not run. A notebook's own marks (%, !, ?) are let through."""
    try:
        compile(re.sub(r"(?m)^([ \t]*)[%!?].*$", r"\1pass", cell), "cell", "exec", flags=0x2000)  # await on the top line is allowed there
        return True
    except (SyntaxError, ValueError):
        return False


def opened(reply: str) -> bool:
    """Whether a chat's reply has just begun a cell, which the writer then writes."""
    return re.search(r"```(?:python|py)[ \t]*\n\s*$", reply) is not None


def ended(reply: str) -> bool:
    """Whether a chat's reply holds a cell that has come to its end: its fence closed, or a second comment, which is the next
    step and waits until this one has shown something."""
    block = re.search(r"```(?:python|py)[ \t]*\n(.*)", reply, re.S)
    return bool(block) and ("```" in block.group(1) or _over(block.group(1), 0, LIMIT) is not None)


def _marks(writer) -> Dict[int, float]:
    """The writer's own pieces that begin a comment or close the cell, barred."""
    return {**{t: -100.0 for s in (b"#", b"##", b"###", b"####", b" #", b" ##", b"\n#", b"`", b"``", b"```", b"\n```") for t in writer.tokenize(s, add_bos=False) if set(b"#`") & set(writer.detokenize([t]))},
            writer.token_eos(): -100.0}


def write(writer, jev, above: str, cell: str, side, where: str = "everywhere", lines: int = LINES, choose=None) -> Iterator[Dict[str, Any]]:
    """Write on from `cell` (a comment, or a cell half written) under `above`, the notebook up to it."""
    cell = cell.rstrip() + "\n" if cell.strip() else ""
    begun = after = len(cell)
    choose = choose or (lambda before, at: pick(jev, before, at))
    size = lambda: len(writer.tokenize(cell[begun:].encode(), add_bos=False))
    chosen, ended, barred = 0, False, None
    coded = lambda: any(l.strip() and not l.lstrip().startswith("#") for l in cell[begun:].split("\n"))
    while not ended and size() < LIMIT:
        ended, at = True, None
        for piece in writer.create_completion(above + cell, max_tokens=LIMIT - size(), temperature=0.0, seed=0, stop=["```", "\n\n\n"], stream=True, **({"logit_bias": barred} if barred else {})):
            text = piece["choices"][0]["text"]
            cell += text
            if barred is None and begun and not coded() and re.search(r"(?m)^[ \t]*#", cell[begun:]):
                cell, after, barred, ended = cell[:begun], begun, _marks(writer), False
                break
            if barred and "\n" in text and coded():
                barred, ended = {}, False   # code has begun: a comment is the writer's own again, and ends the cell
                break
            if (over := _over(cell, begun, lines)) is not None:
                cell = cell[:over]
                break
            if chosen < MOST and re.search(r"\W", text):
                if at := side.look(cell, after, where):
                    break
                after = max(after, hooks.open_at(cell))   # not asked again at every letter: .parent.parent.parent... took minutes
            yield {"cell": cell}
        if ended and barred is None and begun and not coded():  # a wish answered by nothing: the cell stays open until code has begun
            cell, after, barred, ended = cell[:begun], begun, _marks(writer), False
            continue
        if at is None and chosen < MOST:
            at = side.look(cell.rstrip("\n") + "\n", after, where)  # a name that ended the cell
        if at:
            yield {"cell": cell, "asks": at}  # the list stands there while it is picked from
            took = choose(above + cell[:at["start"]], at)
            chosen, ended = chosen + 1, False
            after = at["start"] + len(took) if took else at["end"]   # declined: not asked again for the same word
            if took:
                cell = cell[:at["start"]] + took + cell[at["end"]:]
            yield {"cell": cell, "choice": {**at, "took": took}}
    written = cell.rstrip()
    cell, changes = side.snapped(written)
    yield {"cell": cell, "written": written, "changes": changes, "done": True}
