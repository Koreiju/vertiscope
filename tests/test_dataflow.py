"""G-380: marimo-style dataflow over a note's cells (domvec/dataflow.py).

Every rule has a planted arm (the defect must be caught) beside its clean arm.
"""

from domvec import dataflow as df


def note(*cells: str) -> str:
    return "\n\n".join("```python\n%s\n```" % c for c in cells)


def kinds(g):
    return sorted(p.kind for p in g.problems)


def test_defs_and_refs_of_one_cell():
    d, r = df.python_defs_refs("import os\nfrom a import b as c\nx = y + 1\ndef f(): return z\nclass K: pass\nfor i in w: pass")
    assert d == {"os", "c", "x", "f", "K", "i"}
    assert r == {"y", "z", "w"}


def test_underscore_names_are_cell_local():
    d, r = df.python_defs_refs("_tmp = 3\nx = _tmp + _other")
    assert d == {"x"} and r == set()


def test_builtins_and_comprehension_vars_are_not_refs():
    d, r = df.python_defs_refs("n = len([i * k for i in xs])")
    assert d == {"n"} and r == {"k", "xs"}


def test_global_assigned_in_a_function_is_a_def():
    d, _ = df.python_defs_refs("def f():\n    global g\n    g = 1")
    assert "g" in d
    # planted near-miss: a global only READ in a function is a ref, not a def
    d2, r2 = df.python_defs_refs("def f():\n    return g")
    assert "g" not in d2 and "g" in r2


def test_a_cell_never_waits_for_one_below_it():
    """324 e: only below, never above."""
    g = df.graph(note("y = x * 2", "x = 1", "print(y)"))
    assert g.edges[0] == {2} and g.edges[1] == set()
    assert g.outside == {0: {"x"}} and g.problems == []


def test_running_a_cell_stales_its_descendants_transitively():
    g = df.graph(note("a = 1", "b = a + 1", "c = b + 1", "d = 5"))
    assert g.descendants(0) == [1, 2]
    assert g.descendants(3) == []      # planted near-miss: an unrelated cell stales nothing


def test_a_name_comes_from_the_nearest_cell_above():
    """324 e: two makers are no error; each reader has the one right above it."""
    g = df.graph(note("x = 1", "y = x", "x = 2", "z = x"))
    assert g.problems == [] and g.edges[0] == {1} and g.edges[2] == {3}


def test_a_cell_that_changes_a_name_reads_it_first():
    g = df.graph(note("x = 1", "x = x + 1", "x += 1", "print(x)"))
    assert g.edges[0] == {1} and g.edges[1] == {2} and g.edges[2] == {3}
    # planted near-misses: a name bound before it is read, a loop's own variable and a comprehension's need nothing from above
    d = df.graph(note("x = i = 0", "x = 5\nx = x + 1", "for i in [1]:\n    print(i)", "i = [i for i in range(3)]"))
    assert d.edges[0] == set()


QUESTIONS = "\n\n".join(["# Notes", "```python\npapers = 1\n```", "> **You** find papers", "```python\npapers = 2\n```",
                         "```python\nprint(papers)\n```", "<!-- nb-output -->\n# a heading in what it showed\n<!-- /nb-output -->",
                         "> **You** and now read them", "```python\nread = papers\n```", "# My own", "```python\nprint(papers)\n```"])


def test_what_a_question_makes_is_its_own():
    """324 e: "private to the question as in overridden for the local namespace, while still using and inheriting the previous"."""
    g = df.graph(QUESTIONS)
    assert [c.under for c in g.cells] == [(), ("find papers",), ("find papers",), ("find papers", "and now read them"), ()]
    assert g.edges[1] == {2, 3} and g.edges[0] == {4}
    # planted: without the question's line everything below reads the last maker
    flat = df.graph(QUESTIONS.replace("> **You** ", ""))
    assert flat.edges[1] == {2, 3, 4} and flat.edges[0] == set()


