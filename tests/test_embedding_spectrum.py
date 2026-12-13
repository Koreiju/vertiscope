"""268/269/271: a chunk's spectrum is its embedding's Fourier spectrum, 16 bands,
and it survives 8-bit quantisation of the embedding."""
import numpy as np

from domvec.obsidian.projector import embedding_spectrum


def _int8(v):
    s = np.abs(v).max() / 127
    return np.round(v / s).astype(np.int8).astype(np.float32) * s


def test_sixteen_bands_peak_one_and_short_input_refused():
    v = np.random.default_rng(0).normal(size=384)
    sp = embedding_spectrum(v)
    assert len(sp) == 16 and max(sp) == 1.0 and min(sp) >= 0
    assert embedding_spectrum(np.ones(10)) == []


def test_robust_to_int8_quantisation_but_tells_chunks_apart():
    rng = np.random.default_rng(1)
    # a smooth embedding has a shaped spectrum (as real ones do); a rough one is flat-ish
    a = np.cumsum(rng.normal(size=384)); b = rng.normal(size=384)
    sa, sq, sb = (np.array(embedding_spectrum(x)) for x in (a, _int8(a), b))
    assert np.abs(sa - sq).max() < 0.05                 # quantised: same spectrum
    assert np.abs(sa - sb).max() > 0.3                  # planted other chunk: different


def test_spectrum_leaves_the_glyph_pattern_slots_alone():
    from domvec.obsidian.projector import _spec_slots, SPECTRUM_AT
    out = [0.0] * 6 + _spec_slots(np.random.default_rng(3).normal(size=384))
    assert out[6:10] == [None] * 4 and len(out) == SPECTRUM_AT + 16


def test_old_states_migrate_out_of_the_pattern_slots():
    from domvec.obsidian.projector import _migrate_hsv
    old = {"c": [1, 2, 3, 4, 5, 6] + [0.5] * 16, "d": [1, 2, 3, 4, 5, 6]}
    got = _migrate_hsv(old)
    assert got["c"][6:10] == [None] * 4 and got["c"][10:] == [0.5] * 16 and got["d"] == [1, 2, 3, 4, 5, 6]
