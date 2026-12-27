"""PLUGIN_GOAL 320, 9: the probe of what the model knows can say no, and the names we borrow are real ones."""
import re

import pytest

from domvec.analytics import known_libraries as k
from domvec.analytics import soup_control as sc


def test_each_pattern_knows_its_own_line_and_no_made_up_call():
    assert len({lib for lib, *_ in k.KNOWN if not lib.startswith(("ours", "Zorbit"))}) >= 10
    for lib, _, job, line, call in k.KNOWN:
        assert re.search(call, line), lib
        for planted in ("page.gribble('h1')", "print('h2')", "tree.h2"):
            assert lib.startswith("Zorbit") or not re.search(call, planted), (lib, planted)


@pytest.mark.skipif(not sc.PAGES.exists(), reason="the frozen pages are not on this machine")
def test_a_borrowed_name_stands_in_its_library_and_works_in_ours():
    ns = sc.World().opened("s_radix")[2]
    site, page = ns["site"], ns["site"].page
    for name, lib in k.BORROWED.items():
        assert any(name in line for l, _, _, line, _ in k.KNOWN if l == lib), (name, lib)
    assert callable(site.fill) and callable(site.click) and page.find(css="h2") is not None
    assert page.find("h2").text == page.find_all("h2")[0].text == page.find(css="h2").text == page.find(xpath="//h2").text
    assert not hasattr(page, "gribble") or page.gribble is None  # planted: a name nobody has
