"""The fence API: what a note's python cell can call (G-279, G-457; 253).

A plain module, imported by the kernel's two-line boot
(`kernel_objects.boot`): `connect(base)` binds it to the sidecar at `base`
and returns the names a cell sees (`Database`, `WebBrowser`, `Search`,
`Terminal`, `Agent`, `search`, `browse`, `create`, `link`, ...); `gym()` adds
`Browser` and `Tools`. It was a %-formatted string exec'd before every cell,
so nothing could import, lint or test it, and a `%` in it had to be doubled.

A cell's own globals are the kernel's `__main__`; `_domvec_note` is read
from there. Everything reads and writes through the sidecar's routes -- the
patricia trie is reached by address (`resolve`, `chunk`, `Browser.chunks`),
never held here.
"""
import __main__
from domvec.address import page_order

BASE = ""

from itertools import zip_longest as _zip_longest
import json as _json, time as _time, urllib.error as _ue, urllib.parse as _up, urllib.request as _ur

class _Database:
    """Database (read-only): search(query, k=5) and cypher(query) over this workspace."""

    def __init__(self, base):
        self._base = base

    def search(self, query, k=5, where=""):
        """Ranked chunks from the store.

        Ranked chunks from the store: [{cid, url, text, score}]."""
        url = self._base + "/search?q=" + _up.quote(str(query)) + "&k=" + str(int(k))
        if where:
            url += "&where=" + _up.quote(str(where))
        with _ur.urlopen(url, timeout=120) as r:
            got = _json.load(r)
        return [{"cid": h.get("cid"), "url": h.get("url"), "text": h.get("preview") or "", "score": h.get("score") or 0}
                for h in (got.get("hits") or [])]

    def cypher(self, query):
        """Read-only query of the graph.

        A read-only Cypher query over the store; writes are refused."""
        req = _ur.Request(self._base + "/cypher", data=_json.dumps({"query": str(query)}).encode(),
                          headers={"content-type": "application/json"})
        try:
            with _ur.urlopen(req, timeout=120) as r:
                got = _json.load(r)
        except _ue.HTTPError as e:              # the route's refusal, said in words
            got = _json.loads(e.read() or b"{}") or {"error": str(e)}
        if got.get("error"):
            raise RuntimeError(got["error"])
        return got.get("rows") or []

    def __repr__(self):
        return "Database(search, cypher) at " + self._base


_domvec_asks = []

PLANT_WEB_LAST = [False]

def search(query, world=True, web=True, ego=True, k=8):
    """Search everything, as page elements.

    One list from three places: `world`, the pages already read; `web`, the internet; `ego`, your notes. `web=False` (or
    the others) leaves one out. What is held is ranked together; held passages and web results take turns, best first.
    Each is an element of its page: r.text, r.md, r.find("a"), r["url"]; `soup(r)` reads the whole page or note."""
    # a saved page of search results gives way to the fresh ones, and stands in for them where the web is left out
    held = {h["cid"]: h for on, where in ((world, "pages"), (ego, "ego")) if on for h in Database.search(query, k, where)
            if not (web and _up.urlparse(str(h["url"])).netloc.endswith("duckduckgo.com"))}
    held = [_passage(h) for h in sorted(held.values(), key=lambda h: -h.get("score", 0))[:int(k)]]
    beyond = []
    if web and not STILL[0]:   # only looked at while a cell is written: the browser stays where it is
        try:
            beyond = _World().web(query, k)
        except Exception as e:
            if not held:
                raise
            print("the web was not searched: %s" % e)
    have = {_url(r) for r in held}
    beyond = [r for r in beyond if _url(r) not in have]
    if PLANT_WEB_LAST[0]:
        return (held + beyond)[:int(k)]
    return [r for pair in _zip_longest(held, beyond) for r in pair if r is not None][:int(k)]

def _domvec_drain_asks():
    got = list(_domvec_asks)
    _domvec_asks.clear()
    return _json.dumps(got)

# The editor's own calls (G-386; PLUGIN_GOAL 172 [3]; mortegon §3A.7: the
# agent authors with the user's primitives, "the cards are the API"). Each
# records an ASK; the plugin carries it out on the plane when the cell ends,
# by the same methods the gestures use -- the kernel never writes a card.

def create(name, body="", kind="slate"):
    """Add a card to the plane.

    Add a card to the plane: a slate (one typed row) or a notebook (a python cell)."""
    _domvec_asks.append({"create": {"name": str(name), "body": str(body), "kind": str(kind)}})
    return {"asked": "create", "name": str(name), "pending": True}

def link(a, b):
    """Join two cards.

    Join two cards by an undirected link, as dragging one onto the other does."""
    _domvec_asks.append({"link": [str(a), str(b)]})
    return {"asked": "link", "cards": [str(a), str(b)], "pending": True}

def invoke(name):
    """Run a card's cells in order.

    Run a card's cells in order, each lit as the run reaches it."""
    _domvec_asks.append({"invoke": str(name)})
    return {"asked": "invoke", "name": str(name), "pending": True}

def commit(name, *members):
    """Keep cards as one group.

    Keep a subgraph as one card that links each of its members."""
    _domvec_asks.append({"commit": {"name": str(name), "members": [str(m) for m in members]}})
    return {"asked": "commit", "name": str(name), "members": len(members), "pending": True}

def review(name, question):
    """Ask the reader about a card.

    Ask the reader about a card before going on: the question is written onto it."""
    _domvec_asks.append({"review": [str(name), str(question)]})
    return {"asked": "review", "name": str(name), "pending": True}

# The toolspaces' calls (G-376, G-377; COMPUTATION_GRAPH_EDITOR_SPEC §8).
# READS go to the sidecar's own routes, as `Database` does; calls that
# change the world in place are ASKS the plugin carries out when the cell
# ends, and each returns a value naming what it asked (G-380: invisible to
# name dataflow otherwise).

def _domvec_live(ask, timeout=20, browser=None):
    """253: an ask carried out NOW, while this cell runs -- the cell waits for what the app did, in `browser`
    when it is a named one (312 e).
    Set `_DOMVEC_ASKS_AFTER = True` for the old routing: queued, carried out when the cell ends."""
    if STILL[0]:
        raise RuntimeError("only looking: nothing is asked of the app")
    if isinstance(browser, _NamedBrowser):
        return browser._live(ask, timeout)
    if vars(__main__).get("_DOMVEC_ASKS_AFTER"):
        _domvec_asks.append(ask)
        return {"asked": ask, "pending": True}
    req = _ur.Request(BASE + "/live_ask", data=_json.dumps({"ask": ask, "timeout": timeout,
                                                                 "note": vars(__main__).get("_domvec_note") or ""}).encode(),
                      headers={"content-type": "application/json"})
    with _ur.urlopen(req, timeout=timeout + 5) as r:
        return _json.load(r) or {}

def _domvec_get(path, missing=None):
    try:
        with _ur.urlopen(BASE + path, timeout=120) as r:
            return _json.load(r)
    except _ue.HTTPError as e:
        if e.code == 404:
            return missing
        raise

def similar(cid, k=8):
    """Nearest neighbours of a chunk.

    A chunk's nearest neighbours in the store: [{cid, url, text}]."""
    got = _domvec_get("/search?ref=" + _up.quote(str(cid), safe="") + "&k=" + str(int(k))) or {}
    return [{"cid": h.get("cid"), "url": h.get("url"), "text": h.get("preview") or ""}
            for h in (got.get("hits") or []) if h.get("cid") != cid]

def chunk(cid):
    """One chunk and its lines.

    A chunk's markdown, each line with its trie address: {cid, url, lines: [{text, key}]}."""
    got = _domvec_get("/chunk/" + _up.quote(str(cid), safe=""))
    if got is None:
        return None
    return {"cid": got.get("cid"), "url": got.get("url"),
            "lines": [{"text": l.get("text") or "", "key": l.get("key") or "", **({"control": l["control"]} if l.get("control") else {})}
                      for l in (got.get("lines") or [])]}

def page_form(cid):
    """A chunk's saved page form.

    The saved page form of a chunk (its snapshot), or None."""
    return _domvec_get("/snapshot/" + _up.quote(str(cid), safe=""))

def resolve(url, xpath):
    """The chunk at an address.

    The chunk that draws an address on a page."""
    return _domvec_get("/resolve?url=" + _up.quote(str(url), safe="") + "&xpath=" + _up.quote(str(xpath), safe=""))

def pages(contains=""):
    """Page addresses in the store.

    The page urls the store holds, optionally those containing a string."""
    got = _domvec_get("/pages" + ("?contains=" + _up.quote(str(contains), safe="") if contains else "")) or {}
    return list(got.get("urls") or [])

_OPENED = set()
_NOISE = r"^(?:!\[|\[[ x]\]|\[[^\]]*\]\([^)]*\)$|[A-Z ]{6,}$|[0-9/.]+x$)"


def page_sections(lines, names):
    """Title and lines under headings.

    The pure part of `world.sections`: title (first `# ` heading) plus, per name, the
    lines under headings matching it (case-insensitive), cleaned."""
    import re as _r
    out, at = {"title": ""}, None
    out.update({n: [] for n in names})
    for t in lines:
        t = t.strip()
        h = _r.match(r"^#+\s*(.*)", t)
        if h:
            if t.startswith("# ") and not out["title"]:
                out["title"] = h.group(1).strip()
            at = next((n for n in names if _r.search(n, h.group(1), _r.I)), None)
        elif at and t and not _r.match(_NOISE, t):
            out[at].append(_r.sub(r"^(?:[-*]|\d+[.)])\s+", "", t))
    return out


def _menu(name, obj):
    """What a bare name shows: its calls, one a line, each with its few words."""
    import inspect
    bare = lambda fn: inspect.signature(fn).replace(return_annotation=inspect.Signature.empty)
    calls = {n: fn for c in reversed(type(obj).__mro__) for n, fn in vars(c).items()
             if inspect.isfunction(fn) and fn.__doc__ and not n.startswith("_")}
    return "\n".join("%s.%s(%s  # %s" % (name, n, _gym_re.sub(r"^\(self(, )?", "", str(bare(fn))), fn.__doc__.split("\n")[0].rstrip("."))
                     for n, fn in calls.items())


class _Scope:
    """272: one side of the map, with its own search. Steps of 1-5 lines: each call does one job a small model can
    name (273), and is on the side it belongs to (316)."""

    def search(self, query, k=8):
        """Ranked passages, as page elements.

        Passages from this side, best first. Each is the element of its page that holds it: r.text, r.md,
        r.find("a"), and r["url"], r["cid"]. `soup(r)` reads its whole page."""
        return [_passage(h) for h in Database.search(query, k, "pages" if self.where == "web" else self.where)]

    def chunk(self, cid):
        """One chunk and its lines."""
        return chunk(cid)

    def similar(self, cid, k=8):
        """Nearest neighbours of a chunk."""
        return similar(cid, k)

    def attach(self, cid):
        """Tag a chunk into the ego.

        Tag a chunk into the ego (from either side)."""
        return attach(cid)

    def __repr__(self):
        return _menu("ego" if self.where == "ego" else "world", self)


class _World(_Scope):
    """world: the web pages already read, and the web beyond them."""

    where = "web"
    note = lambda self, *a, **k: ego.note(*a, **k)  # 316: saving is the ego's; notebooks written before go on working

    def web(self, query, k=5):
        """Search results, as page elements.

        The web's results for a query: the browser cell opens the search page (full scan), and each
        result is the element of that page that holds it. r["href"] is where it leads, r.find("h2").text
        its title, r.md its markdown. `browser.open`, `soup` and the calls here take one as an address."""
        page = "https://html.duckduckgo.com/html/?q=" + _up.quote_plus(str(query))
        Browser.go(page)
        out = {}
        for a in Page(page).find_all("a"):
            u = a.attrs.get("href") or ""
            if u.startswith("http") and u not in out and not _up.urlparse(u).netloc.endswith("duckduckgo.com"):
                out[u] = _whole(a)
        return list(out.values())[:int(k)]

    def links(self, url, like="", offsite=False):
        """Links listed on a read page.

        The `a` elements of a captured page or notebook that lead elsewhere on its own site, or with
        `offsite=True` to other sites, optionally matching a regex. One per address."""
        url = _url(url)
        host, out = _up.urlparse(url).netloc, {}
        for a in Page(url).find_all("a"):
            u = (a.attrs.get("href") or "").split("#")[0]
            at = _up.urlparse(u)
            if at.scheme in ("http", "https") and (at.netloc != host) == bool(offsite) and u != url \
                    and (not like or _gym_re.search(like, u, _gym_re.I)) and (u not in out or not out[u].text):
                out[u] = a  # a logo and a name often lead to one place: the one with words stands for it
        return list(out.values())

    def sections(self, url, *names):
        """Lines under the headings you name.

        A captured page's title and the lines under headings matching each name:
        sections(url, "ingredient", "method") -> {"title", "ingredient": [...], "method": [...]}.
        Images, checkboxes, bare links and scaler buttons are dropped; list markers are
        stripped but quantities ("1-1/2 cups") are kept."""
        return page_sections([t for c in Browser.chunks(_url(url)) for t in (c.md or "").splitlines()], names)

    def pages(self, contains=""):
        """Addresses of the pages read."""
        return [u for u in pages(contains) if not u.startswith(("vault://", "code://"))]

    def __call__(self):
        return {"pages": len(self.pages())}


class _Notebook:
    """Another notebook, whose names are read with a dot."""

    def __init__(self, title):
        self._title = str(title)
        got = self._ask()
        self._note, self._names, self._calls = got["note"], got["names"], got.get("calls") or {}   # its functions, each with what it takes

    _seen = {}   # title: when, and the names it had: a cell being written looks at each word, and asks once

    def _ask(self, name="", call=None):
        if STILL[0]:   # only looked at: which names it has is read from its text, nothing there runs
            if name:
                raise AttributeError(name)
            when, had = self._seen.get(self._title, (0, None))
            if _time.time() - when < 10:
                return had
        root = getattr(getattr(__main__, "Vault", None), "root", "")
        req = _ur.Request(BASE + "/notebook", data=_json.dumps({"root": str(root), "title": self._title, "name": name, "call": call,
                                                               "by": vars(__main__).get("_domvec_note") or ""}).encode(),
                          headers={"Content-Type": "application/json"})
        got = _json.load(_ur.urlopen(req, timeout=600))
        if got.get("error"):
            raise NameError(got["error"])
        if not name:
            self._seen[self._title] = (_time.time(), got)
        return got

    def _take(self, name, call=None):
        got = self._ask(name, call)
        if got.get("calls"):
            def there(*a, **k):
                return self._take(name, _packed((a, k)))
            there.__name__, there.__doc__ = name, got.get("doc")
            return there
        return _unpacked(got["value"])

    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)
        return self._take(name)

    def __dir__(self):
        return self._names

    def __repr__(self):
        return "%s: %s" % (self._note, ", ".join(self._names) or "nothing yet")


