"""PLUGIN_GOAL 324, 2: a model writes a cell, someone picks wherever a list stands, the pick is written in and the writing goes on."""
import re

import pytest

from domvec import cell_writer as w
from domvec.analytics import soup_control as sc

pytestmark = pytest.mark.skipif(not sc.PAGES.exists(), reason="the frozen pages are not on this machine")


@pytest.fixture(scope="module")
def world():
    return sc.World()


class Typist:
    """Types what it is told, a few letters at a time; one text for each time it is asked to go on."""

    def __init__(self, *says):
        self.says, self.saw = list(says), []

    def tokenize(self, text, add_bos=False):
        return re.findall(rb"\w+|\W", text)

    def detokenize(self, tokens):
        return b"".join(tokens)

    def token_eos(self):
        return b""

    def create_completion(self, text, logit_bias=None, **_):
        self.saw.append(text)
        self.barred = getattr(self, "barred", []) + [bool(logit_bias)]
        for piece in re.findall(r"\w+|\W", self.says.pop(0) if self.says else ""):
            yield {"choices": [{"text": piece}]}


def go(world, page, cell, says, picks, **more):
    typist, asked = Typist(*says), []

    def choose(before, at):
        asked.append((before, at))
        return picks.pop(0) if picks else None
    steps = list(w.write(typist, None, "ABOVE\n", cell, w.Here(world.opened(page)[2]), choose=choose, **more))
    return steps[-1], asked, typist


def test_a_right_name_is_a_choice_too_and_the_pick_is_written_in_place(world):
    done, asked, typist = go(world, "scholar", "# the h5-median of each publication", ['[row["h5-index"', "] for row in table.rows]\n"], ['h5-median"'], where="arguments")
    before, at = asked[0]
    assert before == 'ABOVE\n# the h5-median of each publication\n[row["'
    assert list(at["options"].items())[0] == ('h5-index"', "a column; " + w.TYPED) and list(at["options"])[1] == 'h5-median"'
    assert len(asked) == 1  # not again for the name just written in
    assert done["cell"].endswith('[row["h5-median"] for row in table.rows]')
    assert typist.saw[1].startswith(before)  # the cache holds everything before the pick


def test_a_miss_is_put_right_midway_and_left_alone_when_nothing_fits(world):
    says = ['table["h5 medians"', ']\n']
    done, asked, _ = go(world, "scholar", "# the h5-median column", list(says), ['"h5-median"'], where="misses")
    assert asked[0][1]["what"] == "no such column" and 'table["h5-median"]' in done["cell"]
    done, asked, _ = go(world, "scholar", "# the h5-median column", list(says), [None], where="misses")
    assert len(asked) == 1 and done["cell"].count("h5") >= 2


def test_after_a_dot_only_when_asked_for(world):
    for where, n in (("everywhere", 1), ("arguments", 0)):
        _, asked, _ = go(world, "scholar", "# how many rows", ["len(table.columns", ")\n"] if n else ["len(table.columns)\n"], ["rows"], where=where)
        assert len(asked) == n


def test_it_ends_at_its_lines_and_at_the_next_wish(world):
    done, _, _ = go(world, "scholar", "# count", ["a = 1\nb = 2\nc = 3\nd = 4\ne = 5\nf = 6\n"], [], where="misses", lines=5)
    assert done["cell"].count("\n") <= 6 and "f = 6" not in done["cell"]
    done, _, _ = go(world, "scholar", "# count", ["a = 1\n# another wish\nb = 2\n"], [], where="misses")
    assert "wish" not in done["cell"]


def test_a_wish_answered_with_more_comments_is_held_to_code(world):
    cell = "# a function twice(n) that doubles a number"
    got, _, typist = go(world, "scholar", cell, ["\n# a function half(n)\n# more", "def twice(n):\n", "    # by adding\n    return n + n\n# a function half(n)\nx = 1"], [])
    assert got["written"] == cell + "\ndef twice(n):\n    # by adding\n    return n + n"   # planted: before, the cell was comments only
    assert typist.barred == [False, True, False]


