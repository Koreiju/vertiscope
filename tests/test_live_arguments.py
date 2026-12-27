"""G-512: inside `browser.click("` the suggestions are the open page's own labels, and the click they make is that control's."""
from types import SimpleNamespace

from domvec import code_intel as ci, tool_cells as tc
from domvec.address import ContentAddress
from domvec.graphstore import GraphStore
from domvec.markdown import MarkdownChunk, MarkdownLine
from domvec.obsidian import sidecar

URL = "https://example.org/list"
LONG = "Read the whole guide to keeping old cloth dry"


def _at(xpath, tag):
    return ContentAddress(url=URL, xpath=xpath, tag=tag, accessor="text")


def _capture(store, rows):
    lines = [MarkdownLine(depth=0, text=t, address=_at(x, tag)) for t, x, tag in rows]
    store.ingest(URL, [(l.address, l.text, "") for l in lines], [MarkdownChunk(url=URL, xpath="/html/body", lines=lines)],
                 complete=True)
    sidecar._forget_controls(URL)


BUTTON, FIELD, WORDS = "interactive.buttons", "interactive.inputs", "text.visible"
ROWS = [("A page about cloth", "/html/body/p", WORDS), ("( Next page )", "/html/body/button", BUTTON),
        ('( Say "hi" )', "/html/body/button[2]", BUTTON), ("( %s )" % LONG, "/html/body/button[3]", BUTTON),
        ("[ ] Search docs", "/html/body/input", FIELD)]


def _ask(ws, text):
    return ci.handle({"op": "complete", "cells": [text], "line": 1, "col": len(text)}, workspace=ws,
                     labels=lambda: sidecar.page_labels(ws, URL))


def _ws(tmp_path, rows=ROWS):
    ws = SimpleNamespace(store=GraphStore(tmp_path / "g.kuzu"))
    _capture(ws.store, rows)
    return ws


def test_the_suggestions_are_the_pages_labels_and_each_names_its_control(tmp_path):
    ws = _ws(tmp_path)
    got = _ask(ws, 'browser.click("')["items"]
    assert [g["label"] for g in got] == ["Next page", 'Say "hi"', LONG[:40].strip()]
    assert [g["label"] for g in _ask(ws, 'browser.fill("')["items"]] == ["Search docs"]
    assert [g["label"] for g in _ask(ws, 'x = browser.click("next')["items"]] == ["Next page"]
    assert got[1]["apply"] == 'Say \\"hi\\"'
    for g in got:
        assert tc.control_named(ws, URL, g["label"]) == g["address"]
    assert "live" not in _ask(ws, "browser.cl") and "live" not in _ask(ws, 'browser.click("Next page")')


def test_a_removed_button_leaves_the_list_and_planted_it_stays(tmp_path):
    ws = _ws(tmp_path)
    says = lambda: [g["label"] for g in _ask(ws, 'browser.click("')["items"]]
    assert "Next page" in says()
    rest = [r for r in ROWS if "Next page" not in r[0]]
    sidecar.PLANT_KEEP_LABELS[0] = True
    try:
        _capture(ws.store, rest)
        assert "Next page" in says()          # the defect: a label for a control that is gone
    finally:
        sidecar.PLANT_KEEP_LABELS[0] = False
    sidecar._forget_controls(URL)
    assert "Next page" not in says() and says()


def test_a_click_by_label_carries_the_address_and_an_unknown_one_says_so(tmp_path):
    ws = _ws(tmp_path)
    run = lambda **a: tc.execute({"note": "t", "spec": {"browser": a}}, workspace=ws, browser_state={"url": URL})
    act = run(click="next page")["asks"][0]["act"]
    assert act["address"].split("|")[1] == "/html/body/button" and act["value"] is None
    assert run(click="Search docs", value="wool")["asks"][0]["act"]["value"] == "wool"
    miss = run(click="Delete everything")
    assert miss["asks"] == [] and "no control on this page says" in miss["markdown"]


def test_a_chunk_that_only_lost_a_line_is_rewritten_and_planted_it_is_not():
    """The capture end of a removed button: the trie dropped it, and the store must hear."""
    from domvec import stream
    page = "<html><body><p>words about cloth</p><button>Next page</button><button>Back</button></body></html>"

    def lost():
        scan = stream.StreamingScan(URL)
        scan.dirty_chunks(scan.push(page))
        up = scan.push(page.replace("<button>Back</button>", ""))
        assert up.delta.removed and not (up.delta.added or up.delta.changed or up.delta.moved)
        return [c for c in scan.dirty_chunks(up) if "Next page" in c.markdown and "Back" not in c.markdown]

    assert lost()
    stream.PLANT_LOSS_NOT_DIRTY[0] = True
    try:
        assert not lost()
    finally:
        stream.PLANT_LOSS_NOT_DIRTY[0] = False


def test_what_is_typed_goes_into_the_field_not_the_button_of_the_same_words(tmp_path):
    """317: fill("Search", q) on Wikipedia chose the Search button: it said exactly that, and came first."""
    rows = [("( Search )", "/html/body/button", BUTTON), ("( Search )", "/html/body/input[2]", FIELD), ("[ ] Search", "/html/body/input", FIELD)]
    ws = _ws(tmp_path, rows)
    assert "/input|" in tc.control_named(ws, URL, "Search", typed=True) and "/button|" in tc.control_named(ws, URL, "Search")
    assert tc.control_named(_ws(tmp_path / "b", rows[:2]), URL, "Search", typed=True) == ""
