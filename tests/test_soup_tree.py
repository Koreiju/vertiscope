"""280: a captured page reads as a BeautifulSoup tree built from trie addresses."""
import domvec.fence_api as f

U = "https://x.test/r"
LINES = {
    "c1": [{"text": "# Cookies", "key": U + "|/html/body/h1|a|text", "control": False},
           {"text": "[More recipes](/recipes/more)", "key": U + "|/html/body/ul/li[1]/a|b|link", "control": True}],
    "c2": [{"text": "2 cups flour", "key": U + "|/html/body/ul/li[2]|c|text", "control": False},
           {"text": "( Search )", "key": U + "|/html/body/form/button|d|button", "control": True}],
}


def fake_get(path, missing=None):
    if path.startswith("/page_map"):
        return {"chunks": {k: [] for k in LINES}}
    return {"lines": LINES[path.rsplit("/", 1)[-1]], "xpath": "/html/body/ul"}


def test_tree_find_attrs_and_act(monkeypatch):
    monkeypatch.setattr(f, "_domvec_get", fake_get)
    acts = []
    monkeypatch.setattr(f, "_domvec_live", lambda ask, timeout=20: acts.append(ask) or {"ok": True})
    p = f.Page(U)
    assert p.find("h1").text == "Cookies"
    a = p.find("a", href="recipes")
    assert a["href"] == "https://x.test/recipes/more" and a.text == "More recipes"
    ul = p.find("ul")
    assert [c.name for c in ul.children] == ["li", "li"] and "2 cups flour" in ul.text
    assert a.parent.name == "li" and a.parent.parent is ul
    p.find("form").click()  # acts on the first control under the form
    assert acts[-1]["act"]["address"].endswith("/html/body/form/button|d|button")


def test_planted_flat_addresses_lose_the_tree(monkeypatch):
    flat = {k: [dict(l, key=U + "|/html|z") for l in v] for k, v in LINES.items()}
    monkeypatch.setattr(f, "_domvec_get", lambda path, missing=None: {"chunks": {k: [] for k in flat}} if path.startswith("/page_map") else {"lines": flat[path.rsplit("/", 1)[-1]]})
    assert f.Page(U).find("ul") is None


import os, pytest


@pytest.mark.skipif(not os.environ.get("DOMVEC_LIVE"), reason="live sidecar")
def test_live_recipe_page_reads_as_soup():
    f.connect("http://localhost:8797")
    url = next(u for u in f.pages() if "/recipes/" in u)
    p = f.Page(url)
    print(p, p.title, p.find_all("h2")[:5], p.find_all("a", limit=3), p.search("ingredients", k=2))
    assert p.title and p.find_all("a") and p.find("body") is not None
