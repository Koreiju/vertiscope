"""272: `world` and `ego` kernel objects, each searching its own side."""
import domvec.fence_api as fa


def test_world_and_ego_search_their_own_side(monkeypatch):
    seen = []

    class DB:
        def search(self, q, k, where):
            seen.append(where)
            return [{"cid": where}]
    monkeypatch.setattr(fa, "Database", DB(), raising=False)
    monkeypatch.setattr(fa, "_domvec_get", lambda path, missing=None: missing)
    assert fa.world.search("x")[0]["cid"] == "pages" and fa.ego.search("x")[0]["cid"] == "ego"
    assert seen == ["pages", "ego"]   # 312 e: the saved web alone, not the app's own tool pages


def test_pages_split_and_ego_still_callable(monkeypatch):
    monkeypatch.setattr(fa, "pages", lambda contains="": ["https://a.com/", "vault://n.md", "code://x.py"])
    monkeypatch.setattr(fa, "_domvec_get", lambda path, missing=None: {"notes": 3} if path == "/ego" else None)
    assert fa.world.pages() == ["https://a.com/"] and fa.ego.pages() == ["vault://n.md", "code://x.py"]
    assert fa.ego() == {"notes": 3} and fa.world() == {"pages": 1}
    assert "world" in fa.EXPORTS and "ego" in fa.EXPORTS


def test_273_sections_clean_and_titled():
    got = fa.page_sections(["# Cherry Snowballs", "## Sign up", "x", "## Ingredients", "- 1-1/2 cups butter",
                            "![img](u)", "[ ] 0.5", "1/2x", "## Directions", "1. Mix."], ("ingredient", "direction"))
    assert got == {"title": "Cherry Snowballs", "ingredient": ["1-1/2 cups butter"], "direction": ["Mix."]}


def test_273_open_at_most_and_remembers(monkeypatch):
    fa._OPENED.clear()
    went = []
    b = fa._GymBrowser("http://x")
    monkeypatch.setattr(fa, "pages", lambda contains="": ["held"])
    # open() reads Browser.url for a bot check (2026-12-18); unbound until connect(), so give it a page
    monkeypatch.setattr(fa, "WebBrowser", type("W", (), {"url": "https://ok.test/"}), raising=False)
    monkeypatch.setattr(b, "go", lambda u: went.append(u) or ({"ok": False} if u == "c" else {"ok": True}))
    assert b.open(["a", "b", "c", "d"], at_most=3) == ["c", "d"] and went == ["a", "b", "c"]   # c failed: still waiting
    assert b.open(["a", "b", "c", "d"], at_most=2) == ["c"] and went[-2:] == ["c", "d"]
    assert b.open(["held"]) == [] and "held" not in went          # already in the store: not re-scanned
