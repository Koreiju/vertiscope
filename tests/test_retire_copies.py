"""Removing stored copies: the copy that stays takes the lead, and a wrong pair removes nothing."""
import pytest

from domvec import graphstore
from domvec.analytics.retire_copies import _state, retire
from domvec.workspace import Workspace

URL = "https://example.org/moved"
PAGE = "<html><body><p>%s</p><p>%s</p><p>%s</p></body></html>" % (
    ("The same paragraph, stored at two addresses. " * 30,) * 2 + ("Another paragraph that nothing repeats here. " * 30,))


def _copies(ws):
    """(lead, its copy, a chunk of other text)."""
    rows = {r[0]: r for r in ws.store._rows("MATCH (c:Chunk) RETURN c.cid, c.dup_of, c.md")}
    copy = next(c for c, r in rows.items() if r[1])
    lead = rows[copy][1]
    return lead, copy, next(c for c, r in rows.items() if r[2] != rows[lead][2])


@pytest.mark.parametrize("reopened", [False, True])   # reopened: the content index is built after the delete
def test_the_copy_that_stays_is_drawn_and_planted_it_names_a_chunk_that_is_gone(tmp_path, reopened):
    with Workspace(tmp_path / "a") as ws:
        ws.index_html(PAGE, URL)
        lead, copy, _other = _copies(ws)
        if reopened:
            ws.store._cindex = None
        out = retire(ws, {lead: copy}, apply=True)
        assert out["dangling_after"] == out["lost"] == out["left"] == out["changed"] == []
        assert out["chunks_after"] == out["chunks"] - 1
    graphstore.PLANT_LEAD_LOST_ON_REMOVAL[0] = True
    try:
        with Workspace(tmp_path / "b") as ws:
            ws.index_html(PAGE, URL)
            lead, copy, _other = _copies(ws)
            assert retire(ws, {lead: copy}, apply=True)["dangling_after"] == [(copy, lead)]
    finally:
        graphstore.PLANT_LEAD_LOST_ON_REMOVAL[0] = False


def test_a_pair_with_other_text_or_a_dry_run_removes_nothing(tmp_path):
    with Workspace(tmp_path / "a") as ws:
        ws.index_html(PAGE, URL)
        lead, copy, other = _copies(ws)
        before = _state(ws)
        for bad in ({lead: other}, {lead: copy, copy: lead}, {"nowhere": copy}):
            with pytest.raises(ValueError):
                retire(ws, bad, apply=True)
        retire(ws, {lead: copy})
        assert _state(ws) == before