def _packed(x):
    import base64
    import pickle
    return base64.b64encode(pickle.dumps(x)).decode("ascii")


def _unpacked(s):
    import base64
    import pickle
    return pickle.loads(base64.b64decode(s))


def _give(key, name, call=None):
    """What a cell of this notebook made, for another one (324 e): the value as it is, or that it is called, or what the call gave."""
    x = _MADE[key][1][name]
    if callable(x) and getattr(x, "__module__", "") == "__main__":
        if call is None:
            return {"calls": True, "doc": x.__doc__}
        a, k = _unpacked(call)
        x = x(*a, **k)
    try:
        return {"value": _packed(x)}
    except Exception:
        raise TypeError("`%s` is a %s, which cannot leave its notebook" % (name, type(x).__name__)) from None


class _Ego(_Scope):
    """ego: the reader's own notes and cells, and the passages tagged into them. `ego()` is its record."""

    where = "ego"

    def pages(self, contains=""):
        """Paths of your notes.

        Every note in the vault, or those whose path contains a string, else all of its words. `soup(path)` reads one. The
        saved texts of web pages (domvec/chunks) belong to the world and are left out."""
        said, words = str(contains).lower(), _gym_re.findall(r"\w{3,}", str(contains).lower())
        return [p for p in __main__.Vault.glob("*.md") if (said in p.lower() or words and all(w in p.lower() for w in words))
                and not p.startswith("domvec/chunks/") and "/." not in "/" + p]

    def note(self, path, title, **fields):
        """Save results as a notebook.

        ego.note("research/venues.md", "Venues", rows=rows): its title, each field as it shows (rows as a table, a model as its
        card), and one cell that gives the fields their names again, so that another notebook can read them; a model's runs its
        example. Run again it is written again; one you have edited since is left alone."""
        import hashlib
        a_model = lambda v: hasattr(v, "said") and hasattr(v, "card")
        code = lambda k, v: "%s = %s%s" % (k, v.said, "\nexample = %s%s\nexample" % (k, v.example) if v.example and v.role else "") if a_model(v) else (
            "%s = %s" % (k, repr(_json.loads(_json.dumps(v, default=_kept)))))
        path = str(path).lstrip("/")
        path += "" if path.endswith(".md") else ".md"
        shown = ["## %s\n\n%s" % (k.replace("_", " ").capitalize(), md) for k, md in ((k, v._repr_markdown_() if a_model(v) else _as_md(v)) for k, v in fields.items()) if md]
        cell = "\n".join(code(k, v) for k, v in sorted(fields.items(), key=lambda f: a_model(f[1])))   # an example's answer shows last
        text = "\n\n".join(["# %s" % title, *shown, "```python\n%s\n```" % cell]) + "\n"
        mark = lambda t: "<!-- written by a cell %s -->\n" % hashlib.sha1(t.encode("utf-8")).hexdigest()[:12]
        try:
            old = __main__.Vault.read("/" + path)
        except FileNotFoundError:
            old = None
        if old is not None:
            was, _, end = old.replace("\r\n", "\n").rpartition("<!-- written by a cell ")
            if not was or mark(was) != "<!-- written by a cell " + end:
                raise FileExistsError("%s is there and is not as a cell left it: give the note another name" % path)
        __main__.Vault.write("/" + path, text + mark(text))
        return path

    def open(self, title):
        """Another of your notebooks, by title.

        Its names are read with a dot: `ego.open("Journals").index`. A function of it runs there. Cells it has not run yet run first."""
        return _Notebook(title)

    def __call__(self):
        return _domvec_get("/ego") or {}


world = _World()
ego = _Ego()

def types(q=""):
    """Patterns repeated across pages.

    Types mined from trie-path patterns across pages (G-388): [{pattern, instances, pages, fields}]."""
    got = _domvec_get("/typegen?mine=1&limit=200") or {}
    s = str(q).lower()
    return [t for t in (got.get("types") or []) if not s or s in t["pattern"].lower() or any(s in f for f in t["fields"])]

def check(slate):
    """Errors in a slate.

    The dialect's own errors over a slate's text: [{line, from, to, kind, message}]."""
    req = _ur.Request(BASE + "/slate_check", data=_json.dumps({"text": str(slate)}).encode(),
                      headers={"content-type": "application/json"})
    with _ur.urlopen(req, timeout=60) as r:
        return (_json.load(r) or {}).get("diagnostics") or []

def focus(cid):
    """Fly to a chunk in 3D.

    Fly the 3D view to a chunk's node."""
    _domvec_asks.append({"focus": str(cid)})
    return {"asked": "focus", "cid": str(cid), "pending": True}

def unfold(url):
    """Show all chunks of a page.

    A page in the 3D view unfolded into every chunk the store holds of it."""
    _domvec_asks.append({"unfold": str(url)})
    return {"asked": "unfold", "url": str(url), "pending": True}

def attach(cid):
    """Tag a chunk into the ego."""
    _domvec_asks.append({"attach": str(cid)})
    return {"asked": "attach", "cid": str(cid), "pending": True}

def view(v):
    """Switch first or third person.

    The ego view in first or third person ("first" / "third")."""
    if str(v) not in ("first", "third"):
        raise ValueError("view is 'first' or 'third'")
    _domvec_asks.append({"view": str(v)})
    return {"asked": "view", "view": str(v), "pending": True}

class _Settings:
    """settings: the workspace's own controls (254: module.code.settings).
    fly_to(cid), unfold(url), view('first'|'third'), attach(cid), ego()."""
    fly_to = staticmethod(focus)
    unfold = staticmethod(unfold)
    view = staticmethod(view)
    attach = staticmethod(attach)
    ego = staticmethod(ego)

    def __repr__(self):
        return "settings: fly_to, unfold, view, attach, ego"


settings = _Settings()


def run_role(role, prompt=None, cid=None, timeout=600, **inputs):
    """Run a local model role.

    A local model ROLE run, TYPED (THROUGH_STACK_SYNTHESIS 1a-b): `chat`, `coder`,
    `code`, `plan`, `long` over a prompt -> {prose, code}; `triplex` over a chunk (cid)
    -> {entities, triples}. Returns {role, ok, value, error}: the role's type, or the
    reason it is not -- never coerced. The promise's TYPE half; check it in the next cell."""
    import time as _t
    body = dict(inputs, role=str(role), prompt=prompt, cid=cid)
    req = _ur.Request(BASE + "/model_run", data=_json.dumps(body).encode(),
                      headers={"content-type": "application/json"})
    try:
        with _ur.urlopen(req, timeout=60) as r:
            job = _json.load(r)
    except _ue.HTTPError as e:
        raise ValueError((_json.loads(e.read() or b"{}") or {}).get("error") or str(e))
    t0 = _t.time()
    while job.get("state") == "running" and _t.time() - t0 < timeout:
        _t.sleep(min(1.0, 0.03 + (_t.time() - t0) / 4))  # a decision takes a tenth of a second, a chat's answer many
        job = _domvec_get("/model_job?id=" + _up.quote(job["id"], safe="")) or job
    res = job.get("result") or {"role": role, "ok": False, "value": None, "error": job.get("error") or job.get("state")}
    return {k: res.get(k) for k in ("role", "ok", "value", "error")}

# Its own guard: a kernel already holding the calls above (`similar` defined)
# would otherwise never receive `browse` without a restart.
def browse(query=None, scope="web", of="", down=None, up=False, act=None, k=10):
    """Move through the web by meaning.

    The browser centroid's ONE tool (G-205): every move is this call.
    `query`+`scope` ("web" | "domain" | "page", `of` a page url) makes the
    retrieval artifact -- domain widens host -> registrable domain ->
    dual-embedding neighbours; `down=cid` opens that result's page in the
    browser cell at its address; `up=True` returns toward the query;
    `act={"address", "value"}` acts on a control in place. Returns the
    artifact; the cell's moves are carried out when this cell ends."""
    body = {"query": query, "scope": scope, "of": of, "down": down, "up": bool(up), "act": act, "k": int(k),
            "caller": vars(__main__).get("_domvec_note") or "kernel"}
    req = _ur.Request(BASE + "/browse", data=_json.dumps(body).encode(),
                      headers={"content-type": "application/json"})
    try:
        with _ur.urlopen(req, timeout=300) as r:
            got = _json.load(r) or {}
    except _ue.HTTPError as e:
        raise ValueError((_json.loads(e.read() or b"{}") or {}).get("error") or str(e))
    _domvec_asks.extend(got.get("asks") or [])
    return got.get("artifact")

class _WebBrowser:
    """WebBrowser: the browser cell, from a kernel. `url` -- what it shows now; `go(url)` -- asked of
    the cell, carried out when this cell ends; `chunks(url=None)` -- what the store holds of a page."""

    def __init__(self, base):
        self._base = base

    @property
    def url(self):
        """Address of the page shown.

        The url the browser cell shows now."""
        with _ur.urlopen(self._base + "/browser_state", timeout=30) as r:
            return (_json.load(r) or {}).get("url") or ""

    @property
    def title(self):
        """Title of the page shown.

        The title of the page the browser cell shows."""
        with _ur.urlopen(self._base + "/browser_state", timeout=30) as r:
            return (_json.load(r) or {}).get("title") or ""

    def go(self, url):
        """Open an address now.

        Open a url in the reader's browser cell, now (253); returns what the app did."""
        return _domvec_live({"go": _url(url)}, timeout=55)   # load + full scan (25 s cap) + capture

    def chunks(self, url=None):
        """Chunk ids stored for a page.

        The chunk ids the store holds for a page (default: the one shown)."""
        u = _url(url or self.url)
        if not u:
            return []
        with _ur.urlopen(self._base + "/page_map?own=1&url=" + _up.quote(u, safe=""), timeout=60) as r:
            return _top_down((_json.load(r) or {}).get("chunks") or {})

    def pin(self, xpath):
        """Pin an element as a panel.

        Pin the element at an xpath of the page shown as a panel on the plane, as the right-click does."""
        _domvec_asks.append({"pin": str(xpath)})
        return {"asked": "pin", "xpath": str(xpath), "pending": True}

    def controls(self, cid=None):
        """Buttons and fields on the page.

        The page's interactive fields by trie address: [{cid, key, text, control}]. One chunk, or
        the first 40 of the page shown."""
        out = []
        for c in ([cid] if cid else self.chunks()[:40]):
            got = chunk(c) or {}
            out += [{"cid": c, **l} for l in got.get("lines") or [] if l.get("control")]
        return out

    def act(self, address, value=None):
        """Press or fill one field.

        Act on a field in place through its trie address: press it, or type / choose `value`."""
        _domvec_asks.append({"act": {"address": str(address), "value": None if value is None else str(value)}})
        return {"asked": "act", "address": str(address), "pending": True}

    def __repr__(self):
        return "WebBrowser(url, title, go, chunks, pin, controls, act) at " + self._base


import uuid as _uuid

class _Agent:
    """Agent: the local model, from a kernel. `ask(prompt, context=None)` -> its reply, one session
    per kernel (the model keeps the turns); `context` a list of strings or {markdown, url} dicts."""

    def __init__(self, base):
        self._base = base
        self._session = "kernel-" + _uuid.uuid4().hex[:12]
        self.model = ""

    def ask(self, prompt, context=None):
        """Ask the local model.

        The local model's reply to a prompt, given chunks as context."""
        ctx = []
        for i, c in enumerate(context or []):
            if isinstance(c, str):
                c = {"markdown": c}
            ctx.append({"cid": str(c.get("cid") or "kernel:%d" % i), "url": str(c.get("url") or ""),
                        "markdown": str(c.get("markdown") or c.get("text") or ""), "head": str(c.get("head") or "from the kernel")})
        req = _ur.Request(self._base + "/chat", data=_json.dumps({"session": self._session, "prompt": str(prompt),
                          "context": ctx}).encode(), headers={"content-type": "application/json"})
        with _ur.urlopen(req, timeout=300) as r:
            got = _json.load(r)
        if got.get("error") or not got.get("turn"):
            raise RuntimeError(got.get("error") or "the model did not answer")
        self.model = got.get("model") or self.model
        return got["turn"].get("reply") or ""

    def __repr__(self):
        return "Agent(ask) -- " + (self.model or "the sidecar's local model") + " at " + self._base


class _Search:
    """Search: minimal Python interface mirroring the `search` toolspace (`G-441`, `G-457`, `G-460`).
    `last()` -- 3D search field's query & hits; `query(q, k=8, where='', model='')` -- ranked chunks
    (optionally scoped to `model`); `similar(cid, k=8)` -- nearest neighbour chunks."""
    def last(self):
        """The last search and its hits.

        The search field's last query and the hits it shows."""
        import json as _sj, urllib.request as _su
        with _su.urlopen(BASE + "/search_last", timeout=5) as r:
            return _sj.loads(r.read().decode("utf-8"))
    def query(self, q, k=8, where="", model=""):
        """Ranked chunks from the store.

        Ranked chunks from the store, optionally scoped to `where` ('ego'|'web'|'code') and `model`."""
        url = BASE + "/search?q=" + _up.quote(str(q)) + "&k=" + str(int(k))
        if where:
            url += "&where=" + _up.quote(str(where))
        if model:
            url += "&embedding_model=" + _up.quote(str(model))
        with _ur.urlopen(url, timeout=120) as r:
            got = _json.load(r)
        if got.get("error"):
            raise ValueError(got["error"])
        return [{"cid": h.get("cid"), "url": h.get("url"), "score": h.get("score"),
                 "text": h.get("preview") or "", "embedding_model": got.get("embedding_model") or ""}
                for h in (got.get("hits") or [])]
    def similar(self, cid, k=8):
        """Nearest neighbours of a chunk.

        Nearest neighbour chunks of `cid`."""
        return similar(cid, k=k)
    def __repr__(self):
        return "Search(last, query, similar)"

