"""PLUGIN_GOAL 320: a hook fires where a half-written cell names what is not there, and offers what is."""

import pytest

from domvec import cell_hooks as h
from domvec.analytics import soup_control as sc

pytestmark = pytest.mark.skipif(not sc.PAGES.exists(), reason="the frozen pages are not on this machine")


@pytest.fixture(scope="module")
def world():
    return sc.World()


def names(world, opening):
    return world.opened(opening)[2]


def test_a_miss_offers_what_the_page_has_and_a_hit_offers_nothing(world):
    ns = names(world, "scholar")
    got = h.hook('table["h5 medians"]', ns)
    assert got.what == "column" and '"h5-median"' in got.options
    assert next(iter(h.few(got, "the h5-median")[0])) == '"h5-median"'
    assert h.hook('table["h5-median"]', ns) is None
    assert h.write_in('table["h5 medians"]', got, '"h5-median"') == 'table["h5-median"]'  # what was typed after it stays
    assert h.hook('table["h5 median"]', ns) is None  # the library reads that as "h5-median" by itself


def test_a_row_named_before_the_loop_is_known(world):
    ns = names(world, "scholar")
    assert h.hook('[row["Title"]', ns).what == "column"
    assert h.hook('for row in table.rows:\n    row["Title"]', ns).what == "column"
    assert h.hook('for row in table.rows:\n    row["Publication"]', ns) is None


def test_a_wrong_call_offers_the_library_with_its_own_words(world):
    ns = names(world, "scholar")
    got = h.hook("table.colums ", ns)
    assert got.what == "call" and got.options["columns"] and next(iter(h.few(got, "")[0])) == "columns"
    assert h.hook("table.columns ", ns) is None
    assert h.hook("table.colum", ns) is None  # still being typed


def test_nothing_is_pressed_or_typed_to_find_out(world):
    site = next(n for n, o in sc.OPENINGS.items() if o[0] == "site")
    ns = names(world, site)
    h.hook('x = site.click("Search")\nx.find("zzzz")\nsite.fill("zzzz", "a")', ns)
    assert world.did == []
    assert h.value('site.click("Search")', "", ns) is None


def test_each_trigger_offers_what_it_says(world):
    """320, 2: the written table, held to what `offers` does; planted: a finished right name, and free text, offer no list."""
    table, site = names(world, "scholar"), names(world, "s_radix")
    got = h.offers("table.", table)
    assert got["trigger"] == "after a dot" and list(got["options"])[:2] == ["publication", "h5_index"] and "rows" in h.offers("table.ro", table)["options"]
    assert h.offers('table["h5', table)["options"] == {"h5-index": "a column", "h5-median": "a column"}
    first, second = h.offers('site.fill("', site), h.offers('site.fill("Search Wikipedia", "', site)
    assert first["trigger"] == "first argument" and first["hint"] == "the field's words" and "Search Wikipedia" in first["options"]
    assert second["trigger"] == "second argument" and second["hint"] == "the words to type" and not second["options"]
    assert set(h.offers('site.section("Ope', site)["options"]) == {"Operations", "Additional operations"}
    assert "Lookup" in h.offers('site.find("h3", "', site)["options"]
    loop = h.offers('for row in table.rows:\n    row["', table)
    assert loop["trigger"] == "loop variable" and list(loop["options"]) == ["Publication", "h5-index", "h5-median"]
    assert list(h.offers("table.publication.nat", table)["options"])[0].startswith("nat")  # one column's values, as names
    assert h.offers('print("', table) is None and h.offers("x = 1", table) is None and h.offers("# table.", table) is None
    assert {t[0] for t in h.TRIGGERS} == {got["trigger"], "an argument's name", "inside a bracket", first["trigger"], second["trigger"], loop["trigger"]}


def test_a_call_that_is_not_there_offers_the_page_s_own_button(world):
    got = h.hook("site.press_4()\n", names(world, "s_drill"))
    assert got is None or 'click("Press 4"' in got.options
    got = h.hook("site.hide_menu()\n", names(world, "s_radix"))
    assert next(iter(h.few(got, "hide the menu")[0])).startswith('click("') and h.write_in("site.hide_menu()\n", got, 'click("hide"') == 'site.click("hide")\n'


