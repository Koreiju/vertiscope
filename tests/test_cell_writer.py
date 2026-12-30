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


def test_a_declined_choice_is_not_asked_again(world):
    last, asked, _ = go(world, "scibox", "# who edits it?", ['table.find("td", string="Editor-in-Chief").text'], [None] * 6, where="misses")
    assert len(asked) == 1 and "Editor-in-Chief" in last["written"]      # it was asked six times (2026-12-28)


def test_a_name_is_looked_at_once_however_long_the_line_grows(world, monkeypatch):
    asked = []
    monkeypatch.setattr(w.hooks, "_library", lambda cell, *a: asked.append(cell) or {})
    says = "somebody" + ".parent" * 60 + ".text"
    last, _, _ = go(world, "textiles", "# the email address", [says], [], where="misses")
    assert last["written"].endswith(says) and len(asked) <= 2 * 62          # at every letter each earlier name: 1,900 and more (2026-12-28)
    asked.clear()
    monkeypatch.setattr(w.hooks, "open_at", lambda cell: 0)                 # planted: as it was
    go(world, "textiles", "# the email address", [says], [], where="misses")
    assert len(asked) > 1000


def test_a_miss_is_still_seen_when_its_name_ends_later(world):
    for says in ("def f(limit=1):\n    return limit\nf(limi=3)", 'page.section("No such heading").text', "page.no_such_name.text"):
        _, asked, _ = go(world, "radix", "# x", [says], [], where="misses")
        assert asked, says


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


def test_a_name_no_cell_made_is_offered_what_can_do_the_same(world):
    page, seats = world.opened("radix")[2]["page"], [3, 4]
    error = "line 1: wiki.find(...)\n\nNameError: name 'wiki' is not defined"
    got = w.stopped({"seats": seats, "page": page}, 'wiki.find("h2").text', error)
    assert (got["said"], list(got["options"])) == ("wiki", ["page"]) and "adix tree" in got["options"]["page"]    # seats has no find
    assert w.stopped({"seats": seats}, 'wiki.find("h2").text', error) is None
    assert w.stopped({"page": page, "_domvec_boot": {"page": id(page)}}, 'wiki.find("h2").text', error) is None  # the kernel's own, not the note's
    # another cell makes it: play that one, not another name
    assert w.stopped({"page": page}, 'wiki.find("h2").text', "line 1: x\nwiki is made by the cell above on line 3\nopen: %tb\n" + error.split("\n")[-1]) is None


def test_a_stopped_line_is_mended_by_what_the_run_made(world):
    page = world.opened("radix")[2]["page"]
    cell, error = "links = grab()\nlinks.text", "line 2: links.text\n\nAttributeError: 'list' object has no attribute 'text'"
    links = page.find_all("a")[:3]
    assert w.snapped({"page": page}, cell) == [cell, []]                     # before the run nobody knows what grab gives
    assert w.stopped({"page": page, "links": list(links)}, cell, error) == {
        "line": 2, "said": "links.text", "options": {"[x.text for x in links]": "a list has no text; each of them does"}}
    assert w.stopped({"page": page, "links": list(links)}, cell, error.replace("line 2", "line 1")) is None        # not the line it stopped at
    rows = world.opened("scholar")[2]["table"].rows
    with pytest.raises(AttributeError) as e:                                                                       # a table's rows say it in their own words
        rows.text
    assert list(w.stopped({"rows": rows}, "rows.text", "line 1: rows.text\n\nAttributeError: %s" % e.value)["options"]) == ["[x.text for x in rows]"]


def test_values_stand_beside_the_lines_that_made_them(world):
    assert w.hooks.short(world.opened("scholar")[2]["table"].rows[0]) == '"1., Nature, 490, 784"'      # a row without its bars
    page = world.opened("radix")[2]["page"]
    names = {"page": page, "n": 5, "rows": [{"Country": "Peru", "Seats": 3}] * 12, "none": page.find("h2", "no such words"), "a": 1.5, "b": "two  words", "links": list(page.find_all("a")[:2])}
    cell = "# the rows\nn = 5\nrows = [\n  1]\nnone = page.find('x')\na, b = pair()\nlinks = page.find_all('a')\nlinks"
    assert w.beside(names, cell) == {4: "12 rows: Country, Seats", 5: "nothing", 6: '1.5; "two words"'}      # n says itself; links is shown under the cell
    assert w.beside(names, "rows = [\n") == {} and w.beside({}, "rows = [1]") == {}
    md = "Words = kept\n\n```python\nrows = first()\n```\n\nmore\n\n```python\nrows = second()\nb = 'x'.join(rows)\n```\n"
    assert w.valued(names, md) == md.replace("second()", "second()  # 12 rows: Country, Seats").replace("join(rows)", 'join(rows)  # "two words"')   # the first rows are gone