def test_a_change_in_place_is_seen():
    g = df.graph(note("xs = []", "xs.append(1)"))
    assert g.problems == [] and g.edges[0] == {1}
    assert g.cells[1].defs == {"xs"}   # marimo leaves it out; a called notebook then came back half filled (324 f)


def test_two_cells_that_read_each_other_are_no_cycle():
    g = df.graph(note("a = b", "b = a"))
    assert g.problems == [] and g.edges[0] == {1} and g.edges[1] == set()


def test_a_syntax_error_is_reported_on_its_cell_only():
    g = df.graph(note("a = 1", "b = (", "c = a"))
    assert kinds(g) == ["SyntaxError"] and g.problems[0].cells == [1]
    assert g.edges[0] == {2}


def test_outside_names_are_kept_apart_from_known_kernel_objects():
    g = df.graph(note("r = search('x')", "w = mystery"), known={"search"})
    assert g.outside == {1: {"mystery"}}


SLATE_NOTE = """intro prose

params
\tk\t8
\tq\t{query}

```python
query = "cats"
hits = search(query, k=params.k)
```
"""


def test_a_slate_tree_is_a_cell_and_names_flow_both_ways():
    g = df.graph(SLATE_NOTE, known={"search"})
    kinds_ = [c.kind for c in g.cells]
    assert kinds_ == ["slate", "python"]
    slate, py = g.cells
    assert slate.defs == {"params"} and slate.refs == {"query"}
    assert py.defs == {"query", "hits"} and "params" in py.refs
    # markdown reads `query` from code; code reads `params` from markdown: a cycle,
    # caught as marimo would catch it between two code cells
    assert kinds(g) == ["CycleError"]


def test_a_slate_ref_resolved_inside_the_tree_is_not_a_ref():
    text = "params\n\tk\t8\n\tm\t{k}\n"
    g = df.graph(text)
    assert g.cells[0].refs == set() and g.problems == []


def test_graph_json_round_trips_the_shape():
    j = df.graph(note("a = 1", "b = a")).to_json()
    assert j["edges"] == {"0": [1]}
    assert j["cells"][1]["refs"] == ["a"]


def test_a_thing_changed_in_place_is_made_again_where_it_is_changed():
    """The journals' rows were filled in by a later cell; asked for by another notebook, that cell was left out (324 f)."""
    f = df.python_defs_refs
    for change in ('d["a"] = 1', "d.a = 1", "d.append(1)", "del d['a']", "for row in d:\n    row['a'] = 1", "for k, row in enumerate(d):\n    row['a'] = 1",
                   "for v in d.values():\n    v.append(1)", 'd["x"].update({})'):
        assert "d" in f(change)[0] and "d" in f(change)[1], change
    for only_read in ("print(d['a'])", "e = d.a", "for row in d:\n    print(row)", "e = []\nfor row in d:\n    e.append(row)", "def g():\n    d['a'] = 1"):
        assert "d" not in f(only_read)[0], only_read
    F = "```"
    note = "\n".join([F + "python", "places = [{}]", F, "", F + "python", "for p in places:", "    p['a'] = 1", F, "", F + "python", "index = [p['a'] for p in places]", F, ""])
    from domvec.dataflow import needed, place
    assert [c.index for c in needed(note, place(note, 9)["key"])] == [0, 1, 2]


def test_a_missing_name_says_which_cell_makes_it():
    from domvec.dataflow import unmade
    F = "```"
    note = "\n".join([F + "python", "a = 1", F, "", F + "python", "b = a + c", F, "", F + "python", "c = 2", F, ""])
    assert unmade(note, 4, "a") == "a is made by the cell above on line 1, which has not run or was stopped: play that one first"
    assert unmade(note, 4, "c") == "c is made by a cell further down, on line 9: a name comes from above"
    assert unmade(note, 4, "zebra") is None