def test_the_changes_after_writing_are_listed(world):
    done, _, _ = go(world, "scholar", "# the names", ['[r["Publication"] for r in tabel.rows]\n'], [], where="misses")
    assert "table.rows" in done["cell"] and done["changes"][0]["was"] == "tabel"


def test_a_stopped_cell_says_what_is_there(world):
    names, cell = world.opened("venues")[2], 'x = 1\nseen = [row["Nation"] for row in table.rows]'
    got = w.stopped(names, cell, "line 2: seen = ...\nin table\nKeyError: \"no column 'Nation'\"")
    assert (got["line"], got["said"]) == (2, '"Nation"') and '"Country"' in got["options"] and '"Nation"' not in got["options"]
    assert w.stopped({"seats": 3}, "seets + 1", "----> 1 seets + 1\n\nNameError: name 'seets' is not defined") == {"line": 1, "said": "seets", "options": {"seats": "int"}}
    assert list(w.stopped({}, "where = 3\nwheer", "----> 2 wheer\n\nNameError: name 'wheer' is not defined")["options"]) == ["where"]   # made in the cell itself
    assert w.stopped(names, "1 / 0", "----> 1 1 / 0\n\nZeroDivisionError: division by zero") is None        # nothing was asked for
    assert w.stopped(names, cell, "line 1: x = 1\nKeyError: 'x'") is None                                 # another line's miss is not this one's
    assert w.stopped(names, cell, "") == got                                                              # it showed nothing: the same pick
    assert w.stopped(names, 'seen = [row["Country"] for row in table.rows]', "") is None                  # everything it asked for is there


def test_a_cell_that_worked_is_written_from(tmp_path):
    (tmp_path / "domvec").mkdir()
    cells = ["# the journals of each publisher, sorted\nsorted(venues)", "# search the web for new journals\nworld.web('new journals')", "# the largest number\nmax(seats)"]
    (tmp_path / "domvec" / "ego.md").write_text("# ego\n\n```python\n# search journals publisher\nnot_kept\n```\n\n%s\n\nWords.\n\n%s\n" % (w.WORKED, "\n\n".join("```python\n%s\n```" % c for c in cells)), encoding="utf-8")
    assert w.worked(str(tmp_path), "search for journals about maps") == "```python\n%s\n```\n\n" % cells[1]       # one shared word is not enough
    assert w.worked(str(tmp_path), "search the journals of the publisher").count("```python") == 2
    assert w.worked(str(tmp_path), "open the page") == w.worked(None, "journals") == w.worked(str(tmp_path / "none"), "search journals") == ""


def test_a_played_trace_stops_where_its_number_is_gone(world):
    site = world.opened("s_shop")[2]["site"]
    where = [w_ for _, w_ in w.hooks._f._which(site.page, "add to cart")]
    assert len(where) == 5 and len(set(where)) == 5                       # each is told apart by where it stands
    with pytest.raises(LookupError) as e:
        site.click("Add to cart", 9)
    assert world.did == []                                               # nothing was pressed
    got = w.stopped({"site": site}, 'site.click("Add to cart", 9)', "line 1: x\nLookupError: %s" % e.value)
    assert got["said"] == '"Add to cart", 9' and list(got["options"]) == ['"Add to cart", %d' % n for n in range(1, 6)] and got["ask"]
    site.click("Add to cart", 2)
    assert len(world.did) == 1


def test_a_wish_answered_by_a_closed_cell_is_held_to_code(world):
    cell = "# a function twice(n) that doubles a number"
    got, _, typist = go(world, "scholar", cell, ["", "def twice(n):\n", "    return n + n"], [])
    assert got["written"] == cell + "\ndef twice(n):\n    return n + n"   # planted: before, the cell stayed empty
    assert typist.barred == [False, True, False]


