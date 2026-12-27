"""PLUGIN_GOAL 320, 10: every style's earlier cells read the same facts, so a score tells the way of writing apart and nothing else."""
import pytest

from domvec.analytics import cell_styles as cs, fused_cells as fc, soup_control as sc

pytestmark = pytest.mark.skipif(not sc.PAGES.exists(), reason="the frozen pages are not on this machine")
FACTS = ("The conference is usually held in autumn in Europe", "is a biennial research conference", "International Conference on Computer Vision", "'Malmö, Sweden', 'Milan, Italy', 'Tel Aviv, Israel")


@pytest.fixture
def world(monkeypatch):
    for kind in (sc.World().f.Tag, sc.World().f._NamedBrowser):  # what dress() puts on comes off again
        for name in ("locator", "get_by_role", "get_by_text", "get_by_label", "get_by_placeholder", "inner_text", "follow_link", "select_form", "submit_selected"):
            monkeypatch.setattr(kind, name, None, raising=False)
    w = sc.World()
    cs.dress(w.f)
    return w


@pytest.mark.parametrize("style", cs.NOTES)
def test_a_style_s_note_shows_the_same_facts(world, style):
    said = fc.note(world, style)
    assert all(f in said for f in FACTS), said
    assert said.count("```python") == 5


def test_planted_a_note_that_reads_something_else_is_caught(world, monkeypatch):
    cells = cs.NOTES["soup"]
    monkeypatch.setitem(cs.NOTES, "soup", [c.replace("biennial", "autumn") for c in cells])
    assert not all(f in fc.note(world, "soup") for f in FACTS)
    monkeypatch.setitem(cs.NOTES, "soup", cells[:4])  # and one that never acts
    with pytest.raises(AssertionError):
        fc.note(world, "soup")
