"""Reproduce the native store crash on a SCRATCH COPY, never the working store.

    python -m domvec.analytics.store_crash --source <graph.kuzu> --minutes 10
    python -m domvec.analytics.store_crash --source <graph.kuzu> --arms split,shared --minutes 10

115 access violations (0xC0000005) are logged in `crashes.log` across ten
statements, and crashes per hour ran 1.00 while the store was GROWN (after a
checkpoint that grew it by >= 500 MB, before the next compaction) against
0.01 while clean (2026-11-08..15). That is an association, confounded by
activity. This harness drives the sidecar's own write mix through the
application's own `GraphStore`, on a copy:

- writer: `SET c.embedding` on ~100 scattered chunks a batch (the embed
  thread's statement, one of the logged crashers), and the anchor wipe;
- reader: the split read connection (`_rows`), as the pane's polls use it;
- checkpointer: `GraphStore.checkpoint()` once the WAL passes 8 MB, as
  `_checkpoint_forever` does, recording the store's size before and after.

Each arm runs in a CHILD process, so a native crash is an exit code, not this
process dying. Arms:

  split    -- the sidecar as shipped: a second read connection beside the writer
  shared   -- `DOMVEC_SHARED_READS=1`: one connection for reads and writes
  chunk, chunk_md -- the same, plus a re-index's Chunk rewrite of one page per
              batch: every column SET (the ingest's statement) / the markdown
              and its derived columns only
  capture, capture_shared -- the same, plus a re-capture's Address MERGE ... SET
              of every string column on one page's addresses per batch (the
              statement 55 of the 115 logged crashes were in)
  newpage, newpage_rows -- a page stored for the first time, as `ingest` writes it: its containment links by COPY, which
              forces a checkpoint, then two hyperlinks merged (the statement of all four crashes of 2026-12-28 20:25 to
              22:46, each on the first new page after a start); the control: the same links by statement
  fold      -- the copy with its log, folded at once: is the file itself what crashes?
  pages, pages_copy -- whole pages scanned and written through `GraphStore.ingest`, in parts as a capture is, their vectors
              set, the log folded after each page (all crashes of 2026-12-29); `_copy`: a start's first links by COPY, as
              before 2026-12-28 23:00
  pages_busy -- `pages` beside four threads of the app's own reads (a page's layout, lines, levels, links), as the graph and the
              browser ask them: the second crash of 2026-12-29 was such a read, 2 s after a fold
  pages_purge -- `pages`, and every second page is deleted again by the app's own call, as a live check does with its page
              (crashed in 8 s, 2026-12-29); `_addr`, `_chunk`, `_page`: only that part of it is deleted; `_old`: a page that was
              folded in before; `_fold`: folded, deleted, folded; `_edges`: the links first by name, then the nodes;
              `_links`: the page's anchor links alone; `_lone`: a node with no links; `_one`: one chunk of the page
  pages_live -- as the sidecar works: no fold after a page, only the store's own before a deletion; pages removed just after they
              were written and later, and written again with less in them; `_purge`, `_old`, `_again`: one of these alone; `_small`: pages of a note's size
  replay, replay_old -- a server writes and deletes pages and is stopped with its log unfolded, and the next one opens it and works as
              `pages_live`; `_old`: the first ran without the rule of `GraphStore._execute` (2026-12-29 18:19)
  planted  -- the child dereferences a null pointer: the harness must call
              THIS a native crash, or it cannot see one (non-vacuity)

Writes `build_analytics/store_crash.md` and `.json`.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

ACCESS_VIOLATION = 3221225477          # 0xC0000005 as Windows reports the exit
OUT = Path("build_analytics")


def _child(store_path: str, seconds: float, arm: str, seed: int) -> None:
    """Runs IN the child. Prints one JSON line per event; exits 0 at time-out."""
    import threading
    import numpy as np
    if arm == "planted":
        import faulthandler
        print(json.dumps({"event": "planting"}), flush=True)
        faulthandler._read_null()       # a native access violation (ctypes would catch it as OSError)
        return
    from domvec.graphstore import GraphStore, EMBED_DIM
    gs = GraphStore(store_path)
    rng = np.random.default_rng(seed)
    cids = [r[0] for r in gs._rows("MATCH (c:Chunk) RETURN c.cid")]
    urls = [r[0] for r in gs._rows("MATCH (p:Page) RETURN p.url")]
    print(json.dumps({"event": "open", "chunks": len(cids), "pages": len(urls),
                      "split": gs._read_conn is not None}), flush=True)
    wal = Path(store_path + ".wal")
    db = Path(store_path)
    stop = threading.Event()
    counts = {"writes": 0, "reads": 0, "checkpoints": 0, "read_errors": 0}

    def reader():
        r = np.random.default_rng(seed + 1)
        while not stop.is_set():
            u = urls[int(r.integers(len(urls)))]
            try:
                gs._rows("MATCH (c:Chunk) WHERE c.url = $u RETURN c.cid, c.md, c.embedding LIMIT 40", {"u": u})
                counts["reads"] += 1
            except Exception:           # noqa: BLE001
                counts["read_errors"] += 1
            time.sleep(0.02)

    th = threading.Thread(target=reader, daemon=True)
    th.start()
    t_end = time.time() + seconds
    capture = arm.startswith("capture")
    chunk_arm = arm in ("chunk", "chunk_md")
    counts["address_rows"] = 0
    counts["chunk_rows"] = 0
    if arm == "fold":
        print(json.dumps({"event": "checkpoint", "before_mb": 0, "after_mb": 0, "ms": gs.checkpoint(), **counts}), flush=True)
        t_end = 0
    if arm == "pages_copy":
        gs._rel_cost["copy_ms"] = None

    def asks(k):
        r = np.random.default_rng(seed + 10 + k)
        while not stop.is_set():
            u = urls[int(r.integers(len(urls)))]
            try:
                [lambda: gs.contains_within(u), lambda: gs.chunks(u), gs.anchor_levels, lambda: gs.signal_edges(2000),
                 lambda: gs.anchors_by_line([c.cid for c in gs.chunks(u)][:1][0])][int(r.integers(5))]()
                counts["reads"] += 1
            except Exception:           # noqa: BLE001
                counts["read_errors"] += 1

    for k in range(4 if arm == "pages_busy" else 0):
        threading.Thread(target=asks, args=(k,), daemon=True).start()
    while arm.startswith("pages") and time.time() < t_end:
        from domvec.stream import StreamingScan
        u, n = "https://new.test/%d/%d" % (seed, counts["writes"]), int(rng.integers(5, 60)) if "small" not in arm else int(rng.integers(0, 4))
        scan, held = StreamingScan(u, context_window=1200), ""
        for part in range(1, 4):       # the page grows as it is read
            body = "".join("<h2>part %d</h2><p>words %d of page %s, and <a href='%s'>a page</a></p><ul>%s</ul>" % (
                k, k, u, urls[int(rng.integers(len(urls)))], "".join("<li><a href='/l/%d/%d'>line %d</a> says %d</li>" % (k, j, j, rng.integers(9999)) for j in range(6)))
                for k in range(n * part // 3 + 1))
            up = scan.push("<html><head><title>t</title></head><body><main>%s</main></body></html>" % body)
            dirty = scan.dirty_chunks(up)
            gs.ingest(u, [(l.address, l.text, "") for c in dirty for l in c.lines if l.address is not None], dirty, title="t", complete=False)
            gs._batch("UNWIND $rows AS r MATCH (c:Chunk {cid: r.cid}) SET c.embedding = r.emb",
                      [{"cid": c.cid, "emb": rng.normal(size=EMBED_DIM).astype("float32").tolist()} for c in dirty])
        if arm.startswith("pages_purge") and counts["writes"] % 2:
            how, q = arm[len("pages_purge"):].strip("_"), {"url": u if arm != "pages_purge_old" else "https://new.test/%d/%d" % (seed, counts["writes"] - 1)}
            if how == "fold":
                gs.checkpoint()
            if how == "links":
                gs._execute("MATCH (:Chunk {url: $url})-[e:Anchors]->(:Address) DELETE e", q)
            if how == "lone":
                gs._execute("MERGE (p:Page {url: $url})", {"url": q["url"] + "#lone"})
                gs._execute("MATCH (p:Page {url: $url}) DELETE p", {"url": q["url"] + "#lone"})
            if how == "one":
                gs._execute("MATCH (c:Chunk {cid: $c}) DETACH DELETE c", {"c": dirty[-1].cid})
            if how == "edges":
                for m in ("(:Chunk {url: $url})-[e:Anchors]->(:Address)", "(:Page {url: $url})-[e:HasChunk]->(:Chunk)", "(:Chunk {url: $url})-[e:Contains]->(:Chunk)",
                          "(:Chunk)-[e:Contains]->(:Chunk {url: $url})", "(:Chunk {url: $url})-[e:LinksTo]->(:Page)", "(:Chunk)-[e:LinksTo]->(:Page {url: $url})"):
                    gs._execute("MATCH %s DELETE e" % m, q)
            if how in ("addr", "edges"):
                gs._execute("MATCH (a:Address {url: $url}) DETACH DELETE a", q)
            if how in ("chunk", "edges"):
                gs._execute("MATCH (c:Chunk {url: $url}) DETACH DELETE c", q)
            if how in ("page", "edges"):
                gs._execute("MATCH (p:Page {url: $url}) DETACH DELETE p", q)
            if how in ("", "old", "fold"):
                gs.purge_page(q["url"])
        counts["writes"] += 1
        before = db.stat().st_size
        if arm.startswith("pages_live"):
            how, old = arm[len("pages_live"):].replace("small", "").strip("_"), "https://new.test/%d/%d" % (seed, max(0, counts["writes"] - 3))
            if how in ("", "purge") and counts["writes"] % 2 == 0:
                gs.purge_page(u)
            if how in ("", "old") and counts["writes"] % 3 == 0:
                gs.purge_page(old)
            if how in ("", "again") and counts["writes"] % 3 == 1:
                less = StreamingScan(u, context_window=1200)
                up = less.push("<html><body><main><p>changed %d</p>%s</main></body></html>" % (counts["writes"], body[:len(body) // 2]))
                part = less.dirty_chunks(up)
                gs.ingest(u, [(l.address, l.text, "") for c in part for l in c.lines if l.address is not None], part, title="t", complete=True)
            print(json.dumps({"event": "checkpoint", "before_mb": before / 1e6, "after_mb": db.stat().st_size / 1e6, "ms": 0,
                              "folds": gs.fold_stats, **counts}), flush=True)
            continue
        if arm == "pages_purge_leave":
            if counts["writes"] == 6:
                print(json.dumps({"event": "done", "folds": gs.fold_stats, **counts}), flush=True)
                os._exit(0)             # as a server that is stopped: its log stays
            continue
        ms = gs.checkpoint()
        counts["checkpoints"] += 1
        print(json.dumps({"event": "checkpoint", "before_mb": before / 1e6, "after_mb": db.stat().st_size / 1e6, "ms": ms, **counts}), flush=True)
    while arm.startswith("newpage") and time.time() < t_end:
        n = counts["writes"]
        u = "https://new.test/%d/%d" % (seed, n)
        new = [{"cid": "%016x" % (int(rng.integers(1 << 62))), "url": u, "xp": "/html/body/div[%d]" % k, "part": 0, "md": "words %d of page %d" % (k, n)} for k in range(12)]
        gs._execute("MERGE (p:Page {url: $url}) SET p.title = $t", {"url": u, "t": "a new page"})
        gs._batch("UNWIND $rows AS r MERGE (c:Chunk {cid: r.cid}) SET c.url = r.url, c.xpath = r.xp, c.part = r.part, c.md = r.md", new)
        gs._batch("UNWIND $rows AS r MATCH (p:Page {url: r.url}), (c:Chunk {cid: r.cid}) MERGE (p)-[:HasChunk]->(c)", new)
        pairs = [{"a": new[0]["cid"], "b": c["cid"]} for c in new[1:]]
        if arm == "newpage_rows" or not gs._copy_rel("Contains", {"from": [x["a"] for x in pairs], "to": [x["b"] for x in pairs]}, pairs):
            gs._batch("UNWIND $rows AS r MATCH (a:Chunk {cid: r.a}), (b:Chunk {cid: r.b}) CREATE (a)-[:Contains]->(b)", pairs)
        gs._batch("UNWIND $rows AS r MATCH (c:Chunk {cid: r.cid}), (p:Page {url: r.url}) MERGE (c)-[:LinksTo]->(p)",
                  [{"cid": c["cid"], "url": urls[int(rng.integers(len(urls)))]} for c in new[:2]])
        gs._batch("UNWIND $rows AS r MATCH (c:Chunk {cid: r.cid}) SET c.embedding = r.emb", [{"cid": c["cid"], "emb": rng.normal(size=EMBED_DIM).astype("float32").tolist()} for c in new])
        counts["writes"] += 1
        print(json.dumps({"event": "checkpoint", "before_mb": 0, "after_mb": 0, "copy_errors": gs.copy_errors[-1:], **counts}), flush=True)
    while time.time() < t_end:
        if capture:
            # A re-capture: one page's addresses MERGEd again with every
            # string column SET -- the statement 55 of 115 logged crashes
            # were in -- and its values changed, as a page that moved.
            u = urls[int(rng.integers(len(urls)))]
            got = gs._rows("MATCH (a:Address) WHERE a.url = $u RETURN a.aid, a.akey, a.xpath, a.tag, "
                           "a.accessor, a.value, a.content_hash LIMIT 400", {"u": u})
            if got:
                tick = counts["writes"]
                rows = [{"aid": r[0], "akey": r[1] or "", "url": u, "xp": r[2] or "", "tag": r[3] or "",
                         "acc": r[4] or "", "val": ((r[5] or "") + " ~%d" % tick)[:400], "ch": r[6] or ""} for r in got]
                if arm.startswith("capture_value"):
                    # Only the column that changed: does the growth follow the
                    # number of string columns rewritten?
                    gs._batch("UNWIND $rows AS r MERGE (a:Address {aid: r.aid}) SET a.value = r.val", rows)
                else:
                    gs._batch("UNWIND $rows AS r MERGE (a:Address {aid: r.aid}) "
                              "SET a.akey = r.akey, a.url = r.url, a.xpath = r.xp, a.tag = r.tag, "
                              "a.accessor = r.acc, a.value = r.val, a.content_hash = r.ch", rows)
                counts["address_rows"] += len(rows)
        if chunk_arm:
            # A re-index: one page's chunks rewritten in place, their markdown
            # changed -- `chunk` with the ingest's own SET of every column,
            # `chunk_md` with the markdown and its derived columns only
            # (url|xpath|part IS the cid, so they never change for a held one).
            u = urls[int(rng.integers(len(urls)))]
            got = gs._rows("MATCH (c:Chunk) WHERE c.url = $u RETURN c.cid, c.url, c.xpath, c.part, c.md, "
                           "c.dup_of, c.asig, c.mdkey LIMIT 200", {"u": u})
            if got:
                tick = counts["writes"]
                rows = [{"cid": r[0], "url": r[1] or "", "xp": r[2] or "", "part": int(r[3] or 0),
                         "md": ((r[4] or "") + " ~%d" % tick)[:4000], "chars": len(r[4] or "") + 4,
                         "lines": (r[4] or "").count(chr(10)) + 1, "dup": r[5] or "", "asig": r[6] or "",
                         "mdkey": "%s~%d" % ((r[7] or "")[:24], tick)} for r in got]
                if arm == "chunk_md":
                    gs._batch("UNWIND $rows AS r MATCH (c:Chunk {cid: r.cid}) "
                              "SET c.md = r.md, c.chars = r.chars, c.line_count = r.lines, c.mdkey = r.mdkey", rows)
                else:
                    gs._batch("UNWIND $rows AS r MERGE (c:Chunk {cid: r.cid}) "
                              "SET c.url = r.url, c.xpath = r.xp, c.part = r.part, c.md = r.md, c.chars = r.chars, "
                              "c.line_count = r.lines, c.dup_of = r.dup, c.asig = r.asig, c.mdkey = r.mdkey", rows)
                counts["chunk_rows"] += len(rows)
        pick = rng.choice(len(cids), size=min(100, len(cids)), replace=False)
        rows = [{"cid": cids[i], "emb": rng.normal(size=EMBED_DIM).astype("float32").tolist()} for i in pick]
        gs._batch("UNWIND $rows AS r MATCH (c:Chunk {cid: r.cid}) SET c.embedding = r.emb", rows)
        counts["writes"] += 1
        if counts["writes"] % 10 == 0:
            few = [{"cid": cids[int(i)]} for i in rng.choice(len(cids), size=5, replace=False)]
            gs._batch("UNWIND $rows AS r MATCH (c:Chunk {cid: r.cid})-[e:Anchors]->(:Address) DELETE e", few)
        size = wal.stat().st_size if wal.exists() else 0
        if size >= 8_000_000:
            before = db.stat().st_size
            ms = gs.checkpoint()
            after = db.stat().st_size
            counts["checkpoints"] += 1
            print(json.dumps({"event": "checkpoint", "wal_mb": round(size / 1e6, 2), "before_mb": round(before / 1e6, 1),
                              "after_mb": round(after / 1e6, 1), "ms": ms, "at_s": round(seconds - (t_end - time.time()), 1),
                              **counts}), flush=True)
    stop.set()
    th.join(timeout=5)
    print(json.dumps({"event": "done", **counts}), flush=True)
    gs.close()


def _copy(source: Path, dest: Path, log: bool = False) -> None:
    if dest.exists():
        dest.unlink()
    for side in (Path(str(dest) + ".wal"),):
        if side.exists():
            side.unlink()
    shutil.copyfile(source, dest)
    wal = Path(str(source) + ".wal")
    if wal.exists() and wal.stat().st_size:
        if not log:
            raise SystemExit("source has a WAL (%s): copy a CLOSED store" % wal)
        shutil.copyfile(wal, Path(str(dest) + ".wal"))


def run_arm(source: Path, scratch: Path, arm: str, seconds: float, seed: int = 0) -> dict:
    dest = scratch / ("crash_%s.kuzu" % arm)
    if arm != "planted":
        _copy(source, dest, log=arm == "fold")
    env = dict(os.environ)
    env.pop("DOMVEC_SHARED_READS", None)
    if arm.endswith("shared"):
        env["DOMVEC_SHARED_READS"] = "1"
    started = time.time()
    run = lambda name, sd, env: subprocess.run(      # noqa: E731
        [sys.executable, "-X", "faulthandler", "-m", "domvec.analytics.store_crash", "--child", "--store", str(dest),
         "--seconds", str(seconds), "--arm", name, "--seed", str(sd)], capture_output=True, text=True, env=env, timeout=seconds + 600)
    if arm.startswith("replay"):        # a server that left its log, then one that opens it
        left = run("pages_purge_leave", seed + 1, dict(env, DOMVEC_PLANT_DELETE_UNFOLDED="1" if arm == "replay_old" else ""))
        wal = Path(str(dest) + ".wal")
        print(json.dumps({"left": left.returncode, "log_kb": round(wal.stat().st_size / 1000, 1) if wal.exists() else 0}), flush=True)
        p = run("pages_live", seed, env)
    else:
        p = run(arm, seed, env)
    events = []
    for line in p.stdout.splitlines():
        try:
            events.append(json.loads(line))
        except ValueError:
            pass
    cps = [e for e in events if e.get("event") == "checkpoint"]
    last = ([e for e in events if e.get("event") in ("done", "checkpoint")] or [{}])[-1]
    out = {"arm": arm, "exit": p.returncode, "native_crash": p.returncode == ACCESS_VIOLATION,
           "ran_s": round(time.time() - started, 1), "checkpoints": len(cps),
           "grew_mb": [round(e["after_mb"] - e["before_mb"], 1) for e in cps],
           "writes": last.get("writes"), "reads": last.get("reads"), "read_errors": last.get("read_errors"),
           "address_rows": last.get("address_rows"), "chunk_rows": last.get("chunk_rows"),
           "stderr_tail": p.stderr[-1500:] if p.returncode not in (0,) else ""}
    if arm != "planted":
        for f in (dest, Path(str(dest) + ".wal")):
            try:
                f.unlink()
            except OSError:
                pass
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--child", action="store_true")
    ap.add_argument("--store")
    ap.add_argument("--seconds", type=float, default=600)
    ap.add_argument("--arm", default="split")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--source")
    ap.add_argument("--minutes", type=float, default=10)
    ap.add_argument("--arms", default="planted,split,shared")
    ap.add_argument("--scratch", default=str(OUT / "crash_scratch"))
    a = ap.parse_args(argv)
    if a.child:
        _child(a.store, a.seconds, a.arm, a.seed)
        return 0
    source = Path(a.source)
    scratch = Path(a.scratch)
    scratch.mkdir(parents=True, exist_ok=True)
    results = []
    for arm in a.arms.split(","):
        r = run_arm(source, scratch, arm.strip(), a.minutes * 60)
        print(json.dumps({k: v for k, v in r.items() if k != "stderr_tail"}), flush=True)
        results.append(r)
    OUT.mkdir(exist_ok=True)
    (OUT / "store_crash.json").write_text(json.dumps({"source": str(source), "results": results}, indent=1), encoding="utf-8")
    lines = ["# store_crash", "", "source: `%s` (copied per arm; mtime %s)" % (source, time.ctime(source.stat().st_mtime)), "",
             "| arm | exit | native crash | ran s | checkpoints | grew MB per checkpoint | writes | reads |", "|---|---|---|---|---|---|---|---|"]
    for r in results:
        lines.append("| %s | %s | %s | %s | %s | %s | %s | %s |" % (r["arm"], r["exit"], r["native_crash"], r["ran_s"], r["checkpoints"],
                                                                 ", ".join(str(g) for g in r["grew_mb"][:12]), r["writes"], r["reads"]))
    planted = [r for r in results if r["arm"] == "planted"]
    if planted and not planted[0]["native_crash"]:
        lines += ["", "**VACUOUS: the planted crash was not seen as one (exit %s).**" % planted[0]["exit"]]
    (OUT / "store_crash.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