def test_words_that_stand_elsewhere_are_offered_there(world):
    got = h.hook('page.section("Fredkin")', names(world, "trie"))
    assert got.what == "heading" and 'find("p", "Fredkin"' in got.options
    assert h.write_in('page.section("Fredkin")', got, 'find("p", "Fredkin"') == 'page.find("p", "Fredkin")'


def test_words_in_a_comment_or_a_plain_string_are_no_choice(world):
    ns = names(world, "scholar")
    assert h.hook('# table["zzz"]\nprint("zzz")', ns) is None


def test_right_answers_never_fire(world):
    """The planted arm is the wrong name put into the same cells: those must fire."""
    fired, planted, asked = [], 0, 0
    for i, (family, name, comment, _) in enumerate(sc.TASKS[:sc.THIRD]):
        ns = names(world, name)
        cell = sc.answer(i, "four") + "\n"
        if h.hook(cell, ns):
            fired.append((i, comment, h.hook(cell, ns).said))
        if ".rows" in cell:
            asked += 1
            planted += h.hook(cell.replace(".rows", ".rowz"), ns) is not None
    assert not fired, fired
    assert planted == asked > 10


class Typist:
    """A model that types a script, and after a choice goes on with the rest of its script for what now stands."""

    def __init__(self, text, scripts):
        self.text, self.scripts = text, scripts

    def tokenize(self, b, add_bos=True):
        return list(b)

    def create_completion(self, prompt, **_):
        cell = prompt[len(self.text):]
        for c in next(s for s in self.scripts if s.startswith(cell))[len(cell):]:
            yield {"choices": [{"text": c}]}


def test_the_loop_stops_at_the_miss_and_goes_on_from_the_choice(world):
    from domvec.analytics import fused_cells as fc
    ns = names(world, "scholar")
    wrong, mended = 'table["h5 medians"][:3]', 'table["h5-median"][0]'
    llm = Typist("T", [wrong, mended])
    cell, at = fc.advance(llm, "T", "", ns)
    assert cell == 'table["h5 medians"' and at.what == "column"
    options, near = h.few(at, "")
    pick = fc.choose("closest", None, {"task": 0, "chose": []}, options, near)
    assert fc.advance(llm, "T", h.write_in(cell, at, pick), ns) == (mended, None)
    assert h.write_in('page.find("td", "Sciences").', h.Choice(5, 26, "Sciences", "element"), 'find("th", "Science"') == 'page.find("th", "Science").'
    assert fc.advance(llm, "T", "", ns, look=False) == (wrong, None)  # planted: no hook, and the miss stands


def test_what_is_far_from_every_name_is_left_alone():
    from domvec.analytics import fused_cells as fc
    assert fc.choose("closest", None, {}, {'"Year"': ""}, 0.3) is None


def test_a_bare_name_says_what_can_be_used_in_few_words(world):
    """320, 1. At most 200 of the writing model's tokens on every page the tasks open; planted: no limit goes over."""
    from llama_cpp import Llama
    from domvec import models
    file = models.find(sc.MODELS["chat"])
    if file is None:
        pytest.skip("the writing model is not installed")
    llm = Llama(str(file), vocab_only=True, verbose=False)
    size = lambda x, **k: len(llm.tokenize(h.outline(x, **k).encode(), add_bos=False))
    long, free = 0, 0
    for name in sc.OPENINGS:
        ns = names(world, name)
        for k in ("page", "site", "table"):
            if isinstance(ns.get(k), (h._f.Tag, h._f._NamedBrowser)):
                long, free = max(long, size(ns[k])), max(free, size(ns[k], budget=10**6))
    assert 100 < long <= 200 < free
    table, page = names(world, "scholar")["table"], names(world, "trie")["page"]
    head = table._repr_markdown_().split("\n")[0]  # its own first row says it
    assert all(c in head for c in ("Publication", "h5-index", "h5-median"))
    assert page._repr_markdown_().startswith("*headings (1 h1, ") and "*fields: Search Wikipedia" in page._repr_markdown_()
    assert not page.find("p")._repr_markdown_().startswith("*headings")  # a part of a page is shown as itself