class _Terminal:
    """Terminal: the terminal pane as live state (G-413). `last(pane=None)` -- the last command a
    pane ran and its output, {pane, command, output}. A cell that reads it re-runs when a command runs."""
    def last(self, pane=None):
        """The last command and its output.

        The last command run in a terminal pane (default: the latest one) and what it printed."""
        import json as _tj, urllib.request as _tu, urllib.parse as _tp
        q = "?pane=" + _tp.quote(pane) if pane else ""
        with _tu.urlopen(BASE + "/shell_last" + q, timeout=5) as r:
            return _tj.loads(r.read().decode("utf-8"))
    def run(self, command):
        """Queue a command in the terminal.

        Queue `command` on the note's terminal session (`G-457` mirror of `{\"terminal\": {\"run\": ...}}`)."""
        _domvec_asks.append({"terminal_run": str(command)})
        return {"asked": "terminal_run", "command": str(command), "pending": True}
    def __repr__(self):
        return "Terminal(last, run)"

# Minimal "gym" Python programming interface mirroring ` ```tool ` & ` ```chunk ` cells (`G-457`).
import re as _gym_re

class _ControlHandle:
    """Interactive affordance handle inside a web chunk: `.click()`, `.fill(value)`, `.to_tool()`."""
    def __init__(self, cid, line_dict, browser_ref=None):
        self.cid, self._browser = str(cid or ""), browser_ref
        self.key = str(line_dict.get("control_key") or line_dict.get("key") or "")
        self.raw_text = str(line_dict.get("text") or "")
        self.kind = str(line_dict.get("cls") or line_dict.get("control") or "control")
        self.target = str(line_dict.get("target") or "")
        t = _gym_re.sub(r"^#{1,6}\s+", "", self.raw_text.strip())
        m_link = _LINK.match(t)
        m_btn = _gym_re.match(r"^\(\s*(.*?)\s*\)$", t)
        m_fld = _gym_re.match(r"^\[[ xX]?\]\s*(.*)$", t)
        if m_link:
            self.text = m_link.group(1).strip()
            if not self.target:
                self.target = m_link.group(2).strip()
        elif m_btn:
            self.text = m_btn.group(1).strip()
        elif m_fld:
            self.text = m_fld.group(1).strip()
        else:
            self.text = t

    def click(self):
        """Press this control.

        Press this control in place through its patricia-trie address."""
        got = _domvec_live({"act": {"address": self.key, "value": None}}, browser=self._browser)
        return dict(got, action="click", cid=self.cid, address=self.key, text=self.text)

    def fill(self, value):
        """Type into this field.

        Enter `value` into this field through its patricia-trie address."""
        got = _domvec_live({"act": {"address": self.key, "value": str(value)}}, browser=self._browser)
        return dict(got, action="fill", cid=self.cid, address=self.key, value=str(value), text=self.text)

    def to_tool(self):
        """This control as a call.

        Exact ` ```chunk ` / ` ```tool ` dict representation of this control."""
        is_in = any(k in self.kind.lower() for k in ("input", "field", "textbox", "search", "select"))
        return {"chunk": {"cid": self.cid, ("fill" if is_in else "click"): self.text, "address": self.key, "value": "", "chunks": False}}

    def __repr__(self):
        return f"Control({self.kind!r}, text={self.text!r}, address={self.key[:48]!r})"

class _ChunkSoup:
    """BeautifulSoup-style wrapper over one patricia-trie web chunk with inlaid interactions (`G-457`)."""
    def __init__(self, cid, browser_ref=None, payload=None):
        self.cid = str(cid)
        self._browser = browser_ref
        self._payload = payload

    def _load(self):
        if self._payload is None:
            self._payload = _domvec_get("/chunk/" + _up.quote(self.cid, safe="")) or {"cid": self.cid, "url": "", "lines": []}
        return self._payload

    @property
    def url(self):
        """Address of its page."""
        return str(self._load().get("url") or "")

    @property
    def xpath(self):
        """Where it sits on the page."""
        return str(self._load().get("xpath") or "")

    @property
    def lines(self):
        """Its lines, each with an address."""
        return list(self._load().get("lines") or [])

    @property
    def md(self):
        """Its markdown."""
        return "\n".join(str(l.get("text") or "") for l in self.lines)

    @property
    def text(self):
        """Its plain text."""
        return "\n".join(str(l.get("text") or "") for l in self.lines if str(l.get("text") or "").strip())

    @property
    def html(self):
        """Its saved page form."""
        return str(self._load().get("html") or "")

    @property
    def controls(self):
        """Its buttons and fields."""
        return [_ControlHandle(self.cid, l, self._browser) for l in self.lines if l.get("control")]

    @property
    def links(self):
        """Its links."""
        out = []
        for l in self.lines:
            for text, href in _LINK.findall(str(l.get("text") or "")):
                out.append({"text": text, "href": href, "key": str(l.get("control_key") or l.get("key") or "")})
        return out

    @property
    def media(self):
        """Its images and media.

        Images and media addressed in this chunk (`![alt](src)` / `(alt)[src]`, `G-480` / `P-W7`)."""
        out = []
        for l in self.lines:
            txt = str(l.get("text") or "")
            for alt, src in _IMG.findall(txt):
                out.append({"alt": alt, "src": src, "kind": "image", "key": str(l.get("key") or "")})
        return out

    def find(self, query=None, kind=None):
        """First control that matches.

        First matching interactive `Control` in this chunk (by substring/regex `query` and/or `kind`)."""
        matches = self.find_all(query=query, kind=kind)
        return matches[0] if matches else None

    def find_all(self, query=None, kind=None):
        """All controls that match.

        All matching interactive `Control`s in this chunk."""
        q = str(query or "").lower()
        k = str(kind or "").lower()
        out = []
        for ctrl in self.controls:
            if k and k not in ctrl.kind.lower():
                continue
            if q and q not in ctrl.text.lower() and q not in ctrl.raw_text.lower() and q not in ctrl.key.lower():
                continue
            out.append(ctrl)
        return out

    def select(self, query=""):
        """Alias for `find_all(query)` (CSS/Soup-like ergonomic filter)."""
        return self.find_all(query=query)

    def click(self, target=None):
        """Press a control in it.

        Click `target` control inside this chunk (or the first control if `target` is None)."""
        ctrl = self.find(target) if target else (self.controls[0] if self.controls else None)
        if ctrl is None:
            raise LookupError(f"no interactive control matching {target!r} in chunk {self.cid}")
        return ctrl.click()

    def fill(self, target, value=None):
        """Type into a field in it.

        Fill an input control inside this chunk (`chunk.fill('search', 'trie')` or `chunk.fill('trie')`)."""
        if value is None:
            value, target = target, None
        ctrl = self.find(target) if target else (self.controls[0] if self.controls else None)
        if ctrl is None:
            raise LookupError(f"no input control matching {target!r} in chunk {self.cid}")
        return ctrl.fill(value)

    def next_chunk(self):
        """The next chunk on the page.

        Step to the next chunk on this page (`G-457`)."""
        if self._browser is None:
            return None
        coll = self._browser.chunks(self.url)
        ids = [c.cid for c in coll]
        idx = ids.index(self.cid) if self.cid in ids else -1
        if 0 <= idx < len(coll) - 1:
            nxt = coll[idx + 1]
            _domvec_asks.append({"focus": nxt.cid})
            return nxt
        return None

    def prev_chunk(self):
        """The previous chunk on the page.

        Step to the previous chunk on this page (`G-457`)."""
        if self._browser is None:
            return None
        coll = self._browser.chunks(self.url)
        ids = [c.cid for c in coll]
        idx = ids.index(self.cid) if self.cid in ids else -1
        if idx > 0:
            prv = coll[idx - 1]
            _domvec_asks.append({"focus": prv.cid})
            return prv
        return None

    def to_cell(self):
        """This chunk as a cell.

        Render this chunk + its interactive controls as a standardized ` ```chunk ` markdown cell (`G-456`)."""
        bt = chr(96) * 3
        tools = [ _json.dumps(c.to_tool()) for c in self.controls[:16] ]
        body = f"cid: {self.cid}\nurl: {self.url}\n---\n{self.md}".rstrip()
        if tools:
            body += "\n\n" + "\n".join(tools)
        return f"{bt}chunk\n{body}\n{bt}"

    def __repr__(self):
        preview = (self.text.splitlines()[0] if self.text else "")[:48]
        return f"Chunk({self.cid[:10]!r}, controls={len(self.controls)}, preview={preview!r})"

class _ChunkCollection:
    """Soup-like iterable, indexable, and callable collection of `_ChunkSoup` objects (`Browser.chunks`)."""
    def __init__(self, browser_ref, url=None):
        self._browser = browser_ref
        self._url = url
        self._cids_cache = None

    def __call__(self, url=None):
        """Scope `Browser.chunks(url)` to a specific page URL (or current browser URL when omitted)."""
        return _ChunkCollection(self._browser, url=url and _url(url))

    def _cids(self):
        if self._cids_cache is None:
            u = self._url or self._browser.url
            if not u:
                self._cids_cache = []
            else:
                got = _domvec_get("/page_map?own=1&url=" + _up.quote(u, safe=""), missing={}) or {}
                self._cids_cache = _top_down(got.get("chunks") or {})
        return self._cids_cache

    def __len__(self):
        return len(self._cids())

    def __iter__(self):
        for cid in self._cids():
            yield _ChunkSoup(cid, browser_ref=self._browser)

    def __getitem__(self, item):
        cids = self._cids()
        if isinstance(item, slice):
            return [_ChunkSoup(c, browser_ref=self._browser) for c in cids[item]]
        if isinstance(item, str):
            return _ChunkSoup(item, browser_ref=self._browser)
        return _ChunkSoup(cids[int(item)], browser_ref=self._browser)

    def find(self, query=None, kind=None):
        """First chunk that matches.

        Find the first chunk (or control if `kind` is given) matching `query` across the page."""
        q = str(query or "").lower()
        for ch in self:
            if kind:
                ctrl = ch.find(query=query, kind=kind)
                if ctrl is not None:
                    return ctrl
            elif not q or q in ch.text.lower() or ch.find(query=query) is not None:
                return ch
        return None

    def select(self, query="", kind=None):
        """All chunks that match.

        All chunks (or controls when `kind` is set) matching `query` across the page."""
        q = str(query or "").lower()
        out = []
        for ch in self:
            if kind:
                out.extend(ch.find_all(query=query, kind=kind))
            elif not q or q in ch.text.lower() or ch.find(query=query) is not None:
                out.append(ch)
        return out

    def controls(self):
        """Every control on the page.

        All `_ControlHandle` objects across the page's chunks."""
        out = []
        for ch in self[:40]:
            out.extend(ch.controls)
        return out

    def __repr__(self):
        u = self._url or self._browser.url or "(no active page)"
        return f"ChunkCollection(url={u!r}, count={len(self)})"

# -- 280: a page as a BeautifulSoup tree. The trie IS the tree: a tag's children are the
# captured addresses one xpath step below it. Chunks stay underneath; nothing here is new state.
# A link's words may hold [brackets] or an image, its address (parentheses).
_LINK = _gym_re.compile(r"(?<!!)\[((?:[^\[\]]|\[[^\[\]]*\])*)\]\(<?((?:[^()\n<>]|\([^()\n]*\))+)>?\)")
_IMG = _gym_re.compile(r"!\[([^\]]*)\]\(<?((?:[^()\s<>]|\([^()\s]*\))+)>?\)")
_STEP = _gym_re.compile(r"\[\d+\]$")
_TEXT = _gym_re.compile(r"/text\(\)(\[\d+\])?$")
#: An element that stands inside a line of words and does not break it.
_INLINE = _gym_re.compile(r"(?:/(?:a|abbr|b|bdi|bdo|cite|code|em|font|i|kbd|mark|q|s|small|span|strong|sub|sup|time|u|var|wbr)(?:\[\d+\])?)+$")
#: The table an element is part of, and whether it is in what names it.
_TABLE = _gym_re.compile(r"(.*/table(?:\[\d+\])?)(/caption|/thead)?(?:/|$)")


def _href(base, u):
    """Where a link leads: made whole against its page, and past a search engine's redirect."""
    u = _up.urljoin(base, u.strip()).replace(" ", "%20")
    return _up.parse_qs(_up.urlparse(u).query).get("uddg", [u])[0]


def _kept(x):
    """What a saved note's cell keeps of an element: a table as its rows, a row under its columns' names, a piece of text as
    its words, anything else as its address."""
    if isinstance(x, Tag) and x.name == "table":
        return list(x.rows)
    if isinstance(x, Tag) and x.name == "tr":
        cells, names = [" ".join(c.text.split()) for c in x._cells()], (x.find_parent("table") or x).columns
        return dict(zip(names, cells)) if any(names) and len(names) >= len(cells) else cells
    return x.text if isinstance(x, Tag) and x.name in ("p", "pre", "blockquote", "section", *_HEADS) else _url(x)


def _url(x):
    """The address a call was given: a page, an element (where its link leads; a searched passage, its page),
    a note's path, or the text of an address."""
    if isinstance(x, Tag):
        if x.page is x or x.hit or not x.get("href"):
            return x.page.url
        x = x["href"] if "://" in x["href"] else _up.unquote(x["href"])  # a link in a note leads to a note by its path
    vault = getattr(__main__, "Vault", None)
    if vault and str(x).endswith(".md") and "://" not in str(x):
        from domvec.vault import note_url
        return note_url(vault.root.name, str(x))
    return str(x)


def _passage(h):
    """A search hit as the element it is. Only its own lines are read; `parent` reads the rest of the page."""
    url, cid = str(h.get("url") or ""), str(h.get("cid"))
    c = _domvec_get("/chunk/" + _up.quote(cid, safe=""), missing={}) or {}
    x = _TEXT.sub("", c.get("xpath") or "") or "/html"
    _page = Page(url, [dict(l, cid=cid) for l in c.get("lines") or [{"text": h.get("text") or "", "key": url + "|" + x}]])
    while x and x not in _page._tags:
        x = x.rsplit("/", 1)[0]
    t = _page._tags.get(x, _page)
    _page._part, t.hit = t.xpath, True
    return t


def _note_file(url):
    """The file behind a vault:// address in this notebook's vault, or None."""
    from domvec.vault import note_path_of
    at, vault = note_path_of(str(url)), getattr(__main__, "Vault", None)
    if not at or vault is None or at[0] != vault.root.name:
        return None
    p = vault._at("/" + at[1])
    return p if p.is_file() else None


def _note_lines(p):
    """A note's lines with their own line ends, and where each block sits."""
    from domvec.vault import tag_note
    with open(p, encoding="utf-8", newline="") as f:
        text = f.read()
    at = {}
    return text.splitlines(keepends=True), at, tag_note(text, lines_at=at)


