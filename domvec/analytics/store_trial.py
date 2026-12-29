"""The store in use and SQLite, asked the same questions about the same rows (328: "Trial SQLite (Recommended)").

    python -m domvec.analytics.store_trial --source <workspace>/graph.kuzu [--kills 12]

Everything happens on a copy in a temporary folder; nothing of the app is read from SQLite or switched to it. An answer
that differs from the store's own is printed as a difference, and the planted arm (`--planted`: SQLite loses one anchor)
must print one. A capture is timed by its three writes only (addresses, chunks, anchors), which both sides do; what else
an ingest works out for itself (copies, links, containment) is left out of both. Writes `build_analytics/store_trial.json`."""
from __future__ import annotations

import argparse
import json
import random
import shutil
import sqlite3
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

SCHEMA = """
CREATE TABLE page(url TEXT PRIMARY KEY, title TEXT) WITHOUT ROWID;
CREATE TABLE chunk(cid TEXT PRIMARY KEY, url TEXT, xpath TEXT, part INT, md TEXT, dup_of TEXT, embedding BLOB);
CREATE INDEX chunk_url ON chunk(url);
CREATE TABLE address(aid TEXT PRIMARY KEY, akey TEXT, url TEXT, xpath TEXT, value TEXT);
CREATE INDEX address_at ON address(url, xpath);
CREATE TABLE anchor(cid TEXT, ord INT, aid TEXT, PRIMARY KEY(cid, ord, aid)) WITHOUT ROWID;
CREATE INDEX anchor_aid ON anchor(aid);
"""


def lite(path):
    db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
    db.executescript("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;")
    return db


def filled(gs, path):
    """A SQLite file with the store's own rows."""
    import numpy as np
    db = lite(path)
    db.executescript(SCHEMA)
    db.execute("BEGIN")
    db.executemany("INSERT INTO page VALUES(?,?)", gs._rows("MATCH (p:Page) RETURN p.url, p.title"))
    db.executemany("INSERT INTO chunk VALUES(?,?,?,?,?,?,?)", (
        (*r[:6], None if r[6] is None else np.asarray(r[6], dtype="float32").tobytes())
        for r in gs._rows("MATCH (c:Chunk) RETURN c.cid, c.url, c.xpath, c.part, c.md, c.dup_of, c.embedding")))
    db.executemany("INSERT INTO address VALUES(?,?,?,?,?)", gs._rows("MATCH (a:Address) RETURN a.aid, a.akey, a.url, a.xpath, a.value"))
    db.executemany("INSERT OR IGNORE INTO anchor VALUES(?,?,?)", gs._rows("MATCH (c:Chunk)-[r:Anchors]->(a:Address) RETURN c.cid, r.ord, a.aid"))
    db.execute("COMMIT")
    db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    return db


def lite_capture(db, addresses, chunks):
    """What a capture writes of a page's chunks, in one transaction."""
    db.execute("BEGIN IMMEDIATE")
    db.executemany("INSERT INTO address VALUES(?,?,?,?,?) ON CONFLICT(aid) DO UPDATE SET value=excluded.value WHERE value IS NOT excluded.value",
                   [(a.aid, a.key(), a.url, a.xpath, v) for a, v, _ in addresses])
    for c in chunks:
        db.execute("INSERT INTO chunk(cid,url,xpath,part,md) VALUES(?,?,?,?,?) ON CONFLICT(cid) DO UPDATE SET md=excluded.md", (c.cid, c.url, c.xpath, c.part, c.markdown))
        db.execute("DELETE FROM anchor WHERE cid=?", (c.cid,))
        db.executemany("INSERT OR IGNORE INTO anchor VALUES(?,?,?)", [(c.cid, i, line.address.aid) for i, line in enumerate(c.lines) if line.address is not None])
    db.execute("COMMIT")


def as_captured(gs, url, tick):
    """A stored page as a capture brings it, one word of every chunk changed: (addresses, chunks)."""
    from domvec.markdown import MarkdownChunk, MarkdownLine
    addresses, chunks = [], []
    for c in gs.chunks(url):
        at, lines = gs.anchors_by_line(c.cid), []
        for i, text in enumerate((c.md or "").split("\n")):
            if i in at:
                address, value = at[i]
                addresses.append((address, "%s ~%d" % (value, tick), ""))
                lines.append(MarkdownLine(0, "%s ~%d" % (text, tick), address))
        if lines:
            chunks.append(MarkdownChunk(url=c.url, xpath=c.xpath, lines=lines, part=c.part or 0))
    return addresses, chunks


