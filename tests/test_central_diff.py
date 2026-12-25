"""The central diff: one record per capture, keyed on the cid.

`_page_diff` reads the render the patricia trie produced (`all_chunks`, each
with a `.cid` and `.markdown`) against what the session rendered before and
what the store's trie already held when the visit began (`session["stored"]`),
and says what is ADDED, what is RETIRED, which retired cids were only RENAMED
(same markdown at a new cid: a shift moved the address, not the content) and
which are KNOWN (stored before this visit, so drawn from the store and never
re-spawned).

Every view -- the chunk map, the pins, the 3D and 2D representations --
applies this one record, so a mistake here is every view's mistake. The
planted cases are the other half of each claim: a session that ignores the
store re-spawns known chunks, a rename with different content is no rename.
"""

from domvec.obsidian import sidecar
from domvec.obsidian.sidecar import _page_diff, _record_diff

URL = "https://a.test/feed"


class Chunk:
    """The two attributes `_page_diff` reads, and nothing else."""

    def __init__(self, cid, markdown):
        self.cid = cid
        self.markdown = markdown


def render(**by_cid):
    return [Chunk(cid, md) for cid, md in by_cid.items()]


def diff(session, chunks, dirty=(), passno=0):
    return _page_diff(session, URL, passno, chunks, list(dirty))


def test_a_first_render_over_a_stored_page_adds_only_what_the_store_lacks():
    session = {"stored": {"c1", "c2", "c3"}}
    d = diff(session, render(c1="one", c2="two", c3="three", c4="four"))
    assert d["added"] == ["c4"]
    assert sorted(d["known"]) == ["c1", "c2", "c3"]
    assert d["retired"] == [] and d["renamed"] == {}
    assert d["chunks"] == 4 and d["kind"] == "capture" and d["url"] == URL


def test_known_is_named_once_then_it_is_simply_the_previous_render():
    session = {"stored": {"c1", "c2"}}
    diff(session, render(c1="one", c2="two"))
    again = diff(session, render(c1="one", c2="two", c3="three"), passno=1)
    assert again["known"] == [], "a chunk drawn last capture is not newly known"
    assert again["added"] == ["c3"]


def test_planted_a_session_that_ignores_the_store_respawns_known_chunks():
    """The arm that proves the test above can fail: with no `stored` the same
    render reads every chunk as new -- the revisit bug the diff exists to
    stop ("re-navigating back to a previous page re-spawns existing nodes")."""
    chunks = render(c1="one", c2="two", c3="three", c4="four")
    seeded = diff({"stored": {"c1", "c2", "c3"}}, chunks)
    planted = diff({}, chunks)
    assert planted["added"] == ["c1", "c2", "c3", "c4"] and planted["known"] == []
    assert seeded["added"] != planted["added"]
    assert len(planted["added"]) - len(seeded["added"]) == 3


def test_a_shift_retires_the_old_cids_and_renames_them_to_the_new_ones():
    session = {"stored": set()}
    diff(session, render(c1="alpha", c2="beta", c3="gamma"))
    # The container changed: every address is new, the content is not.
    d = diff(session, render(d1="alpha", d2="beta", d3="gamma", d4="delta"), passno=1)
    assert d["retired"] == ["c1", "c2", "c3"]
    assert d["renamed"] == {"c1": "d1", "c2": "d2", "c3": "d3"}
    assert d["added"] == ["d1", "d2", "d3", "d4"]


def test_planted_a_rename_needs_the_same_content_not_just_a_vanished_cid():
    """Retired with DIFFERENT content at the new cid is a loss and an
    arrival, never a rename -- or a view would glide one chunk's node onto
    another's meaning."""
    session = {"stored": set()}
    diff(session, render(c1="alpha", c2="beta"))
    d = diff(session, render(d1="something else", d2="and another"), passno=1)
    assert d["retired"] == ["c1", "c2"]
    assert d["renamed"] == {}
    assert d["added"] == ["d1", "d2"]