def _extent(lines, at, x):
    """First and last line of a block of a note. A section runs to the next one, its cells' outputs included."""
    if x not in at and _STEP.sub("", x.rsplit("/", 1)[-1]) != "section":
        return None
    mine = [s for y, s in at.items() if y == x or y.startswith(x + "/")]
    if not mine:
        return None
    a, b = min(s[0] for s in mine), max(s[1] for s in mine)
    if x not in at:
        b = min((s[0] for y, s in at.items() if s[0] > a and not y.startswith(x + "/")), default=len(lines)) - 1
        while b > a and not lines[b].strip():
            b -= 1
    return a, b


def _whole(a):
    """The largest element around a link that leads nowhere else: a search result, whole."""
    u, t = a.attrs["href"], a
    while t.parent is not None and {x.attrs["href"] for x in [t.parent, *t.parent.descendants] if "href" in x.attrs} == {u}:
        t = t.parent
    return t


def _words(m):
    """A link's words as the page shows them. Its tooltip is kept in front of them, and on a wiki that is the page's own
    name: "Impact factor impact factors". Dropped where the address says the same and the shown words repeat one of its."""
    name = " ".join(_gym_re.findall(r"[^\W_]+", _up.unquote(m.group(2).split("#")[0].rstrip("/").rsplit("/", 1)[-1]))).lower()
    words, at = m.group(1).split(" "), 1
    while name and at < len(words):
        if " ".join(_gym_re.findall(r"[^\W_]+", " ".join(words[:at]))).lower() == name:
            shown = " ".join(words[at:])
            said = _gym_re.findall(r"[^\W_]+", shown.lower())  # "planets" repeats Exoplanet's
            return shown if any(w in name.split() or len(w) > 4 and w.rstrip("s") in name for w in said) else m.group(1)
        at += 1
    return m.group(1)


def _plain(t):
    """A trie line as a reader sees it: link and image syntax, heading marks, button parens gone."""
    t = _IMG.sub(lambda m: m.group(1), str(t or ""))
    t = _LINK.sub(_words, t)
    t = _gym_re.sub(r"^(?:- )?(?:#{1,6}\s+|\[[ xX]?\]\s*)?", "", t.strip())
    m = _gym_re.match(r"^\(\s*(.*?)\s*\)$", t)
    t = m.group(1) if m else t
    # a path, url or srcset line is markup a page leaked, not text a reader reads (283)
    if _gym_re.match(r"^(/|https?://|\S+\s+\dx\b)", t):
        return ""
    return t


def _hit(want, got):
    """bs4 matching: None matches all, True anything there, a function or a compiled pattern as given, a list any of,
    a str case-insensitive regex search."""
    if want is None:
        return True
    if want is True or want is False:
        return bool(got) is want
    if callable(want):
        return got is not None and bool(want(got))
    if hasattr(want, "search"):
        return got is not None and want.search(str(got)) is not None
    if isinstance(want, (list, tuple, set)):
        return any(_hit(w, got) for w in want)
    if got is None:
        return False
    try:
        return _gym_re.search(str(want), str(got), _gym_re.I) is not None
    except _gym_re.error:  # words that are no pattern, such as "Lookup [edit": looked for as they stand
        return str(want).lower() in str(got).lower()


def _named(want, name):
    """bs4 matching for a tag name: the exact name, any of a list, or a compiled pattern. "a" is not "nav" or "span"."""
    if isinstance(want, (list, tuple, set)):
        return any(_named(w, name) for w in want)
    return want is None or (want.search(name) is not None if hasattr(want, "search") else str(want).lower() == name.lower())


_TAG = _gym_re.compile(r"h[1-6]|p|a|table|thead|tbody|tr|td|th|ul|ol|li|img|button|input|form|nav|main|article|section|div|span|header|footer")


#: Every HTML element's name but <search>: anything else asked for by name is the words an element says.
_HTML = set("""a abbr address article aside audio b blockquote body br button canvas caption cite code col colgroup data datalist
dd del details dfn dialog div dl dt em embed fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hgroup hr html
i iframe img input ins kbd label legend li link main map mark menu meta meter nav noscript object ol optgroup option output p
picture pre progress q s samp script section select small source span strong style sub summary sup svg table tbody td template
textarea tfoot th thead time title tr track u ul var video wbr""".split())


_HEADS = ["h1", "h2", "h3", "h4", "h5", "h6"]
#: The parts of an element by their plural: page.links, site.buttons, page.headings.
_KINDS = {"links": "a", "tables": "table", "headings": _HEADS, "sections": _HEADS, "paragraphs": "p", "images": "img", "buttons": "button", "fields": "input"}


def _ways():
    """The ways in by name, XPath, CSS and class (320); a module of its own, read when first used."""
    from domvec import parts
    return parts


def _bare(text):
    return " ".join(str(text).split()).lower()


def _which(page, said):
    """What can be pressed on a page and says exactly these words, in its order: [(address, where it stands)]. Links to one place are one."""
    want, out, head = _bare(said), {}, ""
    for t in page.descendants:
        for l in t.lines:
            text = str(l.get("text"))
            if _bare(_plain(text)) == want and "[ ]" not in text and (l.get("control") or _LINK.search(text)):
                to, near = _LINK.search(text), " ".join((t.parent.text if t.parent is not None else "").split())
                out.setdefault(to[2] if to else str(l.get("key")), (str(l.get("key")), " · ".join(filter(None, [head and "under " + head, near[:60] if _bare(near) != want else "", to[2][:60] if to else ""]))))
        if _gym_re.fullmatch("h[1-6]", t.name):
            head = " ".join(t.text.split())[:40]
    return list(out.values())


#: The last find that found nothing: (where, name, string, attrs).
_missed = []


def _why(error=None):
    """What an error about None, or a cell that shows nothing, does not say: the find that found nothing, and what is
    there instead (317 (5))."""
    from collections import Counter
    if not _missed or not (error is None or "'NoneType'" in str(error) or isinstance(error, IndexError)):
        return ""
    el, name, string, attrs = _missed[0]
    if not any(True for _ in el.page.descendants):
        return "Nothing is saved at %s." % el.page.url
    said = string if isinstance(string, str) else getattr(string, "pattern", None)
    where = "this page" if el is el.page else "this " + el.name
    asked = [repr(name)] * (name is not None) + ([] if string is None else ["string=%s" % (repr(said) if said else "...")]) + ["%s=%r" % kv for kv in attrs.items()]
    reads = [(t.name, t.text) for t in el.descendants if t.name in (*_HEADS, "p", "li", "td", "th", "a", "button")]  # what one asks for by its words
    holds = lambda words: Counter(tag for tag, text in reads if _hit(words, text))
    names = lambda count: ", ".join(n for n, _ in count.most_common(5))
    out = ["find(%s) found nothing." % ", ".join(asked)]
    if said and holds(string):
        out.append("On %s those words are in: %s." % (where, names(holds(string))))
    elif said:
        some = [w for w in dict.fromkeys(_gym_re.findall(r"\w{4,}", said)) if holds(w)]
        out.append("Of those words, %s has only: %s, in: %s." % (where, ", ".join(some), names(holds(some))) if some else "%s has none of those words." % where.capitalize())
    if any(k.rstrip("_") not in ("href", "src", "alt") for k in attrs):
        out.append("Classes and ids are not kept: find by tag or by words.")
    if not said and (attrs or name is not None):
        out.append("%s has: %s." % (where.capitalize(), ", ".join("%s %d" % x for x in Counter(t.name for t in el.descendants).most_common(8)) or "nothing in it"))
    return " ".join(out)


def _number(x):
    """The first number in some words: "1,960 [2]" is 1960."""
    if isinstance(x, (int, float)):
        return x
    m = _gym_re.search(r"-?\d[\d,]*(?:\.\d+)?|-?\.\d+", x.text if isinstance(x, Tag) else str(x))
    if not m:
        raise ValueError("no number in %r" % (x.text if isinstance(x, Tag) else x)[:60])
    n = float(m.group().replace(",", ""))
    return int(n) if n == int(n) else n


def _against(a, b):
    """-1, 0 or 1 as a is under, at or over b: by number, two cells of words by their words. A cell with no number is under one
    that has it (an empty cell stopped max()), and nowhere beside a plain number."""
    says = [x if isinstance(x, (int, float)) else x.text if isinstance(x, Tag) else str(x) for x in (a, b)]
    m, n = [x if isinstance(x, (int, float)) else _number(x) if _gym_re.search(r"\d", x) else None for x in says]
    if m is None and n is None:
        m, n = says[0].lower(), says[1].lower()
    elif m is None or n is None:
        return (m is not None) - (n is not None) if not any(isinstance(x, (int, float)) for x in says) else None
    return (m > n) - (m < n)