def timed(ask, items):
    out, took = [], []
    for x in items:
        t = time.perf_counter()
        out.append(ask(x))
        took.append((time.perf_counter() - t) * 1000)
    return out, took


def said(took):
    took = sorted(took)
    return "%8.2f %8.2f %8.2f" % (statistics.median(took), took[int(len(took) * 0.95)], took[-1])


def child(kind, path, page):
    """Written to until it is killed: each capture that returned is said aloud."""
    from domvec.graphstore import GraphStore
    if kind == "sqlite":
        source, db = GraphStore(page[1], read_only=True), lite(path)
    else:
        source = db = GraphStore(path)
    made = [as_captured(source, page[0], k) for k in range(4)]
    print("ready", flush=True)
    k = 0
    while True:
        addresses, chunks = made[k % 4]
        lite_capture(db, addresses, chunks) if kind == "sqlite" else db.ingest(page[0], addresses, chunks, complete=False)
        k += 1
        print(k, flush=True)


def killed(kind, path, url, source, times, rng):
    """How often the store opens, whole, after its writer was killed: (opened, times, captures made before the kills)."""
    whole, made = 0, 0
    look = ("import sqlite3,sys; d=sqlite3.connect(sys.argv[1]); assert d.execute('PRAGMA integrity_check').fetchone()[0]=='ok'; print(d.execute('SELECT count(*) FROM chunk').fetchone()[0])" if kind == "sqlite" else
            "import sys; from domvec.graphstore import GraphStore; g=GraphStore(sys.argv[1]); print(g.chunk_count()); g.close()")
    want = None
    for _ in range(times):
        p = subprocess.Popen([sys.executable, "-m", "domvec.analytics.store_trial", "--child", kind, "--store", path, "--page", url, "--source", source], stdout=subprocess.PIPE, text=True)
        assert p.stdout.readline().strip() == "ready", "the writer never began"
        stop = time.time() + rng.uniform(0.3, 3.0)
        threading.Timer(max(0.0, stop - time.time()), p.kill).start()
        made += sum(1 for _ in p.stdout)
        p.wait()
        got = subprocess.run([sys.executable, "-c", look, path], capture_output=True, text=True, timeout=120)
        n = got.stdout.strip().split("\n")[-1] if got.returncode == 0 else None
        want = want or n
        whole += n is not None and n == want
    return whole, times, made


