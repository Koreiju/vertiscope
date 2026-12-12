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
