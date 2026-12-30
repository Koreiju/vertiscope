"""The ranking of calls by a comment's meaning (PLUGIN_GOAL 335): the right calls are read right, and a blind embedder scores like none."""
import numpy as np

from domvec.analytics import comment_calls as cc
from domvec.analytics import soup_control as sc


def test_the_calls_of_a_right_answer():
    calls = cc.offered()
    assert cc.used('jev = model.load("jev")\njev.decide("x", [h.text for h in page.section("A").find_all("h2")])["choice"]', calls) \
        == {"model.load", "model.load(name).decide", "soup(url).section", "soup(url).find_all"}
    assert cc.used('search("x", web=False, ego=False)', calls) == {"search", "world.search"}
    assert cc.used('heading.split(" by ")[-1]', calls) == set()


def test_places():
    assert cc.ranks(np.array([.1, .9, .5]), ["a", "b", "c"], [{"a", "c"}]) == (2, 3)
    assert cc.ranks(np.array([.1, .9, .5]), ["search", "ego.search", "c"], [{"search", "ego.search"}]) == (1, 1)


def test_an_embedder_that_knows_scores_all_and_a_blind_one_does_not():
    calls = cc.offered()
    names, at = list(calls), {line: i for i, line in enumerate(calls.values())}
    right = {say: cc.used(code, calls) for _, _, say, code in sc.TASKS}

    def knows(texts):
        return np.array([[float(at.get(t) == i or n in right.get(t, ())) for i, n in enumerate(names)] + [.01] for t in texts])
    top = lambda r, way: np.mean([first <= 1 for first, _ in r["ranks"][way]])
    seen, blind = cc.measure(knows), cc.measure(lambda texts: np.random.default_rng(1).normal(size=(len(texts), 64)))
    assert top(seen, "meaning") == 1.0
    assert top(blind, "meaning") < .25 and top(seen, "shuffled") < .8
