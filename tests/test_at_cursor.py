"""324 e, 5: how a line goes on at the cursor, by the small code model."""
import pytest

from domvec import at_cursor, code_intel, models

HERE = models.find(models.ROLES["line"]["file"])
ABOVE = "# Seats\n\n```python\npage = soup('seats.md')\nperu = page.table.where(Country=\"Peru\")\nperu\n```\n\n"


class Fake:
    def __init__(self):
        self.read = []

    def line(self, text):
        self.read.append(text)
        return ' page.table  ', 0.0


@pytest.fixture
def fake(monkeypatch):
    f = Fake()
    monkeypatch.setattr(at_cursor, "_NEAR", [f])
    return f


def ask(cell, line=1, above=ABOVE):
    return code_intel.handle({"op": "near", "cells": [cell], "cell_index": 0, "line": line, "col": len(cell.split("\n")[line - 1]), "above": above})["near"]


def test_it_reads_the_note_above_and_the_cell_so_far(fake):
    assert ask("x = 1\nrows =", 2) == " page.table"
    assert fake.read[0].endswith("```python\nx = 1\nrows =") and "where(Country" in fake.read[0]


def test_a_comment_is_the_persons_own(fake):
    assert ask("# the seats of") == "" and ask("x = 1  # so") == "" and not fake.read
    assert ask("x = find('#top') +") == " page.table"          # planted: any # at all, and this one says nothing


def test_an_ask_overtaken_by_a_later_one_says_nothing(fake):
    import threading
    got = []
    at_cursor._LOCK.acquire()                                    # one is being answered while two more are typed
    first = threading.Thread(target=lambda: got.append(("first", at_cursor.rest("", "a", True))))
    first.start()
    while at_cursor._LAST[1] == 0 or not first.is_alive():
        pass
    n = at_cursor._LAST[1]
    second = threading.Thread(target=lambda: got.append(("second", at_cursor.rest("", "ab", True))))
    second.start()
    while at_cursor._LAST[1] == n:
        pass
    at_cursor._LOCK.release()
    first.join(); second.join()
    assert dict(got) == {"first": "", "second": " page.table"}
    assert len(fake.read) == 1


def test_no_model_no_grey_text(monkeypatch):
    monkeypatch.setattr(at_cursor, "_NEAR", [None])
    monkeypatch.setattr(models, "find", lambda f: None)
    assert ask("rows = ") == ""


def test_the_fence_that_ends_a_cell_is_not_offered(monkeypatch):
    f = Fake()
    f.line = lambda text: ("```", 0.0)
    monkeypatch.setattr(at_cursor, "_NEAR", [f])
    assert ask("rows\n", 2) == ""


@pytest.mark.skipif(HERE is None, reason="the small code model is not on this machine")
def test_a_name_begun_with_its_dot_or_half_typed_is_read_whole():
    """The model learned `.where` and ` = ` as pieces: ended on half of one, it wrote names the note does not have."""
    near = at_cursor.Near(HERE)
    try:
        for begun in ("romania = page.table.", "romania = page.table.wh", "romania = "):
            text = "```python\n" + ABOVE.split("```python\n")[1].split("```")[0] + begun
            assert (begun + near.line(text)[0]).startswith('romania = page.table.where(Country="Romania")'), begun
        assert near.choose("```python\npage = soup('a')\nlinks = page", ["zebra", "find_all(", "quilt"]) == "find_all("
    finally:
        near.llm.close()


@pytest.mark.parametrize("free, layers", [(7000, -1), (2000, 0), (float("inf"), 0)])
def test_it_takes_the_graphics_card_only_where_there_is_room(monkeypatch, free, layers):
    from domvec import chat_cuda
    got = []

    class Small(Fake):
        def __init__(self, path, layers=0):
            super().__init__()
            got.append(layers)
    monkeypatch.setattr(at_cursor, "_NEAR", [None])
    monkeypatch.setattr(at_cursor, "Near", Small)
    monkeypatch.setattr(models, "find", lambda f: type("P", (), {"stat": lambda self: type("S", (), {"st_size": 986 << 20})()})())
    monkeypatch.setattr(chat_cuda, "free_vram_mib", lambda: free)
    monkeypatch.setattr(chat_cuda, "_start_reaper", lambda: None)
    assert ask("rows =") == " page.table" and got == [layers]
