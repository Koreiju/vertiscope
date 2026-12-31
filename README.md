# Mortegon 

#### (*mort-* “death” from Latin *mortis*, *-gon* “shape, form” from Greek *-γών* “angle, corner”)  
#### **Pronunciation:** /ˈmɔːr.tɪˌɡɒn/

![The world of pieces seen from inside; a page opened and its pieces joining it; a question asked and its answer flown to; a wish written in a notebook and the code a small model wrote for it](docs/media/mortegon.gif)

*Filmed in the plugin, over a small vault of Wikipedia's astronomy pages. Waiting times are shortened, and the picture zooms in where it helps.*

An **Obsidian plugin** that turns the web you browse into a navigable 3D
*interactive ai organism per your intelligent design, all on your laptop GPU,* with an "ego" that sits at the centre of view: a manipulable orientable embedding-solid, and a 2D/3D computation graph of your own tool space. The 3D world you see is your database...

So what do you save to it? 

Mostly two things: 
1. The digital traces from unstructured web data in the General case (see below)
2. The 'readouts' of what you make of your ego. the ego is a computation graph you talk to. Interacting with the AI designs digital traces as simple tasks with *very very very smol and orthodox* code-gym style tools... MCP is too dumb for models of these receptive fields. 

Everything is driven by one data structure: a **patricia trie keyed on
`url : xpath : markdown line : content`**, built in-page by a recursive,
shadow-DOM-aware MutationObserver fold, and streamed in O(Δ) time as diffs into the graph.

