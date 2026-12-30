"""Three-form retrieval: PageRank x frequency x semantic.

The mortegon ranking rule is the **triple product**

    score(c) = pagerank(c) * tfidf_cos(q, c) * nomic_cos(q, c)

with the two vector axes kept apart on purpose: the frequency axis runs over
the rendered text and the semantic axis over meaning, and mixing them into one
vector would let a lexical match dilute a semantic one and vice versa. Keeping
them as separate factors means each retains a veto.

That veto is the rule's whole character, and it is sharp. A product is zero if
any factor is zero, so a chunk with no term in common with the query scores
zero *however* well it matches semantically. That is sometimes right — it is
what stops a general-purpose embedding from dragging in loosely-related
content — and sometimes wrong, since it makes pure paraphrase unfindable.

Rather than quietly soften it, this module:

* computes the strict product as specified;
* records how many candidates each factor zeroed, in
  :class:`SearchDiagnostics`, so the veto's cost is visible per query;
* offers ``floor`` as an explicit, off-by-default smoothing term, so choosing
  to soften it is a decision someone made rather than a default nobody saw.

Alignment
---------
All three factors are arrays indexed by the same integer row: the frequency
matrix hands out the row, the embedding matrix and the PageRank vector are
built against it. Scoring a query is three array reads and a multiply, with no
per-candidate lookup.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np

from .graphstore import GraphStore
from .trie import content_hash
from .vectors import EmbeddingMatrix, FreqMatrix, pagerank

__all__ = ["Hit", "SearchDiagnostics", "ThreeFormIndex"]


@dataclass
class Hit:
    """One ranked chunk, with the three factors that produced its score."""

    cid: str
    url: str
    xpath: str
    score: float
    rank: float
    lexical: float
    semantic: float
    markdown: str = ""
    #: The fourth factor: the chunk's content share (PLUGIN_GOAL 59).
    content: float = 1.0

    def preview(self, lines: int = 3) -> str:
        return "\n".join(self.markdown.split("\n")[:lines])


#: Planted: duplicates keyed on the stored markdown (empty for chunks the
#: store lost, so they all collapse into one).
_PLANT_MD_DIGEST = [False]

#: Planted (PLUGIN_GOAL 59): no content factor -- boilerplate ranks as content.
PLANT_NO_CONTENT_FACTOR = [False]
#: The least a chunk of pure boilerplate keeps of its score: weighed down, never
#: vetoed -- a page that holds the query ONLY in its controls is still found.
CONTENT_FLOOR = 0.1

#: Retrieval terms are ADDITIVE (PLUGIN_GOAL 85, 2026-11-01: "Retrieval terms
#: should be additive (i think, and normalized between 0 and 1 for their
#: components) rather than multiplicative"): each term normalized to 0..1 over
#: the query's candidates, then summed with these weights (they sum to one).
#: Whether a chunk MATCHES at all is still the lexical gate (lexical > 0), as
#: under the product -- the k/n counts keep their meaning; the terms rank.
#: Content is its share SQUARED, as G-294 found it must be: at 0.15 linear a
#: results page echoing "okapi" (share 0.78) outranked the article (0.92) --
#: 0.661 to 0.652, measured 2026-11-01 -- and squared at 0.25 it does not.
#:
#: 2026-11-15 (PLUGIN_GOAL 163, the reader's screenshot): content is no longer
#: a fourth TERM here but the same floored WEIGHT every other fuse applies.
#: As a term it could cost a chunk at most 0.25, so a search engine's results
#: page echoing the query (share 0.0) topped both lexical and semantic and
#: scored 0.61, above the code that defines `unionRect`. Item 59 asks for
#: boilerplate to be EXCLUDED, and a term only ever subtracts a share. The
#: three relevance terms keep their ratios (0.30 : 0.35 : 0.10).
#: Planted `PLANT_ADDITIVE_CONTENT_TERM`: the 0.25 term, as before.
ADDITIVE_WEIGHTS = {"lexical": 0.30 / 0.75, "semantic": 0.35 / 0.75, "pagerank": 0.10 / 0.75}
PLANT_ADDITIVE_CONTENT_TERM = [False]
#: The weights the planted arm restores.
_ADDITIVE_WITH_TERM = {"lexical": 0.30, "semantic": 0.35, "pagerank": 0.10, "content": 0.25}
#: The default fuse. Planted (`PLANT_PRODUCT_FUSE`): the triple product, as before.
DEFAULT_FUSE = ["additive"]
PLANT_PRODUCT_FUSE = [False]
#: Planted (PLUGIN_GOAL 93): the code graph's PageRank not used.
PLANT_NO_CODEGRAPH = [False]
#: Planted (G-372 step 2): a ref query re-encodes the ref's terms through the
#: encoder instead of reading its stored embedding -- the call it exists to save.
PLANT_REF_REENCODES = [False]


def _unit(v: np.ndarray) -> np.ndarray:
    """A term on 0..1: divided by its largest positive value (0 stays 0)."""
    v = np.clip(np.asarray(v, dtype=np.float64), 0.0, None)
    top = float(v.max()) if v.size else 0.0
    return v / top if top > 0 else np.zeros_like(v)


#: Which PageRank the ranking reads (PLUGIN_GOAL 177e): ``flat`` over the
#: chunk graph's Contains + LinksTo edges -- measured to track nesting depth
#: (rank_noise, Spearman +0.77) -- or ``hier`` over page, host, domain and
#: dual-similarity levels (`domvec.hierank`). ``none`` drops the rank term:
#: the counterfactual every comparison is scored against.
#:
#: ``none`` by default since 2026-11-22 (PLUGIN_GOAL 178, the reader's call
#: on G-390's measurement): over 672 known items flat netted +0.003 MRR
#: [-0.009, +0.015], helping 44 and hurting 45; hier -0.016, as bad as a
#: random rank. The code graph's own percentile (PLUGIN_GOAL 93) still
#: applies, exactly as in the measured ``none`` arm.
RANK_MODE = ["none"]

#: Planted: tied values take percentiles by ROW ORDER, as before 177e. Tied
#: leaves (most of the corpus shares a handful of rank values) were spread
#: across the whole 0..1 term by when they happened to be indexed.
PLANT_PERCENTILE_ROW_ORDER = [False]
#: Planted (G-205): page_forms returns nothing past the dense bound, as before.
PLANT_FORMS_DENSE_ONLY = [False]


def _percentile(v: np.ndarray) -> np.ndarray:
    """A term on 0..1 by rank: PageRank's raw values span orders of magnitude
    (it sums to one over the corpus), so its POSITION is what is comparable.

    Ties share their AVERAGE position: equal ranks are one value, and a stable
    sort's tie-break is row order -- when a chunk was indexed, which says
    nothing about it."""
    v = np.asarray(v, dtype=np.float64)
    if v.size < 2:
        return np.ones_like(v)
    if PLANT_PERCENTILE_ROW_ORDER[0]:
        order = np.argsort(np.argsort(v, kind="stable"), kind="stable")
        return order / float(v.size - 1)
    from scipy.stats import rankdata
    return (rankdata(v, method="average") - 1.0) / float(v.size - 1)

import re as _re
_CONTROL = _re.compile(r"^\(\s.*\s\)$|^\[[ xX]\]\s|^\[[^\]]*\]$")
_LINK_ONLY = _re.compile(r"^(?:[-*+]\s+|\d+\.\s+)?\[.*\]\([^)]*\)$")
_MEDIA = _re.compile(r"^(?:[-*+]\s+)?!\[[^\]]*\]\([^)]*\)$")
_HEADING = _re.compile(r"^#{1,6}\s")
_SENTENCE = _re.compile(r"[.!?;:,]\s*$")


_TARGET = _re.compile(r"\]\([^)]*\)")
_WORD = _re.compile(r"[^\W_]+")
#: A footnote: it opens with the link back to where the page cites it ("[Jump up ^](#cite_ref-58)", "[<-](#fnref3)").
_FOOTNOTE = _re.compile(r"\s*(?:[-*+]\s+|\d+\.\s+)?\[[^\]]*\]\([^)#]*#(?:cite_ref|fnref|footnote-?ref|noteref)", _re.I)
#: Planted (330): a footnote counts whole, as before.
PLANT_FOOTNOTE_WHOLE = [False]
#: Planted (PLUGIN_GOAL 313): a link inside a sentence is a menu's, as before.
PLANT_LINK_IS_MENU = [False]


def content_share(md: str, at: Optional[Dict[int, str]] = None) -> float:
    """How much of a chunk is what the page SAYS (PLUGIN_GOAL 59, 2026-11-01:
    "exclude boilerplate things, where the original search query at the input
    fields or buttons are often the top results").

    Read from the renderer's own line forms, not from words: a control
    (`( button X )`, a field `[ ] x`, a bracketed label), a line that is ONE
    link (navigation, language lists, breadcrumbs, citation crumbs), and a
    bare label of three words or fewer with no sentence punctuation are
    boilerplate; a heading or an image counts neither way. The share is prose
    characters over prose and boilerplate characters; a chunk with neither is
    1.0 -- nothing is not boilerplate. Measured on the live store, 2026-11-01:
    Wikipedia's language list and namespace bar 0.00, DuckDuckGo's search box
    holding the query 0.07, its related searches 0.09; an article paragraph
    1.00, a docstring 0.85.

    `at` is each line's xpath in the trie. A captured sentence with links in it
    is a line per piece, so "Science is the / [peer-reviewed] / [Academic
    journal] / of the ..." read as nine parts menu (0.09). A link or a short
    piece is text where its BLOCK (`markdown._flow_owner`) says a sentence:
    a line that is prose by the rule above, and words enough beside the
    links' (PLUGIN_GOAL 313). A menu's links have a block of their own. A link
    weighs its words; its address is nothing the page says.

    A footnote names what another page says: it counts 0.7 (330), under what this one says and still found by its words. Of
    0.5 to 1: from 0.6 up a search for a cited paper has it first, 10 of 10 (7 at 0.5); up to 0.8 no question asked has a
    footnote first, 0 of 12 (4 at 1).
    """
    from .markdown import _flow_owner
    at = {} if PLANT_LINK_IS_MENU[0] else at or {}
    lines, says, words, linked = [], set(), {}, {}
    for i, raw in enumerate((md or "").split("\n")):
        line = raw.strip()
        if not line or _MEDIA.match(line) or _HEADING.match(line):
            continue
        control = bool(_CONTROL.match(line))
        link = bool(_LINK_ONLY.match(line))
        prose_line = not (control or link or (len(line.lstrip("-*+ ").split()) <= 3 and not _SENTENCE.search(line)))
        line = line if PLANT_LINK_IS_MENU[0] else _TARGET.sub("]", line)
        xpath = at.get(i) or ""
        block = _flow_owner(xpath) if xpath.startswith("/html/body") and not control and "://" not in line else ""
        if block:
            count = linked if link else words
            count[block] = count.get(block, 0) + len(_WORD.findall(line))
            if prose_line:
                says.add(block)
        lines.append((len(line), prose_line, block))
    prose = boiler = 0
    for size, prose_line, block in lines:
        if prose_line or (block in says and words[block] >= max(4, 0.5 * linked.get(block, 0))):
            prose += size
        else:
            boiler += size
    whole = 0.7 if _FOOTNOTE.match(md or "") and not PLANT_FOOTNOTE_WHOLE[0] else 1.0
    return whole if prose + boiler == 0 else whole * prose / (prose + boiler)


@dataclass
class SearchDiagnostics:
    """What each factor did to the candidate set.

    A ranking whose factors are multiplied can return nothing for reasons that
    look identical from the outside — no match, or one factor vetoing every
    match. These counts distinguish them.
    """

    candidates: int = 0
    #: Which PageRank this search read: flat, hier or none (177e).
    rank_mode: str = ""
    zeroed_by_lexical: int = 0
    zeroed_by_semantic: int = 0
    zeroed_by_rank: int = 0
    survivors: int = 0
    #: Which fuse ranked (PLUGIN_GOAL 85: "additive" by default).
    fuse: str = ""
    collapsed: int = 0
    semantic_available: bool = False
    #: The code pre-filter (R-6): partitions total and kept, rows masked.
    code_partitions: Optional[dict] = None
    #: Where a search's time went, ms per phase, and how many store reads the
    #: selection made (2026-10-17: "retrieval takes quite a long time" --
    #: ~1 s whether ranking the corpus or one page).
    ms: Optional[dict] = None
    select_reads: int = 0
    #: The chunks the selection read, by cid -- handed on so the caller does
    #: not read them again.
    read_chunks: Optional[dict] = None
    #: The fused score per row, kept by a ``count_only`` search so tier 1 can
    #: rank pages by what they actually hold.
    score: Optional[object] = None
    #: Ask for the search's own computation graph (G-372,
    #: `docs/SEARCH_GRAPH_DESIGN.md`): each factor's top `want_trace` rows by
    #: that factor alone, as cids -- trie addresses -- with values, and the
    #: lexical/semantic overlap. 0 = not asked, nothing recorded.
    want_trace: int = 0
    trace: Optional[dict] = None
    #: The cid a ref query was keyed by (G-372 step 2), and the encoder calls
    #: this search made: 0 for a ref query, which reads stored rows only.
    ref: str = ""
    encoder_calls: int = 0

    def summary(self) -> Dict[str, object]:
        return {
            "candidates": self.candidates,
            "zeroed_by_lexical": self.zeroed_by_lexical,
            "zeroed_by_semantic": self.zeroed_by_semantic,
            "zeroed_by_rank": self.zeroed_by_rank,
            "survivors": self.survivors,
            "collapsed": self.collapsed,
            "semantic_available": self.semantic_available,
        }


class ThreeFormIndex:
    """Query surface over a graph store, a frequency matrix and embeddings."""

    def __init__(
        self,
        store: GraphStore,
        freq: FreqMatrix,
        embeddings: Optional[EmbeddingMatrix] = None,
        *,
        embedder=None,
    ) -> None:
        self.store = store
        self.freq = freq
        self.embeddings = embeddings
        self.embedder = embedder
        self._ranks: Optional[np.ndarray] = None
        self._meta: Dict[int, Tuple[str, str, str]] = {}
        self._live: Optional[np.ndarray] = None
        #: Each row's content share (`content_share`), from the markdown the
        #: build and each delta read anyway.
        self._content: Optional[np.ndarray] = None

    # -- build -------------------------------------------------------------
    def build(self) -> "ThreeFormIndex":
        """Compute PageRank and cache row metadata. Call after ingest."""
        row_of = {cid: i for i, cid in enumerate(self.freq.rows)}
        n = len(self.freq.rows)

        edges = [
            (row_of[a], row_of[b])
            for a, b in self.store.edges()
            if a in row_of and b in row_of
        ]
        self._ranks = pagerank(n, edges)

        self._meta = {}
        self._cid_row = None
        # Each row's content hash, from the markdown this build reads anyway:
        # the duplicate collapse needs only this, so a search reads the store
        # for the hits it KEEPS and nothing else (it read every candidate --
        # 50-117 reads a query, seconds to minutes on a 65k-chunk store,
        # 2026-10-17).
        self._digests = {}
        self._content = np.ones(n, dtype=np.float32)
        for chunk in self.store.chunks():
            row = row_of.get(chunk.cid)
            if row is not None:
                self._meta[row] = (chunk.cid, chunk.url, chunk.xpath)
                self._digests[row] = self._row_digest(row, getattr(chunk, "md", "") or "")
                self._content[row] = content_share(getattr(chunk, "md", "") or "")
        self._share_by_block(self._content, {self._meta[r][0]: r for r in self._meta if self._content[r] < 1.0})

        # Rows that describe nothing. A retired row (see FreqMatrix.remove)
        # keeps its slot so the other rows are not renumbered, and it scores
        # zero on the lexical factor — which hides it only while the product
        # is strict. Under `floor` every factor gets a positive term, so a
        # tombstone came back as a hit with an empty cid, empty url and empty
        # markdown: a phantom result pointing at nothing, produced by the
        # option a user reaches for when they are already getting too few
        # answers. Masking here removes them from every path at once.
        self._live = np.ones(n, dtype=np.float32)
        for row in range(n):
            if not self.freq.rows[row] or row not in self._meta:
                self._live[row] = 0.0
        return self

    # -- persistence: what `build` read, so a restart need not read it again --
    #
    # `build` reads every chunk's markdown and every edge: 10.5-36.8 s on the
    # working store (92k chunks, 2026-11-15), and the first search after a
    # restart waited on it. What it produces is per ROW, and a row is the
    # lexical matrix's: saved with the cid each row held, a saved index is
    # valid for every row whose cid is still the one at that row. The rest
    # (rows that changed hands, rows added since) go through `apply_delta`,
    # and the workspace's background full build replaces the whole of it.

    def snapshot(self) -> Optional[dict]:
        if self._ranks is None or self._live is None or self._content is None:
            return None
        n = len(self._ranks)
        meta = [list(self._meta[r]) if r in self._meta else None for r in range(n)]
        digests = [self._digests.get(r) for r in range(n)] if getattr(self, "_digests", None) is not None else [None] * n
        return {"n": n, "ranks": self._ranks.copy(), "live": self._live.copy(), "content": self._content.copy(),
                "meta": meta, "digests": digests, "cids": list(self.freq.rows[:n])}

    @staticmethod
    def write_snapshot(base, snap) -> bool:
        import json as _json, os as _os
        from pathlib import Path as _P
        base = _P(base)
        npz, meta = base.with_suffix(".npz"), base.with_suffix(".json")
        tnpz, tmeta = base.with_suffix(".tmp.npz"), base.with_suffix(".json.tmp")
        np.savez(tnpz, ranks=snap["ranks"], live=snap["live"], said=snap["content"])
        tmeta.write_text(_json.dumps({"n": snap["n"], "meta": snap["meta"], "digests": snap["digests"],
                                      "cids": snap.get("cids")}), encoding="utf-8")
        _os.replace(tnpz, npz)
        _os.replace(tmeta, meta)
        return True

    @classmethod
    def load_saved(cls, base, store, freq, embeddings=None, *, embedder=None):
        """(index, cids to re-read) from a saved build, or (None, None).

        A saved row counts only while the lexical matrix still holds the same
        cid at that row; every other row, and every row added since, is
        returned for `apply_delta`."""
        import json as _json
        from pathlib import Path as _P
        base = _P(base)
        npz, meta = base.with_suffix(".npz"), base.with_suffix(".json")
        if not npz.exists() or not meta.exists():
            return None, None
        try:
            info = _json.loads(meta.read_text(encoding="utf-8"))
            arr = np.load(npz, allow_pickle=False)
            ranks, live, content = arr["ranks"].copy(), arr["live"].copy(), arr["said"].copy()   # "content" before PLUGIN_GOAL 313, "share" before 330: another rule's
        except (OSError, ValueError, KeyError):
            return None, None
        n_saved = int(info.get("n") or 0)
        metas, digs = info.get("meta") or [], info.get("digests") or []
        # The cid at each row when it was built, live or not: a row the build
        # itself left dark (in the lexical matrix, not in the store -- 19,585
        # of 112,054 on the working store) is unchanged while its cid is, and
        # re-reading it found nothing for 20 s of a start.
        built = info.get("cids") or [None] * n_saved
        if not (len(ranks) == len(live) == len(content) == len(metas) == n_saved):
            return None, None
        out = cls(store, freq, embeddings, embedder=embedder)
        n = len(freq.rows)
        redo = []
        out._meta, out._digests, out._cid_row = {}, {}, None
        for r in range(min(n_saved, n)):
            m = metas[r]
            cid = freq.rows[r]
            if m and cid and m[0] == cid:
                out._meta[r] = (m[0], m[1], m[2])
                if r < len(digs) and digs[r] is not None:
                    out._digests[r] = digs[r]
            elif not m and cid and r < len(built) and built[r] == cid:
                live[r] = 0.0
            else:
                live[r] = 0.0
                if cid:
                    redo.append(cid)
        redo.extend(c for c in freq.rows[n_saved:] if c)
        out._ranks, out._live, out._content = ranks[:n] if n < n_saved else ranks, live[:n] if n < n_saved else live, content[:n] if n < n_saved else content
        return out, redo

    def apply_delta(self, cids) -> Dict[str, int]:
        """Bring the index up to date for the chunks a capture wrote or
        retired -- O(delta), not O(corpus).

        Every capture used to throw the index away, and the next search
        rebuilt it: every chunk read back from the store for its metadata,
        PageRank over every edge -- 2-9 s of wall time on each search while a
        page streamed (2026-10-18, PLUGIN_GOAL 152: "retrieval is also back to
        a slow response"). The trie's change is the delta: only those rows are
        re-read. A row new to the index takes the mean PageRank until the next
        full build (a zero would veto it under the product); the full build
        runs off the request path.
        """
        if self._ranks is None:
            self.build()
            return {"rebuilt": 1}
        n = len(self.freq.rows)
        if n > len(self._ranks):
            pos = self._ranks[self._ranks > 0]
            fill = float(pos.mean()) if pos.size else 1.0 / max(n, 1)
            self._ranks = np.concatenate([self._ranks, np.full(n - len(self._ranks), fill, dtype=self._ranks.dtype)])
        if self._live is None or n > len(self._live):
            grow = n - (0 if self._live is None else len(self._live))
            self._live = np.concatenate([self._live if self._live is not None else np.zeros(0, dtype=np.float32),
                                         np.zeros(grow, dtype=np.float32)])
        if self._content is None or n > len(self._content):
            have = self._content if self._content is not None else np.zeros(0, dtype=np.float32)
            self._content = np.concatenate([have, np.ones(n - len(have), dtype=np.float32)])
        cid_row = getattr(self, "_cid_row", None)
        if cid_row is None:
            cid_row = self._cid_row = {m[0]: r for r, m in self._meta.items() if m}
        cids = [c for c in set(cids or ()) if c]
        many = getattr(self.store, "chunks_many", None)
        got = many(cids) if (many and cids) else {c: self.store.chunk(c) for c in cids}
        pos = self._ranks[self._ranks > 0]
        fill = float(pos.mean()) if pos.size else 1.0 / max(n, 1)
        added = retired = 0
        for cid in cids:
            old = cid_row.pop(cid, None)
            # Only while the row still names THIS chunk: a freed row reused by
            # another chunk in the same delta must not be wiped by the retired
            # one (the order of a set decided it).
            if old is not None and old < n and (self._meta.get(old) or ("",))[0] == cid:
                self._meta.pop(old, None); self._digests.pop(old, None); self._live[old] = 0.0
            row = self.freq._row_of.get(cid)
            chunk = got.get(cid) if got else None
            if row is None or chunk is None or not self.freq.rows[row]:
                retired += 1
                continue
            self._meta[row] = (chunk.cid, chunk.url, chunk.xpath)
            self._digests[row] = self._row_digest(row, getattr(chunk, "md", "") or "")
            self._content[row] = content_share(getattr(chunk, "md", "") or "")
            self._live[row] = 1.0
            if self._ranks[row] <= 0:
                self._ranks[row] = fill
            cid_row[cid] = row
            added += 1
        self._share_by_block(self._content, {c: cid_row[c] for c in cids if c in cid_row and self._content[cid_row[c]] < 1.0}, got)
        self._emb_rows = None                       # a reused row may map elsewhere now
        return {"rows": added, "retired": retired}

    def _share_by_block(self, content, row_of, chunks=None) -> None:
        """The shares below 1 again, now with where each line stands on its page. Read a thousand chunks at a time: a
        store-wide read holds the store's read lock until it is drained."""
        xpaths = getattr(self.store, "line_xpaths", None)
        web = [c for c, r in row_of.items() if str((self._meta.get(r) or ("", ""))[1]).startswith("http")]
        for i in range(0, len(web) if xpaths else 0, 1000):
            part = web[i:i + 1000]
            at = xpaths(part)
            many = getattr(self.store, "chunks_many", None)
            got = chunks or (many(part) if many else {c: self.store.chunk(c) for c in part})
            for cid in part:
                if at.get(cid) and got.get(cid) is not None:
                    content[row_of[cid]] = content_share(getattr(got[cid], "md", "") or "", at[cid])

    def _row_digest(self, row: int, md: str) -> str:
        """The duplicate key of a row: its token multiset, as `content_hash`
        means -- read from the lexical row the index already holds, which
        exists for every indexed chunk. Hashing the STORED markdown keyed
        every chunk whose markdown the store lost (67,040 of 70,083,
        2026-10-18) on the empty string, so all of them were one "duplicate"
        and a page with 457 matches returned 1 (PLUGIN_GOAL 152/154). A row
        with no tokens and no markdown is unique: nothing is not a copy of
        nothing. Planted `_PLANT_MD_DIGEST`: the stored markdown, as before.
        """
        if _PLANT_MD_DIGEST[0]:
            return content_hash(md)
        counts = self.freq._counts[row] if 0 <= row < len(self.freq._counts) else None
        if counts:
            import hashlib
            return "t:" + hashlib.blake2b(repr(sorted(counts.items())).encode(), digest_size=12).hexdigest()
        if md.strip():
            return content_hash(md)
        return "row:%d" % row

    @property
    def ranks(self) -> np.ndarray:
        if self._ranks is None:
            self.build()
        return self._ranks if self._ranks is not None else np.zeros(0)

    def hier_ranks(self, similarity: bool = True) -> np.ndarray:
        """Per row: its page's rank over the page / host / domain / dual-
        similarity levels (`domvec.hierank`). Memoised on what it is a
        function of (CLAUDE.md 5c): the rows, the lexical version, the
        embedding count and the link count -- any of them changing re-derives
        it."""
        from . import hierank
        rows = len(self.freq.rows)
        emb_n = int(self.embeddings.matrix.shape[0]) if (self.embeddings is not None
                                                          and self.embeddings.matrix is not None) else 0
        links = self.store.page_links()
        key = (rows, getattr(self.freq, "version", 0), emb_n, len(links), len(self._meta), similarity)
        slot = "_hier" if similarity else "_hier_levels"
        got = getattr(self, slot, None)
        if got is not None and got[0] == key:
            return got[1]
        row_urls = [(self._meta.get(r) or ("", "", ""))[1] for r in range(rows)]
        urls, lex, sem = self.page_forms()
        # A kept version is its page's past (`hierank.page_of`): as a
        # similarity candidate it would be every page's nearest neighbour.
        keep = [i for i, u in enumerate(urls) if hierank.page_of(u) == u]
        if len(keep) < len(urls):
            urls, lex, sem = [urls[i] for i in keep], lex[keep], sem[keep]
        if not similarity:
            sim = []
        elif hierank.PLANT_LAYOUT_SIMILARITY[0]:
            sim = hierank.layout_similar(*self._layout_positions(urls))
        else:
            sim = hierank.dual_similar(urls, lex, sem) if len(urls) else []
        pr = hierank.page_ranks(sorted({u for u in row_urls if u}), links, sim)
        out = hierank.chunk_ranks(row_urls, pr)
        order = sorted(pr.items(), key=lambda kv: -kv[1])
        info = (key, out, {"pages": len(pr), "sim_edges": len(sim), "links": len(links),
                                 "top": [[u, round(v, 3)] for u, v in order[:12]],
                                 "bottom": [[u, round(v, 3)] for u, v in order[-5:]]})
        setattr(self, slot, info)
        return out

    def page_forms(self):
        """Each page's two centroids, row-aligned: the tf-idf centroid (the
        frequency form) and the semantic one (`page_centroids`), over the
        pages that have both. Both L2-normalised."""
        from scipy import sparse as _sp
        urls, sem = self.page_centroids()
        if not urls:
            return [], np.zeros((0, 0)), np.zeros((0, 0))
        index = {u: i for i, u in enumerate(urls)}
        tf = self.freq.tfidf()
        rr, cc = [], []
        for row, meta in self._meta.items():
            if meta and meta[1] in index and 0 <= int(row) < tf.shape[0]:
                rr.append(index[meta[1]]); cc.append(int(row))
        P = _sp.csr_matrix((np.ones(len(rr)), (rr, cc)), shape=(len(urls), tf.shape[0]))
        lex = _sp.csr_matrix(P @ tf, dtype=np.float64)
        # Normalised SPARSE when the dense form would be too large. It used
        # to return NOTHING past 4e8 cells, so on a grown store (731 pages)
        # every page vanished from `/browse` and from the similarity level of
        # the hierarchical rank: `/browse` on aesthetics.fandom.com counted 0
        # pages while search found the page (G-205, run 44, 2026-11-29).
        # Callers only row-slice it and form lex @ lex.T. Planted
        # `PLANT_FORMS_DENSE_ONLY`: empty past the bound, as before.
        norms = np.sqrt(np.asarray(lex.multiply(lex).sum(axis=1)).ravel())
        lex = _sp.diags(1.0 / np.maximum(norms, 1e-12)) @ lex
        if tf.shape[1] * len(urls) < 4e8:
            lex = lex.toarray().astype(np.float32)
        elif PLANT_FORMS_DENSE_ONLY[0]:
            return [], np.zeros((0, 0)), np.zeros((0, 0))
        else:
            lex = _sp.csr_matrix(lex, dtype=np.float32)
        return urls, lex, np.asarray(sem, dtype=np.float32)

    def _layout_positions(self, urls):
        """The PLANTED similarity source: the projector's page positions."""
        from .obsidian import layout as _layout
        pos = next(iter(_layout._PAGE_POS.values()), {}) if _layout._PAGE_POS else {}
        keep = [u for u in urls if u in pos]
        return keep, np.array([pos[u][:3] for u in keep], dtype=np.float64).reshape(len(keep), -1)

    # -- query -------------------------------------------------------------
    def search(
        self,
        query: str,
        k: int = 10,
        *,
        floor: float = 0.0,
        weights: Tuple[float, float, float] = (1.0, 1.0, 1.0),
        diagnostics: Optional[SearchDiagnostics] = None,
        include_markdown: bool = True,
        collapse: bool = True,
        fuse: str = "",
        scope_url: str = "",
        count_only: bool = False,
        ref: str = "",
        rank: str = "",
        scope_urls: Sequence[str] = (),
    ) -> List[Hit]:
        """Rank chunks by the triple product.

        ``ref`` keys the search by a chunk instead of a string (G-372 step 2,
        `docs/SEARCH_GRAPH_DESIGN.md` §4): lexical is that chunk's stored
        frequency row against every row, semantic its stored embedding --
        no tokenizing, no encoder call -- and every factor after them is
        unchanged. "Similar" on a result is this call. An unknown ref
        returns nothing.

        ``count_only`` stops once the corpus-wide match count is known
        (``diagnostics.survivors``) and reads no chunk: tier 1 of a tiered
        search reports it as the k/n fields' bound (PLUGIN_GOAL 154).


        ``weights`` are exponents, not coefficients: the product is
        ``rank**wr * lexical**wl * semantic**ws``. Exponents because the
        factors are on incomparable scales — PageRank sums to one over the
        corpus while a cosine is bounded by one per query — so adding a
        coefficient would just rescale a factor that is already dominated,
        whereas an exponent changes how sharply it discriminates.

        ``floor`` is added to each factor before multiplying. At 0.0 the rule
        is the strict product, and every factor keeps its veto.
        """
        rows = len(self.freq.rows)
        diag = diagnostics if diagnostics is not None else SearchDiagnostics()
        diag.candidates = rows
        if not rows:
            return []

        import time as _time
        _t = _time.perf_counter()
        ms = diag.ms = {}
        def _lap(name):
            nonlocal _t
            now = _time.perf_counter()
            ms[name] = round((now - _t) * 1000, 1)
            _t = now
        # The query's two factors over every row, memoised per QUERY: a tiered
        # search asks one query scoped to page after page (G-210), and each
        # scoped call recomputed both over all 62k rows only to mask to one
        # page. A function of the query, the counts (`freq.version`) and the
        # vectors (the matrix's size) -- named in the key, so a change in any
        # recomputes (CLAUDE.md 5c).
        emb_n = int(self.embeddings.matrix.shape[0]) if (self.embeddings is not None
                                                          and self.embeddings.matrix is not None) else 0
        fkey = (query, ref, rows, getattr(self.freq, "version", 0), emb_n, id(self.embedder))
        diag.ref = ref
        memo = getattr(self, "_factor_memo", None)
        if memo is not None and memo[0] == fkey and not getattr(self, "plant_no_factor_memo", False):
            lexical, semantic, available = memo[1]
            ms["memo"] = 1
        elif ref:
            got = self._ref_factors(ref, rows, diag)
            if got is None:
                diag.candidates = 0
                return []
            lexical, semantic, available = got
            _lap("lexical")
            self._factor_memo = (fkey, (lexical, semantic, available))
        else:
            lexical = self.freq.similarities(query)
            lexical = _fit(lexical, rows)
            _lap("lexical")
            semantic, available = self._semantic(query, rows, diag)
            self._factor_memo = (fkey, (lexical, semantic, available))
        diag.semantic_available = available
        _lap("semantic")

        rank_mode = rank or RANK_MODE[0]
        diag.rank_mode = rank_mode
        if rank_mode == "hier":
            ranks = _fit(self.hier_ranks(), rows)
        elif rank_mode == "levels":
            # The url levels and hyperlinks alone: hier minus its similarity
            # level, to say which part of hier moves the ranking.
            ranks = _fit(self.hier_ranks(similarity=False), rows)
        elif rank_mode == "none":
            ranks = np.ones(rows, dtype=np.float32)
        elif rank_mode == "shuffle":
            # The null arm: the flat ranks PERMUTED -- the same values and
            # spread, none of the structure. A rank whose effect survives
            # this was never about the link graph.
            ranks = _fit(self.ranks, rows)[np.random.default_rng(177).permutation(rows)]
        else:
            ranks = _fit(self.ranks, rows)

        diag.zeroed_by_lexical = int(np.sum(lexical <= 0))
        diag.zeroed_by_semantic = int(np.sum(semantic <= 0)) if available else 0
        diag.zeroed_by_rank = int(np.sum(ranks <= 0))

        wr, wl, ws = weights
        if not fuse:
            fuse = "product" if PLANT_PRODUCT_FUSE[0] else DEFAULT_FUSE[0]
        diag.fuse = fuse
        # `fuse` is the retrieval side's first axis. The product is the
        # design's rule and keeps every factor's veto — a zero anywhere is a
        # zero overall, which is correct when all three factors are
        # trustworthy and catastrophic when one is merely missing. `sum` and
        # `rrf` are the two standard alternatives, so the choice can be
        # measured rather than defended.
        if fuse == "additive":
            # Each term on 0..1, summed (PLUGIN_GOAL 85); the lexical gate
            # decides what matches, the terms decide the order.
            w = _ADDITIVE_WITH_TERM if PLANT_ADDITIVE_CONTENT_TERM[0] else ADDITIVE_WEIGHTS
            share = (_fit(self._content, rows).astype(np.float64)
                     if self._content is not None and not PLANT_NO_CONTENT_FACTOR[0]
                     else np.ones(rows, dtype=np.float64))
            # A code chunk's centrality in the CODE GRAPH (PLUGIN_GOAL 93:
            # "pagerank on a global library ast") where it says more than the
            # link graph does: the larger of the two percentiles.
            pr_term = _percentile(ranks)
            code_vec = self._code_rank_rows(rows)
            if code_vec is not None:
                pr_term = np.maximum(pr_term, code_vec)
            score = (w["lexical"] * _unit(lexical)
                     + w["pagerank"] * pr_term
                     + w.get("content", 0.0) * np.clip(share, 0.0, 1.0) ** 2)
            if available:
                score = score + w["semantic"] * _unit(semantic)
            # The lexical gate, softened only when a floor is asked for (as
            # the product's veto is: `floor` > 0 lets every row through).
            if floor <= 0:
                score = np.where(np.asarray(lexical) > 0, score, 0.0)
        elif fuse == "sum":
            # No vetoes: a factor that is merely missing costs its share
            # instead of the whole hit.
            score = wr * (ranks + floor) + wl * (lexical + floor)
            if available:
                score = score + ws * (semantic + floor)
        elif fuse == "rrf":
            # Reciprocal rank fusion: position, not magnitude, so factors on
            # incomparable scales need no exponent to be comparable.
            def _rr(v):
                return 1.0 / (60.0 + np.argsort(np.argsort(-v)) + 1.0)
            score = wr * _rr(ranks) + wl * _rr(lexical)
            if available:
                score = score + ws * _rr(semantic)
        else:
            score = (np.power(ranks + floor, wr)
                     * np.power(lexical + floor, wl))
            if available:
                score = score * np.power(semantic + floor, ws)
        score = np.asarray(score, dtype=np.float64)
        # What the page SAYS before what it offers to click (PLUGIN_GOAL 59): a
        # fourth factor, the chunk's content share, floored so
        # boilerplate is weighed down -- up to tenfold -- and never vetoed.
        if ((fuse != "additive" or not PLANT_ADDITIVE_CONTENT_TERM[0])
                and self._content is not None and not PLANT_NO_CONTENT_FACTOR[0]):
            share = _fit(self._content, rows).astype(np.float64)
            # Not squared since PLUGIN_GOAL 313. It was, so that a search form
            # around the query did not rank first for "okapi"; with links weighed
            # by their words, 84 one- and two-word queries put a menu in the first
            # five 9.9% of the time (10.2% squared), and a chunk that is half text
            # -- a product, a video with its links -- is found: 104 of 190
            # questions on menu-heavy sites have their passage in the first five
            # (74 squared, 60 before 313).
            score = score * (CONTENT_FLOOR + (1.0 - CONTENT_FLOOR) * share)
        # Retired rows describe nothing and must never be returned, whatever
        # the floor makes their factors look like.
        score = score * _fit(self._live if self._live is not None
                             else np.ones(rows, dtype=np.float32), rows)
        _lap("fuse")
        if diag.want_trace:
            diag.trace = self._trace(int(diag.want_trace), rows, lexical=lexical,
                                     semantic=semantic if available else None, ranks=ranks, fused=score)

        # `scope_url` ranks WITHIN a page, which a filter cannot do.
        #
        # Scoping used to be a post-filter over a global top-k, widened to
        # `chunk_count(url) * 3` and bounded at 4,000 so that scoping a large
        # page did not rank the corpus end to end. On a 14,169-chunk corpus
        # that bound is the defect: RFC 9110's 1,173 chunks rank below 3,519
        # globally, so scoping to it returned **0 hits for every query**
        # while the page is the largest in the store. Masking the score
        # instead is exact and costs one pass -- the ranking is over the
        # page's own chunks, which is what "scoped" means.
        if scope_url:
            mask = np.zeros(rows, dtype=np.float32)
            mask[self._rows_of_url(scope_url, rows)] = 1.0
            score = score * mask
        # A SET of pages (G-205's domain scope: a host, a registrable domain,
        # a page's dual-similarity neighbours) -- the same mask over each.
        if scope_urls:
            mask = np.zeros(rows, dtype=np.float32)
            for u in scope_urls:
                mask[self._rows_of_url(u, rows)] = 1.0
            score = score * mask

        # **Package retrieval: a vector-centroid pre-filter, then partition-wise
        # ranking** (R-6). Each code root -- `code://pypi/<package>`,
        # `code://repo` -- is a partition, its centroid the mean of its rows'
        # embeddings; the query keeps the `CODE_PARTITIONS` partitions whose
        # centroids are nearest it and ranks code only within those. Web and
        # vault rows are untouched, and it is a mask inside THIS ranking: the
        # filter is not a second interface.
        if available and self.code_partitions > 0 and not scope_url and not scope_urls:
            score = self._prefilter_code(score, rows, diag, lexical=lexical)

        _lap("scope_and_code")
        diag.survivors = int(np.sum(score > 0))
        if count_only:
            diag.score = score
            return []
        if diag.survivors == 0:
            return []

        # Take more than k before collapsing duplicates: identical content at
        # different addresses scores identically, so an uncollapsed top-k can
        # be the same text k times. Observed on the corpus — the top three
        # hits for one query were three copies of "<https://schema.org/Book>".
        order = np.argsort(-score)
        hits: List[Hit] = []
        seen_content: set = set()
        digests = getattr(self, "_digests", None) or {}
        # The rows KEPT (collapse by the build's content hashes -- no reads),
        # then ONE read of just those, when markdown is wanted.
        kept_rows = []
        for row in order:
            if score[row] <= 0 or len(kept_rows) >= max(k, 0):
                break
            if collapse:
                fp = digests.get(int(row))
                if fp is None:
                    meta = self._meta.get(int(row))
                    got = self.store.chunk(meta[0] if meta else self.freq.rows[int(row)])
                    diag.select_reads += 1
                    fp = content_hash(got.md if got else "")
                if fp in seen_content:
                    diag.collapsed += 1
                    continue
                seen_content.add(fp)
            kept_rows.append(int(row))
        block: Dict[str, object] = {}
        if include_markdown and kept_rows:
            cids = [(self._meta.get(r) or (self.freq.rows[r],))[0] for r in kept_rows]
            many = getattr(self.store, "chunks_many", None)
            block = many(cids) if many else {c: self.store.chunk(c) for c in cids}
            diag.select_reads += 1
            diag.read_chunks = dict(block)
        for row in kept_rows:
            meta = self._meta.get(int(row))
            cid = meta[0] if meta else self.freq.rows[int(row)]
            url, xpath = (meta[1], meta[2]) if meta else ("", "")
            stored = block.get(cid) if include_markdown else None
            markdown = stored.md if stored else ""
            # (Collapsed above, keyed on the text's hash, not on an embedding:
            # the spec is explicit that deduplication must not use embeddings.)
            hits.append(Hit(
                cid=cid, url=url, xpath=xpath,
                score=float(score[row]), rank=float(ranks[row]),
                lexical=float(lexical[row]), semantic=float(semantic[row]),
                markdown=markdown if include_markdown else "",
                content=float(self._content[row]) if self._content is not None and row < len(self._content) else 1.0,
            ))
        _lap("select")
        return hits

    def _trace(self, k: int, rows: int, *, lexical, semantic, ranks, fused) -> dict:
        """Each stage's output for this query, by that stage alone (G-372):
        what the panel for `lexical`, `semantic`, `rank`, `content` and
        `fuse` shows. Rows are named by cid, so every entry is an address in
        the trie; a factor's list is its own ranking, not the fused one.

        `overlap` is the readout item 163 asked for ("comparing frequency and
        quantized encoder embeddings and similarity rankings"): how many of
        lexical's top k semantic also ranks top k, and Kendall's tau of the
        two orders over their union -- an echo is high in both."""
        live = _fit(self._live if self._live is not None else np.ones(rows, dtype=np.float32), rows) > 0

        def cid(r):
            meta = self._meta.get(int(r))
            return (meta[0] if meta else self.freq.rows[int(r)])

        def top(values, gate=None):
            v = np.where(live, np.asarray(values, dtype=np.float64)[:rows], -np.inf)
            if gate is not None:
                v = np.where(gate, v, -np.inf)
            order = np.argsort(-v, kind="stable")[:k]
            return [(cid(r), round(float(v[r]), 4)) for r in order if np.isfinite(v[r])]

        matched = np.asarray(lexical)[:rows] > 0
        content = (_fit(self._content, rows).astype(np.float64) if self._content is not None
                   else np.ones(rows, dtype=np.float64))
        out = {"k": k, "matched": int(np.sum(matched & live)),
               "lexical": top(lexical),
               "semantic": top(semantic) if semantic is not None else None,
               "rank": top(_percentile(ranks), matched),
               "content": top(content, matched),
               "fuse": top(fused)}
        if out["semantic"] is not None:
            a = [c for c, _v in out["lexical"]]
            b = [c for c, _v in out["semantic"]]
            union = list(dict.fromkeys(a + b))
            pa = {c: i for i, c in enumerate(a)}
            pb = {c: i for i, c in enumerate(b)}
            # Positions past each list count as tied at its end.
            xa = [pa.get(c, len(a)) for c in union]
            xb = [pb.get(c, len(b)) for c in union]
            conc = disc = 0
            for i in range(len(union)):
                for j in range(i + 1, len(union)):
                    s = np.sign(xa[i] - xa[j]) * np.sign(xb[i] - xb[j])
                    conc += s > 0
                    disc += s < 0
            out["overlap"] = {"shared": len(set(a) & set(b)), "of": k,
                              "tau": round((conc - disc) / max(conc + disc, 1), 3)}
        return out

    #: How many code partitions a query ranks within (R-6); 0 = no pre-filter.
    code_partitions = 3

    def _code_partitions(self, rows: int):
        """row -> partition index, and each partition's unit centroid: cached
        against both matrices' sizes, like `_embedding_rows`."""
        key = (rows, int(self.embeddings.matrix.shape[0]) if self.embeddings.matrix is not None else 0)
        got = getattr(self, "_code_parts", None)
        if got is not None and got[0] == key:
            return got[1], got[2], got[3]
        part = np.full(rows, -1, dtype=np.int64)
        names: List[str] = []
        index: Dict[str, int] = {}
        for row, meta in self._meta.items():
            r = int(row)
            if not meta or not (0 <= r < rows):
                continue
            url = meta[1] or ""
            if not url.startswith("code://"):
                continue
            rest = url[len("code://"):].split("/")
            root = "code://" + (rest[0] + "/" + rest[1] if rest[0] == "pypi" and len(rest) > 1 else rest[0])
            if root not in index:
                index[root] = len(names)
                names.append(root)
            part[r] = index[root]
        cents = None
        if names and self.embeddings.matrix is not None:
            emb = self._embedding_rows(rows)
            M = self.embeddings.matrix
            dim = M.shape[1]
            sums = np.zeros((len(names), dim), dtype=np.float64)
            for r in np.nonzero(part >= 0)[0]:
                e = emb[r]
                if 0 <= e < M.shape[0]:
                    v = np.asarray(M[e], dtype=np.float64)
                    nrm = np.linalg.norm(v)
                    if nrm > 1e-12:
                        sums[part[r]] += v / nrm
            nrm = np.linalg.norm(sums, axis=1, keepdims=True)
            cents = sums / np.maximum(nrm, 1e-12)
        self._code_parts = (key, part, names, cents)
        return part, names, cents

    #: Planted: the centroid filter alone decides, as before 2026-11-15.
    PLANT_PREFILTER_IGNORES_LEXICAL = [False]

    def _prefilter_code(self, score: np.ndarray, rows: int, diag, lexical=None) -> np.ndarray:
        """Keep the `code_partitions` code roots nearest the query vector --
        AND the root holding the best lexical match among code rows.

        Live 2026-11-15: `unionRect` (an identifier, defined in
        `code://plugin/pipelinebox.ts`) kept repo, pypi/urllib and pypi/html
        by centroid and masked 3,336 code rows, every plugin row among them,
        so the file defining the word could not be returned. R-6 was measured
        on prose queries; an identifier's nearness to a centroid says little,
        while the root its exact match is in says where it lives."""
        part, names, cents = self._code_partitions(rows)
        qv = getattr(self, "_last_query_vector", None)
        if cents is None or qv is None or len(names) <= self.code_partitions:
            diag.code_partitions = {"total": len(names), "kept": len(names)}
            return score
        q = np.asarray(qv, dtype=np.float64)
        q = q / max(np.linalg.norm(q), 1e-12)
        sims = cents @ q
        keep = set(np.argsort(-sims)[: self.code_partitions].tolist())
        by_word = None
        if lexical is not None and not self.PLANT_PREFILTER_IGNORES_LEXICAL[0]:
            lex = np.where(part >= 0, np.asarray(lexical, dtype=np.float64)[:rows], 0.0)
            best = int(np.argmax(lex)) if lex.size else -1
            if best >= 0 and lex[best] > 0:
                by_word = int(part[best])
                keep.add(by_word)
        mask = np.ones(rows, dtype=np.float32)
        drop = (part >= 0) & ~np.isin(part, list(keep))
        mask[drop] = 0.0
        diag.code_partitions = {"total": len(names), "kept": len(keep),
                                "kept_names": [names[i] for i in sorted(keep)],
                                "kept_by_word": names[by_word] if by_word is not None else None,
                                "rows_masked": int(np.sum(drop))}
        return score * mask

    def _ref_factors(self, ref: str, rows: int, diag) -> Optional[Tuple[np.ndarray, np.ndarray, bool]]:
        """A ref query's lexical and semantic factors, from the ref's stored
        rows. Lexical: its tf-idf row against the corpus (the same weighting a
        string query gets, from counts already held). Semantic: its stored
        embedding against the matrix, joined on cid; a ref not yet embedded
        has no semantic factor, reported as unavailable rather than zeros."""
        r = self.freq.row_of(ref)
        if r is None or r >= rows:
            return None
        tf = self.freq.tfidf()
        if r >= tf.shape[0]:
            return None
        lexical = _fit(np.asarray((tf @ tf[r].T).todense()).ravel(), rows)
        if self.embeddings is None or self.embedder is None:
            return lexical, np.zeros(rows, dtype=np.float32), False
        if PLANT_REF_REENCODES[0]:
            vocab = getattr(self.freq, "vocab", {}) or {}
            cols = set(tf[r].indices.tolist())
            text = " ".join(t for t, c in vocab.items() if c in cols)
            semantic, available = self._semantic(text, rows, diag)
            return lexical, semantic, available
        e = self.embeddings.row_of(ref)
        if e is None or e >= self.embeddings.matrix.shape[0]:
            return lexical, np.zeros(rows, dtype=np.float32), False
        vector = np.array(self.embeddings.matrix[e], dtype=np.float32)
        self._last_query_vector = vector
        return lexical, self._join_semantic(self.embeddings.similarities(vector), rows), True

    def _semantic(self, query: str, rows: int, diag=None) -> Tuple[np.ndarray, bool]:
        """Semantic similarities, and whether they are real.

        Returns ``available=False`` rather than a plausible-looking array of
        zeros when no embedder is configured. A caller that cannot tell the
        difference would report a two-factor ranking as a three-factor one,
        which is the quiet degradation this codebase treats as the
        anti-pattern.
        """
        if self.embeddings is None or self.embedder is None:
            return np.zeros(rows, dtype=np.float32), False
        try:
            vector = self.embedder.embed_query(query)
        except Exception:
            return np.zeros(rows, dtype=np.float32), False
        if diag is not None:
            diag.encoder_calls += 1
        self._last_query_vector = vector
        return self._join_semantic(self.embeddings.similarities(vector), rows), True

    def _join_semantic(self, sims: np.ndarray, rows: int) -> np.ndarray:
        """Embedding-matrix similarities in frequency-row order."""
        # **Joined on cid, not on row number.** `similarities` answers in
        # the EMBEDDING matrix's row order -- the order vectors arrived in --
        # and every other factor here is in FREQUENCY-row order. They agree
        # on a corpus built in one pass and nowhere else: the frequency
        # matrix reclaims retired rows and gains rows from repair, while the
        # embedding matrix appends. Read positionally, a chunk was scored
        # with another chunk's similarity -- measured live, 4,724 rows
        # repaired in one start-up and pages captured that afternoon
        # unreachable by their own name.
        emb_rows = self._embedding_rows(rows)
        out = np.zeros(rows, dtype=np.float32)
        have = emb_rows >= 0
        have &= emb_rows < sims.shape[0]
        out[have] = sims[emb_rows[have]]
        # cosine is in [-1, 1]; a negative similarity is not "less relevant
        # than nothing", it is opposition, and raising a negative to a
        # fractional exponent is undefined. Clamp at zero and let the veto
        # apply.
        return np.maximum(out, 0.0)

    def _embedding_rows(self, rows: int) -> np.ndarray:
        """For each frequency row, its row in the embedding matrix, or -1.

        Cached against both matrices' sizes: either growing means new rows
        whose mapping is not known yet.
        """
        key = (rows, int(self.embeddings.matrix.shape[0])
               if self.embeddings.matrix is not None else 0)
        cached = getattr(self, "_emb_rows", None)
        if cached is not None and cached[0] == key:
            return cached[1]
        mapping = np.full(rows, -1, dtype=np.int64)
        for i, cid in enumerate(self.freq.rows[:rows]):
            if cid:
                got = self.embeddings.row_of(cid)
                if got is not None:
                    mapping[i] = got
        self._emb_rows = (key, mapping)
        return mapping

    #: url -> the code graph's PageRank percentile of its module (set by the
    #: sidecar once `domvec.codegraph` is built), or None.
    code_rank: Optional[Dict[str, float]] = None

    def _code_rank_rows(self, rows: int) -> Optional[np.ndarray]:
        """Per row: its page's code-graph percentile (0 for a non-code page)."""
        if not self.code_rank or PLANT_NO_CODEGRAPH[0]:
            return None
        key = (rows, len(self._meta), id(self.code_rank))
        got = getattr(self, "_code_vec", None)
        if got is not None and got[0] == key:
            return got[1]
        vec = np.zeros(rows, dtype=np.float64)
        for row, meta in self._meta.items():
            if meta and 0 <= int(row) < rows:
                vec[int(row)] = self.code_rank.get(meta[1], 0.0)
        self._code_vec = (key, vec)
        return vec

    def _rows_of_url(self, url: str, rows: int) -> np.ndarray:
        """A url's frequency rows, from an index built once per content
        change -- not a loop over every row per scoped search."""
        key = (rows, len(self._meta), getattr(self.freq, "version", 0))
        got = getattr(self, "_url_rows", None)
        if got is None or got[0] != key:
            by: Dict[str, List[int]] = {}
            for row, meta in self._meta.items():
                if meta and 0 <= int(row) < rows:
                    by.setdefault(meta[1], []).append(int(row))
            got = self._url_rows = (key, {u: np.asarray(r, dtype=np.int64) for u, r in by.items()})
        return got[1].get(url, np.zeros(0, dtype=np.int64))

    # -- tier 1: url nodes (G-210) ----------------------------------------
    def search_pages_matching(self, query: str, k: int = 10, *,
                              diagnostics: Optional[SearchDiagnostics] = None) -> List[Tuple[str, float]]:
        """Tier 1 ranked by what each page HOLDS for this query: a page's
        best fused chunk score -- the very ranking tier 2 runs per page -- and
        the corpus-wide match count in ``diagnostics.survivors``. One pass over
        the rows, no chunk read.

        The centroid ranking (`search_pages`) chose pages near the query in
        meaning that held no chunk the product lets through: for "the", a
        Cloudflare challenge and an mp3 stream, each answering 0 in tier 2, and
        37 results retrieved of 5,000 asked (2026-10-18, PLUGIN_GOAL 154).
        """
        diag = diagnostics if diagnostics is not None else SearchDiagnostics()
        self.search(query, 1, diagnostics=diag, count_only=True)
        score = getattr(diag, "score", None)
        if score is None or not diag.survivors:
            return []
        rows = int(len(score))
        best: Dict[str, float] = {}
        count: Dict[str, int] = {}
        hit_rows = np.nonzero(score > 0)[0]
        for row in hit_rows:
            meta = self._meta.get(int(row))
            if not meta or not meta[1]:
                continue
            v = float(score[int(row)])
            count[meta[1]] = count.get(meta[1], 0) + 1
            if v > best.get(meta[1], 0.0):
                best[meta[1]] = v
        top = sorted(best.items(), key=lambda kv: -kv[1])[:max(1, int(k))]
        diag.score = None
        # Each page's own match count rides along: a caller asking for n
        # results takes pages until their counts cover n (for "the", 31,413
        # matches spread one or two a page -- twelve pages gave 18).
        self.last_page_counts = {u: count[u] for u, _ in top}
        return top

    def page_centroids(self):
        """Each url's semantic centroid: the normalised mean of its chunks'
        unit vectors -- the url node a tiered search ranks first (2026-10-17,
        PLUGIN_GOAL 137/142: "retrieval new URL nodes and re-rank, then
        retrieve their containing chunks and re-rank"). Cached against both
        matrices' sizes and the lexical version: content changing anywhere
        changes one of the three."""
        rows = len(self.freq.rows)
        emb = self.embeddings.matrix if self.embeddings is not None else None
        key = (rows, int(emb.shape[0]) if emb is not None else 0, getattr(self.freq, "version", 0))
        got = getattr(self, "_page_cent", None)
        if got is not None and got[0] == key:
            return got[1], got[2]
        if emb is None or not rows:
            self._page_cent = (key, [], np.zeros((0, 0), dtype=np.float32))
            return [], self._page_cent[2]
        emb_rows = self._embedding_rows(rows)
        url_of_row = {}
        for row, meta in self._meta.items():
            if meta and 0 <= int(row) < rows and emb_rows[int(row)] >= 0 and meta[1]:
                url_of_row[int(row)] = meta[1]
        urls = sorted(set(url_of_row.values()))
        index = {u: i for i, u in enumerate(urls)}
        if not urls:
            self._page_cent = (key, [], np.zeros((0, emb.shape[1]), dtype=np.float32))
            return [], self._page_cent[2]
        sel = np.fromiter(url_of_row.keys(), dtype=np.int64)
        which = np.fromiter((index[url_of_row[int(r)]] for r in sel), dtype=np.int64)
        vecs = np.asarray(emb[emb_rows[sel]], dtype=np.float32)
        norms = np.linalg.norm(vecs, axis=1, keepdims=True)
        vecs = vecs / np.maximum(norms, 1e-9)
        cent = np.zeros((len(urls), emb.shape[1]), dtype=np.float32)
        np.add.at(cent, which, vecs)
        cent /= np.maximum(np.linalg.norm(cent, axis=1, keepdims=True), 1e-9)
        self._page_cent = (key, urls, cent)
        return urls, cent

    def search_pages(self, query: str, k: int = 10) -> List[Tuple[str, float]]:
        """Tier 1: the url nodes nearest the query, by their centroid -- one
        query embedding and one product over the pages, not a ranking of
        every chunk."""
        if self.embeddings is None or self.embedder is None:
            return []
        urls, cent = self.page_centroids()
        if not urls:
            return []
        qv = np.asarray(self.embedder.embed_query(query), dtype=np.float32).ravel()
        qv = qv / max(float(np.linalg.norm(qv)), 1e-9)
        sims = cent @ qv
        top = np.argsort(-sims)[:max(1, int(k))]
        return [(urls[int(i)], float(sims[int(i)])) for i in top]

    # -- navigation --------------------------------------------------------
    def addresses_for(self, cid: str):
        """The addresses a hit covers — the link back into the document."""
        return self.store.addresses_of(cid)


def _fit(values: np.ndarray, rows: int) -> np.ndarray:
    """Pad or trim to the row count, so the three factors always align.

    They can drift apart legitimately — a chunk indexed but not yet embedded,
    or a PageRank computed before the last ingest — and a silent length
    mismatch would either raise deep inside numpy or, worse, broadcast.
    """
    values = np.asarray(values, dtype=np.float32).ravel()
    if values.shape[0] == rows:
        return values
    out = np.zeros(rows, dtype=np.float32)
    n = min(rows, values.shape[0])
    out[:n] = values[:n]
    return out