def test_the_writer_reads_the_values_only_when_told_to(monkeypatch):
    seen = []

    class Side:
        facts = staticmethod(lambda *a: "")
        valued = staticmethod(lambda md: md + "VALUED")
    import contextlib
    from domvec import chat, chat_cuda, models
    monkeypatch.setattr(w, "Kernel", lambda *a: Side), monkeypatch.setattr(models, "_jev_llm", lambda: None)
    monkeypatch.setattr(chat_cuda, "typing", lambda by: contextlib.nullcontext(None))
    monkeypatch.setattr(w, "write", lambda writer, jev, above, *a, **k: iter([seen.append("VALUED" in above)]))
    list(w.in_note(None, "n", "above", "# x", values=True)), list(w.in_note(None, "n", "above", "# x", values=False))
    assert seen == [True, False]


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
    from domvec import dataflow
    note, asked = "```python\nrows = [1, 2]\nn = 7\n```\n", []
    at = dataflow.place(note, 0)
    pool = type("P", (), {"peek": lambda self, note, code, timeout, place=None: asked.append(place) or {"stdout": "{}"}})()
    w.Kernel(pool, "n.md", dataflow.below(at)).beside("rows = [1, 2]")
    assert "rows" not in at["seen"] and asked[0]["seen"]["rows"] == [at["key"], at["under"]]                       # what a cell made is seen from under it, not from its own place
    assert w.Kernel(type("None_", (), {"peek": lambda *a: None})(), "n.md").snapped("soup = soup(x)")[0] == "page = soup(x)\npage"  # no kernel yet: what the cell alone tells is still put right


def test_jev_sees_the_comment_and_the_cell_not_the_notebook():
    assert w.seen("```python\nold()\n```\nold output\n\n```python\n# the wish\nx = 1\n") == "# the wish\nx = 1\n"


def test_jev_is_silent_when_unsure_and_may_decline_a_word_that_is_not_there(monkeypatch):
    from types import SimpleNamespace
    from domvec import models
    says = lambda choice, sure: monkeypatch.setattr(models, "run_jev", lambda *a, **k: SimpleNamespace(value={"answers": {"q": {"choice": choice, "confidence": sure}}}))
    there, gone = {"said": "links", "what": "after a dot", "options": {"links": "", "find(": ""}}, {"said": "lnks", "what": "no such name", "options": {"links": ""}}
    says("find(", 0.84)
    assert w.pick(None, "```python\nx", there) is None and there["meant"] == "find("     # the writer's word stays, and what JEV meant is kept
    monkeypatch.setattr(w, "SURE", 0.0)                                                # planted: as it was, 90 of 386 spoiled
    assert w.pick(None, "```python\nx", there) == "find("
    monkeypatch.undo()
    says("find(", 0.86)
    assert w.pick(None, "```python\nx", there) == "find("
    says("links", 0.51)
    assert w.pick(None, "```python\nx", gone) == "links"
    says("links", 0.37)
    assert w.pick(None, "```python\nx", gone) is None                                   # the cell stops and offers what there is
    monkeypatch.setattr(w, "SURE_MISS", 0.0)                                           # planted: "h5-index" for the names of the venues
    assert w.pick(None, "```python\nx", gone) == "links"
    says("none", 0.9)
    assert w.pick(None, "```python\nx", gone) is None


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
    from domvec import cell_snaps as s
    took = lambda text, names: s.snap(text, names, None, (s.named,))[0]
    assert took(cell, {"ego": ego}) == cell.replace(".papers", ".index")                # the comment names one of them: that one
    assert took(cell.replace("its index", "its index and its entries"), {"ego": ego}).endswith(".papers\n")   # planted: it names two
    book = '# open the notebook Journals and take its index\nindex = ego.open("Journals")\n'
    taken = lambda text: s.snap(text, {"ego": ego}, None, (s.whole,))[0]
    assert taken(book) == book.replace('")', '").index')                                 # the notebook under the name of what is in it
    for other in (book.replace("take its index", "show it"), book.replace("index = ", "j = "), book + "index.lists\n"):
        assert taken(other) == other                                                     # planted: it is the notebook that is meant
    joined = '# the names of the journals in venues, one string with commas\n", ".join(row["Name"] for row in venues)'
    assert took(joined, {"venues": [{"Journal": "Nature", "Page": "https://nature.com"}]}) == joined.replace("Name", "Journal")


def test_the_writer_is_told_of_the_notebook_and_the_places_its_comment_names(world):
    names = dict(world.opened("trie")[2])
    assert 'Journals and Publications is a notebook: ego.open("Journals and Publications") has index, short(name)' in w.facts(names, "the index of the notebook Journals and Publications")
    assert "is a notebook" not in w.facts(names, "the headings of the page")
    assert w.facts(names, "search the web for moths").endswith('to look there: search("...", world=False, ego=False)')
