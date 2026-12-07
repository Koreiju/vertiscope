"""The base API objects inside a note's kernel (G-279; the mothership's F.2).

`docs/RESERVOIR_DESIGN.md` §4: the three base objects are kernel objects,
typed and read-only. `Database` is the first: `search(query)` over this
workspace's retrieval, and `cypher(query)` READ-ONLY over its store. Both go
through the sidecar's own routes, so a cell sees exactly what the app sees
and cannot write the store behind the lifecycle's back.

`BOOT` runs in the kernel before each cell (idempotent: it defines the
objects once). WebBrowser waits on the browser cell; Agent on the local model.

`search(query, db=True, duckduckgo=False, k=8)` is the first computation-graph
artifact's Python (RESERVOIR_DESIGN §6b; PLUGIN_GOAL item 32: "the minimal most
python code representation for calling a "search" function either in the db or
also in duckduckgo or just duckduckgo"). `db` is `Database.search`. DuckDuckGo
is the BROWSER CELL's web search, never a scraper of the kernel's own: the
kernel cannot reach the plugin, so it records an ASK, the sidecar drains the
asks after the cell (`DRAIN`, `asks`) and returns them in the reply, and the
plugin hands the query to the browser cell -- whose captured results reach
the store, and so `db`, like any page.
"""

import ast
import json

import re

#: Cypher that would write, or call a procedure (a checkpoint, an install),
#: is refused: the kernel reads the store, it does not edit it.
WRITES = re.compile(r"\b(CREATE|MERGE|SET|DELETE|DETACH|REMOVE|DROP|ALTER|COPY|INSTALL|LOAD|CALL|IMPORT|EXPORT)\b", re.I)

#: Planted (`G-457`): disables the minimal gym Python API (`Browser.chunks` Soup + `Browser.chain()` + `Tools`).
PLANT_NO_GYM_API = [False]

