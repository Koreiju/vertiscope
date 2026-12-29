"""317: the control test of plain soup. Its own rules, and, where the frozen pages are, that every right answer scores."""
import re

import pytest

from domvec.analytics import soup_control as c


def test_at_least_a_hundred_different_tasks_and_no_hint_of_the_calls():
    assert len(c.TASKS) >= 100 and len({t[2] for t in c.TASKS}) == len(c.TASKS)
    for i, (family, opening, comment, gold) in enumerate(c.TASKS):
        assert opening in c.OPENINGS and not c.unsafe(gold)
        assert i >= c.FIFTH or not any(call in comment for call in ("find", "soup(", "[\"href\"]", ".text", "find_all", ".click", ".fill")) or comment.startswith(("find tiramisu", "find ricotta"))


def test_the_last_test_opens_only_pages_nothing_before_it_opened():
    """320, 11. Planted: the page of the note above every task would be caught."""
    pages = lambda tasks: {c.OPENINGS[t[1]][1] for t in tasks}
    before = pages(c.TASKS[:c.THIRD]) | set(re.findall(r"https?://[^\s\"]+", " ".join(x for cells in c.EARLIER.values() for x in cells)))
    assert c.FOURTH - c.THIRD >= 60 and not pages(c.TASKS[c.THIRD:c.FOURTH]) & before
    assert c.ECCV in before and c.OPENINGS["trie"][1] in before


def test_what_counts_as_the_same_answer():
    assert c._same(["Nature", "Cell"], ["Nature", "Cell"]) and not c._same(["Nature"], ["Nature", "Cell"])
    assert c._same(["It is 415"], ["415"]) and not c._same(["1415"], ["415"])
    assert not c._same(["AFRINIC", "APNIC", "ARIN"], ["AFRINIC"])          # the whole column is not the one name in it
    long = "The data structure was invented in 1968 by Donald R. Morrison, with whom it is primarily associated, and more"
    assert c._same([long], [long]) and not c._same([long * 5], [long])


def test_what_was_done_counts_not_what_was_said():
    want = {"did": [("type", "search", "tides"), ("press", "/a", "search")], "at": "u", "views": [[]], "comment": "", "quiet": True}
    assert c.right("act", dict(want, did=[("type", "search", "tides"), ("press", "/b", "search")]), want)
    assert not c.right("act", dict(want, did=want["did"][:1]), want) and not c.right("act", dict(want, at="v"), want)
    assert not c.right("act", dict(want, did=want["did"][::-1]), want)     # pressed before typing


@pytest.mark.skipif(not c.PAGES.exists(), reason="the frozen pages are not on this machine")
def test_a_browser_counts_by_where_it_is_not_by_its_name():
    i = next(i for i, t in enumerate(c.TASKS) if t[2] == "go to the article Academic journal")
    there, elsewhere = '"https://en.wikipedia.org/wiki/Academic_journal"', '"https://en.wikipedia.org/wiki/Radix_tree"'
    cells = ["site = web.browser(%s)" % there, "wiki = web.browser(%s)" % there,
             "wiki = web.browser(%s)" % elsewhere, "wiki = web.browser(%s)\nsite.click('Search')" % there]  # planted: another page; and there, then back to work elsewhere
    assert [r["right"] for r in c.score_apart([(i, x) for x in cells])] == [True, True, False, False]


@pytest.mark.skipif(not c.PAGES.exists(), reason="the frozen pages are not on this machine")
def test_every_right_answer_scores_and_no_planted_one():
    assert c.check()


def test_a_reply_is_read_whole_and_in_the_models_own_words():
    """The first run cut 51 of Mistral's 123 chat replies at their second comment, so their answers never ran."""
    steps = "rows = table.find_all('tr')\n\n# count them\nprint(len(rows))"
    assert "print(len(rows))" in c._cells("Here it is:\n```python\n%s\n```\nDone." % steps)[0]
    assert c._cells(steps) == ["rows = table.find_all('tr')", steps]       # typed on: the next comment may be a new wish
    said = "```python\nfrom bs4 import BeautifulSoup\nimport requests\nr = requests.get('u')\nsoup = BeautifulSoup(r.content, 'html.parser')\n```"
    assert c._cells(said) == ["r = 'u'\nsoup = _page(r)"]
    assert c.unsafe("import os") and c.unsafe(c._cells("```python\nimport os\n```")[0])


def test_a_chooser_sees_what_the_cells_do_and_never_which_is_right():
    did = lambda key, right: {"sees": key and "415", "key": key, "right": right, "why": "" if right else "wrong answer", "shows": ""}
    replies = lambda flip: [("a", "row = 1\nprint(415)", did("k", flip)), ("b", "415", did("k", flip)), ("b", "9", did("m", not flip)), ("c", "1 / 0", did("", flip))]
    got = c.tries(replies(True))
    assert got == c.tries(replies(False))                                  # the grades turned round change nothing it sees
    assert [(g["cell"], g["by"]) for g in got] == [("415", ["a", "b"]), ("9", ["b"])]
    assert c._sees({"views": [[]], "did": [("press", "/a", "search")], "at": "u#x"}, "u") == "{presses search}"
    assert c._sees({"views": [["x"]], "did": [], "at": "v"}, "u") == "x {opens v}"


@pytest.mark.skipif(not c.PAGES.exists(), reason="the frozen pages are not on this machine")
def test_a_second_try_is_told_what_stopped_the_first_and_never_a_grade():
    lost = c.TASKS.index(next(t for t in c.TASKS if t[2] == "the paragraph about Samuel Goudsmit"))
    cells = ['page.find("h2", string="Goudsmit").text', '"not the answer"', "import os", 'page.find("p", string="Goudsmit").text', 'page.find_all("h2", string="Goudsmit")']
    find, wrong, refused, good, empty = c.score_apart([(lost, [x]) for x in cells])
    assert "NoneType" in find["error"] and 'find(\'h2\', string=\'Goudsmit\') found nothing. On this page those words are in: ' in find["hint"] and " p" in find["hint"].split("in:")[1]
    assert not wrong["right"] and wrong["sees"] and wrong["error"] == wrong["hint"] == "" and good["error"] == ""  # a wrong answer is not said to be one
    assert refused["error"] and not refused["sees"] and empty["error"] == "" and "found nothing" in empty["hint"]
    assert c.AFTER["blind"](find) == "" and find["hint"] not in c.AFTER["error"](find) and find["hint"] in c.AFTER["error and why"](find)


def test_a_thinned_page_tells_reading_from_luck():
    """321: planted: the answer typed in, and a number that happened to fit; neither follows the page."""
    t = next(i for i, x in enumerate(c.TASKS) if x[2] == "the first ten names")
    seen = c.World().run(c.TASKS[t][1], c.TASKS[t][3])["views"][0]
    got = c.luck([(t, c.TASKS[t][3]), (t, "print(%r)" % "\n".join(seen))])
    assert got[0][0] and got[0][0] == got[0][1]  # our own answer follows
    assert got[1][0] and got[1][1] == 0