class Tag:
    """One element of a captured page. Read it like BeautifulSoup (name, text, ["href"],
    find, find_all, parent, children); act on it with click() and fill(value). Where a call wants
    an address, an element stands for the one its link leads to."""

    hit = False  # True for the element a search returned

    def __init__(self, page, xpath, name=None, lines=None, up=None):
        self.page, self.xpath = page, xpath
        self.name = name or _STEP.sub("", xpath.rsplit("/", 1)[-1]) or "html"
        self._lines, self._up = lines, up  # a link inside a line of text: its element is `up`
        self._in = []  # a table cell's links

    @property
    def lines(self):
        """Its lines, each with an address."""
        return self.page._own.get(self.xpath, []) if self._lines is None else self._lines

    @property
    def address(self):
        """Its address on the page."""
        return self.page.url + "|" + self.xpath

    @property
    def attrs(self):
        """Its attributes."""
        a = {}
        for l in self.lines:
            t = str(l.get("text") or "")
            m = _IMG.search(t)
            if m:
                a.setdefault("src", m.group(2)); a.setdefault("alt", m.group(1))
            m = _LINK.search(t)
            if m:
                a.setdefault("href", _href(self.page.url, m.group(2)))
        return a

    def __getitem__(self, k):
        """An attribute; of a table, a column or a row by its name, or its nth row; of a row, its cell in that column, or
        its nth cell."""
        if self.name == "table":
            return self.rows[k] if isinstance(k, (int, slice)) else self._named_part(k)
        if self.name == "tr" and isinstance(k, (int, slice)):
            return self._cells()[k]
        got = self.get(k)
        if got is None and self is self.page and isinstance(k, str):
            got = _ways().named(self, k)
        if got is None and self.name == "tr" and isinstance(k, str):
            table = self.find_parent("table")
            at = table._column(k) if table else None
            cells = self._cells()
            if at is None or at >= len(cells):
                raise KeyError("no column %r; there are: %s" % (k, ", ".join(filter(None, table.columns)) if table else "none"))
            return cells[at]
        if got is None:
            raise KeyError(k)
        return got

    def __setitem__(self, k, value):
        """page["Search"] = "tides" types into that field."""
        _ways().of(self.page, "fields")[k].fill(value)

    # -- a table, by the names on it (317). shortcut: a table inside a cell is read as part of the outer one.

    def _cells(self):
        return self.find_all(["td", "th"])

    def _head(self):
        """(its rows, which of them holds the column names or None). Read once: a page does not change under its tags."""
        if "_table" not in self.__dict__:
            trs = [r for r in self.find_all("tr") if r._cells()]
            few = 1 if self.find("td") else 2  # a box of names and values, all <th>, has no column names
            at = next((i for i, r in enumerate(trs[:3]) if all(c.name == "th" for c in r._cells()) and sum(bool(c.text) for c in r._cells()) > few), None)
            self._table = trs, at
        return self._table

    @property
    def rows(self):
        """A table's rows under its names."""
        trs, at = self._head()
        return _ways().Rows(trs if at is None else trs[at + 1:])

    @property
    def columns(self):
        """A table's column names."""
        trs, at = self._head()
        out = []
        for c in trs[at]._cells() if at is not None else ():
            n = _gym_re.search(r"/th(?:\[(\d+)\])?$", c.xpath)  # a heading without words has no line: the next keeps its place
            out += [""] * (int(n.group(1) or 1) - 1 - len(out)) if n else []
            # "Sort ascending" is what a heading's sorting button says of itself, not the column's name
            out.append(_gym_re.sub(r"^Sort (?:a|de)scending (?=.)", "", " ".join(c.text.split())))
        return out

    @property
    def _row_names(self):
        """The names of its rows, where its columns have none.

        The first words of each: a box of names and values, a list of scores. table["Publisher"] gives that row's value."""
        if "_named" not in self.__dict__:   # read once, as `_head`
            cells = [r._cells() for r in self.rows] if not any(self.columns) else []
            self._named = list(dict.fromkeys(w for w in (" ".join(c[0].text.split()) for c in cells if len(c) > 1) if 0 < len(w) <= 60))
        return self._named

    def _column(self, name):
        have, want = [_bare(c) for c in self.columns], _bare(name)
        if want in have:
            return have.index(want)
        slug = _ways().slug  # saved_text is the column "Saved text"
        same = next((i for i, c in enumerate(have) if want and slug(c) == slug(want)), None)
        return same if same is not None else next((i for i, c in enumerate(have) if want and want in c), None)

    def _named_part(self, name):
        at = self._column(name)
        if at is not None:
            rows = [(r, r._cells()) for r in self.rows]
            rows = [(r, cells) for r, cells in rows if at < len(cells)]
            return _ways().Column([cells[at] for _, cells in rows], [r for r, _ in rows])
        for r in self._head()[0]:  # a row by a cell that says just that; of two cells, the other one
            cells = r._cells()
            i = next((i for i, c in enumerate(cells) if _bare(c.text) == _bare(name)), None)
            if i is not None:
                return cells[1] if len(cells) == 2 and i == 0 else r
        raise KeyError("no column or row %r; columns: %s" % (name, ", ".join(filter(None, self.columns)) or "none"))

    def __iter__(self):
        return iter(self.rows if self.name == "table" else self.children)

    def __len__(self):  # what a loop over it gives: a table is as long as its rows
        return len(list(iter(self)))

    def __contains__(self, x):
        return x.lower() in self.text.lower() if isinstance(x, str) else any(t is x for t in self.descendants)

    __int__ = lambda self: int(_number(self))
    __float__ = lambda self: float(_number(self))
    __lt__ = lambda self, x: _against(self, x) == -1
    __gt__ = lambda self, x: _against(self, x) == 1
    __le__ = lambda self, x: _against(self, x) in (-1, 0)
    __ge__ = lambda self, x: _against(self, x) in (0, 1)
    # beside words an element is its words ("One sentence: " + heading), else its number
    __add__ = lambda self, x: self.text + x if isinstance(x, str) else _number(self) + _number(x)
    __radd__ = lambda self, x: x + self.text if isinstance(x, str) else _number(x) + _number(self)

    def get(self, k, default=None):
        """One attribute.

        One attribute; for "href", its own link or the first one inside it. "url", "cid" and "text" are its
        page's address, its chunk's id and its words."""
        got = self.attrs.get(k)
        if got is None and k in ("url", "text"):
            return self.page.url if k == "url" else self.text
        if got is None and k == "cid":
            got = next((l["cid"] for t in [self, *self.descendants] for l in t.lines if l.get("cid")), None)
        if got is None and k == "href":
            got = next((t.attrs["href"] for t in self.descendants if "href" in t.attrs), None)
        return default if got is None else got

    @property
    def saved(self):
        """A link to its saved chunk.

        The note of the chunk that holds it, as a link: domvec/chunks/<cid>."""
        cid = self.get("cid")
        return "[[domvec/chunks/%s|saved text]]" % _gym_re.sub(r"[^\w.-]+", "_", cid) if cid else ""

    def __eq__(self, other):
        if isinstance(other, str):
            return self.get("href") == other or _bare(self.text) == _bare(other)
        if isinstance(other, (int, float)) and not isinstance(other, bool):
            return bool(_gym_re.search(r"\d", self.text)) and _number(self) == other
        return isinstance(other, Tag) and (self.address, self.name, self.lines) == (other.address, other.name, other.lines)

    def __hash__(self):
        return hash(self.get("href") or self.address)

    def __bool__(self):  # an empty cell of a table counts as nothing: [r for r in rows if r["Accepted"]]
        return self.name not in ("td", "th") or bool(self.text.strip())

    @property
    def md(self):
        """Its markdown."""
        at = self._extent()
        if at:  # a note's own source, as written
            return "".join(self.page._src[at[0]:at[1] + 1]).replace(chr(13), "").rstrip()
        whole = lambda m: _words(m) if m.group(2).startswith("javascript:") else "[%s](%s)" % (_words(m), _href(self.page.url, m.group(2)))
        seen = lambda m: "![%s](%s)" % (m.group(1), _up.urljoin(self.page.url, m.group(2)))
        return self._said(lambda t: _LINK.sub(whole, _IMG.sub(seen, str(t or ""))).strip())

    __str__ = lambda self: self.md

    def _repr_markdown_(self):
        return "\n\n".join(filter(None, [_holds(self), _as_md(self)]))

    @property
    def string(self):
        """Its own text only.

        This element's own text, without its children's."""
        return "\n".join(p for p in (_plain(l.get("text")) for l in self.lines) if p)

    @property
    def text(self):
        """All text inside it."""
        return self.get_text()

    def _joined(self, sep=None):
        return self._said(_plain, sep)

    def _said(self, read, sep=None):
        """Its lines as `read` gives them. A paragraph, a cell or an item is one line however many links stand in it; `sep` between every two pieces."""
        said = [(_INLINE.sub("", _TEXT.sub("", str(l.get("key") or "").partition("|")[2].partition("|")[0])), read(l.get("text"))) for l in self._inside()]
        said = [(x, s) for x, s in said if s]
        if sep is not None:
            return sep.join(s for _, s in said)
        return "".join(("" if not i else "\n" if x != said[i - 1][0] else "" if s[0] in ",.;:!?)]" else " ") + s for i, (x, s) in enumerate(said))

    def _inside(self):
        """Every line in it, in page order: a paragraph's links stand where its sentence has them."""
        got = [l for t in [self, *self.descendants] if t is self or t._up is None for l in t.lines]
        return sorted(got, key=lambda l: self.page._nth.get(l.get("key"), 0))

    @property
    def children(self):
        """Elements directly inside it."""
        return list(self._in) if self._up is not None else [self.page._tags[x] for x in self.page._kids.get(self.xpath, [])] + self.page._links.get(self.xpath, [])

    @property
    def _every(self):
        for c in self.children:
            yield c
            yield from c._every

    @property
    def parent(self):
        """The element around it."""
        up, p = self.xpath.rsplit("/", 1)[0], self.page
        if p._part is not None and self._up is None and not (up + "/").startswith(p._part + "/"):
            p._rest = p = p._rest or Page(p.url)  # out of a searched passage: the rest of its page
        return self._up if self._up is not None else p._tags.get(up)

    def find_all(self, name=None, string=None, limit=None, **attrs):
        """All elements that match.

        Descendants by tag name, text and attributes, e.g. find_all("a", href="recipes"). With a tag name, `string`
        may stand anywhere in it, a bold word or a link included; without one, in an element's own words."""
        if "css" in attrs or "xpath" in attrs or isinstance(name, str) and name.startswith(("//", "/html")):
            got = _ways().by_css(self, attrs["css"]) if "css" in attrs else _ways().by_xpath(self, attrs.get("xpath") or name)
            if not got:
                _missed[:] = [(self, attrs.get("css") or attrs.get("xpath") or name, None, {})]
            return got[:limit]
        if self is self.page and name == "p":   # a menu's small print is not a paragraph of the page; the menu itself has it
            text = [t for t in self.descendants if "/nav" not in t.xpath]
            return self._pick(text, name, string, limit, attrs) or self._pick(self.descendants, name, string, limit, attrs)
        return self._pick(self.descendants, name, string, limit, attrs)

    def _pick(self, tags, name, string, limit, attrs):
        if isinstance(name, str) and string is None and name.lower() not in _HTML and all(t.name != name for t in self.page._tags.values()):
            name, string = None, _gym_re.escape(name)  # find("Search"): the words, not a <Search> tag
        if isinstance(string, dict):  # bs4's second place is a dict of attributes
            string, attrs = None, {**string, **attrs}
        attrs = {**(attrs.pop("attrs", None) or {}), **attrs}
        old = attrs.pop("text", None)  # bs4's older word for string
        tags = self.children if attrs.pop("recursive", None) is False else tags
        string = old if string is None else string
        out = []
        for t in tags:
            if _named(name, t.name) and _hit(string, "" if string is None else t.text if name else t.string) and all(_hit(v, t.attrs.get(k.rstrip("_"))) for k, v in attrs.items()):
                out.append(t)
                if limit and len(out) >= limit:
                    break
        if not out:
            _missed[:] = [(self, name, string, attrs)]
        return out

    def _later(self, tags):
        tags = list(tags)
        if self is self.page:
            return tags  # after the page's own start comes all of it
        return tags[next((i for i, t in enumerate(tags) if t is self), len(tags)) + 1:]

    def find_next(self, name=None, string=None, **attrs):
        """First match later on the page."""
        got = self._pick(self._later(self.page.descendants), name, string, 1, attrs)
        return got[0] if got else None

    # The rarer BeautifulSoup calls: they work, and a panel does not list them.
    def _beside(self, name=None, string=None, limit=None, **attrs):
        return self._pick(self._later(self.parent.children if self.parent is not None else []), name, string, limit, attrs)

    def _around(self, name=None):
        up = self.parent
        while up is not None and not _named(name, up.name):
            up = up.parent
        return up

    find_next_siblings, find_parent, descendants, get_text = _beside, _around, _every, _joined
    select, select_one = lambda self, css: self.find_all(css=css), lambda self, css: self.find(css=css)
    find_next_sibling = lambda self, name=None, string=None, **attrs: next(iter(self._beside(name, string, 1, **attrs)), None)
    attr = get

    def __getattr__(self, name):  # bs4: page.h1 is the first h1
        if _TAG.fullmatch(name):
            return self.find(name)
        # 317 (3): what a small model writes for a thing it has not been shown: link.href, result.title, row.cells, h2.next
        if name in _KINDS:
            return _ways().of(self, name) if self is self.page else self.find_all(_KINDS[name])
        if name == "cells" and self.name == "tr":
            return self._cells()
        if name in ("next", "next_element", "next_sibling"):
            return self.find_next_sibling() if name == "next_sibling" else self.find_next()
        if name == "url":
            return _url(self)
        if name in ("href", "src", "alt", "title"):
            said = self.find(_HEADS) or self.find("a") if name == "title" else None
            got = said.text if said else self.get(name)
            if got is None:
                raise AttributeError("no %s in %r" % (name, self))
            return got
        if name in ("lower", "upper", "strip", "split", "startswith", "endswith"):  # a cell is used as the words it says
            return getattr(self.text, name)
        if not name.startswith("_"):  # 320: a page's own words after a dot: page.history, table.country, row.year
            if self is self.page:
                got = _ways().named(self, name, True)
                if got is not None:
                    return got
            elif self.name == "table" and _ways().at(self.columns, name, True) is not None:
                return self[name]
            elif self.name == "table" and (row := _ways().at(self._row_names, name, True)) is not None:   # 328: table.publisher
                return self[self._row_names[row]]
            elif self.name == "tr":
                table = self.find_parent("table")
                if table is not None and _ways().at(table.columns, name, True) is not None:
                    return self[name]
        raise AttributeError("%r object has no attribute %r" % (type(self).__name__, name))

    def find(self, name=None, string=None, **attrs):
        """First element that matches.

        First element that matches; one that says just the words asked for comes before one that only holds them. Also by
        find(xpath="//h2"), find(css="table a"), or a compiled pattern."""
        if "css" in attrs or "xpath" in attrs or isinstance(name, str) and name.startswith(("//", "/html")):
            return next(iter(self.find_all(name, string, None, **attrs)), None)
        said = string if isinstance(string, str) else attrs.get("text")
        said = said if isinstance(said, str) else name if isinstance(name, str) and string is None and name.lower() not in _HTML else None
        got = self.find_all(name, string, None if said else 1, **attrs)
        if not got and self.page.browser and said is name and "search" in _bare(said or ""):  # "Recipe Search", "Search YouTube": the page's search box
            got = [t for t in self.descendants for l in t.lines if l.get("control") and "[ ]" in str(l.get("text")) and "search" in _bare(l["text"])][:1]
        return next((t for t in got if said and _bare(t.text) == _bare(said)), got[0] if got else None)

    def open(self, words=""):
        """The page it links to.

        The page its link leads to, as soup; `page.open("Trie")` follows the link that says so."""
        want = _bare(words)
        links = self.find_all("a", lambda t: want in _bare(t)) if want else [self] if self.hit or self.get("href") else []
        if not links:
            raise LookupError("no link here says %r" % words if want else "no link in %r" % self)
        return soup(next((a for a in links if _bare(a.text) == want), links[0]))

    def where(self, column=None, value=None, **named):
        """A table's rows that say so.

        table.where(Country="Peru"); a number, a pattern or a test of the cell does too: where(Year=lambda y: y > 2000).
        On a page, its first table with that column."""
        table = self
        if self.name != "table":
            asked = [column] * (column is not None) + list(named)
            table = next((t for t in self.find_all("table") if all(t._column(c) is not None for c in asked)), None)
            if table is None:
                raise LookupError("no table here has a column %s" % " and ".join(map(repr, asked)))
        return table.rows.where(column, value, **named)

    def read(self, cls):
        """Its rows as objects of a class.

        page.read(Journal): each typed field of the class is filled from the column of its name."""
        return _ways().read(self, cls)

    @property
    def blocks(self):
        """Its text, block by block.

        Headings, paragraphs, list items and table rows in page order, for plain Python: [b for b in page.blocks if "Peru" in b]."""
        return [t for t in self.descendants if t.name in (*_HEADS, "p", "li", "tr", "pre", "blockquote", "dt", "dd", "figcaption") and t.text.strip()]

    def section(self, heading):
        """What stands under a heading.

        Everything under the heading that says so, down to the next one of its size: `page.section("History").find("p")`."""
        heads, want = self.find_all(["h1", "h2", "h3", "h4", "h5", "h6"]), _bare(heading)
        head = next((h for h in heads if _bare(h.text) == want), None) or next((h for h in heads if want in _bare(h.text)), None)
        if head is None:
            raise LookupError("no heading says %r; there are: %s" % (heading, "; ".join(" ".join(h.text.split())[:40] for h in heads[:20])))
        return _Section(head)

    def _control(self):
        for t in [self, *self.descendants]:
            for l in t.lines:
                if l.get("control"):
                    return str(l.get("key") or "")
        raise LookupError("nothing to act on under " + repr(self))

    def click(self):
        """Press this element.

        Press this element (or the first control inside it) on the live page."""
        if self._up is not None and not any(l.get("control") for l in self.lines):
            return (self.page.browser or Browser).go(self["href"])  # a later link in a line of text: the trie holds the line's address only
        return _domvec_live({"act": {"address": self._control(), "value": None}}, browser=self.page.browser)

    def fill(self, value):
        """Type into this field.

        Type `value` into this field (or the first field inside it); in a named browser, words that are no field
        (a Search button, a label) stand for the field that says them."""
        if self.page.browser and not any("[ ]" in str(l.get("text")) for t in [self, *self.descendants] for l in t.lines if l.get("control")):
            return self.page.browser.fill(" ".join(self.text.split()), value)
        return _domvec_live({"act": {"address": self._control(), "value": str(value)}}, browser=self.page.browser)

    def _extent(self):
        if not self.page._src or self._up is not None:
            return None
        return (0, len(self.page._src) - 1) if self.page is self else _extent(self.page._src, self.page._at, self.xpath)

    def __repr__(self):
        t = self.text.replace("\n", " ")
        return "<%s %r>" % (self.name, t[:60] + ("..." if len(t) > 60 else ""))


class _Section(Tag):
    """What stands under a heading: read it like any element."""

    def __init__(self, head):
        from domvec.markdown import _FURNITURE
        Tag.__init__(self, head.page, head.xpath, "section", [])
        size, seen, self._parts, self._under = int(head.name[1]), set(), [], head
        said = _gym_re.compile(r"(?:^|\s)#{1,%d} \S" % size)   # "Full-text links: ## Access Paper:", a heading in a line of its box
        ends = lambda t: _gym_re.fullmatch("h[1-6]", t.name) and int(t.name[1]) <= size or t.name not in ("pre", "code") and any(said.search(str(l.get("text"))) for l in t.lines)
        around = []
        while (up := around[-1].parent if around else head.parent) is not None and up is not head.page and (not around or around[-1].name not in ("main", "article")):
            around.append(up)
        nth, stop = (lambda t: min((head.page._nth.get(l.get("key"), 0) for x in [t, *t.descendants] for l in x.lines), default=0)), float("inf")
        own = set(map(id, head.descendants))
        for t in head._later((around[-1] if around else head.page).descendants):
            if id(t) in own:
                continue
            if ends(t):
                stop = nth(t)
                break
            if id(t) in seen:
                continue
            below = list(t.descendants)
            if any(map(ends, below)):
                continue  # it goes on past the section: its parts come next, one by one
            seen.update(map(id, below))
            if not self._parts and _bare(head.text) in _bare(t.text) and len(_bare(t.text)) < len(_bare(head.text)) + 25 and all(_FURNITURE.match(str(l["text"])) for x in [t, *below] for l in x.lines):
                continue  # hung on the heading, not under it: "[Edit section: History]" (137, 3)
            self._parts.append(t)
        self._lines = [l for a in around for l in a.lines if nth(head) < head.page._nth.get(l.get("key"), 0) < stop]

    children = property(lambda self: self._parts)
    _later = lambda self, tags: self._under._later(tags)  # what comes next in a section is its first element

    def _extent(self):
        return None


