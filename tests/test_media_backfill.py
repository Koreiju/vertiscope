"""239 (5): old chunk notes' remote image links rewritten to the media store,
"as long as we keep images in the end". Planted arm: an unstorable picture's
link rewritten anyway must show as a lost image."""
from types import SimpleNamespace

from domvec.obsidian import media_backfill as mb, snapshots

BASE = "http://127.0.0.1:8795"
PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 32


def _note():
    return ("# c\n\n![a](https://ex.test/a.png)\n\n![b](<https://ex.test/b.png>)\n\n"
            "![c](//ex.test/c.png)\n\n![d](https://ex.test/dead.png)\n")


def _fetch(u):
    return None if "dead" in u else (PNG, "image/png")


def test_rewrites_stored_and_keeps_the_rest(tmp_path):
    ws = SimpleNamespace(path=str(tmp_path))
    snapshots.save_media(ws, "https://ex.test/a.png", PNG, "image/png")
    st = {}
    t = _note()
    new = mb.rewrite_text(t, ws, BASE, _fetch, st)
    assert st == {"links": 4, "cached": 1, "fetched": 2, "kept_remote": 1, "rewritten": 3}
    assert "https://ex.test/dead.png" in new
    assert new.count(BASE + "/media/") == 3
    assert mb.images_kept(t, new, ws, BASE) == (4, 4)
    # idempotent: a second pass changes nothing
    assert mb.rewrite_text(new, ws, BASE, _fetch, {}) == new


def test_planted_drop_loses_an_image(tmp_path):
    ws = SimpleNamespace(path=str(tmp_path))
    t = _note()
    mb.PLANT_DROP_UNSTORED[0] = True
    try:
        new = mb.rewrite_text(t, ws, BASE, _fetch, {})
    finally:
        mb.PLANT_DROP_UNSTORED[0] = False
    before, after = mb.images_kept(t, new, ws, BASE)
    assert before == 4 and after == 3
