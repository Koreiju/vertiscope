"""EVAL C cause A: a page's room is capped, so a drifted page cannot walk outward."""
import numpy as np

from domvec.obsidian import projector as P


def _rooms(planted):
    pp = P.PageProjector.__new__(P.PageProjector)
    pp.dims = 3
    # a tight cloud of 20 pages, plus one page that already drifted far out
    rng = np.random.default_rng(0)
    page_pos = {"p%d" % i: list(rng.normal(0, 5, 3)) for i in range(20)}
    page_pos["far"] = [3000.0, 0.0, 0.0]
    P.PageProjector.PLANT_ROOM_UNCAPPED[0] = planted
    try:
        return P.PageProjector._rooms(pp, page_pos, ["far", "p0"])
    finally:
        P.PageProjector.PLANT_ROOM_UNCAPPED[0] = False


def test_a_drifted_page_gets_no_more_room_than_the_cap():
    clean, planted = _rooms(False), _rooms(True)
    assert clean["far"] <= clean["p0"] * 10          # capped near the cloud's own scale
    assert planted["far"] > 100 * clean["far"]        # planted: its room grows with its drift
