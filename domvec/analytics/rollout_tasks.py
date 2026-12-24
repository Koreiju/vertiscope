"""Does the rollout help a small model pick the right call? (`G-514`)

20 fixed tasks, four arms on the local code model at temperature 0: no list, the full list, the rollout, and the
rollout with only the call's NAME limited to real ones. The score is the FIRST call of the reply, read off its syntax
tree: right name and right argument. `offered` says how often a right call was among the 6 rows at all.

Null arm: every task's own first accepted answer scores right, and a wrong call scores wrong (`--check`).

    python -m domvec.analytics.rollout_tasks [--layers 14] [--check]

Writes `build_analytics/rollout_tasks.json`.
"""
from __future__ import annotations

import argparse
import ast
import json
import re
import time
from pathlib import Path

from .. import rollout, tool_panels

OUT = Path(__file__).resolve().parents[2] / "build_analytics" / "rollout_tasks.json"
ARMS = ("none", "full", "rollout", "rollout+names")

LABELS = [{"label": l, "kind": k} for l, k in (
    ("Home", "link"), ("Collections", "link"), ("Search the collection", "field"), ("How to store a quilt", "link"),
    ("Washing old linen", "link"), ("Moths and beetles", "link"), ("Visit us", "link"), ("Donate", "button"),
    ("Next page", "button"), ("Previous page", "button"), ("Email address", "field"), ("Subscribe", "button"))]
PAGE = ("Page shown: \"Caring for textiles\" (https://museum.example/care), part 1 of 4. Its text: Old cloth fades in "
        "light and rots in damp. Controls on it: " + "; ".join("%s [%s]" % (r["label"], r["kind"]) for r in LABELS))
TAKEN = [("browser.go(\"https://museum.example/care\")", "Caring for textiles, 4 parts")]
#: The names a cell holds, said in every arm; without them the first arm could not be answered at all.
NAMES = "browser, search, world, notes, vault, terminal, Database, create, link, invoke, commit, review"

#: (task, [accepted (call, test of its arguments' text)]). Written before any run and not changed since.
TASKS = [
    ("Go to https://loom.example/history", [("browser.go", "loom.example/history"), ("browser.open", "loom.example/history")]),
    ("Show me the following page of results.", [("browser.click", "^Next page$")]),
    ("Put the word linen in the search box of this site.", [("browser.fill", "Search the collection.*linen")]),
    ("Open the guide about keeping quilts.", [("browser.click", "^How to store a quilt$")]),
    ("Which address is the reader looking at?", [("browser.url", "")]),
    ("Look up carpet beetle life cycle on the internet.", [("browser.search", "beetle"), ("world.web", "beetle"), ("search", "beetle.*duckduckgo")]),
    ("Find passages saved here about dye fading.", [("search", "fad"), ("world.search", "fad"), ("Database.search", "fad")]),
    ("Keep a note titled Wool that says it felts above 40 C.", [("notes.add", "Wool.*40")]),
    ("Find what we wrote before about lag.", [("notes.search", "lag")]),
    ("What is in the research folder?", [("vault.ls", "research"), ("vault.glob", "research")]),
    ("Show me research/plan.md", [("vault.read", "research/plan.md")]),
    ("Store the text done in research/log.txt", [("vault.write", "research/log.txt.*done")]),
    ("Run pytest -q in the shell.", [("terminal.run", "pytest -q")]),
    ("What did the last shell command print?", [("terminal.last", "")]),
    ("Move on to part 2 of this page.", [("browser.next_chunk", "")]),
    ("Which buttons and boxes can be used here?", [("browser.controls", "")]),
    ("Hold on until the words Order saved show up on the page.", [("browser.wait_for", "Order saved")]),
    ("Put a new card called Ideas on the plane.", [("create", "Ideas")]),
    ("Connect the card Ideas to the card Sources.", [("link", "Ideas.*Sources")]),
    ("Count the chunks with a graph query.", [("Database.cypher", "(?i)match.*count")]),
]


def _heads() -> list:
    return sorted({c.split("(")[0] for c in rollout.calls()})


def first_call(reply: str):
    """(name, its arguments as text) of the first kernel call in the reply's code, or None."""
    m = re.search(r"```(?:python)?\s*\n(.*?)(?:```|$)", reply, re.S)
    known = {h.lower() for h in _heads()}
    for line in (m.group(1) if m else reply).splitlines():
        try:
            tree = ast.parse(line.strip().strip("`"))
        except SyntaxError:
            continue
        nodes = [n for n in ast.walk(tree) if isinstance(n, (ast.Call, ast.Attribute))]
        for n in sorted(nodes, key=lambda n: (n.col_offset, isinstance(n, ast.Attribute), -n.end_col_offset)):
            name = ast.unparse(n.func if isinstance(n, ast.Call) else n)
            if name.lower() in known:
                args = [ast.literal_eval(a) if isinstance(a, ast.Constant) else ast.unparse(a) for a in getattr(n, "args", [])]
                args += ["%s=%s" % (k.arg, ast.unparse(k.value)) for k in getattr(n, "keywords", [])]
                return name, " ".join(map(str, args))
    return None


