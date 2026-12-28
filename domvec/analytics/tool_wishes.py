"""A model writes a tool from a one-line wish, and the next cell uses it (PLUGIN_GOAL 324, item 6): how often it is right.

Twenty wishes a researcher would type in this vault, each with what the tool must answer. One pass: the cell is written once by
`cell_writer.write`, run once, asked once. `--loose` takes the hook away that holds a wish to code (a comment answered by
comments). `--mute` is the null arm: the wish without the words that say what the tool does.

    python -m domvec.analytics.tool_wishes chat            # the notebook's own writer
    python -m domvec.analytics.tool_wishes coder --loose    # another file on this computer
"""
from __future__ import annotations

import argparse
import json
import time

from .. import cell_writer, models

FILES = {"chat": models.ROLES["chat"]["file"], "line": models.ROLES["line"]["file"], "coder": models.ROLES["coder"]["file"]}

#: (name(inputs), what it does, [(inputs, answer)])
WISHES = [
    ("arxiv_number(link)", "gives the arXiv number in a link, like 2309.08600, or an empty string", [(("https://arxiv.org/abs/2309.08600",), "2309.08600"), (("https://arxiv.org/pdf/2505.24293v2",), "2505.24293"), (("https://neurips.cc/virtual/2023/83419",), "")]),
    ("site_of(link)", "gives the name of the site a link leads to, without www", [(("https://www.nature.com/articles/s41592",), "nature.com"), (("https://arxiv.org/abs/1",), "arxiv.org")]),
    ("first_sentence(text)", "gives the first sentence of a text", [(("Maps help. They are old.",), "Maps help."), (("One only.",), "One only.")]),
    ("year_in(text)", "gives the first year from 1900 to 2099 in a text as a number, or None", [(("Published in 2023 by ACM",), 2023), (("No date",), None)]),
    ("count_words(text)", "counts the words in a text", [(("a b  c",), 3), (("",), 0)]),
    ("shorten(text, n)", "cuts a text to n letters and adds ... when it was longer", [(("activation", 4), "acti..."), (("map", 4), "map")]),
    ("surname(name)", "gives the last word of a person's name", [(("Chris Olah",), "Olah"), (("Plato",), "Plato")]),
    ("same_title(a, b)", "says whether two titles are the same when capitals and spaces at the ends are left out", [((" Zoom In", "zoom in "), True), (("Zoom", "Room"), False)]),
    ("without_repeats(items)", "gives the items once each, in the order they came", [((["b", "a", "b"],), ["b", "a"]), (([],), [])]),
    ("average(numbers)", "gives the average of a list of numbers, or 0 for an empty list", [(([1, 2, 6],), 3), (([],), 0)]),
    ("largest(rows, column)", "gives the row with the highest number in a column", [(([{"n": 1}, {"n": 5}], "n"), {"n": 5})]),
    ("count_by(rows, column)", "counts how many rows there are of each value in a column", [(([{"k": "a"}, {"k": "b"}, {"k": "a"}], "k"), {"a": 2, "b": 1})]),
    ("only_with(rows, word)", "keeps the rows in which any value contains a word, whatever its capitals", [(([{"t": "Sparse maps"}, {"t": "Other"}], "MAPS"), [{"t": "Sparse maps"}])]),
    ("number_in(text)", "gives the first whole number in a text as a number, or None", [(("h5 is 337 now",), 337), (("none",), None)]),
    ("as_list(text)", "splits a text at its commas and takes the spaces off each part", [(("a, b ,c",), ["a", "b", "c"])]),
    ("file_name(title)", "makes a title into a file name: small letters, words joined by dashes", [(("Zoom In Circuits",), "zoom-in-circuits")]),
    ("cosine(a, b)", "gives the cosine similarity of two lists of numbers", [(([1, 0], [1, 0]), 1.0), (([1, 0], [0, 2]), 0.0)]),
    ("nearest(point, points)", "gives the point of a list that is closest to a point, each a pair of numbers", [(((0, 0), [(5, 5), (1, 1)]), (1, 1))]),
    ("percent(part, whole)", "gives a part of a whole in percent with one decimal, like 12.5", [((1, 8), 12.5), ((1, 3), 33.3)]),
    ("top(counts, n)", "gives the n names with the highest counts from a dictionary, highest first", [(({"a": 1, "b": 3, "c": 2}, 2), ["b", "c"])]),
]


def right(cell: str, name: str, asks) -> str:
    """'' when the tool is there and answers as it should, else what went wrong."""
    names: dict = {}
    try:
        exec(compile("import re, math, json\n" + cell, "cell", "exec"), names)  # what a notebook's kernel has ready
        tool = names[name]
        for given, answer in asks:
            got = tool(*given)
            same = abs(got - answer) < 1e-6 if isinstance(answer, float) else got == answer and type(got) in (type(answer), int, float)
            if not same:
                return "%r gave %r" % (given, got)
    except KeyError as e:
        return "no tool" if e.args == (name,) else repr(e)
    except Exception as e:  # noqa: BLE001 - a wrong tool may fail in any way
        return repr(e)[:90]
    return ""


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("model", choices=FILES)
    p.add_argument("--loose", action="store_true")
    p.add_argument("--mute", action="store_true")
    p.add_argument("--layers", type=int, default=-1)
    a = p.parse_args()
    from llama_cpp import Llama
    llm = Llama(str(models.find(FILES[a.model])), n_ctx=2048, n_gpu_layers=a.layers, n_threads=4, verbose=False)
    if a.loose:
        cell_writer._marks = lambda writer: {}
    good, spent = 0, time.time()
    for said, does, asks in WISHES:
        wish = "# a function %s%s" % (said, "" if a.mute else " that " + does)
        *_, last = cell_writer.write(llm, None, cell_writer.notebook("# Notes\n"), wish, cell_writer.Here({}), "misses", choose=lambda before, at: None)
        wrong = right(last["cell"], said.split("(")[0], asks)
        good += not wrong
        print(json.dumps({"tool": said, "ok": not wrong, "wrong": wrong, "cell": last["cell"][len(wish):].strip()}, ensure_ascii=False))
    print("%s%s%s: %d of %d right, %.1f s a cell" % (a.model, " loose" * a.loose, " mute" * a.mute, good, len(WISHES), (time.time() - spent) / len(WISHES)))


if __name__ == "__main__":
    main()