def test_looking_something_up_is_answered_and_an_answer_is_not(world):
    """320, 5. Planted: a cell's own result by name, and a call that acts, are no questions."""
    ns = names(world, "scholar")
    assert h.asked("table\n", ns) == "table\n100 rows; columns: Publication, h5-index, h5-median"
    told = h.asked("x = 1\nhelp(table)\n", ns)
    assert "columns: Publication" in told and "where(a column's name, the value to look for)  A table's rows that say so" in told and len(told) < 1200
    assert h.asked("help(table.where)", ns).startswith("where(a column's name, the value to look for)") and "Country=" in h.asked("help(table.where)", ns)
    assert h.asked("top = table.rows[:5]\ntop\n", ns) is None and h.asked("table.rows\n", ns) is None and h.asked("help(zzz)", ns) is None


def test_the_answer_goes_into_the_note_and_the_writing_goes_on(world, monkeypatch):
    from domvec.analytics import fused_cells as fc
    ns = names(world, "scholar")
    cell, got = fc.advance(Typist("T", ["help(table)\ntable.columns"]), "T", "", ns, look=False, ask=True)
    assert cell == "help(table)\n" and got.startswith("100 rows")
    assert fc.advance(Typist("T", ["help(table)\ntable.columns"]), "T", "", ns, look=False) == ("help(table)\ntable.columns", None)  # planted: not answered


def test_each_open_cell_keeps_its_own_browser(world):
    """Planted: without `its`, a cell is offered the links of whatever page was opened last."""
    from domvec.analytics import fused_cells as fc
    jobs = []
    for name in ("s_dinner", "s_numbers"):
        ns = names(world, name)
        jobs.append({"names": ns, "browser": (world.at, world.f.web._now)})
    first = lambda ns: h.hook('site.find("Search")', ns)
    assert "pioneerwoman" in fc.its(world, jobs[0])["site"].url and "iana" in fc.its(world, jobs[1])["site"].url
    assert first(fc.its(world, jobs[0])) is None
    fc.its(world, jobs[1])
    assert first(jobs[0]["names"]) is None  # a helper reads the address the browser itself kept
    assert "iana" in jobs[0]["names"]["site"].url  # planted: a cell that asks gets whatever was opened last


def test_the_last_test_is_run_once(tmp_path, monkeypatch):
    from domvec.analytics import fused_cells as fc
    monkeypatch.setattr(sc, "OUT", tmp_path / "soup_control")
    monkeypatch.setattr(sc, "DRESS", "parts")
    ran = []
    monkeypatch.setattr(fc, "run", lambda *a, **k: ran.append(a) or (_ for _ in ()).throw(RuntimeError("ran")))
    with pytest.raises(RuntimeError):  # planted: with no result there it runs
        fc.final("parts", "jev", range(sc.THIRD, sc.FOURTH))
    (tmp_path / "fused_cells").mkdir()
    (tmp_path / "fused_cells" / "final.json").write_text("{}")
    with pytest.raises(SystemExit):
        fc.final("parts", "jev", range(sc.THIRD, sc.FOURTH))
    assert len(ran) == 1


def test_where_offers_the_column_s_values_however_it_is_named(world):
    ns = names(world, "medical")
    column = ns["table"].columns[0]
    for cell in ('table.where("%s", "' % column, "table.where(%s='" % column if column.isidentifier() else 'table.where("%s", "' % column):
        got = h.offers(cell, ns)
        assert got["trigger"] == "second argument" and got["hint"] == "the value to look for" and list(got["options"])[0] in ns["table"][column][0].text, cell
    first = ns["table"][column][0].text
    assert h.hook('table.where("%s", "%s")' % (column, first), ns) is None  # planted: a value that is not there does fire
    miss = h.hook('table.where("%s", "%s")' % (column, first + " zzz"), ns)
    assert miss is not None and h.write_in('table.where("%s", "%s")' % (column, first + " zzz"), miss, next(iter(h.few(miss, first)[0]))) == 'table.where("%s", "%s")' % (column, first)