**[Films](#films)** · **[What you do with it](#what-you-do-with-it)** · **[Install](#install)** · **[Use](#use)** · **[Behind an app of your own](#the-web-tools-as-a-backend)** · **[Developing](#developing)** · **[The distiller underneath](#the-distiller-underneath)**

## Films

What is new is shown as a film: a notebook played in the running plugin with a real pointer, in an empty vault, while every frame is watched for jumps, lag and flicker. What the filming finds wrong is mended, and filmed again. Newest first.

- **Journals, start to end** (2026-12-30). *"A search for and an automatic collection of all possible sources of reputable literature."* Twelve cells of one to five lines: the web is asked for lists of journals, a small decision model on the laptop keeps the real ones, the tables on the pages are read as Python objects, and out comes an index that links each journal to its website and to the saved passage it was described from. Cells that read what an earlier cell made run by themselves. [The whole film, 2½ minutes](docs/media/journals-start-to-end.mp4).

  ![The journals notebook played from an empty vault: search results become pieces in the 3D world, a table is read from a web page, the journals' own pages are saved one after another, and the finished index is scrolled through](docs/media/journals-start-to-end.gif)

  It took thirteen takes. Found by filming it, and mended: every result threw the page back to the text cursor; a cell over its minute lost every variable of the notebook; the links blinked at each full redraw, 800 times in one film; a cell nobody had played yet put a red error under one nobody had touched. Still to do: when a long page lands, the orbs change size in one frame.

- **The glow goes with the zoom** (2026-12-29). The same zoom filmed twice, as it was and as it is, with the glow measured in every frame under each: six jumps before, none now.

  ![Two zooms side by side; under the left one the glow's line jumps, under the right one it follows the distance](docs/media/real-case-glow.gif)

- **The plugin in use** (2026-12-29): the film at the top of this page.

## The plugin

| Pane | What it is |
|---|---|
| **3D graph** | Every scanned chunk a node, placed by a UMAP of its embedding (position and colour); pages unfold into their chunks; hover presents a chunk's picture, a click opens its panel. Plain scroll zooms the 3D view. Idle, the scene slowly turns (`drift` on the bar). |
| **The ego** | The tool space as one graph: the ego at the centre, browsers, slates, notebooks with their cells and readouts, tagged web chunks. In 2D it is a plane on the camera -- centred, a fixed distance from the lens in every view, so it never drifts with a pan -- and the 2D plane editor's cards place their nodes on it; `ego 2D` / `ego 3D` switches to its spatial layout. Drag any of its nodes to move it; shift+scroll zooms its plane; a click selects, and a tagged chunk's node opens that chunk's panel. The `? 2D`, `? 3D` and `? tools` buttons on the bar list every gesture. |
| **Browser cell** | An Electron webview in an Obsidian tab. As you browse, the sensor folds each DOM mutation (open shadow roots included, recursively) into the trie and streams the diff to the graph. uBlock Origin is bundled. |
| **Panels** | A chunk's markdown, each line carrying its trie address; controls in it act on the live page through that address. |
| **Notebook / slates** | Python cells in notes, run on a kernel; their inputs and outputs are wired into the ego graph. |
| **Search** | Retrieval over the store (frequency x PageRank x semantic), drawn as light in the 3D graph. |

Behind it runs a **sidecar** (Python): a supervisor with a front proxy and a
worker that holds the store (kuzu graph + vectors), the embedder and the UMAP
projector. The plugin starts it (the `sidecar` button) and every child process
is windowless.

## What you do with it

**Open a page.** Browse as usual in the browser cell. What you read is cut into pieces, and each piece becomes a node of the
world, near the pieces that mean something similar. Hover one to see it; click it to open it.

**Ask.** Type a question into *database retrieval*. `ego`, `world` and `web` choose where it looks: in your own notes, in the pages
you have read, on the web. The best answer is flown to, and its panel opens.

**Make something of it.** A notebook is a plain markdown note with cells. An empty cell shows what it can do:

```python
search("words")             # pages read, the web and your notes
soup("https://…")           # read a page
web.browser("https://…")    # open a browser
ego.open("Title")           # open a notebook
model.load("chat")          # ask a small model
# in plain words              have it written
```

A page is read as an object, by the names it shows. These are the cells of the film; the second was written by the small model
from its first line:

```python
sky = web.browser("https://en.wikipedia.org/wiki/Messier_object")
objects = sky.page.find_all("table")[1]
```

```python
# the image of each nebula in Orion
nebulae = [row["Image"] for row in objects if row["Constellation"] == "Orion"]
nebulae
```

The same lists of names help you while you type and the model while it writes: grey text ahead of the cursor, Tab takes it. A near
miss in a name is put right after writing, listed, and can be undone by itself. It is a small model: of 144 such tasks it wrote 86
right the first time, so read what it wrote.

## Install

You need the Obsidian desktop app (1.4 or later), Python 3.10+, Node 18+ and
git. A GPU is optional. These steps are run as written, in a clean clone, a
clean virtual environment and a new vault, by `python -m domvec.obsidian.newuser`
(see *How it is verified*). That proof has been run on Windows 11 in Git Bash.
On macOS or Linux, write `.venv/bin/python` where it says `.venv/Scripts/python`.

**1. Get the code and its Python dependencies.**

<!-- proof: install -->
```bash
git clone https://github.com/Koreiju/vertiscope
cd vertiscope
python -m venv .venv
.venv/Scripts/python -m pip install -e ".[obsidian]"
```

The `obsidian` extra matters. Plain `pip install -e .` installs without
error, but the sidecar then dies on its first import. Everything it uses is
imported lazily, so nothing complains until the sidecar runs.

With an NVIDIA GPU, install the CUDA builds *before* that last line. PyPI's
torch on Windows is CPU-only:
`.venv/Scripts/python -m pip install torch --index-url https://download.pytorch.org/whl/cu124 "gpt4all[cuda]"`.
On the CPU builds everything works, only slower.

**2. Make the vault.** In Obsidian, *Open folder as vault* on any folder,
new or existing. That creates the folder's `.obsidian/`, which the build
installs into.

**3. Build the plugin into it.** Replace the path with your vault's:

<!-- proof: build -->
```bash
cd obsidian-plugin
npm install
DOMVEC_VAULT="/path/to/your/vault" npm run build
```

The build ends by printing `deployed main.js, manifest.json, styles.css -> ...`
with your vault's path. It refuses (`DOMVEC_VAULT is set but no .obsidian/
under ...`) if step 2 has not happened yet.

**4. Turn it on.** In Obsidian go to *Settings -> Community plugins*, choose
*Turn on community plugins*, then enable **domvec bridge** in the list.

**5. Start the sidecar once, from the repository root.** After this first
start the plugin remembers how it was started, and its `sidecar` button
restarts it.

<!-- proof: sidecar -->
```bash
.venv/Scripts/python -m domvec.obsidian supervise --workspace "/path/to/your/vault/.domvec/workspaces/default" --semantic --capture --enact --kernel
```

It serves on port 8787, which is where the plugin looks. It is up when
`http://127.0.0.1:8787/health` answers. In the proof the first start in a
fresh environment took 67-99 s: it compiles and loads torch and numba for
the first time. Later starts take about 10 s. The first start also downloads
the embedding model (nomic, about 260 MB) into gpt4all's cache.

The sidecar also indexes this repository's own Python modules into the
store, as `code://repo/...` pages, so they can be searched like any page.

**6. For cells written from plain words (optional).** The small model is not
downloaded for you. Put `Qwen3.5-4B-Q6_K.gguf` (3.5 GB) into
`~/.cache/gpt4all`, or into the folder that `DOMVEC_MODEL_DIR` names. It was
used on a laptop GPU with 8 GB. Reading, searching and the cells you write
yourself work without it.

## Use

- **Open the 3D graph** with the `domvec 3D graph` ribbon icon (or the
  command *domvec bridge: Open the 3D graph*). It is empty until something is
  scanned.
- **Open the browser cell** with the command *domvec bridge: Open the browser
  cell*, and browse to a web page (`http://` or `https://`) by typing its
  address. As it loads, its chunks stream into the store and appear in the 3D
  graph as nodes. In the proof a page was in the store 2 s after it loaded.
  In the proof a `file://` page was never stored.
- **Search** in the *database retrieval* panel of the 3D graph.
  Type a word from a page you have scanned. The results are listed in the
  panel, and the top one is flown to and its panel opened.
- **Gestures**: the `? 2D`, `? 3D` and `? tools` buttons on the graph's bar
  list every gesture.

## The web tools as a backend

The same tools can stand behind an app of your own: they read pages in your
own browser, keep them as structured, searchable data, and answer over HTTP.
The plugin is one front end; a web or phone app can be another.

```
pages you open or walk  ->  sidecar + store (your computer)  ->  your server  ->  your app
```

**1. Collect.**

| Way | What it is for |
|---|---|
| Browser cell | You browse, signed in or not. The sensor reads the page while it changes, so what an endless page loads as you scroll is stored as it arrives. Copies are kept once. |
| `domvec scan <url> --follow N --depth D` | A crawl of public pages on one host, without Obsidian, in a Firefox of its own; `-w` names the store. |
| A notebook cell | A walk you write yourself, in the browser cell, a page a run. |

A walk in a notebook cell. Run it again until it returns an empty list:

```python
site = web.browser("https://example.org/articles")
site.open(world.links("https://example.org/articles", like="/article/"), at_most=1)
```

`site.fill("Search", "...")` and `site.click("Go")` type and press by the
words on the page. The tools do not sign in for you, and stop at a site's bot
check instead of trying to pass it.

**2. Read.** `connect` gives any Python program the names a notebook has:

```python
from domvec import fence_api as dv

dv.connect("http://127.0.0.1:8787")
page = dv.soup("https://example.org/articles/1")   # a stored page, not a new visit
page.title
page.find("p", "a word in it").text                # also a pattern, css= or xpath=
page.find_all("img")[0]["src"]
page.tables[0].where("Country", "Peru")["Title"]
page.find("a", "Next").address                     # the element's own place in the page
dv.world.search("a question in your words", 10)    # by meaning, words and links
```

Without Python, the sidecar answers the same as JSON (GET):

| Route | Answer |
|---|---|
| `/pages` | the addresses of the stored pages |
| `/page_map?url=` | a page's chunks, in page order |
| `/chunk/<cid>` | one chunk: its lines, each with its address, and its media |
| `/search?q=&k=` | the nearest chunks, each with its scores: `lexical`, `semantic`, `pagerank` |

The scores come separately, so an app can order a feed by its own rule.

**3. Serve.** The sidecar answers this computer only, and must stay so: it
holds what you have read, and with `--kernel` it runs code. Put a small server
of your own in front, which gives out only what your app needs and asks for a
key:

<!-- example: feed -->
```python
import hmac, json, os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

from domvec import fence_api as dv


def item(url):
    page = dv.soup(url)
    return {"url": url, "title": page.title, "text": [p.text for p in page.find_all("p")[:3]],
            "images": [i["src"] for i in page.find_all("img")[:4]]}


class Feed(BaseHTTPRequestHandler):
    def do_GET(self):
        at = urlsplit(self.path)
        if not hmac.compare_digest(self.headers.get("X-Key", "").encode(), os.environ["FEED_KEY"].encode()):
            return self.send_error(403)
        if at.path != "/feed":
            return self.send_error(404)
        site = parse_qs(at.query).get("site", [""])[0]
        body = json.dumps([item(u) for u in dv.world.pages(site)[:20]]).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    dv.connect("http://127.0.0.1:8787")
    ThreadingHTTPServer(("127.0.0.1", 8900), Feed).serve_forever()
```

To reach it from a phone, use a private network between your devices (a VPN)
or HTTPS in front of it; on an open network the key can be read. Picture
addresses may be relative to their page and may run out, so an app that must
keep pictures saves its own copies.

**Limits.** Reading works with Obsidian closed. The browser cell, and
everything that presses or types, needs the plugin open. The store has one
writer at a time. A site's terms still apply to what you collect, and what you
read while signed in may be about other people: keep it on your own devices.

## Developing

This repository is itself a vault, so a plain `npm run build` in
`obsidian-plugin/` installs into its own `.obsidian/`; `DOMVEC_VAULT=<path>`
installs elsewhere. Every build says where it wrote. Its store is started
with an explicit port beside the default:

```bash
python -m domvec.obsidian supervise --workspace build/<store> --port 8788 --semantic --capture --enact --kernel
```

### How it is verified

Not by a green suite alone. Each requirement has a **live check** that runs
inside the running plugin (`obsidian-plugin/checks/live.mjs`), reloads the
plugin first so the code under test is the code that is loaded, and carries a
**planted arm** -- the defect put back on purpose -- that must fail, so a
check that cannot fail is caught. They are run through the project's MCP
server (`domvec/obsidian/mcp.py`: `confirm`, `pipeline_profile`,
`app_anomalies`, `hang_watch`, ...), gated on the reader being idle.
`python -m pytest -q` covers the backend.

The install steps above are proved the same way. `python -m domvec.obsidian.newuser`
runs the README's own marked blocks in order:

- in a fresh clone, with a fresh venv and a new vault;
- in an Obsidian on a profile of its own, beside your running one, with
  nothing it could inherit;
- then it browses a local page, waits for it to reach the graph, and finds it
  by search.

Its planted arm puts back `pip install -e .`, and must fail.

### Where the design lives

- `docs/PLUGIN_GOAL.md` -- the user's own words, verbatim and dated; binding.
- `docs/PLUGIN_PRD.md` -- those words decomposed into numbered requirements.
- `docs/OPEN_WORK.md` -- what is done, measured, and still open.
- `docs/AFFINE_MAP_GOAL.md` -- the sensor's goal: the affine map from the shadow DOM to the REPL.

## The distiller underneath

What follows is the backend the plugin is built on -- the scanner, the
content-address trie, the markdown renderer and the store -- usable on its
own from the command line.

Scan pages into a **universal content-address trie**, render them as markdown
that links back to the DOM, index them three ways, and browse the result in an
interactive terminal.

```bash
domvec scan https://quotes.toscrape.com/scroll     # live, streaming, incremental
domvec find "einstein world"                       # pagerank x frequency x semantic
domvec browse                                      # click, scroll, type, navigate
```

<details>
<summary><b>How it works, what it measures, and its commands</b></summary>

### The one output type

Everything the scanner finds is reported as a **content address**:

```
(url tree, absolute xpath, content tag, firing detector[sub])

https://x.test/p | /html/body/main[1]/ul/li[4]/a | urls.internal | href
```

The absolute xpath is what the trie is keyed on and what retrieval hands
back, so a hit is always a place in a document you can go to. The generalized
(landmark-anchored) and relative forms are *derived* — they are the input
boundaries to hashing and dedup, never the key.

The last component is why the address is a key at all. One accessor can hold
several values — `srcset` is a list, a `<style>` block holds many urls, an
`ld+json` script holds a whole document — so the address carries the position
*within* the accessor: a candidate index, a character offset, a JSON pointer.
Always intrinsic to the value, never an emission counter, so anyone holding
the address can re-resolve it.

Measured over the frozen corpus — **136 pages across 109 hosts**, 40 MB, from
minimal static pages to a 2.6 MB Wikipedia table, thirteen scripts, plain-text
RFCs and JavaScript shells: **344,876 detections, 342,939 addresses, zero
carrying two different values.** Walk order reproduces the DOM exactly on
every page.

The tool accepts its own output. `find --addresses` prints an id, and that id
goes straight back in — to `domvec where`, which resolves it to the chunk it
anchors with the line marked in context, or to the REPL's `open`, which loads
the page and scrolls to it. Three spellings work: the id, the full injective
key, and the absolute xpath, which is the one a person can read off a page.

### The three checkpoints

```
   live page
      │  streaming snapshots, unchanged subtrees pruned in-page
      ▼
1. universal content-address trie      absolute xpath, Merkle-hashed
      │  render, dedup, context-window chunking
      ▼
2. markdown as JSONL                   one line per unit, each anchored to an address
      │  ingest
      ▼
   kuzu graph + numpy frequency matrix
      │
      ▼
3. the interactive REPL                click · scroll · type · navigate
```

### O(delta), measured on a live scan

`domvec scan` drives the page and folds in each snapshot as it arrives. The
in-page walker hashes every subtree and is told which hashes the caller
already holds, so unchanged subtrees come back as placeholders and are spliced
locally.

```
pass      doc     wire   wire%   nodes  delta visited   pruned
   1       7K       7K  100.0%     250     76       0  100.00%
   2       7K       0K    2.1%     250      0       1   99.60%
   5      14K       8K   56.8%     464     68     101   78.23%
   6      14K       0K    1.0%     464      0       1   99.78%
```

An unchanged pass moves **2.1%** of its own document and costs **one**
subtree comparison. The pass where the page actually grew moves 57% and
visits 22% of the trie. Verified end to end by `scripts/probe_live_delta.py`,
which **fails** if the page under test does not actually change — a static
page yields a flattering number that proves nothing.

The same hashes make *extraction* incremental: a subtree whose `(xpath, hash)`
is unchanged is not re-examined, and its detections are reused. On a live
scan, one lookup covers an entire unchanged page; when the page grows, the
search descends only as far as the change and reuses the intact siblings.

```
pass   wire%  tag ms  reused  subtrees  delta
   1  100.0%       6       0         0     76
   2    2.1%       3      76         1      0     one lookup, whole page
   5   56.8%       7      76        14     68     grew: reuse fragments
   6    1.0%       8     144         1      0     settled: one again
```

Measured against re-tagging: **50–74% saved, byte-identical output.**

Incremental: transport, extraction, indexing, rendering. Not incremental:
parsing — the spliced document arrives as HTML and has to become a tree
before anything can look at it.

The cost of a change tracks the change *divided by the tree's branching
structure*, which is worth stating precisely because pruning skips subtrees
and a document without subtrees has none to skip:

```
trie shape (nodes/leaf)    pages   median share of trie visited for one leaf
nested   (> 2.2)             122                                      2.82%
flat     (< 1.5)               2                                    100.00%

27,534 leaves ->   110 nodes visited     a 2.6 MB Wikipedia table
   505 leaves ->   513                   a text/plain RFC
```

The two flat pages are plain-text documents, where every paragraph hangs off
one element. They are also static — nothing re-scans them — so the cost is
real and does not arise.

### Retrieval

The mortegon triple product, with the two vector axes kept apart:

```
score = pagerank · tfidf_cos · nomic_cos
```

Every factor keeps a veto, and `SearchDiagnostics` reports how many candidates
each one zeroed, so "no results" is never ambiguous — the message names which
factor did it, because the fix for each is different. `--floor` softens the
product; it is off by default so the softening is a decision someone made.

The rank factor needs a link graph, and a set of unrelated pages does not have
one. `domvec scan <url> --follow N` crawls the seed's host, taking the frontier
from the trie's own `urls.*` addresses:

```
                 unrelated pages    one crawled site
link edges                     6                  28
rank spread                 5.7x               11.3x
top-ranked                  n/a       the home page
```

With real edges, a chunk with `lex=0.163` beats one at `lex=0.289` because
nothing points at the second — which is the whole reason the factor is there.

Deduplication never touches embeddings and never needs the DOM — identical
renderings are identical strings, and the trie's content hashes are the
candidate filter with token-multiset subsumption deciding. Both are stated as
*cannot*, so both are held structurally: neither `markdown.py` nor `trie.py`
may name a vector or a document, and the retrieval-side collapse is checked by
running the same query with and without vectors loaded and comparing what
merged.

### Commands

```bash
domvec scan <url>...          live streaming scan into a workspace
    --follow N --depth D      crawl N more pages from the same host
domvec index <file|dir>...    offline, no browser
domvec find "<query>"         three-form retrieval  (--addresses to trace hits)
domvec where <aid|key|xpath>  an address back to the chunk it anchors
domvec browse [url]           the interactive REPL
domvec status                 what a workspace holds

-w, --workspace DIR           default: ./build
--window N                    context window: the chunking hyperparameter
--semantic                    embed chunks (needs the nomic model)
```

A workspace is a directory:

```
build/
  graph.kuzu      addresses, chunks, embeddings, and the edges between
  freq/           the frequency matrix, as raw numpy arrays
  chunks/*.jsonl  the markdown checkpoint, one file per page
```

The semantic vectors live with their chunks because a vector is a function of
that chunk's text. The frequency vectors do not, because their idf term is a
function of the whole corpus and would go stale on the next scan.

### The REPL

Clicks, drags, the wheel, cursor placement, text fields and checkboxes, over a
markdown rendering of the page — with every line still carrying the address it
came from, so `where 42` gives you the xpath and clicking a link opens the
stored copy without touching the network.

`controls` names the pagination, menus, filters and search boxes, read off the
addresses already extracted rather than from a second index. It reads a control
twice — what it says, joined to the link by xpath, and where it goes — because
plenty of pagers have only one of the two: `1-50  51-100` has no words, and
`More` at `?p=2` has no distinctive target. Measured over the corpus by
`scripts/audit_controls.py`, which asserts both that known controls are found
and that pages without them stay empty.

With a browser attached, every action that navigates — a link, a control, a
submitted search box, `back` — re-renders the page it landed on, so what is on
screen is where the browser is.

The interaction model is a pure state machine (events in, state out), so all
of it is proved without a terminal. The mouse arrives as xterm SGR escape
sequences, which is an ordinary parser over bytes, so that is proved too.
`scripts/mouse_probe.py` closes the remaining gap by piping real click bytes
into a separate `domvec browse` process and reading the tick back out of its
rendered output.

### Quality, against the pages themselves

Every other measurement here is internal — addresses unique, chunks
partitioning them, accounting balancing. All of that can be perfect while the
markdown is garbage, because none of it compares the output to the input.
`scripts/audit_quality.py` does, over the whole frozen corpus:

```
                 median    mean     min      max
recall           100.0%   99.9%    97.6%   100.0%   content words kept
heading recall   100.0%  100.0%   100.0%   100.0%   the source's h1-h6
link recall      100.0%   99.5%    83.3%   100.0%   anchors addressed
anchored         100.0%  100.0%   100.0%   100.0%   lines carrying an address
plumbing           3.2%    8.1%     0.0%    66.7%   lines referencing a resource
duplication       20.4%   22.8%     0.0%    85.6%   lines repeating an earlier
```

No page loses more than 2.4% of its words, and every line on every page
carries an address. The four numbers that are not 100% each have a recorded
cause rather than a mystery: json leaking out of an attribute past the
*reference's* tag regex; six urls over the 500-char cap; JavaScript shells with
no content to dilute their `<head>`; and a SQL grammar reference that repeats
`expr` three hundred times because the grammar does.

### Verifying

```bash
python -m pytest                          # about 3,400 tests
python scripts/audit_addressing.py        # uniqueness, completeness, order, identity
python scripts/build_index.py             # the whole corpus, end to end (-> build-corpus/)
python scripts/probe_live_delta.py        # live scan, real O(delta)  (needs Firefox)
python scripts/probe_live_mutation.py     # a page that changes: no stale content
python scripts/mouse_probe.py             # the pointer path
python scripts/audit_controls.py          # does `controls` find real controls?
python scripts/audit_quality.py           # the output, against the page it came from
python scripts/benchmark.py               # 9 metrics over 54 pages
```

Tests are split between properties that **hold** (a regression fails) and
defects **pinned** at their measured extent — a pinned bound is recorded, not
accepted, and fixing one forces its bound to be updated rather than passing
silently. `notes/ERRATA.md` carries the reasoning; `docs/THEORY.md` carries the
results the code cites.

### Documents

| file | what it is |
|---|---|
| `docs/THEORY.md` | the mathematics, background first |
| `docs/CONTENT_EXTRACTION_RULES.md` | the domain: every category, subcategory and constant |
| `docs/METHOD.md` | how the problems here are approached |
| `docs/PROCESS.md` | how theory, code and findings feed each other |
| `notes/ERRATA.md` | what earlier revisions got wrong, and why |
| `notes/observations/` | measurements, dated |

### Requirements

Python 3.10+ and `pip install -e .` for the distiller and its CLI
(`kuzu`, `numpy`, `scipy`, `selenium`); Firefox for live scans. The Obsidian
plugin's sidecar needs `pip install -e ".[obsidian]"` (see *Install* above);
`pynput` only for the physical stage of the mouse probe.

</details>
