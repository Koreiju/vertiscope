"""The chunk projector fits material channels past xyz + hsv (PBR spec 6 + N)."""
import numpy as np

from domvec.obsidian import layout as L


def test_material_channels_ride_the_colour_bands():
    rng = np.random.default_rng(0)
    block = rng.normal(size=(50, 3 + L.material_n()))
    out = L._hsv(block)
    assert out.shape[1] == 6
    mat = out[:, 3:]
    assert mat.min() >= 0 and mat.max() <= 1 and mat.std() > 0.1
    # a newcomer is placed against the fit's bands, material included
    again = L._hsv_apply(block[:5] * 10, L._LAST_FIT["hsv_bands"])
    assert again.shape[1] == 6 and again[:, 3:].min() >= 0 and again[:, 3:].max() <= 1


def test_planted_no_material_is_caught():
    L.PLANT_NO_MATERIAL[0] = True
    try:
        assert L.material_n() == 0
    finally:
        L.PLANT_NO_MATERIAL[0] = False
    assert L.material_n() == 3