def test_a_comments_own_words_are_shown_where_they_stand(world):
    """321: read from the page alone, and never a count or an answer; planted: words the page does not have say nothing."""
    page, table, site = names(world, "zones")["page"], names(world, "medical")["table"], names(world, "s_radix")["site"]
    assert h.said_line("open the Release History", page) == '# "Release History": in a'
    assert h.said_line("open the Release History", page, as_code=True) == '# page.open("Release History")'
    assert h.said_line("the heading Release History", page) .startswith('# "Release History": in h3; page.section("Release History") has ')  # the kind it asks for comes first
    assert h.said("journals whose specialty is Oncology", table)["specialty"] == [("column", "Specialty")]
    assert h.said_line("search wikipedia for tries", site, "site", True).startswith('# site.fill("Search Wikipedia", ...)')
    assert h.said("type trie in the search box", site) == {} and h.said("open the page about Trie", site)  # what is to be typed is not a place
    for comment in ("the paragraphs", "the text about zzyzx", "how many links are there?"):
        assert h.said_line(comment, page) == ""


def test_a_fact_over_the_cell_leaves_the_cursor_to_the_model():
    from domvec.analytics.fused_cells import placed
    at_cursor, over = (placed("", "page", "Trie", "open Trie", '# "Trie": in a\n', where) for where in (False, True))
    assert over.endswith('Trie\n"Trie": in a\n\n```python\n# open Trie\n')
    assert at_cursor.endswith('# open Trie\n# "Trie": in a\n')  # planted: the place the model copied from
    assert placed("", "page", "Trie", "open Trie", "", True) == placed("", "page", "Trie", "open Trie", "")


def test_the_comment_orders_the_list_and_each_option_says_its_purpose(world):
    """324, 3. Planted: without the comment, the page's own order; a slider or a tick-box under `fill` would be here twice over."""
    table, site = names(world, "scholar"), names(world, "s_radix")
    first = lambda cell, ns: next(iter(h.offers(cell, ns)["options"]))
    assert first('# the h5-median of each publication\n[row["', table) == "h5-median" and first('[row["', table) == "Publication"
    assert h.offers('site.fill("', site)["options"]["Search Wikipedia"] == "a search box, text"
    assert not [w for w in h.offers('site.fill("', site)["options"] if "[alt-" in w]  # the same box, said again with its shortcut
    after_dot = h.offers("# the lookup section\nsite.", site)["options"]
    assert next(iter(after_dot)) == "lookup" and {"find(", "section(", "open("} <= set(after_dot)
    tags = h.offers('site.find("', site)["options"]
    assert tags["p"].endswith("of them: a paragraph") and "script" not in tags


def test_what_is_ticked_or_slid_is_pressed_not_typed_into(world):
    line = lambda cls, text: {"text": text, "cls": cls, "control": True, "key": ""}
    page = type("P", (), {"_own": {"/a": [line("field", "[ ] Email address"), line("choice", "[ ] Country"), line("check", "[ ] Remember me"), line("slider", "[ ] Serves 4")]}})()
    assert h._labels(page, True) == {"Email address": "a field, an email address", "Country": "a list to pick from"}
    assert h._labels(page, False) == {"Remember me": "a box to tick", "Serves 4": "a slider"}


def test_a_helper_never_asks_the_app(monkeypatch):
    """324, 3: the app answers only while a cell runs; each question from a helper waited 20 s and the list came too late.
    Planted: outside a helper the same browser does ask."""
    f, asked = h._f, []
    monkeypatch.setattr(f, "_domvec_live", lambda ask, timeout=20, browser=None: asked.append(ask) or {"ok": True, "url": "https://x.test/"})
    monkeypatch.setattr(f, "_domvec_get", lambda path, missing=None: {"chunks": {"c": ["/html/body/h2"]}} if path.startswith("/page_map") else
                        {"lines": [{"text": "## Opening hours", "key": "https://x.test/|/html/body/h2|a|text", "control": False}]})
    site = f._NamedBrowser("", "site")
    site._at = "https://x.test/"
    assert "opening_hours" in h.offers("site.", {"site": site})["options"] and h.offers('x = site.page\nx.section("', {"site": site})["options"]
    assert asked == []
    site.page
    assert len(asked) == 1 and asked[0]["look"]


