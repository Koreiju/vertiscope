"""PLUGIN_GOAL 320, 6: each snap mends its own slip, leaves what has no one clear mend, and never touches what is right."""
import pytest

from domvec import cell_snaps as s
from domvec.analytics import soup_control as sc

pytestmark = pytest.mark.skipif(not sc.PAGES.exists(), reason="the frozen pages are not on this machine")

#: The embedder is not loaded here: these are its own scores for these words (2026-12-27).
SCORES = {("nation", "country"): 0.89, ("price", "cost"): 0.94}


def mean(said, options):
    return [SCORES.get((said.lower(), o), 0.70) for o in options]


@pytest.fixture(scope="module")
def world():
    return sc.World()


SLIPS = [  # snap, opening, the slip, mended
    ("kept", "trie", 'soup = soup(page)\n[h.text for h in soup.find_all("h2")]', 'page = soup(page)\n[h.text for h in page.find_all("h2")]'),
    ("form", "scholar", 'print(table["Publication"][:5]', 'print(table["Publication"][:5])'),
    ("form", "scholar", '<|im_start|> table["Publication"]', 'table["Publication"]'),
    ("form", "scholar", 'names = table["Publication"]\nnames[:5]\nfor n in', 'names = table["Publication"]\nnames[:5]'),
    ("imports", "scholar", 'math.sqrt(4)', 'import math\nmath.sqrt(4)'),
    ("imports", "scholar", 'urlparse("https://a.org/b").netloc', 'from urllib.parse import urlparse\nurlparse("https://a.org/b").netloc'),
    ("spelling", "scholar", 'tabel.rows[0]', 'table.rows[0]'),
    ("address", "s_radix", 'wiki = web.browser("https://en.wikipedia.org/wiki/Radix_tree")\nwiki.click("Search")', 'wiki = site\nwiki.click("Search")'),
    ("filters", "scholar", 'table.find("tr", {"Publication": "Nature"})', 'table.where(**{"Publication": "Nature"})[0]'),
    ("named", "scholar", 'table["h5 medians"]', 'table["h5-median"]'),
    ("named", "scholar", 'table.colums', 'table.columns'),
    ("named", "trie", 'page.query_selector("h2")', 'page.find("h2")'),
    ("named", "venues", '[row["Nation"] for row in table.rows]', '[row["Country"] for row in table.rows]'),
    ("invented", "trie", '[h.text for h in page.find_all("h2", class_="headline")]', '[h.text for h in page.find_all("h2")]'),
    ("invented", "trie", 'page.find_all("h2", {"class": "headline"})', 'page.find_all("h2")'),
    ("many", "trie", 'page.find("h2")[-1]', 'page.find_all("h2")[-1]'),
    ("many", "trie", 'len(page.find("a"))', 'len(page.find_all("a"))'),
    ("many", "trie", 'page.find_all("h2").text', '[x.text for x in page.find_all("h2")]'),
    ("brackets", "trie", 'page.find("p").text()', 'page.find("p").text'),
    ("brackets", "trie", 'page.find("p").text.lower', 'page.find("p").text.lower()'),
    ("case", "trie", '[p for p in page.find_all("p") if "Fredkin" in p.text.lower()]', '[p for p in page.find_all("p") if "fredkin" in p.text.lower()]'),
    ("number", "scholar", '[r["Publication"] for r in table.rows if r["h5-median"].text > 700]', '[r["Publication"] for r in table.rows if r["h5-median"] > 700]'),
    ("number", "scholar", 'sum(int(r["h5-index"].text) for r in table.rows)', 'sum(int(r["h5-index"]) for r in table.rows)'),
    ("number", "scholar", 'max(table.rows, key=lambda r: r["h5-median"].text)["Publication"]', 'max(table.rows, key=lambda r: r["h5-median"])["Publication"]'),
    ("saving", "scholar", 'with open("a.md", "w") as f:\n    f.write(r.text for r in table.rows)', 'with open("a.md", "w") as f:\n    f.write("\\n".join(map(str, (r.text for r in table.rows))))'),
    ("show", "scholar", 'top = table["Publication"][:5]', 'top = table["Publication"][:5]\ntop'),
    ("show", "scholar", 'for r in table.rows:\n    r["Publication"].text', 'for r in table.rows:\n    print(r["Publication"].text)'),
]


