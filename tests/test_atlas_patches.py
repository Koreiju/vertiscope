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


def test_rock_is_the_same_on_every_visit_and_in_the_atlas_frame():
    from domvec.obsidian.atlas_patches import rock
    pts = [{"xyz": [i, 2 * i, -i], "cid": "c%d" % (i % 5)} for i in range(100)]
    a, b = rock(pts, n=20), rock(list(pts), n=20)
    assert a == b                                   # object permanence: same atlas, same rock
    assert all(-1 <= v <= 1 for p in a["points"] for v in p["xyz"])
    assert max(abs(v) for p in a["points"] for v in p["xyz"]) == 1.0


def test_carter_cell_maps_server_cell_to_unit_frame():
    from domvec.obsidian.atlas_patches import carter_cell
    c = carter_cell({"key": "8:1.2.3", "level": 8, "centre": [150.0, -300.0, 0.0], "count": 4,
                     "scope": "ego", "exemplar": {"modality": "text", "cid": "k", "text": "lattice",
                                                  "patch_box": None}}, 300.0)
    assert c["xyz"] == [0.5, -1.0, 0.0] and c["modality"] == "language"
    assert (c["cid"], c["text"], c["count"], c["resolution"], c["scope"]) == ("k", "lattice", 4, 8, "ego")
    v = carter_cell({"key": "x", "exemplar": {"modality": "vision", "image_url": "u", "patch_box": [0, 0, .5, .5]}}, 300.0)
    assert v["modality"] == "vision" and v["crop"] == [0, 0, .5, .5]


def test_carter_cell_resolves_relative_image_against_page():
    from domvec.obsidian.atlas_patches import carter_cell
    c = carter_cell({"key": "k", "exemplar": {"modality": "vision", "url": "https://duckduckgo.com/?q=x",
                                              "image_url": "/assets/icons/a.svg"}}, 300.0)
    assert c["image_url"] == "https://duckduckgo.com/assets/icons/a.svg"


def test_clean_label_keeps_words_drops_markdown():
    from domvec.obsidian.atlas_patches import clean_label
    assert clean_label("site](?q=noetic%20sciences [Redo search without this") == "site Redo search without this"
    assert clean_label("[Institute of Noetic Sciences](https://en.wikipedia.org/wiki/x)") == "Institute of Noetic Sciences"
    assert clean_label("( button Close menu ) - Search") == "button Close menu - Search"


def test_carter_cell_carries_splat_in_unit_frame():
    from domvec.obsidian.atlas_patches import carter_cell
    c = carter_cell({"key": "k", "exemplar": {}, "splat": {"mean": [150.0, 0.0, -300.0],
                     "cov": [900.0, 0, 0, 900.0, 0, 900.0], "n": 3, "latent": [0.1] * 16}}, 300.0)
    assert c["splat"]["mean"] == [0.5, 0.0, -1.0] and c["splat"]["cov"][0] == 0.01 and len(c["splat"]["latent"]) == 16
    assert carter_cell({"key": "k", "exemplar": {}}, 300.0)["splat"] is None


def test_carter_cell_passes_modality_mix():
    from domvec.obsidian.atlas_patches import carter_cell
    c = carter_cell({"key": "k", "centre": [1, 0, 0], "modality_mix": {"text": 0.5, "vision": 0.5}}, 2.0)
    assert c["mix"] == {"text": 0.5, "vision": 0.5}
    assert carter_cell({"key": "k"}, 1.0)["mix"] == {}
