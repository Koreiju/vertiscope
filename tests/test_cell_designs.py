"""317: the apparatus that compares ways of reading a page. What it can say without a model or a store."""
import pytest

from domvec.analytics import cell_designs as c


def test_a_reply_is_the_cell_up_to_the_models_own_next_comment():
    assert c.code_of("# names\nx = [1]\nx\n\n# now draw it\nplot(x)\n```\nmore") == "# names\nx = [1]\nx"


@pytest.mark.parametrize("code", ["import os", "open('x', 'w')", "().__class__", "df.to_csv('x')", "while True: pass", "x ="])
def test_a_reply_that_could_do_more_than_read_is_not_run(code):
    assert c.unsafe(code)


def test_what_a_cell_gives_and_whether_it_is_the_answer():
    assert c.unsafe("import re\n[x for x in 'ab']") == ""
    assert c.shown("x = ['Nature', 'Cell']", {}) == ["Nature", "Cell"] and c.shown("print('Nature')", {}) == ["Nature"]
    assert c.right("names", ["Nature", "Cell"], ["Nature", "Cell"]) and not c.right("names", ["Nature"], ["Nature", "Cell"])
    assert not c.right("names", ["Nature", "Cell", "Price", "Water", "Ice"], ["Nature", "Cell"])   # the answer and much else
    assert c.right("count", ["31"], ["31"]) and not c.right("count", ["131"], ["31"])


def test_every_design_has_every_part_and_the_notebook_explains_nothing():
    for i, d in enumerate(c.DESIGNS):
        assert len(c.GOLD[d]) == len(c.TASKS) and d in c.OPEN and d in c.ONCE
        assert all(len(v) == len(c.DESIGNS) + 1 for v in c.ASKS.values())
        text = c.notebook(d, "index", "count the journals")
        assert text.endswith("```python\n# count the journals\n") and "Recipe" not in text and "Recipe" in c.notebook(d, "index", "x", True)