def test_identical_content_pairs_off_one_to_one():
    session = {"stored": set()}
    diff(session, render(c1="same", c2="same"))
    d = diff(session, render(d1="same", d2="same", d3="same"), passno=1)
    assert d["renamed"] == {"c1": "d1", "c2": "d2"}, "each new cid is claimed once"
    assert d["added"] == ["d1", "d2", "d3"]


def test_a_removal_retires_without_renaming_or_adding():
    session = {"stored": set()}
    diff(session, render(c1="alpha", c2="beta", c3="gamma"))
    d = diff(session, render(c1="alpha", c3="gamma"), passno=1)
    assert d["retired"] == ["c2"]
    assert d["renamed"] == {} and d["added"] == []


def test_a_rewrite_in_place_is_dirty_not_retired():
    session = {"stored": set()}
    first = render(c1="alpha", c2="beta")
    diff(session, first)
    rewritten = render(c1="alpha", c2="beta, edited")
    d = diff(session, rewritten, dirty=[rewritten[1]], passno=1)
    assert d["dirty"] == ["c2"]
    assert d["retired"] == [] and d["added"] == [] and d["renamed"] == {}


def test_a_capture_that_rendered_nothing_leaves_the_session_alone():
    session = {"stored": set()}
    diff(session, render(c1="alpha"))
    before = dict(session["render"])
    assert diff(session, [], passno=1) is None
    assert session["render"] == before, "an empty render must not erase what was drawn"
    # And the next real render still diffs against the last real one.
    d = diff(session, render(c1="alpha", c2="beta"), passno=2)
    assert d["added"] == ["c2"] and d["retired"] == []


def test_the_diff_is_recorded_with_a_rising_sequence(monkeypatch):
    monkeypatch.setattr(sidecar, "_DIFFS", sidecar._collections.deque(maxlen=10))
    a = _record_diff({"kind": "capture", "url": URL, "added": [], "retired": []})
    b = _record_diff({"kind": "settle", "url": URL, "added": [], "retired": ["c9"]})
    assert b["seq"] == a["seq"] + 1
    assert [x["seq"] for x in sidecar._DIFFS] == [a["seq"], b["seq"]]
    assert b["kind"] == "settle" and "at" in b


# -- across visits (2026-10-04, measured live) ---------------------------------
#
# A revisit of a gamerevolution guide re-rendered its 26 stored chunks at
# shifted xpaths; the store ended with 50 rows, 24 of them byte-identical
# copies under new cids. The store's content is the spine: a stored chunk the
# revisit draws under a new address is that chunk renamed.

def _sessions_over_store():
    from domvec.obsidian.sidecar import _digest
    stored = {"old1": "alpha", "old2": "beta", "old3": "gone"}
    return {"stored": set(stored), "stored_md": {c: _digest(m) for c, m in stored.items()}}


def test_a_revisit_at_shifted_addresses_renames_the_stored_chunks():
    session = _sessions_over_store()
    d = diff(session, render(new1="alpha", new2="beta", new4="fresh"))
    assert d["renamed"] == {"old1": "new1", "old2": "new2"}
    # The old rows retire (the store keeps ONE row per content), the chunk
    # with no counterpart in this render is left to the settle (Q.002).
    assert sorted(d["retired"]) == ["old1", "old2"]
    assert "old3" not in d["retired"]
    # Each stored cid is consumed once: a later capture does not rename again.
    again = diff(session, render(new1="alpha", new2="beta", new4="fresh", new5="alpha"), passno=1)
    assert again["renamed"] == {} and again["retired"] == []


def test_planted_without_the_stored_content_a_revisit_duplicates():
    """The arm that proves the test above can fail: the cids alone (the
    behaviour before this) see three new chunks and retire nothing, which is
    the 26 -> 50 the store measured."""
    session = _sessions_over_store()
    session.pop("stored_md")
    d = diff(session, render(new1="alpha", new2="beta", new4="fresh"))
    assert d["renamed"] == {} and d["retired"] == []
    assert sorted(d["added"]) == ["new1", "new2", "new4"]


