from domvec.analytics.store_diff import missing

OLD = {"https://a.test/": {"c1": "# Title\nFirst words.", "c2": "Second words."}, "https://b.test/": {"c3": "Only here."}}


def live(pages):
    return set(pages), lambda url: pages[url]


def test_nothing_is_missing_when_the_live_store_has_it_all():
    urls, text = live({"https://a.test/": ({"c1"}, "# Title\nFirst words.\nSecond words."), "https://b.test/": ({"c3"}, "Only here.")})
    d = missing(OLD, urls, text)
    assert d == {"pages_gone": {}, "recut": 1, "changed": {}}       # c2: another id now, the same words


def test_planted_a_lost_page_and_lost_words_are_named_though_the_live_store_is_larger():
    pages = {"https://a.test/": ({"c1", "x1", "x2", "x3"}, "# Title\nFirst words.\nOther words."),
             **{"https://new%d.test/" % i: (set(), "") for i in range(9)}}
    d = missing(OLD, *live(pages))
    assert d["pages_gone"] == {"https://b.test/": 1}
    assert d["changed"] == {"https://a.test/": ["Second words."]}
