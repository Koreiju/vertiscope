"""317: the control test of plain soup. Its own rules, and, where the frozen pages are, that every right answer scores."""
import pytest

from domvec.analytics import soup_control as c


def test_at_least_a_hundred_different_tasks_and_no_hint_of_the_calls():
    assert len(c.TASKS) >= 100 and len({t[2] for t in c.TASKS}) == len(c.TASKS)
    for family, opening, comment, gold in c.TASKS:
        assert opening in c.OPENINGS and not c.unsafe(gold)
        assert not any(call in comment for call in ("find", "soup(", "[\"href\"]", ".text", "find_all", ".click", ".fill")) or comment.startswith("find tiramisu")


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
def test_every_right_answer_scores_and_no_planted_one():
    assert c.check()
