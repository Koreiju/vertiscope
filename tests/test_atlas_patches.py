"""Atlas patches: each occupied grid cell names its nearest chunks (PLUGIN_GOAL 260)."""
from domvec.obsidian.atlas_patches import patches


def _pts():
    out = []
    for i in range(10):   # chunk a: ten points in one corner
        out.append({"xyz": [0.1 * i / 10, 0, 0], "cid": "a"})
    for i in range(3):    # chunk b: three points in the far corner
        out.append({"xyz": [10, 10, 10 - i * 0.01], "cid": "b"})
    out.append({"xyz": [0.05, 0, 0], "cid": "c"})
    return out


def test_patch_names_its_nearest_chunks_most_points_first():
    got = patches(_pts(), grid=4, ego={"b"})
    by_first = {p["near"][0]: p for p in got["patches"]}
    assert set(by_first) == {"a", "b"}
    assert by_first["a"]["near"] == ["a", "c"]          # c shares a's cell, fewer points
    assert by_first["b"]["ego"] and not by_first["a"]["ego"]
    assert all(-1 <= v <= 1 for p in got["patches"] for v in p["centre"])
    assert got["n_points"] == 14


def test_planted_one_cell_is_caught():
    # A grid of 1 puts everything in one patch: the far chunk is no longer separate.
    got = patches(_pts(), grid=1)
    assert len(got["patches"]) == 1
    assert len(patches(_pts(), grid=4)["patches"]) == 2