def test_a_stored_chunk_still_at_its_address_is_not_renamed_to_a_copy():
    from domvec.obsidian.sidecar import _digest
    session = {"stored": {"a"}, "stored_md": {"a": _digest("same")}}
    d = diff(session, render(a="same", b="same"))
    assert d["renamed"] == {} and d["retired"] == [] and d["known"] == ["a"]


# -- a settle of a young, truncated trie (2026-10-06, measured live) -----------
#
# A page reloaded in the cell ended its session holding the fresh load's first
# fold -- one chunk -- and the settle wrote that as the complete page: 30 of
# johnwick's 31 stored chunks retired, 24 re-added as new rows a moment later,
# and the view's nodes for the 30 left as phantoms.

def test_a_young_session_rendering_a_fraction_of_the_store_does_not_settle():
    from domvec.obsidian.sidecar import _settle_truncated
    t = 1000.0
    young = {"born": t - 2.0, "render": {"c1": "x"}}
    assert _settle_truncated(young, stored=31, now=t)


def test_a_settled_visit_or_a_full_render_still_settles():
    from domvec.obsidian.sidecar import _settle_truncated
    t = 1000.0
    full = {"born": t - 2.0, "render": {("c%d" % i): "x" for i in range(29)}}
    old = {"born": t - 60.0, "render": {"c1": "x"}}
    small_page = {"born": t - 2.0, "render": {"c1": "x"}}
    assert not _settle_truncated(full, stored=31, now=t)
    assert not _settle_truncated(old, stored=31, now=t)        # a page that truly shrank
    assert not _settle_truncated(small_page, stored=3, now=t)   # too few stored to judge


def test_planted_a_session_with_no_birth_reads_as_old_and_would_settle():
    """The arm that shows the guard depends on `born`: without it (the code
    before this fix) the same truncated session is treated as settled."""
    from domvec.obsidian.sidecar import _settle_truncated
    assert not _settle_truncated({"render": {"c1": "x"}}, stored=31, now=1000.0)


def test_a_fragment_is_the_same_document_a_hash_route_is_not():
    from domvec.obsidian.sidecar import _document_url
    assert _document_url("https://duckduckgo.com/#chat") == "https://duckduckgo.com/"
    assert _document_url("https://a.test/doc#section-2") == "https://a.test/doc"
    assert _document_url("https://app.test/#/inbox/3") == "https://app.test/#/inbox/3"
    assert _document_url("https://app.test/#!/feed") == "https://app.test/#!/feed"
    assert _document_url("https://a.test/plain") == "https://a.test/plain"


def _section_goes(session_extra=None):
    """A, B, C stand at 1, 2, 3; the first goes, so each text moves up one address and the third is left over."""
    s = {"render": None, **(session_extra or {})}
    _diff(s, [("1", "A"), ("2", "B"), ("3", "C")])
    return _diff(s, [("1", "B"), ("2", "C")], passno=1)


def _diff(s, page, passno=0):
    from types import SimpleNamespace
    cs = [SimpleNamespace(cid=c, markdown=t) for c, t in page]
    return _page_diff(s, URL, passno, cs, cs)


def test_text_that_moves_up_into_an_address_the_page_had_is_a_move():
    assert _section_goes()["renamed"] == {"3": "2"}


def test_the_same_move_across_two_visits_and_an_unchanged_copy_folds_onto_the_drawn_one():
    from domvec.obsidian.sidecar import _digest
    held = {c: _digest(t) for c, t in {"1": "A", "2": "B", "3": "C", "old": "D", "4": "D"}.items()}
    d = _diff({"render": None, "stored": set(held), "stored_md": dict(held)}, [("1", "B"), ("2", "C"), ("4", "D")])
    assert d["renamed"] == {"3": "2", "old": "4"} and d["retired"] == ["3", "old"]      # 302: "old" copies "4", which did not change