@pytest.mark.parametrize("which,opening,slip,mended", SLIPS)
def test_each_slip_is_mended_by_its_own_snap(world, which, opening, slip, mended):
    names = world.opened(opening)[2]
    got, changes = s.snap(slip, names, mean)
    assert got == mended
    assert [c["snap"] for c in changes] == [which] and changes[0]["why"]
    rest = tuple(x for x in s.SNAPS if x.__name__ != which)
    assert s.snap(slip, names, mean, rest)[0] != mended  # planted: with that snap taken out the slip stands
    assert world.did == [] and s.snap(mended, names, mean) == (mended, [])  # nothing pressed; and what is right stays


def test_a_tool_is_not_shown_as_a_result(world):
    assert s.show("twice = lambda n: n * 2", {}, None) is None and s.show("twice = 2 * 2", {}, None)


def test_no_one_clear_mend_leaves_it_alone(world):
    for opening, cell in [("scholar", 'table["Frequency"]'), ("trie", 'page.section("Weather").text'), ("s_drill", 'site.click("Press")\nsite.click("Nonsense")'), ("trie", "zzz.rows")]:
        assert s.snap(cell, world.opened(opening)[2], mean) == (cell, []), cell


def test_a_class_is_dropped_only_where_it_is_made_up_and_the_tag_says_enough(world, monkeypatch):
    names = world.opened("trie")[2]
    for cell in ('page.find_all("div", class_="headline")', 'page.find_all("a", class_="headline")',  # every box, every link
                 'page.find("h2", class_="headline")',               # one of many: which one, nobody can say
                 'page.find_all("h2", string="Weather", class_="headline")'):
        assert s.snap(cell, names, mean, (s.invented,)) == (cell, []), cell
    cell = 'page.find_all("h2", class_="headline")'
    assert not any({"class", "id"} & set(t.attrs) for t in names["page"].descendants)  # the day pages keep them, read this snap again
    assert s.snap(cell, names, mean, (s.invented,))[0] == 'page.find_all("h2")'
    monkeypatch.setattr(s._f.Tag, "attrs", property(lambda t: {"class": "headline"} if t.name == "p" else {}))  # planted: something does have it
    assert s.snap(cell, names, mean, (s.invented,)) == (cell, [])


def test_a_name_no_cell_has_made_yet_is_not_turned_into_a_function(world):
    names = world.opened("scholar")[2]  # holds a table and no page; pages() is a hidden function
    assert "pages" in names and "page" not in names
    assert s.snap("len(page.find_all('a'))", names, mean)[1] == []


class _Notes:
    def pages(self, contains=""):
        return [p for p in ("research/Journals and Publications.md",) if contains.lower() in p.lower()]


HERE = {"soup": 1, "ego": _Notes(), "model": 1}


@pytest.mark.parametrize("cell, mended", [
    ('import requests\nfrom bs4 import BeautifulSoup\n\nurl = "https://doaj.org/"\nresponse = requests.get(url)\nresponse.raise_for_status()\npage = BeautifulSoup(response.text, "html.parser")\npage',
     '\nurl = "https://doaj.org/"\npage = soup(url)\npage'),
    ('import json\nwith open("Journals and Publications.ipynb") as f:\n    journals = json.load(f)\njournals.index', 'journals = ego.open("Journals and Publications")\njournals.index'),
])
def test_a_known_library_gives_way_where_one_call_here_does_the_same(cell, mended):
    got, changes = s.snap(cell, HERE, mean, (s.ours,))
    assert (got, len(changes)) == (mended, 1) and changes[0]["was"] == cell  # one change, undone by itself
    assert s.snap(cell, {}, mean, (s.ours,)) == (cell, [])  # planted: without the names here nothing takes its place


@pytest.mark.parametrize("cell", ['import requests\nr = requests.get("https://api.example/v1")\nr.json()', 'r = requests.post("https://a.example")\nr.text',
                                  'with open("notes.txt") as f:\n    text = f.read()', 'with open("Unknown.ipynb") as f:\n    x = json.load(f)'])
def test_a_known_library_stays_where_nothing_here_does_the_same(cell):
    assert s.snap(cell, HERE, mean, (s.ours,)) == (cell, [])


def test_a_model_used_by_its_name_is_loaded_first():
    assert s.snap('jev.decide("a", ["b", "c"])', HERE, mean, (s.imports,))[0] == 'jev = model.load("jev")\njev.decide("a", ["b", "c"])'
    assert s.snap('jev.decide("a", ["b", "c"])', {**HERE, "jev": 1}, mean, (s.imports,))[1] == []


def test_every_saved_kind_of_slip_has_a_snap():
    assert {w for w, *_ in SLIPS} | {"ours"} == {x.__name__ for x in s.SNAPS}