def test_the_facts_name_what_is_open_and_where_the_comments_words_stand(world):
    said = w.facts(world.opened("scholar")[2], "the h5-median of Nature")
    ns = dict(world.opened("scholar")[2], other=world.opened("trie")[2]["page"])
    assert w.facts(ns, "the h5-median of Nature").startswith("table:")  # the newest is `other`, which says none of these words
    assert w.facts(ns, "the h5-median of Nature", ["other"]).startswith("other:")  # planted: the table is not made above
    assert w.made("```python\na = 1\nb = a\n```\nx = 9\n```python\na == 2\na = 3\n```\n") == ["b", "a"]
    assert "columns: Publication" in said and '"h5-median": column "h5-median"' in said


def test_a_kernel_answers_as_this_process_does(world):
    """The code sent to a note's kernel, run here: the same answer by either way in."""
    import contextlib
    import io
    ns = dict(world.opened("scholar")[2])

    class Pool:
        def peek(self, note, code, timeout, place=None):
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                exec(code, ns)
            return {"stdout": out.getvalue()}
    cell = '# the "odd" \\ one\ntable["h5 medians"]'
    there, here = w.Kernel(Pool(), "n.md"), w.Here(ns)
    assert there.look(cell, 0, "arguments") == here.look(cell, 0, "arguments") is not None
    assert there.facts("the h5-median") == here.facts("the h5-median")
    assert w.Kernel(type("None_", (), {"peek": lambda *a: None})(), "n.md").snapped("soup = soup(x)")[0] == "page = soup(x)\npage"  # no kernel yet: what the cell alone tells is still put right


def test_jev_sees_the_comment_and_the_cell_not_the_notebook():
    assert w.seen("```python\nold()\n```\nold output\n\n```python\n# the wish\nx = 1\n") == "# the wish\nx = 1\n"


def test_the_writer_reads_the_note_with_its_outputs_cut_short_and_the_facts_last():
    out = "<!-- nb-output hash=a status=ok -->\n\n1. [Nature](https://x.test/n) %s\n<!-- /nb-output -->\n" % ("word " * 400)
    text = w.notebook("---\nk: v\n---\nWhat this is for.\n\n```python\npage\n```\n" + out, "page: headings: A")
    assert text.startswith("What this is for.") and "[Nature]" in text and "https" not in text and "nb-output" not in text
    assert text.endswith("page: headings: A\n\n```python\n") and len(text) < w.SHOWN + 120
    assert w.notebook("") == "```python\n" and len(w.notebook("line\n" * 9000)) < 6020


def test_a_cell_still_being_typed_is_not_run():
    assert all(map(w.reads, ["x = 1", "%timeit x", "!dir\nx", "await f()", "for r in rows:\n    %time r"]))
    assert not any(map(w.reads, ["x = (1,", "for r in rows:", "rows where x"]))


def test_a_chats_cell_ends_at_its_fence_or_at_the_next_step():
    assert not w.ended("I look first:\n```python\n# find it\nfound = 1\n")
    assert w.ended("I look first:\n```python\n# find it\nfound = 1\n# open it\n") and w.ended("```python\nx\n```")
    assert not w.ended("no cell # here\n# nor here\n")


def test_a_name_another_notebook_has_not_is_picked_by_the_wish(monkeypatch):
    from domvec import fence_api as f
    many = ["article", "cited", "entries", "entry", "first", "index", "jev", "keep", "kinds", "listed", "lists"]
    monkeypatch.setattr(f._Notebook, "_ask", lambda self, name="", call=None: {"note": "research/Journals.md", "names": many})
    ego = type("Notes", (), {"open": lambda self, t: f._Notebook(t), "pages": lambda self, c="": ["research/Journals.md"]})()
    cell = '# open the notebook Journals and take its index\nrows = ego.open("Journals").papers\n'
    at = w.look({"ego": ego}, cell, 0, "arguments")
    assert w.look({"ego": ego}, cell.split(".papers")[0] + ".index", 0, "arguments") is None    # the wish itself says both words, and both are there
    assert at["said"] == "papers" and "index" in at["options"] and at["what"].startswith("no such")