def main() -> int:
    from ..qos import full_speed
    full_speed()
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--source", required=True)
    ap.add_argument("--kills", type=int, default=12)
    ap.add_argument("--planted", action="store_true")
    ap.add_argument("--child"), ap.add_argument("--store"), ap.add_argument("--page")
    a = ap.parse_args()
    if a.child:
        child(a.child, a.store, (a.page, a.source))
    from domvec.graphstore import GraphStore
    rng, out = random.Random(0), {}
    with tempfile.TemporaryDirectory(prefix="store_trial_", ignore_cleanup_errors=True) as tmp:
        ku, li = str(Path(tmp) / "graph.kuzu"), str(Path(tmp) / "graph.sqlite")
        shutil.copy2(a.source, ku)
        from ..obsidian.compact import compact
        compact(Path(tmp))                      # as the app keeps it: rebuilt, not grown
        for old in Path(tmp).glob("graph.kuzu.*"):
            old.unlink()
        t = time.perf_counter()
        gs = GraphStore(ku)
        opened = [(time.perf_counter() - t) * 1000]
        gs.checkpoint()
        db = filled(gs, li)
        size = lambda p: sum(f.stat().st_size for f in Path(tmp).glob(Path(p).name + "*")) / 1e6
        t = time.perf_counter()
        lite(li).execute("SELECT count(*) FROM chunk").fetchone()
        opened.append((time.perf_counter() - t) * 1000)
        lost = [db.execute("SELECT min(cid) FROM anchor").fetchone()[0]]
        if a.planted:
            db.execute("DELETE FROM anchor WHERE cid = (SELECT min(cid) FROM anchor)")
        cids = [r[0] for r in gs._rows("MATCH (c:Chunk) RETURN c.cid ORDER BY c.cid")]
        some = rng.sample(cids, 200) + lost
        aids = [r[0] for r in rng.sample(db.execute("SELECT aid FROM anchor").fetchall(), 200)]
        at = rng.sample(db.execute("SELECT DISTINCT xpath, url FROM address").fetchall(), 200)
        urls = [r[0] for r in db.execute("SELECT url FROM chunk GROUP BY url HAVING count(*) BETWEEN 5 AND 400 ORDER BY url")]
        pages = rng.sample(urls, min(40, len(urls)))
        print("%d pages, %d chunks, %d addresses; size %.0f and %.0f MB; opened in %.0f and %.0f ms\n" % (
            len(gs.page_urls()), len(cids), db.execute("SELECT count(*) FROM address").fetchone()[0], size(ku), size(li), *opened))
        asks = {
            "a page's chunks": (pages, lambda u: sorted((c.cid, c.md) for c in gs.chunks(u)),
                                lambda u: sorted(db.execute("SELECT cid, md FROM chunk WHERE url=?", (u,)).fetchall())),
            "a chunk's lines": (some, lambda c: sorted((x.key(), v) for x, v in gs.addresses_of(c)),
                                lambda c: sorted(db.execute("SELECT a.akey, a.value FROM anchor r JOIN address a USING(aid) WHERE r.cid=?", (c,)).fetchall())),
            "an address's chunk": (aids, lambda x: gs.chunk_for_address(x) is not None,
                                   lambda x: db.execute("SELECT c.cid FROM anchor r JOIN chunk c USING(cid) WHERE r.aid=? LIMIT 1", (x,)).fetchone() is not None),
            "what is at an xpath": (at, lambda x: [(k.key(), v) for k, v in gs.addresses_at(*x)],
                                    lambda x: db.execute("SELECT akey, value FROM address WHERE url=? AND xpath=? ORDER BY akey", x[::-1]).fetchall()),
        }
        print("%-34s %26s   %26s   differ" % ("ms: median, 95 of 100, worst", "in use", "SQLite"))
        for name, (items, one, two) in asks.items():
            (x, tx), (y, ty) = timed(one, items), timed(two, items)
            differ = sum(p != q for p, q in zip(x, y))
            out[name] = {"in use": tx, "sqlite": ty, "differ": differ, "of": len(items)}
            print("%-34s %s   %s   %d of %d" % (name, said(tx), said(ty), differ, len(items)), flush=True)

        # Captures: pages rewritten one after another; then the same with a reader beside them.
        made = [as_captured(gs, u, k) for k, u in enumerate(pages[:20])]
        rows = sum(len(ad) for ad, _ in made) / len(made)
        ours = ("ms_addresses", "ms_chunks", "ms_anchors")

        def one(x):
            got = gs.ingest(x[1][0].url, x[0], x[1], complete=False)
            return sum(got.get(k, 0) for k in ours)

        got, whole = timed(one, made)
        _, ty = timed(lambda x: lite_capture(db, *x), made)
        out["a capture written"] = {"in use": got, "in use, whole ingest": whole, "sqlite": ty, "lines": rows}
        print("%-34s %s   %s   (%.0f lines each; the whole ingest %s)" % ("a capture written", said(got), said(ty), rows, said(whole).strip()), flush=True)
        for name, ask, write in (("in use", lambda u: gs.chunks(u), one),
                                 ("sqlite", lambda u, r=lite(li): r.execute("SELECT cid, md FROM chunk WHERE url=?", (u,)).fetchall(), lambda x: lite_capture(db, *x))):
            stop = threading.Event()
            fresh = [as_captured(gs, u, 100 + k) for k, u in enumerate(pages[:10])]

            def busy():
                while not stop.is_set():
                    for x in fresh:
                        write(x)
            th = threading.Thread(target=busy)
            th.start()
            time.sleep(0.2)
            _, took = timed(ask, pages * 5)
            stop.set()
            th.join()
            out.setdefault("a page's chunks, while captures are written", {})[name] = took
        print("%-34s %s   %s" % ("a page's chunks beside captures", *(said(out["a page's chunks, while captures are written"][k]) for k in ("in use", "sqlite"))), flush=True)
        gs.checkpoint()
        out["MB after the captures"] = {"in use": size(ku), "sqlite": size(li)}
        print("%-34s %26.0f   %26.0f" % ("MB after them", size(ku), size(li)), flush=True)
        gs.close()
        db.close()
        shutil.copy2(ku, ku + "2")
        for kind, path in (("in use", ku), ("sqlite", li)):
            out.setdefault("whole after its writer was killed", {})[kind] = got = killed("kuzu" if kind == "in use" else kind, path, pages[0], ku + "2", a.kills, rng)
            print("killed while writing, %-12s opens whole %d of %d times (%d captures)" % (kind, *got), flush=True)
    file = Path("build_analytics/store_trial.json")
    file.write_text(json.dumps(out, indent=1), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
