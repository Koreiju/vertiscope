"""264: a notebook cell's run feeds the atlas -- its code as a code:// item, its readout as ego."""
from domvec.obsidian.atlas_projector import AtlasProjector, AtlasProjectorError


def _proj(sent):
    p = AtlasProjector.__new__(AtlasProjector)
    p.place_path = "/atlas/place"

    def fake(method, path, body):
        sent.append((method, path, body))
        return 200, {}
    p._http_json = fake
    return p


def test_run_places_code_and_readout():
    sent = []
    got = _proj(sent).place_run("nb/demo.md", 3, "x = 1 + 1\nprint(x)", "2")
    assert len(got["placed"]) == 2 and got["placed"][0].startswith("cell_") and got["placed"][1].startswith("out_")
    chunks = sent[0][2]["chunks"]
    assert chunks[0]["url"] == "code://note/nb/demo.md#L3"      # the server reads code:// as code
    assert chunks[1]["url"] == "vault://nb/demo.md#out3" and chunks[1]["scope"] == "ego"
    assert "transient" not in sent[0][2]                          # placed for good


def test_same_cell_same_ids_and_empty_run_places_nothing():
    a = _proj([]).place_run("n.md", 1, "a", "b")["placed"]
    b = _proj([]).place_run("n.md", 1, "c", "d")["placed"]
    assert a == b                                                  # a rerun updates, never duplicates
    sent = []
    assert _proj(sent).place_run("n.md", 1, "  ", "")["placed"] == [] and sent == []


def test_planted_dead_server_reports_error_and_places_nothing():
    p = _proj([])

    def dead(*a):
        raise AtlasProjectorError("down")
    p._http_json = dead
    got = p.place_run("n.md", 1, "a", "b")
    assert got["placed"] == [] and "down" in got["error"]


def test_run_returns_where_each_step_landed():
    p = _proj([])
    p._http_json = lambda m, path, body: (200, {"chunks": {c["cid"]: {"pos": [1.0, 2.0, 3.0]} for c in body["chunks"]}})
    got = p.place_run("n.md", 1, "a", "b")
    assert set(got["pos"]) == set(got["placed"]) and got["pos"][got["placed"][0]] == [1.0, 2.0, 3.0]
    assert _proj([]).place_run("n.md", 1, "a", "b")["pos"] == {}   # server sent no positions


def test_readout_of_is_precise_per_kind():
    from domvec.obsidian.atlas_projector import readout_of
    err = "-----\nZeroDivisionError   Traceback\n----> 1 1/0\n\nZeroDivisionError: division by zero"
    assert readout_of({"error": err, "value": None}) == {"kind": "error", "text": "ZeroDivisionError: division by zero"}
    assert readout_of({"error": "None", "value": "2", "stdout": "hi\n"}) == {"kind": "value", "text": "hi\n2"}
    assert readout_of({"value": None, "stdout": "printed"}) == {"kind": "stdout", "text": "printed"}
    assert readout_of({"value": "None", "stdout": ""}) == {"kind": "none", "text": ""}
    assert readout_of(None)["kind"] == "none"