def _top_down(chunks, lines=None):
    """{cid: [xpath, ...]}, and their lines where they are at hand -> its cids from the top of the page down. By id, a
    search's first result came anywhere (312 b)."""
    at = {c: [str(l.get("key") or "").split("|")[1] for l in (lines or {}).get(c) or () if "|/" in str(l.get("key"))] or xs for c, xs in chunks.items()}
    place = page_order(at.values())
    return sorted(at, key=lambda c: min((place.get("/" + x.strip("/"), 0) for x in at[c]), default=0))


#: A cell's address: its row, its table, its name.
_ROW = _gym_re.compile(r"((.*/table(?:\[\d+\])?)/(?:[^/]+/)?tr(?:\[\d+\])?)/(td|th)(?:\[|/|\||$)")


#: A word's hidden break points, "Con-stel-la-tion": the page shows none of them, and its pieces come apart around them.
_SHY = _gym_re.compile(r"\s*\xad\s*")


def _drawn(cell):
    """A column's name as its rows are drawn with it: a link or a picture by its words."""
    return _gym_re.sub(r"!?\[([^\]]*)\](\([^)]*\)|<[^>]*>)", r"\1", " ".join(cell.split()))


def _standing_heads(lines, have):
    """The column names of a table whose heading cells stand each on lines of their own (its head is a piece by itself), by
    the drawing side's rule (`markdown._table_layouts`): a cell's content, and its own label ("Sort ascending") only where
    it has none. {table: names}; a table in `have` is known already."""
    rows = {}
    for l in lines:
        x = str(l.get("key") or "").partition("|")[2].partition("|")[0]
        m = _ROW.match(x)
        if m and m.group(2) not in have:
            step, _, rest = x[len(m.group(1)) + 1:].partition("/")
            rows.setdefault(m.group(2), {}).setdefault(m.group(1), {}).setdefault(step, []).append((rest, str(l.get("text") or "")))
    out = {}
    for table, trs in rows.items():
        head = next((r for r in trs.values() if len(r) > 1 and all(s.startswith("th") for s in r)), None)
        if head:
            nth = {int((_gym_re.search(r"\d+", s) or [1])[0]) - 1: ls for s, ls in head.items()}
            said = {i: [w for rest, w in ls if rest] or [w for _, w in ls] for i, ls in nth.items()}
            out[table] = [_drawn(" ".join(said.get(i, ()))) for i in range(max(nth) + 1)]
    return out


def _wiki(text):
    """[[note|words]] as the link it is, so soup(link) opens the note. The bar is escaped inside a table."""
    # shortcut: a link by a note's bare name is taken as a path from the top of the vault; look it up if notes use those
    def _one(m):
        name, _, words = m.group(1).replace("\\|", "|").partition("|")
        path = name.split("#")[0]
        return "[%s](<%s>)" % (words or name, path if _gym_re.search(r"[.]\w+$", path) else path + ".md") if path else m.group(0)
    return _gym_re.sub(r"(?<!!)\[\[([^\[\]]+)\]\]", _one, text)


def _cells(text, names):
    """A table row's cells: from its pipes, or from the `Name: value` form a row far from its table's head is kept in."""
    if text.startswith("| "):
        return [c.strip() for c in _gym_re.split(r"(?<!\\)\|", text.strip()[1:-1])]
    if " · " not in text or not names:
        return ()
    row, at = [""] * len(names), 0
    for i, part in enumerate(text.split(" · ")):
        got = next((k for k, n in enumerate(names) if n and part.startswith((n + ": ", n + "): "))), None)
        if got is not None:
            at, row[got] = got, part.split(": ", 1)[1]
        elif i:
            row[at] += " · " + part  # a value with a dot of its own
        elif "" in names:
            at = names.index("")
            row[at] = part
        else:
            return ()
    return row


def _row_heads(cells):
    """The rows whose first cell is the row's own heading, from {row: (first cell's tag, its line, the cells)}. The page says
    so itself where the cell holds text (rowheader, columnheader); a cell that is a link is read from the rest of its table."""
    tables, out = {}, set()
    for x, (name, l, _) in cells.items():
        tables.setdefault(x[:x.rfind("/table")] + "/" + x[x.rfind("/table") + 1:].split("/")[0], []).append((x, name, str(l.get("key") or "")))
    for rows in tables.values():
        heads = [(x, key) for x, name, key in rows if name == "th" and "columnheader" not in key]
        if any("rowheader" in key for _, key in heads) or len(heads) > 2 and len(heads) == len(rows):
            out |= {x for x, _ in heads}
    return out


class Page(Tag):
    """A captured page as a tree of Tags, plus search(q): its passages ranked by meaning."""

    browser = None  # the named browser showing it, which its clicks act in
    _part = _rest = None  # a searched passage's page holds that passage only: its address, and the whole page once read

    def _read(self):
        """Its lines in page order: a note's from its file as it is now, a captured page's from the store."""
        p = _note_file(self.url)
        if p:
            from domvec.markdown import render_trie
            from domvec.trie import AddressTrie
            self._src, self._at, tags = _note_lines(p)
            rows = [{"text": l.render(), "key": l.address.key(), "control": bool(l.address.is_control), "cid": c.cid}
                    for c in render_trie(AddressTrie.from_tags(tags, self.url)) for l in c.lines]
            start = lambda x: self._at[x][0] if x in self._at else start(x.rsplit("/", 1)[0]) if x else 0
            return self._note_rows(sorted(rows, key=lambda r: start(r["key"].split("|")[1])))
        got = _domvec_get("/page_map?lines=1&url=" + _up.quote(self.url, safe=""), missing={}) or {}
        had = got.get("lines") or {}
        return [dict(l, cid=cid) for cid in _top_down(got.get("chunks") or {}, had)
                for l in had.get(cid) or (_domvec_get("/chunk/" + _up.quote(cid, safe="")) or {}).get("lines") or []]

    def _note_rows(self, rows):
        """A note's lines as a web page has them (316): a table's rows each a line, a link where its sentence has it."""
        out, done = [], set()
        for r in rows:
            x, _, how = r["key"].split("|", 1)[1].partition("|")
            table = x[:x.rfind("/table")] + "/" + x[x.rfind("/table") + 1:].split("/")[0] if "/table" in x else ""
            if table in self._at:
                a, b = self._at[table]
                for k, line in enumerate([] if table in done else self._src[a:b + 1]):
                    if k != 1:  # the rule under the head
                        out.append(dict(r, control=False, text=_wiki(line.strip()),
                                        key="%s|%s/tr[%d]/%s[1]" % (self.url, table, k or 1, "td" if k else "th")))
                done.add(table)
            elif "md_link" not in how and "md_wikilink" not in how:  # those stand in the text of their block already
                out.append(r if _named(["code", "output", "frontmatter"], _STEP.sub("", x.rsplit("/", 1)[-1])) else dict(r, text=_wiki(r["text"])))
        return out

    def __init__(self, url, lines=None):
        self.url = url = _url(url)
        self._src, self._at = [], {}
        self._own, self._kids, self._tags, self._links, self._nth = {}, {}, {}, {}, {}
        pieces, n = {}, 0  # chunk -> the elements its lines belong to, in line order
        lines, cells, heads = self._read() if lines is None else lines, {}, {}
        # two pieces of one page may hold the same line (a page read again, or under a second address that leads to it): it is said once
        lines = list({(str(l.get("key") or "").partition("|")[2] or i, l.get("text")): l for i, l in reversed(list(enumerate(lines)))}.values())[::-1]
        lines = [dict(l, text=_SHY.sub("", l["text"])) if "\xad" in str(l.get("text")) else l for l in lines]
        for l in lines:
            m = _ROW.match(str(l.get("key") or "").partition("|")[2])
            if m and str(l.get("text") or "").startswith("| "):
                heads.setdefault(m.group(2), [_drawn(c) for c in _cells(l["text"], ())])
        heads.update(_standing_heads(lines, heads))
        for l in lines:
            parts = str(l.get("key") or "").split("|")
            if len(parts) > 1 and parts[1].startswith("/"):
                x = _TEXT.sub("", parts[1])  # a text node's line belongs to its element, where bs4 has it
                if len(_LINK.findall(str(l.get("text") or ""))) > 1 and _STEP.sub("", x.rsplit("/", 1)[-1]) == "a":
                    x = x.rsplit("/", 1)[0]  # several links in one line: it is their parent's, not the first link's
                m = _ROW.match(x) if heads else None
                row = _cells(str(l.get("text") or ""), heads.get(m.group(2), ())) if m else ()
                if len(row) > 1:  # a table row is one line under its first cell: it is the row's, and each cell an element
                    x, l = m.group(1), dict(l, text="| " + " | ".join(row) + " |")
                    cells[x] = (m.group(3), l, row)
                self._own.setdefault(x, []).append(l)
                n += 1
                self._nth.setdefault(l.get("key"), n)
                pieces.setdefault("" if self._src else l.get("cid"), []).append(x)  # a note's lines come in its file's order
        for x in self._own:
            while x and x not in self._tags:
                self._tags[x] = None
                up = x.rsplit("/", 1)[0]
                self._kids.setdefault(up, []).append(x)
                x = up
        place = page_order(pieces.values())
        for kids in self._kids.values():
            # a table's names stand first wherever they were found: a page's sorting script moves them after it has loaded
            kids.sort(key=lambda x: (not x.endswith(("/caption", "/thead")), place[x]))
        tables = {}  # and in the order the lines are read, too: the rows were drawn with no names over them
        for x, own in self._own.items():
            m = _TABLE.match(x)
            if m:
                tables.setdefault(m.group(1), ([], []))[not m.group(2)].extend(l.get("key") for l in own)
        for names, rest in tables.values():
            top = min((self._nth[k] for k in rest), default=0)
            late = sorted((k for k in set(names) if self._nth[k] > top > 0), key=self._nth.get)
            self._nth.update((k, top - 1 + (i + 1) / (len(late) + 1)) for i, k in enumerate(late))
        tops = self._kids.get("", [])  # a note with words above its first heading has several, and "" holds them all
        root = "/html" if "/html" in tops or not tops else tops[0] if len(tops) == 1 else ""
        self._tags[root] = None
        Tag.__init__(self, self, root)
        self._tags = {x: (self if x == root else Tag(self, x)) for x in self._tags}
        own_heads = _row_heads(cells)
        for x, (name, l, row) in cells.items():
            # a row that starts with its own heading (Publisher | IOP): what stands beside it is a value, not another heading
            beside = "td" if name == "th" and x in own_heads else name
            self._links[x] = [Tag(self, x, beside if i else name, [dict(l, text=c)], self._tags[x]) for i, c in enumerate(row)]
        for x, lines in self._own.items():  # links inside a line of text are elements too
            t = self._tags[x]
            for l in lines if t.name != "a" else ():
                have = {d.attrs.get("href") for d in t.descendants if d.name == "a"}
                for i, (words, u) in enumerate(_LINK.findall(str(l.get("text") or ""))):
                    if _href(url, u) not in have:
                        cell = next((c for c in self._links.get(x, []) if c.name != "a" and u in c.lines[0]["text"]), None)
                        (self._links.setdefault(x, []) if cell is None else cell._in).append(
                            Tag(self, x, "a", [dict(l, text="[%s](%s)" % (words, u), control=bool(l.get("control")) and i == 0)], cell or t))

    @property
    def title(self):
        """The page title."""
        # the store holds the document's own title; a first h1 is often the site's (arXiv: "Bibliographic and Citation Tools")
        got = Database.cypher("MATCH (p:Page) WHERE p.url = '%s' RETURN p.title" % str(self.url).replace("'", "%27"))
        if got and got[0][0]:
            return str(got[0][0]).strip()
        t = self.find("title") or self.find("h1")
        return t.text.split("\n")[0] if t else ""

    def search(self, query, k=5):
        """Passages closest to a query.

        This page's passages closest in meaning to `query`, as Tags."""
        hits = [h for h in Database.search(query, max(20, k * 4)) if h.get("url") == self.url]
        out = []
        for h in hits:
            c = _domvec_get("/chunk/" + _up.quote(str(h.get("cid")), safe="")) or {}
            t = self._tags.get(c.get("xpath"))
            if t is not None and t not in out:
                out.append(t)
        return out[:k]

    def __repr__(self):
        return "<Page %s: %d tags%s>" % (self.url, len(self._tags), "" if self._part is None else ", one passage")


def soup(url):
    """A page as a tag tree.

    A web page or a note (its path) as a BeautifulSoup-style tree; a new web page is opened and full-scanned
    first."""
    url = _url(url)
    if not _note_file(url) and url not in pages():
        if url.startswith("vault://"):
            raise FileNotFoundError("no note at " + url.split("/", 3)[-1])
        Browser.go(url)
    return Page(url)