LIBRARIES = [  # 324 b: any library, tool or thing; the cell, what is not there, one that must be among the few
    ("import statistics\nstatistics.avg([1, 2])\n", "avg", "mean("),
    ("import json\njson.parse('x')\n", "parse", "loads("),
    ("from pathlib import Path\np = Path('x')\np.readtext()\n", "readtext", "read_text("),
    ("import re\nm = re.search('a', 'b')\nm.grup(1)\n", "grup", "group("),
    ('plain["titel"]\n', "titel", '"title"'),
    ("some.push(1)\n", "push", "append("),
    ("sorted(some, reversed=True)\n", "reversed=", "reverse="),
]


@pytest.mark.parametrize("cell,said,one", LIBRARIES)
def test_the_same_rule_holds_for_any_library(monkeypatch, cell, said, one):
    ns = {"plain": {"title": 1, "year": 2}, "some": [3, 1]}
    got = h.hook(cell, ns)
    assert got.said == said and one in got.options and all(got.options.values())
    assert h.hook(cell.replace(said, one.rstrip("(").strip('"')), ns) is None  # the right one never fires
    for part in ("_library", "_arguments"):  # planted: the editor's engine and the keys taken away, nothing is offered
        monkeypatch.setattr(h, part, lambda *a: {})
    monkeypatch.setattr(h, "_keys", lambda on: [])
    assert h.hook(cell, ns) is None


def test_the_person_and_the_model_get_one_list_for_a_library_too():
    cell = "import statistics\nstatistics.me"
    assert set(h.offers(cell, {})["options"]) <= set(h.hook("import statistics\nstatistics.me()\n", {}).options)
    assert "median(" in h.offers(cell, {})["options"] and h.offers("nobody.knows", {}) is None


def test_an_empty_answer_says_what_was_looked_through():
    ns = {"papers": ["https://arxiv.org/abs/2602.06964", "https://arxiv.org/abs/2604.19018"], "none": []}
    said = h.nothing('hits = [p for p in papers if "generative" in p.lower()]\nhits', ns)
    assert said == "None of the 2 in `papers` fits `'generative' in p.lower()`. The first is: https://arxiv.org/abs/2602.06964"
    assert h.nothing("[x for x in none]", ns) == "Nothing to look through: `none` is empty."
    assert h.nothing("none", ns) is None and h.nothing("[p for p in papers]", ns) is None  # planted: no filter, nothing to tell


def test_looking_asks_nothing_of_the_app(monkeypatch):
    """2026-12-27: an ask of the default `browser` got past the guard: the app answers only while a cell runs, and each look waited 20 s."""
    import importlib.util
    spec = importlib.util.spec_from_file_location("fence_api_alone", h._f.__file__)  # its own copy: the saved world above answers for the app
    f = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(f)
    asked = []

    def out(to, *a, **k):
        asked.append(to.full_url)
        raise OSError("no app")
    monkeypatch.setattr(f._ur, "urlopen", out)
    f.BASE, f.STILL[0] = "http://x.test", True
    with pytest.raises(RuntimeError):
        f._domvec_live({"look": True})
    assert not asked
    f.STILL[0] = False  # planted: while a cell runs the same ask goes out
    with pytest.raises(OSError):
        f._domvec_live({"look": True})
    assert asked == ["http://x.test/live_ask"]


def test_a_model_and_a_notebook_are_picked_from_what_is_there():
    class Models:
        def cards(self): return [{"name": "Qwen2.5-Coder-1.5B.Q4_K_M", "kind": "line"}]
        def find(self, q): return [c for c in self.cards() if q.lower() in c["name"].lower()]
        def load(self, name): return name

    class Notes:
        def pages(self, contains=""): return ["research/Journals and Publications.md"]
        def open(self, title): return title
    names = {"model": Models(), "ego": Notes()}
    miss = h.hook('coder = model.load("Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF")\n', names)
    assert miss.what == "model" and '"Qwen2.5-Coder-1.5B"' in miss.options and '"jev"' in miss.options
    assert h.hook('coder = model.load("qwen2.5-coder")\n', names) is None  # planted the other way: what is there asks nothing
    assert '"Journals and Publications"' in h.hook('ego.open("journals list")\n', names).options
    assert h.offers('ego.open("', names)["options"] == {"Journals and Publications": "a notebook of yours"}


