"""The drive-in's cut (331, 333): a long wait is shown short, and captions and jumps land where they belong in the film."""
import json
import sys
from pathlib import Path

import pytest

pytest.importorskip("PIL")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "obsidian-plugin"))
import film  # noqa: E402
from domvec.analytics import drive_in  # noqa: E402

SAYS = [(0, "1 start"), (1, "1 cap 1 Ask the web."), (3, "1 run 2"), (63, "1 out 2"), (66, "1 cap 3 Keep the best."), (70, "1 end")]


@pytest.fixture
def take(tmp_path):
    (tmp_path / "film.json").write_text(json.dumps({"frames": [{"name": "0.jpg", "t": 100 + i} for i in range(75)], "events": [],
                                                    "says": [{"t": 100 + t, "text": s} for t, s in SAYS]}))
    (tmp_path / "track.json").write_text(json.dumps({"at": 100, "rows": [], "marks": [[2000, "note: 40 px"], [64000, "world: 9%"]]}))
    return tmp_path


def test_a_wait_is_shown_short_and_what_follows_moves_with_it(take):
    cut = drive_in._cut({"scenes": [{"slide": ["> words"], "seconds": 4}, {"play": "a.md", "says": {}, "again": ""}]}, take)
    slide, clip = cut["clips"]
    assert slide == {"slide": ["> words"], "seconds": 4}
    c = film.Clip(clip, (100, 60))
    assert c.seconds == pytest.approx(70 - 60 + drive_in.REST, abs=0.05)
    assert c.fast(130) == pytest.approx(60 / drive_in.REST) and c.fast(165) == 0
    assert [w for _, w in c.spec["caption"]] == ["Ask the web.", "Keep the best."]
    assert c.spec["caption"][1][0] == pytest.approx(6 + drive_in.REST, abs=0.05)
    assert c.jumps() == [[pytest.approx(2, abs=0.05), "note: 40 px"], [pytest.approx(4 + drive_in.REST, abs=0.05), "world: 9%"]]


def test_a_flash_in_the_world_is_named_and_a_thing_that_moves_is_not(tmp_path):
    def shot(kind):
        for i in range(60):
            im = film.Image.new("RGB", (320, 200))
            d = film.ImageDraw.Draw(im)
            if kind == "moves":
                d.rectangle([4 * i, 40, 4 * i + 30, 80], fill=(200, 200, 200))
            if kind == "flashes" and i % 16 == 8:                       # planted: as the links were
                d.line([10, 10, 150, 190], fill=(90, 90, 90), width=3)
            im.save(tmp_path / ("%d.png" % i))
        (tmp_path / "film.json").write_text(json.dumps({"world": [0, 0, 0.5, 1]}))
        return film.flashes(tmp_path, [{"name": "%d.png" % i, "t": i / 60} for i in range(60)])
    assert shot("still") == [] and shot("moves") == []
    assert [w for _, w in shot("flashes")] == ["the world flashed 4 times in 1 s"]


def test_a_long_caption_stays_inside_the_picture():
    im = film.Image.new("RGB", (1280, 800))
    film.caption(im, "Every name in the second list, by its short form. It ran by itself, for what it reads was just made.", 1)
    left, top, right, _ = im.getbbox()
    assert left >= 40 and right <= 1240 and top < 700          # two lines
    one = film.Image.new("RGB", (1280, 800)); film.caption(one, "Keep the best.", 1)
    assert one.getbbox()[1] > 700


def test_results_are_taken_out_of_the_filmed_notebook():
    note = "words\n\n```python\n1 + 1\n```\n\n<!-- nb-output hash=ab count=3 status=ok -->\n2\n<!-- /nb-output -->\n\n## Next\n"
    assert "nb-output" not in drive_in.OUTPUT.sub("\n\n", note) and drive_in.OUTPUT.sub("\n\n", note).endswith("```\n\n## Next\n")


def test_a_bare_case_says_how_far_it_is_and_then_shows_the_film(tmp_path, monkeypatch):
    monkeypatch.setattr(drive_in, "build_path", lambda *p: tmp_path.joinpath(*p))
    case = drive_in.film("Journals and Publications")
    assert case._repr_markdown_() == "not filmed yet"
    case.home.mkdir(parents=True)
    drive_in._write(case.home / "state.json", {"doing": "done", "film": "C:/v/drive-in/j.mp4", "seconds": 90, "took": 400, "jumps": [[65.2, "note: 40 px"]]})
    assert case._repr_markdown_().startswith("![[j.mp4]]") and "- 1:05.2 note: 40 px" in case._repr_markdown_()


def test_a_cell_that_runs_again_does_not_film_twice(tmp_path, monkeypatch):
    monkeypatch.setattr(drive_in, "build_path", lambda *p: tmp_path.joinpath(*p))
    started = []
    monkeypatch.setattr(drive_in.subprocess, "Popen", lambda *a, **k: started.append(a) or type("P", (), {"pid": drive_in.os.getpid()}))
    case = drive_in.film("Journals")
    case.shoot(); case.shoot()
    assert len(started) == 1
    drive_in._write(case.home / "state.json", {"doing": "done", "pid": -1})     # that film is over: the next one may start
    case.shoot()
    assert len(started) == 2