BOOT = r'''
if "Database" not in globals():
    import json as _json, time as _time, urllib.error as _ue, urllib.parse as _up, urllib.request as _ur

    class _Database:
        """Database (read-only): search(query, k=5) and cypher(query) over this workspace."""

        def __init__(self, base):
            self._base = base

        def search(self, query, k=5, where=""):
            """Ranked chunks from the store: [{cid, url, text}]."""
            url = self._base + "/search?q=" + _up.quote(str(query)) + "&k=" + str(int(k))
            if where:
                url += "&where=" + _up.quote(str(where))
            with _ur.urlopen(url, timeout=120) as r:
                got = _json.load(r)
            return [{"cid": h.get("cid"), "url": h.get("url"), "text": h.get("preview") or ""}
                    for h in (got.get("hits") or [])]

        def cypher(self, query):
            """A read-only Cypher query over the store; writes are refused."""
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

    Database = _Database(%(base)r)

if "search" not in globals():
    _domvec_asks = []

    def search(query, db=True, duckduckgo=False, k=8, where=""):
        """search(query, db=True, duckduckgo=False, k=8, where=""): the database's ranking, the web's
        (through the browser cell), or both. `where` is "ego" (the computation graph's own artifacts
        and the chunks tagged into the ego), "web" (the world without them), or "" (everything).
        The web's results arrive in the store as the cell captures them."""
        out = []
        if db:
            out += [dict(h, source="db") for h in Database.search(query, k, where)]
        if duckduckgo:
            _domvec_asks.append({"web": str(query)})
            out.append({"cid": None, "source": "duckduckgo", "pending": True,
                        "url": "https://duckduckgo.com/?q=" + _up.quote(str(query)),
                        "text": "asked of the browser cell; its results reach the store as it captures them"})
        return out[:max(int(k), 1) + (1 if duckduckgo else 0)]

    def _domvec_drain_asks():
        got = list(_domvec_asks)
        _domvec_asks.clear()
        return _json.dumps(got)

if "create" not in globals():
    # The editor's own calls (G-386; PLUGIN_GOAL 172 [3]; mortegon §3A.7: the
    # agent authors with the user's primitives, "the cards are the API"). Each
    # records an ASK; the plugin carries it out on the plane when the cell ends,
    # by the same methods the gestures use -- the kernel never writes a card.

    def create(name, body="", kind="slate"):
        """Add a card to the plane: a slate (one typed row) or a notebook (a python cell)."""
        _domvec_asks.append({"create": {"name": str(name), "body": str(body), "kind": str(kind)}})
        return {"asked": "create", "name": str(name), "pending": True}

    def link(a, b):
        """Join two cards by an undirected link, as dragging one onto the other does."""
        _domvec_asks.append({"link": [str(a), str(b)]})
        return {"asked": "link", "cards": [str(a), str(b)], "pending": True}

    def invoke(name):
        """Run a card's cells in order, each lit as the run reaches it."""
        _domvec_asks.append({"invoke": str(name)})
        return {"asked": "invoke", "name": str(name), "pending": True}

    def commit(name, *members):
        """Keep a subgraph as one card that links each of its members."""
        _domvec_asks.append({"commit": {"name": str(name), "members": [str(m) for m in members]}})
        return {"asked": "commit", "name": str(name), "members": len(members), "pending": True}

    def review(name, question):
        """Ask the reader about a card before going on: the question is written onto it."""
        _domvec_asks.append({"review": [str(name), str(question)]})
        return {"asked": "review", "name": str(name), "pending": True}

if "similar" not in globals():
    # The toolspaces' calls (G-376, G-377; COMPUTATION_GRAPH_EDITOR_SPEC §8).
    # READS go to the sidecar's own routes, as `Database` does; calls that
    # change the world in place are ASKS the plugin carries out when the cell
    # ends, and each returns a value naming what it asked (G-380: invisible to
    # name dataflow otherwise).

    def _domvec_live(ask, timeout=20):
        """253: an ask carried out NOW, while this cell runs -- the cell waits for what the app did.
        Set `_DOMVEC_ASKS_AFTER = True` for the old routing: queued, carried out when the cell ends."""
        if globals().get("_DOMVEC_ASKS_AFTER"):
            _domvec_asks.append(ask)
            return {"asked": ask, "pending": True}
        req = _ur.Request(%(base)r + "/live_ask", data=_json.dumps({"ask": ask, "timeout": timeout}).encode(),
                          headers={"content-type": "application/json"})
        with _ur.urlopen(req, timeout=timeout + 5) as r:
            return _json.load(r) or {}

    def _domvec_get(path, missing=None):
        try:
            with _ur.urlopen(%(base)r + path, timeout=120) as r:
                return _json.load(r)
        except _ue.HTTPError as e:
            if e.code == 404:
                return missing
            raise

    def similar(cid, k=8):
        """A chunk's nearest neighbours in the store: [{cid, url, text}]."""
        got = _domvec_get("/search?ref=" + _up.quote(str(cid), safe="") + "&k=" + str(int(k))) or {}
        return [{"cid": h.get("cid"), "url": h.get("url"), "text": h.get("preview") or ""}
                for h in (got.get("hits") or []) if h.get("cid") != cid]

    def chunk(cid):
        """A chunk's markdown, each line with its trie address: {cid, url, lines: [{text, key}]}."""
        got = _domvec_get("/chunk/" + _up.quote(str(cid), safe=""))
        if got is None:
            return None
        return {"cid": got.get("cid"), "url": got.get("url"),
                "lines": [{"text": l.get("text") or "", "key": l.get("key") or "", **({"control": l["control"]} if l.get("control") else {})}
                          for l in (got.get("lines") or [])]}

    def page_form(cid):
        """The saved page form of a chunk (its snapshot), or None."""
        return _domvec_get("/snapshot/" + _up.quote(str(cid), safe=""))

    def resolve(url, xpath):
        """The chunk that draws an address on a page."""
        return _domvec_get("/resolve?url=" + _up.quote(str(url), safe="") + "&xpath=" + _up.quote(str(xpath), safe=""))

    def pages(contains=""):
        """The page urls the store holds, optionally those containing a string."""
        got = _domvec_get("/pages" + ("?contains=" + _up.quote(str(contains), safe="") if contains else "")) or {}
        return list(got.get("urls") or [])

    def ego():
        """The ego: its notes and the chunks tagged into it."""
        return _domvec_get("/ego") or {}

    def types(q=""):
        """Types mined from trie-path patterns across pages (G-388): [{pattern, instances, pages, fields}]."""
        got = _domvec_get("/typegen?mine=1&limit=200") or {}
        s = str(q).lower()
        return [t for t in (got.get("types") or []) if not s or s in t["pattern"].lower() or any(s in f for f in t["fields"])]

    def check(slate):
        """The dialect's own errors over a slate's text: [{line, from, to, kind, message}]."""
        req = _ur.Request(%(base)r + "/slate_check", data=_json.dumps({"text": str(slate)}).encode(),
                          headers={"content-type": "application/json"})
        with _ur.urlopen(req, timeout=60) as r:
            return (_json.load(r) or {}).get("diagnostics") or []

    def focus(cid):
        """Fly the 3D view to a chunk's node."""
        _domvec_asks.append({"focus": str(cid)})
        return {"asked": "focus", "cid": str(cid), "pending": True}

    def unfold(url):
        """A page in the 3D view unfolded into every chunk the store holds of it."""
        _domvec_asks.append({"unfold": str(url)})
        return {"asked": "unfold", "url": str(url), "pending": True}

    def attach(cid):
        """Tag a chunk into the ego."""
        _domvec_asks.append({"attach": str(cid)})
        return {"asked": "attach", "cid": str(cid), "pending": True}

    def view(v):
        """The ego view in first or third person ("first" / "third")."""
        if str(v) not in ("first", "third"):
            raise ValueError("view is 'first' or 'third'")
        _domvec_asks.append({"view": str(v)})
        return {"asked": "view", "view": str(v), "pending": True}

if "run_role" not in globals():
    def run_role(role, prompt=None, cid=None, timeout=600, **inputs):
        """A local model ROLE run, TYPED (THROUGH_STACK_SYNTHESIS 1a-b): `chat`, `coder`,
        `code`, `plan`, `long` over a prompt -> {prose, code}; `triplex` over a chunk (cid)
        -> {entities, triples}. Returns {role, ok, value, error}: the role's type, or the
        reason it is not -- never coerced. The promise's TYPE half; check it in the next cell."""
        import time as _t
        body = dict(inputs, role=str(role), prompt=prompt, cid=cid)
        req = _ur.Request(%(base)r + "/model_run", data=_json.dumps(body).encode(),
                          headers={"content-type": "application/json"})
        try:
            with _ur.urlopen(req, timeout=60) as r:
                job = _json.load(r)
        except _ue.HTTPError as e:
            raise ValueError((_json.loads(e.read() or b"{}") or {}).get("error") or str(e))
        t0 = _t.time()
        while job.get("state") == "running" and _t.time() - t0 < timeout:
            _t.sleep(1.0)
            job = _domvec_get("/model_job?id=" + _up.quote(job["id"], safe="")) or job
        res = job.get("result") or {"role": role, "ok": False, "value": None, "error": job.get("error") or job.get("state")}
        return {k: res.get(k) for k in ("role", "ok", "value", "error")}

# Its own guard: a kernel already holding the calls above (`similar` defined)
# would otherwise never receive `browse` without a restart.
if "browse" not in globals():
    def browse(query=None, scope="web", of="", down=None, up=False, act=None, k=10):
        """The browser centroid's ONE tool (G-205): every move is this call.
        `query`+`scope` ("web" | "domain" | "page", `of` a page url) makes the
        retrieval artifact -- domain widens host -> registrable domain ->
        dual-embedding neighbours; `down=cid` opens that result's page in the
        browser cell at its address; `up=True` returns toward the query;
        `act={"address", "value"}` acts on a control in place. Returns the
        artifact; the cell's moves are carried out when this cell ends."""
        body = {"query": query, "scope": scope, "of": of, "down": down, "up": bool(up), "act": act, "k": int(k),
                "caller": globals().get("_domvec_note") or "kernel"}
        req = _ur.Request(%(base)r + "/browse", data=_json.dumps(body).encode(),
                          headers={"content-type": "application/json"})
        try:
            with _ur.urlopen(req, timeout=300) as r:
                got = _json.load(r) or {}
        except _ue.HTTPError as e:
            raise ValueError((_json.loads(e.read() or b"{}") or {}).get("error") or str(e))
        _domvec_asks.extend(got.get("asks") or [])
        return got.get("artifact")

if "WebBrowser" not in globals():
    class _WebBrowser:
        """WebBrowser: the browser cell, from a kernel. `url` -- what it shows now; `go(url)` -- asked of
        the cell, carried out when this cell ends; `chunks(url=None)` -- what the store holds of a page."""

        def __init__(self, base):
            self._base = base

        @property
        def url(self):
            """The url the browser cell shows now."""
            with _ur.urlopen(self._base + "/browser_state", timeout=30) as r:
                return (_json.load(r) or {}).get("url") or ""

        @property
        def title(self):
            """The title of the page the browser cell shows."""
            with _ur.urlopen(self._base + "/browser_state", timeout=30) as r:
                return (_json.load(r) or {}).get("title") or ""

        def go(self, url):
            """Open a url in the reader's browser cell, now (253); returns what the app did."""
            return _domvec_live({"go": str(url)})

        def chunks(self, url=None):
            """The chunk ids the store holds for a page (default: the one shown)."""
            u = url or self.url
            if not u:
                return []
            with _ur.urlopen(self._base + "/page_map?url=" + _up.quote(u, safe=""), timeout=60) as r:
                return sorted(((_json.load(r) or {}).get("chunks") or {}).keys())

        def pin(self, xpath):
            """Pin the element at an xpath of the page shown as a panel on the plane, as the right-click does."""
            _domvec_asks.append({"pin": str(xpath)})
            return {"asked": "pin", "xpath": str(xpath), "pending": True}

        def controls(self, cid=None):
            """The page's interactive fields by trie address: [{cid, key, text, control}]. One chunk, or
            the first 40 of the page shown."""
            out = []
            for c in ([cid] if cid else self.chunks()[:40]):
                got = chunk(c) or {}
                out += [{"cid": c, **l} for l in got.get("lines") or [] if l.get("control")]
            return out

        def act(self, address, value=None):
            """Act on a field in place through its trie address: press it, or type / choose `value`."""
            _domvec_asks.append({"act": {"address": str(address), "value": None if value is None else str(value)}})
            return {"asked": "act", "address": str(address), "pending": True}

        def __repr__(self):
            return "WebBrowser(url, title, go, chunks, pin, controls, act) at " + self._base

    WebBrowser = _WebBrowser(%(base)r)

if "Agent" not in globals():
    import uuid as _uuid

    class _Agent:
        """Agent: the local model, from a kernel. `ask(prompt, context=None)` -> its reply, one session
        per kernel (the model keeps the turns); `context` a list of strings or {markdown, url} dicts."""

        def __init__(self, base):
            self._base = base
            self._session = "kernel-" + _uuid.uuid4().hex[:12]
            self.model = ""

        def ask(self, prompt, context=None):
            """The local model's reply to a prompt, given chunks as context."""
            ctx = []
            for i, c in enumerate(context or []):
                if isinstance(c, str):
                    c = {"markdown": c}
                ctx.append({"cid": str(c.get("cid") or "kernel:%%d" %% i), "url": str(c.get("url") or ""),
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

    Agent = _Agent(%(base)r)

if "Search" not in globals():
    class _Search:
        """Search: minimal Python interface mirroring the `search` toolspace (`G-441`, `G-457`, `G-460`).
        `last()` -- 3D search field's query & hits; `query(q, k=8, where='', model='')` -- ranked chunks
        (optionally scoped to `model`); `similar(cid, k=8)` -- nearest neighbour chunks."""
        def last(self):
            """The search field's last query and the hits it shows."""
            import json as _sj, urllib.request as _su
            with _su.urlopen(%(base)r + "/search_last", timeout=5) as r:
                return _sj.loads(r.read().decode("utf-8"))
        def query(self, q, k=8, where="", model=""):
            """Ranked chunks from the store, optionally scoped to `where` ('ego'|'web'|'code') and `model`."""
            url = %(base)r + "/search?q=" + _up.quote(str(q)) + "&k=" + str(int(k))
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
            """Nearest neighbour chunks of `cid`."""
            return similar(cid, k=k)
        def __repr__(self):
            return "Search(last, query, similar)"
    Search = _Search()

if "Terminal" not in globals():
    class _Terminal:
        """Terminal: the terminal pane as live state (G-413). `last(pane=None)` -- the last command a
        pane ran and its output, {pane, command, output}. A cell that reads it re-runs when a command runs."""
        def last(self, pane=None):
            """The last command run in a terminal pane (default: the latest one) and what it printed."""
            import json as _tj, urllib.request as _tu, urllib.parse as _tp
            q = "?pane=" + _tp.quote(pane) if pane else ""
            with _tu.urlopen(%(base)r + "/shell_last" + q, timeout=5) as r:
                return _tj.loads(r.read().decode("utf-8"))
        def run(self, command):
            """Queue `command` on the note's terminal session (`G-457` mirror of `{\"terminal\": {\"run\": ...}}`)."""
            _domvec_asks.append({"terminal_run": str(command)})
            return {"asked": "terminal_run", "command": str(command), "pending": True}
        def __repr__(self):
            return "Terminal(last, run)"
    Terminal = _Terminal()

# Minimal "gym" Python programming interface mirroring ` ```tool ` & ` ```chunk ` cells (`G-457`).
if not %(plant_no_gym)r:
    import re as _gym_re

    class _ControlHandle:
        """Interactive affordance handle inside a web chunk: `.click()`, `.fill(value)`, `.to_tool()`."""
        def __init__(self, cid, line_dict):
            self.cid = str(cid or "")
            self.key = str(line_dict.get("control_key") or line_dict.get("key") or "")
            self.raw_text = str(line_dict.get("text") or "")
            self.kind = str(line_dict.get("cls") or line_dict.get("control") or "control")
            self.target = str(line_dict.get("target") or "")
            t = _gym_re.sub(r"^#{1,6}\s+", "", self.raw_text.strip())
            m_link = _gym_re.match(r"^\[([^\]]+)\]\(([^)]*)\)", t)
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
            """Press this control in place through its patricia-trie address."""
            got = _domvec_live({"act": {"address": self.key, "value": None}})
            return dict(got, action="click", cid=self.cid, address=self.key, text=self.text)

        def fill(self, value):
            """Enter `value` into this field through its patricia-trie address."""
            got = _domvec_live({"act": {"address": self.key, "value": str(value)}})
            return dict(got, action="fill", cid=self.cid, address=self.key, value=str(value), text=self.text)

        def to_tool(self):
            """Exact ` ```chunk ` / ` ```tool ` dict representation of this control."""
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
            return str(self._load().get("url") or "")

        @property
        def xpath(self):
            return str(self._load().get("xpath") or "")

        @property
        def lines(self):
            return list(self._load().get("lines") or [])

        @property
        def md(self):
            return "\n".join(str(l.get("text") or "") for l in self.lines)

        @property
        def text(self):
            return "\n".join(str(l.get("text") or "") for l in self.lines if str(l.get("text") or "").strip())

        @property
        def html(self):
            return str(self._load().get("html") or "")

        @property
        def controls(self):
            return [_ControlHandle(self.cid, l) for l in self.lines if l.get("control")]

        @property
        def links(self):
            out = []
            for l in self.lines:
                m = _gym_re.search(r"(?<!!)\[([^\]]+)\]\(([^)]+)\)", str(l.get("text") or ""))
                if m:
                    out.append({"text": m.group(1), "href": m.group(2), "key": str(l.get("control_key") or l.get("key") or "")})
            return out

        @property
        def media(self):
            """Images and media addressed in this chunk (`![alt](src)` / `(alt)[src]`, `G-480` / `P-W7`)."""
            out = []
            for l in self.lines:
                txt = str(l.get("text") or "")
                for alt, src in _gym_re.findall(r"!\[([^\]]*)\]\(([^)\s]+)\)", txt):
                    out.append({"alt": alt, "src": src, "kind": "image", "key": str(l.get("key") or "")})
            return out

        def find(self, query=None, kind=None):
            """First matching interactive `Control` in this chunk (by substring/regex `query` and/or `kind`)."""
            matches = self.find_all(query=query, kind=kind)
            return matches[0] if matches else None

        def find_all(self, query=None, kind=None):
            """All matching interactive `Control`s in this chunk."""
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
            """Click `target` control inside this chunk (or the first control if `target` is None)."""
            ctrl = self.find(target) if target else (self.controls[0] if self.controls else None)
            if ctrl is None:
                raise LookupError(f"no interactive control matching {target!r} in chunk {self.cid}")
            return ctrl.click()

        def fill(self, target, value=None):
            """Fill an input control inside this chunk (`chunk.fill('search', 'trie')` or `chunk.fill('trie')`)."""
            if value is None:
                value, target = target, None
            ctrl = self.find(target) if target else (self.controls[0] if self.controls else None)
            if ctrl is None:
                raise LookupError(f"no input control matching {target!r} in chunk {self.cid}")
            return ctrl.fill(value)

        def next_chunk(self):
            """Step to the next chunk on this page (`G-457`)."""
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
            """Step to the previous chunk on this page (`G-457`)."""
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
            """Render this chunk + its interactive controls as a standardized ` ```chunk ` markdown cell (`G-456`)."""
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
            return _ChunkCollection(self._browser, url=url)

        def _cids(self):
            if self._cids_cache is None:
                u = self._url or self._browser.url
                if not u:
                    self._cids_cache = []
                else:
                    got = _domvec_get("/page_map?url=" + _up.quote(u, safe=""), missing={}) or {}
                    self._cids_cache = sorted((got.get("chunks") or {}).keys())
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
            """Find the first chunk (or control if `kind` is given) matching `query` across the page."""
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
            """All chunks (or controls when `kind` is set) matching `query` across the page."""
            q = str(query or "").lower()
            out = []
            for ch in self:
                if kind:
                    out.extend(ch.find_all(query=query, kind=kind))
                elif not q or q in ch.text.lower() or ch.find(query=query) is not None:
                    out.append(ch)
            return out

        def controls(self):
            """All `_ControlHandle` objects across the page's chunks."""
            out = []
            for ch in self[:40]:
                out.extend(ch.controls)
            return out

        def __repr__(self):
            u = self._url or self._browser.url or "(no active page)"
            return f"ChunkCollection(url={u!r}, count={len(self)})"

    class _ActionChain:
        """Selenium-style fluent browser routine builder mirroring `{\"browser\": ...}` tool calls (`G-457`)."""
        def __init__(self, base, note_fn):
            self._base = base
            self._note_fn = note_fn
            self._steps = []

        def go(self, url):
            self._steps.append(("go", {"url": str(url)}))
            return self

        def search(self, query):
            self._steps.append(("tool", {"browser": {"search": str(query), "back": False, "forward": False, "chunks": True}}))
            return self

        def next_chunk(self):
            self._steps.append(("tool", {"browser": {"next_chunk": True, "back": False, "forward": False, "chunks": False}}))
            return self

        def prev_chunk(self):
            self._steps.append(("tool", {"browser": {"prev_chunk": True, "back": False, "forward": False, "chunks": False}}))
            return self

        def click(self, target):
            self._steps.append(("tool", {"browser": {"click": str(target), "back": False, "forward": False, "chunks": False}}))
            return self

        def fill(self, address_or_target, value):
            self._steps.append(("fill", {"target": str(address_or_target), "value": str(value)}))
            return self

        def back(self):
            self._steps.append(("tool", {"browser": {"back": True, "forward": False, "chunks": False}}))
            return self

        def forward(self):
            self._steps.append(("tool", {"browser": {"back": False, "forward": True, "chunks": False}}))
            return self

        def to_tool_calls(self):
            """Export queued steps as 1-to-1 slim ` ```tool ` dicts."""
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
            """Execute all chained steps in order against `/tool_cell` and `_domvec_asks`."""
            results = []
            note = self._note_fn() or "kernel"
            for kind, payload in self._steps:
                if kind == "go":
                    _domvec_asks.append({"go": payload["url"]})
                    results.append({"kind": "go", "url": payload["url"], "ok": True})
                elif kind == "fill":
                    t = payload["target"]
                    val = payload["value"]
                    # Resolve by label across current page controls if not already a full trie address.
                    addr = t if ("://" in t and t.count(":") >= 3) else ""
                    if not addr:
                        for ctrl in Browser.chunks.controls():
                            if t.lower() in ctrl.text.lower() or t.lower() in ctrl.key.lower():
                                addr = ctrl.key
                                break
                    _domvec_asks.append({"act": {"address": addr or t, "value": val}})
                    results.append({"kind": "fill", "address": addr or t, "value": val, "ok": True})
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
            return WebBrowser.url

        @property
        def title(self):
            return WebBrowser.title

        @property
        def chunks(self):
            return _ChunkCollection(self)

        def chunk(self, cid):
            return _ChunkSoup(cid, browser_ref=self)

        def go(self, url):
            return WebBrowser.go(url)

        def search(self, query, chunks=True):
            return Tools.call({"browser": {"search": str(query), "back": False, "forward": False, "chunks": bool(chunks)}})

        def click(self, target):
            return Tools.call({"browser": {"click": str(target), "back": False, "forward": False, "chunks": False}})

        def fill(self, target, value):
            return self.chain().fill(target, value).perform()

        def next_chunk(self):
            return Tools.call({"browser": {"next_chunk": True, "back": False, "forward": False, "chunks": False}})

        def prev_chunk(self):
            return Tools.call({"browser": {"prev_chunk": True, "back": False, "forward": False, "chunks": False}})

        def controls(self, url=None):
            return self.chunks(url).controls()

        def wait_for(self, text, timeout=15.0):
            """253: wait until a chunk of the page shown holds `text`; that chunk, or None."""
            end = _time.time() + float(timeout)
            while _time.time() < end:
                ch = _ChunkCollection(self).find(text)
                if ch is not None:
                    return ch
                _time.sleep(0.5)
            return None

        def chain(self):
            """Start a Selenium-style fluent `ActionChain` (`Browser.chain().search(...).next_chunk().click(...).perform()`)."""
            return _ActionChain(self._base, lambda: globals().get("_domvec_note") or "kernel")

        def __repr__(self):
            return f"Browser(url={self.url!r}, chunks, chain)"

    class _Tools:
        """Python mirror of ` ```tool ` cells (`G-453`, `G-457`, `G-459`): call any slim tool dict from code."""
        def __init__(self, base):
            self._base = base

        def call(self, spec, note=None):
            """Execute a slim single-key tool dict (identical to a ` ```tool ` cell) and queue any UI asks."""
            n = str(note or globals().get("_domvec_note") or "kernel")
            req = _ur.Request(self._base + "/tool_cell",
                              data=_json.dumps({"note": n, "spec": spec}).encode(),
                              headers={"content-type": "application/json"})
            with _ur.urlopen(req, timeout=60) as r:
                got = _json.load(r) or {}
            _domvec_asks.extend(got.get("asks") or [])
            return got

        def schemas(self):
            """Available slim ` ```tool ` schemas (built-in toolspaces + workspace notebook tools)."""
            got = _domvec_get("/tool_schemas", missing={}) or {}
            return got.get("schemas") or {}

        def cell(self, spec):
            """Format `spec` as a markdown ` ```tool ` block."""
            bt = chr(96) * 3
            return f"{bt}tool\n{_json.dumps(spec, indent=2)}\n{bt}"

        def __repr__(self):
            return "Tools(call, schemas, cell)"

    Browser = _GymBrowser(%(base)r)
    Tools = _Tools(%(base)r)
    WebBrowser.chain = Browser.chain
    WebBrowser.soup = lambda url=None: Browser.chunks(url)
else:
    for _nm in ("Browser", "Tools"):
        globals().pop(_nm, None)
'''