def right(reply: str, accepted) -> bool:
    got = first_call(reply)
    return got is not None and any(got[0].lower() == n.lower() and re.search(a, got[1], re.S) for n, a in accepted)


def prompt(arm: str, task: str) -> str:
    parts = ["You act in a Python cell. It holds: %s." % NAMES, PAGE]
    if arm == "none":
        parts.append("Done so far:\n" + "\n".join("%s  # %s" % t for t in TAKEN))
    elif arm == "full":
        parts.append("Every call:\n" + "\n".join("%s  # %s" % row for row in rollout.calls().items()))
        parts.append("Done so far:\n" + "\n".join("%s  # %s" % t for t in TAKEN))
    else:
        parts.append(rollout.render(TAKEN, rollout.open_calls(task, LABELS)))
    return "\n\n".join(parts + ["Task: %s\nAnswer with the one next call, one line of Python, nothing else." % task])


def grammar() -> str:
    """Any real call, its arguments free; inside browser.click and .fill the page's own labels."""
    q = lambda s: json.dumps(s, ensure_ascii=False)
    alts = []
    for call in rollout.calls():
        name = call.split("(")[0]
        if name in ("browser.click", "browser.fill"):
            field = name.endswith("fill")
            said = " | ".join(q(json.dumps(r["label"])) for r in LABELS if (r["kind"] == "field") == field)
            alts.append("%s (%s) %s" % (q(name + "("), said, '", " args ")"' if field else '")"'))
        else:
            alts.append("%s args %s" % (q(name + "("), q(")")) if "(" in call else q(name))
    return "root ::= " + " | ".join(sorted(set(alts))) + "\nargs ::= [^\\n]*\n"


def answers(task_accepts):
    """One reply that should score right, built from the accepted list -- the null arm."""
    name, a = task_accepts[0]
    text = {"^Next page$": '"Next page"', "^How to store a quilt$": '"How to store a quilt"',
            "Search the collection.*linen": '"Search the collection", "linen"', "Wool.*40": '"Wool", "felts above 40 C"',
            "research/log.txt.*done": '"research/log.txt", "done"', "Ideas.*Sources": '"Ideas", "Sources"',
            "(?i)match.*count": '"MATCH (c:Chunk) RETURN count(c)"'}.get(a, '"%s"' % a if a else "")
    return name if name == "browser.url" else "%s(%s)" % (name, text)


def check() -> None:
    assert len(TASKS) == 20
    for task, acc in TASKS:
        assert right("```python\n%s\n```" % answers(acc), acc) and right("x = " + answers(acc), acc), task
        assert not right('browser.click("Donate")', acc) and not right("I would press it.", acc), task


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--layers", type=int, default=14, help="layers on the GPU")
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args(argv)
    check()
    if a.check:
        return 0
    from llama_cpp import Llama, LlamaGrammar
    from ..agent_model import LlamaCppModel
    path = LlamaCppModel.for_task("code").path
    llm = Llama(model_path=path, n_ctx=4096, n_gpu_layers=a.layers, n_threads=4, verbose=False, seed=0)
    limit = LlamaGrammar.from_string(grammar(), verbose=False)
    out = {"model": Path(path).name, "arms": {}, "tasks": []}
    offered = [any(right(c.replace(", value)", ', "linen")'), [(n, "") for n, _ in acc]) for c, _ in rollout.open_calls(t, LABELS))
               for t, acc in TASKS]
    for arm in ARMS:
        rows, t0 = [], time.time()
        for task, acc in TASKS:
            text = prompt(arm, task)
            got = llm.create_chat_completion(messages=[{"role": "user", "content": text}], max_tokens=80, temperature=0.0,
                                             grammar=limit if arm == "rollout+names" else None)
            reply = got["choices"][0]["message"]["content"] or ""
            rows.append({"task": task, "right": right(reply, acc), "reply": reply[:200], "prompt_tokens": got["usage"]["prompt_tokens"]})
        out["arms"][arm] = {"right": sum(r["right"] for r in rows), "of": len(rows), "seconds": round(time.time() - t0, 1),
                            "prompt_tokens": round(sum(r["prompt_tokens"] for r in rows) / len(rows))}
        out["tasks"].append({"arm": arm, "rows": rows})
        print(arm, out["arms"][arm], flush=True)
    out["offered"] = sum(offered)
    OUT.write_text(json.dumps(out, indent=1, ensure_ascii=False), encoding="utf-8")
    print("a right name was among the 6 in %d of 20" % out["offered"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