class _ActionChain:
    """Selenium-style fluent browser routine builder mirroring `{\"browser\": ...}` tool calls (`G-457`)."""
    def __init__(self, base, note_fn, browser=None):
        self._base, self._browser = base, browser
        self._note_fn = note_fn
        self._steps = []

    def go(self, url):
        """Add: open an address."""
        self._steps.append(("go", {"url": str(url)}))
        return self

    def search(self, query):
        """Add: search the web."""
        self._steps.append(("tool", {"browser": {"search": str(query), "back": False, "forward": False, "chunks": True}}))
        return self

    def next_chunk(self):
        """Add: go to the next chunk."""
        self._steps.append(("tool", {"browser": {"next_chunk": True, "back": False, "forward": False, "chunks": False}}))
        return self

    def prev_chunk(self):
        """Add: go to the previous chunk."""
        self._steps.append(("tool", {"browser": {"prev_chunk": True, "back": False, "forward": False, "chunks": False}}))
        return self

    def click(self, target):
        """Add: press a control."""
        self._steps.append(("tool", {"browser": {"click": str(target), "back": False, "forward": False, "chunks": False}}))
        return self

    def fill(self, address_or_target, value):
        """Add: type into a field."""
        self._steps.append(("fill", {"target": str(address_or_target), "value": str(value)}))
        return self

    def back(self):
        """Add: go back."""
        self._steps.append(("tool", {"browser": {"back": True, "forward": False, "chunks": False}}))
        return self

    def forward(self):
        """Add: go forward."""
        self._steps.append(("tool", {"browser": {"back": False, "forward": True, "chunks": False}}))
        return self

    def to_tool_calls(self):
        """The steps as plain data.

        Export queued steps as 1-to-1 slim ` ```tool ` dicts."""
        out = []
        for kind, payload in self._steps:
            if kind == "tool":
                out.append(dict(payload))
            elif kind == "go":
                out.append({"browser": {"search": payload["url"], "back": False, "forward": False, "chunks": True}})
            elif kind == "fill":
                out.append({"browser": {"click": payload["target"], "value": payload["value"], "back": False, "forward": False, "chunks": False}})
        return out

    def perform(self):
        """Run the steps in order.

        Execute all chained steps in order against `/tool_cell` and `_domvec_asks`."""
        results = []
        if isinstance(self._browser, _NamedBrowser):
            b, steps = self._browser, self._steps[:]
            self._steps.clear()
            for kind, p in steps:
                got = b.go(p["url"]) if kind == "go" else b.fill(p["target"], p["value"]) if kind == "fill" else b._step(p["browser"])
                results.append(dict(got, kind=kind))
            return {"ok": True, "steps": len(results), "results": results}
        note = self._note_fn() or "kernel"
        for kind, payload in self._steps:
            if kind == "go":
                _domvec_asks.append({"go": payload["url"]})
                results.append({"kind": "go", "url": payload["url"], "ok": True})
            elif kind == "fill":
                got = _TOOLS.call({"browser": {"click": payload["target"], "value": payload["value"], "chunks": False}}, note=note)
                acts = [a["act"] for a in got.get("asks") or [] if a.get("act")]
                results.append({"kind": "fill", "address": acts[0]["address"] if acts else "", "value": payload["value"], "ok": bool(acts)})
            elif kind == "tool":
                req = _ur.Request(self._base + "/tool_cell",
                                  data=_json.dumps({"note": note, "spec": payload}).encode(),
                                  headers={"content-type": "application/json"})
                with _ur.urlopen(req, timeout=60) as r:
                    got = _json.load(r) or {}
                _domvec_asks.extend(got.get("asks") or [])
                results.append({"kind": "tool", "ok": bool(got.get("ok", True)), "summary": got.get("summary") or "", "markdown": got.get("markdown") or ""})
        applied = list(results)
        self._steps.clear()
        return {"ok": True, "steps": len(applied), "results": applied}

    def __repr__(self):
        return f"ActionChain(steps={len(self._steps)})"

class _GymBrowser:
    """Minimal gym Python API for the browser & its patricia-trie chunks (`G-457`).
    Mirrors `{\"browser\": ...}` tool cells with `Browser.chunks` (Soup-style) and `Browser.chain()` (Selenium-style)."""
    def __init__(self, base):
        self._base = base

    @property
    def url(self):
        """Address of the page shown."""
        return WebBrowser.url

    @property
    def title(self):
        """Title of the page shown."""
        return WebBrowser.title

    @property
    def chunks(self):
        """The open page in chunks."""
        return _ChunkCollection(self)

    def chunk(self, cid):
        """One chunk by its id."""
        return _ChunkSoup(cid, browser_ref=self)

    def go(self, url):
        """Open an address."""
        return WebBrowser.go(url)

    def open(self, urls, at_most=1):
        """Read pages into the world.

        One address gives its page. 273: of several, open (and full-scan) up to `at_most` pages not opened before; returns the
        urls still waiting, so a cell re-runs until it returns []. A load plus full scan is
        up to ~45 s and a cell has 60 s (a timeout kills the kernel and its state), so 1 a
        run. Pages the store already holds count as opened: their scan is not redone. A
        page whose go failed is NOT counted as opened."""
        one = isinstance(urls, (str, Tag))
        urls = [urls] if one else list(urls)
        held = set(pages()) if urls else set()
        _OPENED.update(_url(u) for u in urls if _url(u) in held)
        todo = [u for u in urls if _url(u) not in _OPENED]
        for u in todo[:int(at_most)]:
            got = self.go(u)
            # a site's bot check (Amazon redirected to /checkpoint/continue after 2 searches,
            # 2026-12-18) is not the page: stop, never count it opened, never try to pass it
            at = str(self.url or "")
            if _gym_re.search(r"/checkpoint|captcha|/sorry/|robot.?check|challenge", at, _gym_re.I):
                raise RuntimeError("bot check at %s -- stopped; not solved from here" % at[:120])
            if not isinstance(got, dict) or got.get("ok") is not False:
                _OPENED.add(_url(u))
        left = [u for u in todo if _url(u) not in _OPENED]
        if one and left:
            raise RuntimeError("%s did not open" % _url(left[0]))
        return soup(urls[0]) if one else left

    def _step(self, spec):
        return _TOOLS.call({"browser": dict({"back": False, "forward": False, "chunks": False}, **spec)})

    def search(self, query, chunks=True):
        """Search the web."""
        return self._step({"search": str(query), "chunks": bool(chunks)})

    def click(self, target):
        """Press a button or link."""
        return self._step({"click": str(target)})

    def fill(self, target, value):
        """Type into a field."""
        return self.chain().fill(target, value).perform()

    def next_chunk(self):
        """Go to the next chunk."""
        return self._step({"next_chunk": True})

    def prev_chunk(self):
        """Go to the previous chunk."""
        return self._step({"prev_chunk": True})

    def controls(self, url=None):
        """Buttons and fields on the page."""
        return self.chunks(url).controls()

    def wait_for(self, text, timeout=15.0):
        """Wait until a text appears.

        253: wait until a chunk of the page shown holds `text`; that chunk, or None."""
        end = _time.time() + float(timeout)
        while _time.time() < end:
            ch = _ChunkCollection(self).find(text)
            if ch is not None:
                return ch
            _time.sleep(0.5)
        return None

    def chain(self):
        """Queue steps, then run them.

        Start a Selenium-style fluent `ActionChain` (`Browser.chain().search(...).next_chunk().click(...).perform()`)."""
        return _ActionChain(self._base, lambda: vars(__main__).get("_domvec_note") or "kernel", self)

    def __repr__(self):
        return f"Browser(url={self.url!r}, chunks, chain)"


#: A button with these words is about the search box, or another way to search; it does not send what was typed.
_NO_SUBMIT = _gym_re.compile(r"\b(clear|reset|toggle|open|close|hide|show|cancel|delete|remove|advanced|voice|filters?|report|icon|go to|send an?)\b", _gym_re.I)


#: True while a helper looks at a note's objects and no cell runs: the app would not answer then, so a browser stays at its
#: last address and does nothing.
STILL = [False]


class _NamedBrowser(_GymBrowser):
    """A browser of its own, named after its variable. It has its own cell in the note, under the one that made it,
    and keeps its own page: `go`, `click` and `fill` act there, whichever cell calls them."""

    def __init__(self, base, name):
        super().__init__(base)
        self.name, self._at = name, ""

    _did = 0  # acts so far: its page may differ after each

    def _live(self, ask, timeout=20):
        if STILL[0]:
            if "look" in ask and self._at:
                return {"url": self._at}
            raise RuntimeError("%s is only looked at now" % self.name)
        self._did += "look" not in ask
        who = {"name": self.name, "url": self._at}
        got = _domvec_live(dict(ask, browser=who), timeout)
        if got.get("ok") is False and "look" not in ask:
            raise RuntimeError("%s: %s" % (self.name, got.get("error") or "the app did not carry this out"))
        self._at = got.get("url") or self._at
        return got

    @property
    def url(self):
        """Address of the page shown."""
        self._live({"look": True})
        return self._at

    @property
    def title(self):
        """Title of the page shown."""
        return self.page.title

    @property
    def page(self) -> "Page":
        """Its page as a tag tree.

        The page it shows, as soup; what you click or fill in it happens in this browser."""
        _page = Page(self.url)
        _page.browser = self
        return _page

    def __getattr__(self, name):  # 317: the browser reads as the page it shows: site.find("Search").fill("tides")
        if name.startswith("_"):
            raise AttributeError(name)
        if not (hasattr(Page, name) or name in _KINDS or _TAG.fullmatch(name)):
            got = _ways().named(self.page, name, True)  # 320: the words on its page
            if got is None:
                raise AttributeError("a browser has no %r; it has: find, find_all, click, fill, search, open, title, page" % name)
            return got
        return getattr(self.page, name)

    def __getitem__(self, words):
        return self.page[words]

    def __setitem__(self, words, value):
        """site["Search"] = "tides" types into that field."""
        self.fill(words, value)

    def write(self, words, into="Search"):
        """Type words into a field.

        site.write("tides", into="Search")."""
        return self.fill(into, words)

    def submit(self):
        """Press the form's own button.

        One that says just Search, Submit, Go or Send, before one that only holds the word; never one that clears."""
        return self._send("Search", "Submit", "Go", "Send")

    def _send(self, *words):
        buttons, links = self.page.buttons.names, self.page.links  # never a field that is called Search
        links = [n for n, a in zip(links.names, list(links)) if str(a.get("href")).startswith(("#", "javascript:"))]  # one with an address leaves without the typed words
        said = next((n for have in (buttons, links) for w in words for n in have if n.lower() == w.lower()), None) or next(
            (n for w in words for n in [*buttons, *links] if _gym_re.search(r"\b%s\b" % w, n, _gym_re.I) and len(n) < 40 and not _NO_SUBMIT.search(n)), None)
        if said:
            return self.click(said)
        raise LookupError("no button here says %s or %s" % (", ".join(words[:-1]), words[-1]))

    def go(self, url):
        """Open an address or a link.

        Open an address, or the link on this page that says `url`: site.go("Trie")."""
        if isinstance(url, str) and not _gym_re.search(r"[/.:|]", url):
            return self.click(url)
        return self._live({"go": _url(url)}, 55)

    def open(self, urls=None, at_most=1):
        """Open pages, or a link.

        Pages into the world, `at_most` a run (see browser.open); or the link on this page that says `urls`."""
        if urls is None:  # opened already, when it was made
            return self.page
        if isinstance(urls, str) and not _gym_re.search(r"[/.:|]", urls):
            return self.click(urls)
        return super().open(urls, at_most)

    def search(self, query, chunks=True):
        """Search this site, else the web.

        Type into the page's own search box and press its button; with no such box, search the web."""
        try:
            if not self.url:
                raise LookupError
            self.fill("Search", query)
        except LookupError:
            return self.go("https://html.duckduckgo.com/html/?q=" + _up.quote_plus(str(query)))
        try:
            return self._send("Search", "Go", "Submit")  # Submit is often another form's
        except LookupError:
            raise LookupError("typed %r, but no button here says Search" % str(query)) from None

    def fill(self, target, value=None):
        """Type into a field.

        Into the field that says `target`; site.fill("tides"), or a target that calls itself a search box in other
        words, types into the page's search box."""
        if value is None:
            target, value = "Search", target
        try:
            return self._step({"click": str(target), "value": str(value)})
        except LookupError:
            if "search" not in _bare(target) or _bare(target) == "search":
                raise
            return self._step({"click": "Search", "value": str(value)})

    def click(self, target, which=None):
        """Press a button or link.

        By its words; where several different things say the same, by its number too: site.click("Download", 2)."""
        if which is None:   # the likeliest: a page has three things called Search, and one button
            return super().click(target)
        same = _which(self.page, target)
        if not 1 <= int(which) <= len(same):   # 324 e: a trace played again stops and picks
            raise LookupError("%d things here say %r: there is no number %s" % (len(same), str(target), which))
        return _ways().Did(self._live({"act": {"address": same[int(which) - 1][0], "value": None}}), self)

    press, type = click, fill

    def _step(self, spec):
        got = _TOOLS.call({"browser": dict({"back": False, "forward": False, "chunks": False}, **spec)}, url=self.url)
        if spec.get("click") and not got.get("asks"):
            raise LookupError((got.get("summary") or "no control on this page says %r" % spec["click"]) + self._near(spec))
        for ask in got.pop("asks", None) or []:
            got = dict(got, **self._live(ask))
        web._now = self
        return _ways().Did(got, self)

    def _near(self, spec):
        """The controls it could have been: the page's fields, or those that share a word."""
        words, typed = set(_gym_re.findall(r"\w{4,}", _bare(spec["click"]))), spec.get("value") is not None
        have = [(" ".join(_plain(l["text"]).split())[:40], "[ ]" in str(l["text"])) for ls in self.page._own.values() for l in ls if l.get("control") or _LINK.search(str(l.get("text")))]
        near = list(dict.fromkeys(said for said, field in have if said and (field if typed else words & set(_gym_re.findall(r"\w{4,}", _bare(said))))))
        return "; there are: " + "; ".join(near[:8]) if near else ""

    def __repr__(self):
        return "<browser %s: %s>" % (self.name, self._at or "no page yet")

    def _repr_markdown_(self):
        return "\n\n".join(filter(None, ["browser %s: %s" % (self.name, self._at or "no page yet"), self._at and _holds(self)]))


class _Web:
    """web: this notebook's browsers, each a named object. `doaj = web.browser("https://doaj.org/")` opens one named
    doaj; `web["doaj"]` finds it from any cell; `web.browsers` is all of them by name."""

    def __init__(self):
        self.browsers, self._now = {}, None

    # 320: said aloud, in the browser used last: web.go(url); web.write("tides", into="Search"); web.click("Go")

    def go(self, url):
        """Open a page.

        In the browser used last, or a new one."""
        if self._now is None:
            self._now = self.browser(url, "browser")
        else:
            self._now.go(url)
        return self._now

    open = go

    def _in(self):
        if self._now is None:
            raise LookupError("no page is open yet: web.go(url) first")
        return self._now

    def write(self, words, into="Search"):
        """Type words into a field."""
        return self._in().write(words, into)

    def click(self, words):
        """Press what says these words."""
        return self._in().click(words)

    def rows(self, **named):
        """Table rows that say so."""
        return self._in().page.where(**named)

    def text(self, below=""):
        """What stands under a heading."""
        return self._in().page.section(below).text if below else self._in().page.text

    def browser(self, url="", name="") -> "_NamedBrowser":
        """A browser named after its variable.

        Opens a browser of its own in a cell of its own. The same name again is the same browser."""
        if not name:
            import linecache
            f = __import__("sys")._getframe(1)
            m = _gym_re.match(r"\s*([A-Za-z_]\w*)\s*=\s*web\.browser\(", linecache.getline(f.f_code.co_filename, f.f_lineno))
            name = m.group(1) if m else "browser %d" % (len(self.browsers) + 1)
        got = self._now = self.browsers.setdefault(str(name), _NamedBrowser(BASE, str(name)))
        if url:
            got.go(url)
        return got

    def __getitem__(self, name) -> "_NamedBrowser":
        got = self.browsers.get(name) or _NamedBrowser(BASE, str(name))  # after a kernel restart its cell is still there
        if name not in self.browsers and not got.url:
            raise KeyError("no browser named %r; open one: %s = web.browser(url)" % (name, name))
        return self.browsers.setdefault(name, got)

    def __repr__(self):
        return "\n".join([_menu("web", self), *map(repr, self.browsers.values())])