#: Run after each cell: the asks its calls recorded, as the repr of a JSON string.
DRAIN = "_domvec_drain_asks()"


def parse_asks(reply) -> list:
    """The asks out of `DRAIN`'s reply; [] for anything else."""
    try:
        v = (reply or {}).get("value")
        got = json.loads(ast.literal_eval(v)) if v else []
        return [a for a in got if isinstance(a, dict)]
    except Exception:                               # noqa: BLE001
        return []


def boot(base: str) -> str:
    """The bootstrap for a kernel talking to the sidecar at `base`."""
    return BOOT % {"base": base, "plant_no_gym": bool(PLANT_NO_GYM_API[0])}


#: The vault facade (P-N4): "a facade for [the vault interface] to expose local
#: jupyter terminals to the filestructure and space". Defined once per kernel;
#: each run sets `Vault.here` to the running note's folder and moves the
#: kernel's working directory there, so a cell's `open("data.csv")` reads the
#: file beside its note. Reads anywhere in the vault; writes only inside it and
#: never into `.obsidian` or `.git` -- Obsidian's own file watcher then shows
#: what a cell wrote, as it shows any file.
VAULT_BOOT = r'''
if "Vault" not in globals():
    import os as _os, fnmatch as _fn
    from pathlib import Path as _P

    class _Vault:
        """Vault: the notes' file structure. here, ls(path), read(path), write(path, text), glob(pattern)."""

        _GUARDED = (".obsidian", ".git")

        def __init__(self, root):
            self.root = _P(root).resolve()
            self.here = self.root

        def _at(self, path, writing=False):
            p = (self.here / str(path)).resolve() if not str(path).startswith("/") else (self.root / str(path).lstrip("/")).resolve()
            if p != self.root and self.root not in p.parents:
                raise PermissionError("outside the vault: %%s" %% path)
            rel = p.relative_to(self.root).parts
            if writing and rel and rel[0] in self._GUARDED:
                raise PermissionError("the vault's own settings are not written from a cell: %%s" %% path)
            return p

        def ls(self, path="."):
            """The entries of a vault folder."""
            p = self._at(path)
            return sorted((c.name + ("/" if c.is_dir() else "")) for c in p.iterdir() if c.name not in self._GUARDED)

        def read(self, path):
            """A vault file's text."""
            return self._at(path).read_text(encoding="utf-8")

        def write(self, path, text):
            """Write a vault file (inside the vault, never .obsidian or .git)."""
            p = self._at(path, writing=True)
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(str(text), encoding="utf-8")
            return p.relative_to(self.root).as_posix()

        def glob(self, pattern):
            """Vault paths matching a glob pattern."""
            return sorted(c.relative_to(self.root).as_posix() for c in self.root.rglob("*")
                          if c.is_file() and _fn.fnmatch(c.relative_to(self.root).as_posix(), pattern)
                          and c.relative_to(self.root).parts[0] not in self._GUARDED)

        def __repr__(self):
            return "Vault(here=%%r)" %% self.here.relative_to(self.root).as_posix()

    Vault = _Vault(%(root)r)
Vault.here = Vault._at("/" + %(folder)r) if %(folder)r else Vault.root
_os.chdir(Vault.here if Vault.here.is_dir() else Vault.root)

if "Chat" not in globals():
    class _Chat:
        """Chat: the chat note's turns as live state (G-412; spec 13h). `messages(note=None)` -- the
        turns of a note (default: this one) as [{role, content}], read from the note itself: the note
        is the record, this is its mirror. A cell that reads it re-runs when a turn is written."""
        def messages(self, note=None):
            """The note's turns, oldest first: [{role: user|assistant, content}]."""
            path = note or globals().get("_domvec_note") or ""
            text = (Vault.root / path).read_text(encoding="utf-8") if path else ""
            out, cur = [], None
            for line in text.split(chr(10)):
                if line.startswith("> **You** "):
                    if cur: out.append(cur)
                    cur = {"role": "user", "content": line[len("> **You** "):]}
                elif cur and cur["role"] == "user" and line.startswith("> "):
                    cur["content"] += chr(10) + line[2:]
                elif line.strip().startswith(chr(96) * 3 + "chat"):
                    break
                elif cur and cur["role"] == "user" and line.strip():
                    out.append(cur); cur = {"role": "assistant", "content": line}
                elif cur and cur["role"] == "assistant":
                    cur["content"] += chr(10) + line
            if cur: out.append(cur)
            for m in out: m["content"] = m["content"].strip()
            return out
        def send(self, prompt, note=None, system=None):
            """Stream `prompt` through the target markdown notebook's ` ```chat ` cell in-context (`G-452`)."""
            target = str(note or globals().get("_domvec_note") or "").strip()
            _domvec_asks.append({
                "chat_send": {
                    "prompt": str(prompt),
                    "note": target,
                    "system": None if system is None else str(system),
                }
            })
            return {"asked": "chat_send", "note": target, "prompt": str(prompt)[:120], "pending": True}
        def ask(self, prompt, context=None, system=None, session=None):
            """Synchronous multi-turn quantized chat call (`POST /chat_stream`, `G-444` + `G-457`)."""
            sid = str(session or globals().get("_domvec_note") or "kernel-chat")
            pins = []
            for i, c in enumerate(context or []):
                if isinstance(c, str):
                    pins.append({"cid": f"ctx:{i}", "text": c})
                elif isinstance(c, dict):
                    pins.append({"cid": str(c.get("cid") or f"ctx:{i}"), "url": str(c.get("url") or ""), "text": str(c.get("text") or c.get("markdown") or "")})
            body = {"session_id": sid, "prompt": str(prompt), "pinned": pins}
            if system is not None:
                body["system"] = str(system)
            req = _ur.Request(Database._base + "/chat_stream", data=_json.dumps(body).encode(),
                              headers={"content-type": "application/json"})
            chunks_out = []
            with _ur.urlopen(req, timeout=300) as r:
                for raw_ln in r:
                    ln = raw_ln.decode("utf-8", "replace").strip()
                    if not ln.startswith("data:"):
                        continue
                    payload_s = ln[5:].strip()
                    if payload_s == "[DONE]":
                        break
                    try:
                        ev = _json.loads(payload_s)
                        if ev.get("token"):
                            chunks_out.append(str(ev["token"]))
                    except Exception:
                        pass
            return "".join(chunks_out).strip()
        def __repr__(self):
            return "Chat(messages, send, ask)"
    Chat = _Chat()
    Chat.ask = _Chat.ask.__get__(Chat, _Chat)

if "answer" not in globals():
    import re as _re_answer

    def _domvec_card_path(name):
        """A card's vault path: the path itself, else `domvec/graph/<name>.md` (where
        `create` puts every card), else a card there whose name matches as the plane
        keys names (`editorcalls.ts` pathOf). Never a walk of the whole vault: run 89's
        first `answer` walked `build/` (250k+ files) and timed out at 60 s."""
        n = str(name)
        for cand in (n if n.endswith(".md") else n + ".md", "domvec/graph/" + (n if n.endswith(".md") else n + ".md")):
            if (Vault.root / cand).is_file():
                return cand
        key = lambda s: _re_answer.sub(r"\s+", "_", s.strip().lower())
        k = key(n[:-3] if n.endswith(".md") else n)
        folder = Vault.root / "domvec" / "graph"
        if folder.is_dir():
            for f in sorted(folder.glob("*.md")):
                if key(f.stem) == k:
                    return "domvec/graph/" + f.name
        return None

    def answer(name):
        """The reader's answer to the LAST review asked on a card (`review(name, question)`):
        the text after its `**answer:**`, or None while the reader has not written one.
        With `create` and `review`, the propose-and-approve loop (PLUGIN_GOAL 179, 180)."""
        p = _domvec_card_path(name)
        if not p:
            raise ValueError("no card %%s" %% name)
        text = Vault.read("/" + p)
        blocks = _re_answer.findall(r"(?m)^> \[!question\] review\n((?:>.*\n?)*)", text)
        if not blocks:
            return None
        m = _re_answer.search(r"(?m)^> \*\*answer:\*\*[ \t]*(.*(?:\n> (?!\*\*answer).*)*)", blocks[-1])
        got = "\n".join(l[2:] if l.startswith("> ") else l for l in (m.group(1) if m else "").split("\n")).strip()
        return got or None
'''


def vault_boot(root: str, note: str) -> str:
    """The vault facade for a kernel running `note` (vault-relative) under `root`."""
    folder = note.rsplit("/", 1)[0] if "/" in note else ""
    return VAULT_BOOT % {"root": root, "folder": folder}

#: Run after each cell: back to the vault root, out of the note's folder.
VAULT_DONE = "_os.chdir(Vault.root)"
