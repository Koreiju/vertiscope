"""What an old store file holds that the live store does not: asked before a backup is deleted.

    python -m domvec.analytics.store_diff <backup file> [--live http://127.0.0.1:8797]

Reads only: the backup is opened read-only, the live store through its running sidecar (which holds
its lock). By identity, not by count: a store that grew can still have lost a page.
"""
from __future__ import annotations

import argparse
import json
import sys
from typing import Callable, Dict, List, Set, Tuple
from urllib.parse import quote
from urllib.request import Request, urlopen


def held(store) -> Dict:
    """The pages of a store, each with its chunks' ids and texts, and the rows of what a person made."""
    ask = lambda q: store.conn.execute(q).get_all()
    pages: Dict[str, Dict[str, str]] = {r[0]: {} for r in ask("MATCH (p:Page) RETURN p.url")}
    for url, cid, md in ask("MATCH (p:Page)-[:HasChunk]->(c:Chunk) RETURN p.url, c.cid, c.md"):
        pages[url][cid] = str(md or "")
    made = {}
    for table in ("Cell", "Run", "FileRef"):
        try:
            made[table] = [{k: v for k, v in r[0].items() if not k.startswith("_")} for r in ask("MATCH (n:%s) RETURN n" % table)]
        except Exception:                           # noqa: BLE001 -- a store from before the table
            made[table] = []
    return {"pages": pages, "made": made}


def missing(old: Dict[str, Dict[str, str]], live_urls: Set[str], live_text: Callable[[str], Tuple[Set[str], str]]) -> Dict:
    """Pages and chunks of `old` the live store lacks. A chunk whose id is gone but whose every line is
    still on the live page was only cut differently, and is counted apart."""
    gone = {u: len(c) for u, c in old.items() if u not in live_urls}
    lost: Dict[str, List[str]] = {}
    recut = 0
    for url, chunks in old.items():
        if url in gone:
            continue
        cids, text = live_text(url)
        for cid, md in chunks.items():
            if cid in cids:
                continue
            lines = [l.strip() for l in md.splitlines() if l.strip()]
            if all(l in text for l in lines):
                recut += 1
            else:
                lost.setdefault(url, []).append(next(l for l in lines if l not in text))
    return {"pages_gone": gone, "recut": recut, "changed": lost}


def main() -> int:
    p = argparse.ArgumentParser(prog="python -m domvec.analytics.store_diff")
    p.add_argument("backup")
    p.add_argument("--live", default="http://127.0.0.1:8797")
    a = p.parse_args()
    from ..graphstore import GraphStore

    def get(path: str) -> Dict:
        with urlopen(Request(a.live + path, headers={"X-Domvec-Client": "obsidian-plugin"}), timeout=30) as r:
            return json.load(r)

    def live_text(url: str) -> Tuple[Set[str], str]:
        got = get("/page_map?lines=1&url=" + quote(url, safe=""))
        return set(got.get("chunks") or {}), "\n".join(str(l.get("text") or "") for ls in (got.get("lines") or {}).values() for l in ls)

    old = held(GraphStore(a.backup, read_only=True))
    d = missing(old["pages"], set(get("/pages")["urls"]), live_text)
    total = sum(len(c) for c in old["pages"].values())
    print("backup: %d pages, %d chunks" % (len(old["pages"]), total))
    print("pages the live store lacks: %d (%d chunks)" % (len(d["pages_gone"]), sum(d["pages_gone"].values())))
    for u, n in sorted(d["pages_gone"].items(), key=lambda t: -t[1]):
        print("  %4d  %s" % (n, u[:130]))
    print("chunks only cut differently now: %d" % d["recut"])
    print("chunks whose text the live page no longer has: %d on %d pages" % (sum(map(len, d["changed"].values())), len(d["changed"])))
    for u, ls in sorted(d["changed"].items(), key=lambda t: -len(t[1])):
        print("  %4d  %s   %s" % (len(ls), u[:100], [l[:110] for l in ls]))
    for table, rows in old["made"].items():
        if table == "FileRef":      # the files a page links to, kept by `page|file`
            live = {f["key"] for u in {r["url"] for r in rows} for f in get("/files?url=" + quote(u, safe=""))["files"]}
            rows = [r for r in rows if r["key"] not in live]
        print("%s%s: %d" % (table, " the live store lacks" if table == "FileRef" else "", len(rows)))
        for r in rows[:40]:
            print("  ", str(r.get("key") or json.dumps(r, default=str))[:220])
    return 0


if __name__ == "__main__":
    sys.exit(main())