web = _Web()

class _Tools:
    """Python mirror of ` ```tool ` cells (`G-453`, `G-457`, `G-459`): call any slim tool dict from code."""
    def __init__(self, base):
        self._base = base

    def call(self, spec, note=None, url=""):
        """Run one tool step.

        Execute a slim single-key tool dict (identical to a ` ```tool ` cell) and queue any UI asks. With `url`,
        on that page, and the asks are left to the caller."""
        n = str(note or vars(__main__).get("_domvec_note") or "kernel")
        req = _ur.Request(self._base + "/tool_cell",
                          data=_json.dumps({"note": n, "spec": spec, "url": url}).encode(),
                          headers={"content-type": "application/json"})
        with _ur.urlopen(req, timeout=60) as r:
            got = _json.load(r) or {}
        if not url:
            _domvec_asks.extend(got.get("asks") or [])
        return got

    def schemas(self):
        """The tools and their options.

        Available slim ` ```tool ` schemas (built-in toolspaces + workspace notebook tools)."""
        got = _domvec_get("/tool_schemas", missing={}) or {}
        return got.get("schemas") or {}

    def cell(self, spec):
        """A step as a cell.

        Format `spec` as a markdown ` ```tool ` block."""
        bt = chr(96) * 3
        return f"{bt}tool\n{_json.dumps(spec, indent=2)}\n{bt}"

    def __repr__(self):
        return "Tools(call, schemas, cell)"



class _AtlasCell:
    """The activation atlas (251; ATLAS_PLUGIN_DESIGN surface B): `Atlas.near("okapi", k=5)`,
    `.probe`, `.steer`, `.points(since)`. agy's stdlib client (contract v1.5), loaded on first
    use from DOMVEC_ATLAS_ROOT (default ~/Documents/activation-atlas), talking to DOMVEC_ATLAS_URL
    (default http://127.0.0.1:8890). Results name points by `source_url` + `source_xpath`: trie
    addresses, resolvable with `resolve(url, xpath)`."""
    def __init__(self):
        self._c = None

    def _client(self):
        if self._c is None:
            import os, sys
            root = os.environ.get("DOMVEC_ATLAS_ROOT") or os.path.expanduser("~/Documents/activation-atlas")
            if root not in sys.path:
                sys.path.append(root)
            from atlas.client import Atlas as _Client
            self._c = _Client(os.environ.get("DOMVEC_ATLAS_URL") or "http://127.0.0.1:8890")
        return self._c

    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)
        return getattr(self._client(), name)

    def __repr__(self):
        return "Atlas(near, probe, steer, points)"


Atlas = _AtlasCell()
atlas = Atlas  # 255: one case, lowercase


class _Notes:
    """Research notes and their links."""
    # 301 a: the spec network's own server answers (specgraph/port.py, DOMVEC_NOTES_URL). Its store is not this one:
    # a note may cite a chunk's address, and no chunk is written there.

    def _call(self, **body):
        import os
        req = _ur.Request((os.environ.get("DOMVEC_NOTES_URL") or "http://127.0.0.1:8795") + "/notes",
                          data=_json.dumps(body).encode(), headers={"content-type": "application/json"})
        try:
            with _ur.urlopen(req, timeout=60) as r:
                got = _json.load(r)
            if got.get("warning"):
                print("notes: " + got["warning"])
            return got["result"]
        except _ue.HTTPError as e:
            raise ValueError(_json.loads(e.read() or b"{}").get("error") or str(e)) from None
        except _ue.URLError as e:
            raise RuntimeError("notes: the spec network is not running (open its vault)") from e

    def search(self, query, project="domvec", k=8):
        """Find specs, prompts and replies."""
        return self._call(op="search", q=str(query), project=project, k=int(k))

    def read(self, id, project="domvec"):
        """Open one, with its links."""
        return self._call(op="read", id=str(id), project=project)

    def add(self, title, text, project="domvec"):
        """Write or extend a note."""
        return self._call(op="add", title=str(title), text=str(text), project=project)

    def __repr__(self):
        return "notes(search, read, add)"


notes = _Notes()

def _holds(x):
    """What a page or a browser alone on a line says of itself first: the names a cell can use (320, 1). A table's own first
    row is its columns already."""
    if isinstance(x, Tag) and x.name == "table":
        return ""
    from domvec.cell_hooks import outline
    return "  \n".join("*%s*" % l.replace("*", "\\*") for l in outline(x).split("\n") if l)


_GAP = _gym_re.compile(r"(?<!\\)\|")  # between two cells


def _ruled(rows):
    """Lines of markdown, each table in them with the line under its first row that makes it one."""
    out = []
    for i, r in enumerate(rows):
        starts = r.startswith("|") and not (i and rows[i - 1].startswith("|"))
        if starts and out and out[-1]:
            out.append("")
        out.append(r)
        if starts and not (i + 1 < len(rows) and _gym_re.fullmatch(r"\|[\s:|-]+\|", rows[i + 1])):
            out.append("|" + " --- |" * (len(_GAP.split(r)) - 2))
    return "\n".join(out)


#: A picture's link, drawn as its own address in front of it.
_PICTURED = _gym_re.compile(r"\[(https?://[^\s\]]+)\]\(<?\1>?\)\s*(!\[[^\]]*\]\([^)]*\))")


def _md_shown(t):
    """An element's markdown as Obsidian must read it to draw what the page shows (330): a footnote's "[58]" is not a link to
    a note called 58, and a linked picture is a picture. A note's own markdown stays as written."""
    if t.page._src:
        return t.md
    md = _gym_re.sub(r"\[\[ ?([^\[\]]*?) ?\]\](?=\()", r"[\\[\1\\]]", t.md)
    return _PICTURED.sub(r"[\2](\1)", md)


def _as_md(x):
    """What a cell shows for page elements: one as its markdown, several as a numbered list, rows of them (dicts) as a
    table. None for anything else."""
    if not isinstance(x, Tag):
        if isinstance(x, dict):  # each thing it holds under its name (324 b); one of plain values stays as Python shows it
            parts = [(k, _as_md(v)) for k, v in list(x.items())[:50]]
            return "\n\n".join("**%s**\n\n%s" % (k, str(x[k]) if md is None else md) for k, md in parts) if any(md is not None for _, md in parts) else None
        if isinstance(x, (list, tuple)) and x and all(isinstance(r, dict) and r for r in x):
            names = list(dict.fromkeys(k for r in x for k in r))
            # a search's result stands in a table as its title, a link; whole, it filled the table with its passage and its site's icon
            brief = lambda s: s.split("\n")[0] if _gym_re.match(r"\[[^\n]*\]\(\S+\)\n", s) else s
            cell = lambda v: "" if v is None else " ".join((brief(_md_shown(v).strip()) if isinstance(v, Tag) else str(v)).split()).replace("|", "\\|")
            rows = [names, ["---"] * len(names)] + [[cell(r.get(k)) for k in names] for r in x[:500]]
            return "\n".join("| " + " | ".join(map(str, r)) + " |" for r in rows) + ("\n\n%d more" % (len(x) - 500) if len(x) > 500 else "")
        if not isinstance(x, (list, tuple, set, frozenset)) or not x or not all(isinstance(t, Tag) for t in x):
            return None
        table = x[0].find_parent("table") if isinstance(x, (list, tuple)) and all(t.name == "tr" and t.md.startswith("|") for t in x) else None
        if table is not None and all(t.find_parent("table") is table and len(_GAP.split(t.md)) == len(table.columns) + 2 for t in x):  # rows of one table: that table, shorter
            return _ruled(["| " + " | ".join(table.columns) + " |"] + [_md_shown(t) for t in x[:500]]) + ("\n\n%d more" % (len(x) - 500) if len(x) > 500 else "")
        rows = [_as_md(t) + ("\n*from <%s>*" % t.page.url.replace(" ", "%20") if t.hit else "") for t in list(x)[:50]]
        return "\n".join("%d. %s" % (i + 1, r.replace("\n", "\n   ")) for i, r in enumerate(rows)) + (
            "\n\n%d more" % (len(x) - 50) if len(x) > 50 else "")
    if x.name == "table" and any(x.columns) and not x.md.startswith("|"):  # its head is stored by itself: drawn as its first row (330)
        whole = _as_md(list(x.rows)) or ""
        if whole.startswith("|"):
            return whole
    # an image with no words is the page's decoration (a site's icon, full width in a note): shown only where it is all there is
    rows = _md_shown(x).split("\n")
    rows = [r for r in rows if not _gym_re.fullmatch(r"!\[\]\([^)]*\)", r)] or rows
    # shown, not run: a printed cell is not a cell of this note, and a comment would end the note's own output block
    rows = [_gym_re.sub(r"^(\s*)(`{3,}|~{3,})\s*[^\s`].*$", r"\1\2text", r) for r in rows if not r.lstrip().startswith("<!--")]
    # shortcut: a whole long page shows its first 500 lines; print its parts for the rest
    return _ruled(rows[:500]) + ("\n\n%d more lines" % (len(rows) - 500) if len(rows) > 500 else "")


def _ipython():
    ip = __import__("sys").modules.get("IPython")
    return ip and ip.get_ipython()


def _print(*args, sep=" ", end="\n", file=None, flush=False):
    """print(), where page elements come out as the markdown they are and everything else as text (312 e)."""
    import builtins
    show = file is None and _ipython()
    line = []

    def text(end):
        if line:
            builtins.print(*line, sep=sep, end=end, file=file, flush=flush)
            line.clear()
    for a in args:
        md = _as_md(a) if show else None
        if md is None:
            line.append(a)
        else:
            text("\n")
            show.display_pub.publish({"text/plain": md, "text/markdown": md})
    if line or not args or not show:
        builtins.print(*line, sep=sep, end=end, file=file, flush=flush)


def _said_nothing(result):
    """After a cell whose answer is empty: what was looked through, in one line."""
    got = result.result
    if result.success and isinstance(got, (list, tuple, dict, set)) and not got:
        from domvec.cell_hooks import nothing
        print(nothing(result.info.raw_cell, __main__.__dict__) or "Nothing: an empty %s." % type(got).__name__)


_GONE = object()
_MADE = {}  # a cell -> (the questions it stands under, the names it made); the newest last
_WERE = {}  # what a name was before any cell made it


def _stand(seen, defs=()):
    """A name means what the nearest cell above made (324 e): `seen` says which cell that is (`dataflow.place`). What only a
    cell below or another question made is not there. Names no cell is known to make are left alone."""
    names = vars(__main__)
    for n in {n for _, made in _MADE.values() for n in made} | {n for n in seen if any(n in m for _, m in _MADE.values())}:
        key, under = seen.get(n) or (None, None)
        if key in _MADE:
            got = _MADE[key][1].get(n, _GONE)
        else:  # that cell was changed and not run since: what was last made there
            got = next((m[n] for u, m in reversed(list(_MADE.values())) if u == under and n in m), _GONE)
        got = _WERE.get(n, _GONE) if got is _GONE else got
        if got is _GONE:
            names.pop(n, None)
        else:
            names[n] = got
    for n in defs:
        if n in names and n not in _WERE and not any(n in m for _, m in _MADE.values()):
            _WERE[n] = names[n]


def _made(key, under, defs):
    """What the cell that just ran holds, kept as its own."""
    names = vars(__main__)
    _MADE.pop(key, None)
    _MADE[key] = (under, {n: names[n] for n in defs if n in names})
    while len(_MADE) > 200:  # shortcut: the oldest of 200 cells is forgotten; forget by what the note still holds if it matters
        _MADE.pop(next(iter(_MADE)))


def _show_markdown():
    """In a notebook kernel, a cell that ends in page elements shows them as the markdown they are."""
    ip = _ipython()
    if ip:
        for t in (list, tuple, set, frozenset, dict):
            ip.display_formatter.formatters["text/markdown"].for_type(t, _as_md)
        for old in [f for f in ip.events.callbacks["post_run_cell"] if getattr(f, "__name__", "") == "_said_nothing"]:
            ip.events.unregister("post_run_cell", old)  # connected again: once is enough
        ip.events.register("post_run_cell", _said_nothing)


def connect(base):
    """Bind to the sidecar at `base`; the names a cell sees."""
    global BASE, Database, WebBrowser, Agent, Search, Terminal, model
    BASE = base
    Database = _Database(BASE)
    WebBrowser = _WebBrowser(BASE)
    Agent = _Agent(BASE)
    Search = _Search()
    Terminal = _Terminal()
    _show_markdown()
    from domvec.fence_model import _Library
    model = _Library(run_role)  # 255: `model` replaces Chat; classes from the GGUF header
    # Every name, private helpers and import aliases too: the vault boot's `Chat` uses `_ur`/`_json`.
    return dict({n: v for n, v in globals().items() if not n.startswith("__") and n not in _OWN}, print=_print, re=_gym_re)


def gym():
    """The gym API (`browser`) over the connected sidecar."""
    global Browser, browser, _TOOLS
    _TOOLS = _Tools(BASE)  # the browser's backend (/tool_cell); not a name a cell sees (252, 255)
    Browser = browser = _GymBrowser(BASE)  # 255: `browser`, lowercase
    WebBrowser.chain = Browser.chain
    WebBrowser.soup = lambda url=None: Browser.chunks(url)
    return {"Browser": Browser, "browser": browser}


#: 316: the names a reader and a model are shown, in suggestions, tool panels and cards. The rest go on working.
SHOWN = ("search", "world", "ego", "web", "soup", "model")  # 328: one search over all three places

# Browser and browser come from gym() alone: handed out here, a second connect kept the first one's address
_OWN = {"connect", "gym", "EXPORTS", "BASE", "_OWN", "SHOWN", "Browser", "browser"}
EXPORTS = ['soup', 'Tag', 'Page', 'Database', 'WebBrowser', 'Agent', 'Search', 'Terminal', 'search', '_domvec_drain_asks', 'create', 'link', 'invoke', 'commit', 'review', '_domvec_live', '_domvec_get', 'similar', 'chunk', 'page_form', 'resolve', 'pages', 'ego', 'world', 'types', 'check', 'focus', 'unfold', 'attach', 'view', 'run_role', 'browse', '_domvec_asks']
