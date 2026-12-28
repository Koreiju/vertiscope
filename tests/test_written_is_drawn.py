"""What a capture writes leaves the store saying what the page says (327, found on w3schools, Wikipedia and DuckDuckGo).

A chunk's border moves when its neighbours change size: it takes over lines that did not change themselves."""
import random

from domvec import stream

URL = "https://example.org/list"


def _page(parts):
    return "<html><body><main>%s</main></body></html>" % "".join("<section><h2>%s</h2><p>%s</p></section>" % (h, " ".join([w] * n)) for h, w, n in parts)


def _lies(seeds, steps=6):
    """Chunks whose stored text is not the drawn one, or that are not stored, after each change of random pages."""
    wrong = 0
    for seed in range(seeds):
        rng, scan, store = random.Random(seed), stream.StreamingScan(URL, context_window=60), {}
        parts = [("Part %d" % i, "word%d" % i, rng.randrange(2, 30)) for i in range(9)]
        for _ in range(steps):
            up = scan.push(_page(parts))
            for c in scan.dirty_chunks(up):
                store[c.cid] = c.markdown
            wrong += sum(store.get(c.cid) != c.markdown for c in (up.all_chunks or []))
            i = rng.randrange(len(parts))
            parts[i] = (parts[i][0], parts[i][1], rng.randrange(2, 60))
            if rng.random() < 0.4:
                parts.pop(rng.randrange(len(parts)))
            if rng.random() < 0.4:
                parts.append(("New %d" % rng.randrange(99), "fresh", rng.randrange(2, 30)))
    return wrong


def test_every_drawn_chunk_is_stored_as_drawn_and_planted_it_is_not():
    assert _lies(40) == 0
    stream.PLANT_LOSS_NOT_DIRTY[0] = True
    try:
        assert _lies(40) > 0
    finally:
        stream.PLANT_LOSS_NOT_DIRTY[0] = False
