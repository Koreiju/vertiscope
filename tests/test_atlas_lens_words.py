"""GOALS 2.5: atlas labels from the logit lens keep whole words only."""
from domvec.obsidian.atlas_patches import carter_cell, lens_words


def test_whole_words_only_and_planted_fragments_rejected():
    assert lens_words([[" ", 1], ["-", 1], ["暇", 1], ["iv", 1], [" whiff", 1], ["ged", 1], ["ible", 1]]) == ["whiff"]
    assert lens_words([" search", " Search", " 검색", "search", " searches", " Bing"]) == ["search", "searches", "Bing"]


def test_cell_carries_lens():
    c = carter_cell({"key": "k", "centre": [0, 0, 0], "exemplar": {"text": "x"}, "lens": [[" cookie", 3.0], [" bake", 2.0]]}, 300.0)
    assert c["lens"] == ["cookie", "bake"]