def test_another_notebooks_names_are_picked_from_the_ones_it_has(monkeypatch):
    from domvec import fence_api as f
    asked = []
    monkeypatch.setattr(f._Notebook, "_ask", lambda self, name="", call=None: asked.append(name) or {"note": "research/Journals.md", "names": ["index", "places"]})

    class Notes:
        def open(self, title): return f._Notebook(title)
        def pages(self, contains=""): return ["research/Journals.md"]
    names = {"ego": Notes()}
    cell = 'there = ego.open("Journals")\n'
    assert list(h.offers(cell + "there.", names)["options"]) == ["index", "places"]
    miss = h.hook('rows = ego.open("Journals").papers\n', names)
    assert (miss.said, list(miss.options)) == ("papers", ["index", "places"])
    assert h.hook('rows = ego.open("Journals").index\n', names) is None     # planted the other way: it is there
    assert set(asked) == {""}                                               # its names are read, none of them is run for


def test_a_key_of_rows_gone_through_in_a_list_is_picked():
    venues = {"venues": [{"Journal": "Nature", "Website": "https://nature.com"}]}
    for line in ('[row["Name"] for row in venues]', '", ".join(row["Name"] for row in venues if row["Website"])', '{row["Name"]: 1 for row in venues}'):
        miss = h.hook(line + "\n", venues)
        assert miss.said == "Name" and list(miss.options) == ['"Journal"', '"Website"'], line
    assert h.hook('[row["Journal"] for row in venues]\n', venues) is None
    assert h.hook('[row["Name"] for row in unknown]\n', venues) is None


def test_an_ending_after_a_dot_stands_around_the_value(world):
    rows, cities, word = [1, 2], {"Lima": 1}, "x"
    names = {"rows": rows, "cities": cities, "word": word}
    ends = lambda cell: {k: e[0] for k, e in ((h.offers(cell, names) or {}).get("endings") or {}).items()}
    assert ends("rows.") == {"for": "for row in rows:\n    ", "each": "[row for row in rows]", "if": "if rows:\n    ", "len": "len(rows)", "print": "print(rows)"}
    assert ends("cities.f") == {"for": "for city in cities:\n    "}
    assert set(ends("n = rows.")) == {"each", "len", "print"}      # a line that has begun cannot turn into a loop
    assert set(ends("word.")) == {"if", "len", "print"}
    assert ends("gone.") == {} and ends("# rows.") == {}
    got = h.offers("rows.pr", names)
    assert (got["over"], got["many"], "print" in got["options"]) == (5, False, False)      # beside the list the model chooses from, not in it
    assert h.offers("rows.", names)["many"] and not h.offers("table.publication.", world.opened("scholar")[2])["many"]      # .nature / .science come before them


def test_a_box_of_names_and_values_says_its_names(world):
    names = world.opened("scibox")[2]
    table = names["table"]
    assert not any(table.columns) and '["Publisher"]' in h.outline(table) and "none" not in h.outline(table)      # it said "columns: none"
    assert table.publisher == table["Publisher"] and "Advancement" in table.publisher.text
    for cell, name in (("table.publi", "publisher"), ('table["Publi', "Publisher")):      # what is offered is there
        assert name in h.offers(cell, names)["options"]
    for name in table._row_names:
        assert table[name] is not None
    named = world.opened("scholar")[2]["table"]
    assert named._row_names == [] and "columns: Publication" in h.outline(named)      # a table with column names is as it was


def test_a_name_made_in_a_function_is_not_the_note_s(world):
    names = world.opened("trie")[2]
    assert h.value("page", "page.title\n", names) is names["page"]
    assert h.value("page", "def first(link):\n    page = soup(link)\n    page", names) is None      # it was read as the page open above
    assert h.hook('def first(link):\n    page = soup(link)\n    page.find_all("h6")\n', names) is None


