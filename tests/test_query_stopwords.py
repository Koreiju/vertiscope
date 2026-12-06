"""PLUGIN_GOAL 250: a query's function words are not lexical evidence.

"humanities and philosophy of ergonomics" let every chunk holding "and" or
"of" through the lexical gate (2,640 rows), so the store's largest site won.
"""
from domvec import vectors
from domvec.vectors import FreqMatrix


def _matrix():
    m = FreqMatrix()
    m.add("a", "Julia arrays and broadcasting of functions in the language")
    m.add("b", "The humanities study philosophy, history and literature")
    m.add("c", "Ergonomics is the study of human factors")
    return m


def _hits(m, q):
    return {i for i, s in enumerate(m.similarities(q)) if s > 0}


def test_function_words_admit_nothing_alone():
    m = _matrix()
    assert 0 not in _hits(m, "humanities and philosophy of ergonomics")
    assert _hits(m, "humanities and philosophy of ergonomics") == {1, 2}


def test_only_function_words_still_match():
    assert _hits(_matrix(), "and of") == {0, 1, 2}


def test_planted_arm_is_caught():
    vectors.PLANT_QUERY_STOPWORDS[0] = True
    try:
        assert 0 in _hits(_matrix(), "humanities and philosophy of ergonomics")
    finally:
        vectors.PLANT_QUERY_STOPWORDS[0] = False