def test_planted_only_new_addresses_misses_it():
    from domvec.obsidian import sidecar
    # both off: the copy rule (302) would catch what the move rule misses
    sidecar.PLANT_MOVE_INTO_NEW_ONLY[0] = sidecar.PLANT_KEEP_STALE_COPIES[0] = True
    try:
        assert _section_goes()["renamed"] == {}
    finally:
        sidecar.PLANT_MOVE_INTO_NEW_ONLY[0] = sidecar.PLANT_KEEP_STALE_COPIES[0] = False


# -- a copy an earlier visit left behind (302) --------------------------------

def _visit(stored, **drawn):
    """A new visit to a page the store holds `stored` of, drawing `drawn`."""
    s = {"stored": set(stored), "stored_md": {c: sidecar._digest(t) for c, t in stored.items()}}
    return s, diff(s, render(**drawn))


def test_a_stored_copy_of_a_text_the_page_draws_goes_though_nothing_moved():
    s, d = _visit({"now": "one", "left": "one", "left2": "one", "other": "two"}, now="one")
    assert sorted(d["retired"]) == ["left", "left2"] and d["renamed"] == {"left": "now", "left2": "now"}
    assert d["added"] == [] and d["known"] == ["now"]
    assert "other" in s["stored"], "a text the page does not draw is no copy"
    assert diff(s, render(now="one"), passno=1)["retired"] == [], "said once"


def test_planted_the_old_rule_keeps_the_copy_for_ever():
    sidecar.PLANT_KEEP_STALE_COPIES[0] = True
    try:
        assert _visit({"now": "one", "left": "one"}, now="one")[1]["retired"] == []
    finally:
        sidecar.PLANT_KEEP_STALE_COPIES[0] = False


def test_a_text_the_page_draws_twice_stays_twice_and_blank_chunks_are_not_copies():
    assert _visit({"a": "same", "b": "same", "old": "same"}, a="same", b="same")[1]["retired"] == ["old"]
    assert _visit({"a": "", "old": ""}, a="")[1]["retired"] == []


def test_a_moved_chunk_still_pairs_first_and_only_the_spare_copy_folds_onto_it():
    _s, d = _visit({"x": "one", "y": "one"}, z="one")
    assert set(d["renamed"]) == {"x", "y"} == set(d["retired"]) and set(d["renamed"].values()) == {"z"}
    assert len(d["retired"]) == 2


def test_random_visits_leave_each_drawn_text_stored_as_often_as_it_is_drawn():
    """The invariant itself, over 300 random histories: insert, remove, move and repeat, five visits each."""
    import collections
    import random
    for seed in range(300):
        rng = random.Random(seed)
        store = {}
        for _visit_no in range(5):
            s = {"stored": set(store), "stored_md": {c: sidecar._digest(t) for c, t in store.items()}}
            kept = set()
            for passno in range(3):
                page = {"p%d" % i: "t%d" % rng.randrange(6) for i in sorted(rng.sample(range(12), rng.randrange(1, 9)))}
                before = dict(s.get("render") or {})
                d = diff(s, render(**page), passno=passno)
                stay = [c for c in d["retired"] if c not in d["renamed"]]       # what the capture does with a diff
                s.setdefault("stored_md", {}).update({c: before[c] for c in stay if c in before})
                kept.update(stay)
                for old in d["renamed"]:
                    if old not in page:
                        store.pop(old, None)
                store.update(page)
                drawn, held = collections.Counter(page.values()), collections.Counter(store.values())
                assert all(held[t] == n for t, n in drawn.items()), (seed, passno, page, store)


def test_a_chunk_is_judged_on_the_text_it_holds_now_not_the_one_it_had_when_the_visit_began():
    s, _d = _visit({"a": "one", "b": "one"}, a="changed", b="one")
    d = diff(s, render(b="one"), passno=1)                 # `a` leaves the page saying "changed": no copy of `b`
    assert d["renamed"] == {} and d["retired"] == ["a"]     # the capture keeps it (G-216)