def test_what_a_list_goes_through_may_stand_on_a_later_line():
    names = {"places": [{"Journal": "Nature", "Page": "x"}], "other": [{"Name": 1}]}
    miss = h.hook('index = [\n    {"Journal": p["Publication"]}\n    for p in places\n]\n', names)
    assert miss.said == "Publication" and list(miss.options) == ['"Journal"', '"Page"']
    assert h.hook('x = p["Publication"]\nfor p in places:\n    p\n', names) is None      # another line's loop, not these brackets'


@pytest.mark.parametrize("said, switches", [
    ("search the web for moths", "world=False, ego=False"), ("search only my own notes for moths", "world=False, web=False"),
    ("look in the pages already read for moths", "web=False, ego=False"), ("search my notes and the saved pages for moths", "web=False"),
    ("search for moths, not on the internet", "web=False"), ("search everywhere for moths", ""), ("find moths on this web page", ""), ("read the first page", ""),
    ("search the web, my notes and the pages already read", "")])
def test_the_places_a_comment_names_are_the_call_s_switches(said, switches):
    assert h.places(said) == switches


def test_another_notebook_s_name_is_reached_however_it_is_asked(world):
    names = dict(world.opened("trie")[2])
    miss = h.hook('nb = ego.open("Journals and Publications")\nnb.section("Index")\n', names)
    assert list(miss.options) == ["index"]
    assert "index" in h.hook('nb = ego.open("Journals and Publications")\nnb.papers\n', names).options
    assert h.hook('nb = ego.open("Journals and Publications")\nnb.index\n', names) is None


def test_an_element_beside_words_is_its_words(world):
    head = world.opened("trie")[2]["page"].find("h2")
    assert "One: " + head == "One: " + head.text and head + "!" == head.text + "!"
    assert sum(world.opened("scholar")[2]["table"].rows[0].find_all("td")[2:]) == 490 + 784      # and a number beside numbers


def test_a_heading_the_comment_names_says_what_stands_under_it(world):
    """328: told only "in h2", the small model asked find_all("h2") for the subheadings, and find_all("p") where there is none."""
    page = world.opened("lancet")[2]["page"]
    line = h.said_line("every subheading under the scientific controversies heading", page)
    assert 'in h2; page.section("Scientific controversies") has 7 h3, 13 p' in line
    assert page.section("Scientific controversies").find_all("h2") == []   # planted: what it wrote
    arxiv = world.opened("arxiv")[2]["page"]
    assert h.under(arxiv, "Submission history") == "words of its own, 1 a" and "Stratis" in arxiv.section("Submission history").text


def test_a_number_said_as_a_word_is_found_as_the_page_has_it(world):
    table = world.opened("botany")[2]["table"]
    assert h.said_line("the rows published four issues per year", table, "table") == '# "4 issues per year": in column "Publication Frequency"'
    assert "seventy" not in h.said_line("the rows published seventy issues per year", table, "table")


def test_an_outline_says_the_pages_own_links_before_its_menus(world):
    page = world.opened("trie")[2]["page"]
    links = next(l for l in h.outline(page).split("\n") if l.startswith("links"))
    assert "Tree (abstract data type)" in links and "Arabic" not in links   # planted: the first four were other languages' names for the page


def test_a_box_of_names_and_values_is_told_by_its_rows(world):
    """328: "tables: 9; columns: none" and "publisher: in th": asked for the publisher, the model counted rows and cells."""
    page = world.opened("reports")[2]["page"]
    assert "rows by name: Discipline, Language" in h.outline(page) and "[ 1 ]" not in h.outline(page)
    line = h.said_line("Get the publisher and the license from the table", page)
    assert 'page.find("table")["Publisher"]' in line and page.find("table")["Publisher"].text == "Nature Portfolio"
    assert "according to" not in h.said_line("what PubMed did, according to the third paragraph", page)


def test_the_third_paragraph_is_counted_for_the_writer(world):
    page = world.opened("reports")[2]["page"]
    assert '# the third paragraph: page.find_all("p")[2]' in h.said_line("what PubMed did in 2026, in the third paragraph", page)
    assert "find_all" not in h.said_line("the third paragraph under Reviewing policy", page)   # counted from its heading, not from the top
