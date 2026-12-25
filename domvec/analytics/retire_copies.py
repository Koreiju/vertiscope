"""Remove stored copies of a chunk whose identical text stays under another address of the same page.

    python -X utf8 -m domvec.analytics.retire_copies WORKSPACE PAIRS.json [--apply]

PAIRS is ``{cid to remove: cid that stays}``. Writes to the trie's store by its own path (a partial write that names what
it removed), with the sidecar stopped. Refuses every pair if one is wrong. Without ``--apply`` it only checks."""
import json
import sys
from collections import defaultdict

ROWS = "MATCH (c:Chunk) RETURN c.cid, c.url, c.md, c.dup_of, c.group_of, c.ver_of"


def _state(ws):
    rows = ws.store._rows(ROWS)
    held = {r[0] for r in rows}
    dangling = [(r[0], to) for r in rows for to in r[3:6] if to and to not in held]
    return {r[0]: (r[1], r[2]) for r in rows}, dangling


def retire(ws, pairs, apply=False):
    before, dangling = _state(ws)
    for gone, stays in pairs.items():
        if stays in pairs or gone not in before or stays not in before or before[gone] != before[stays]:
            raise ValueError("%s is not a copy of %s that stays: nothing was removed" % (gone, stays))
    out = {"chunks": len(before), "to_remove": len(pairs), "dangling_before": len(dangling), "report_before": ws.store.duplicate_report()}
    if not apply:
        return out
    by_url = defaultdict(list)
    for gone in pairs:
        by_url[before[gone][0]].append(gone)
    for url, cids in by_url.items():
        ws.ingest_chunks(url, [], complete=False, removed=cids)
    after, dangling = _state(ws)
    want = {c: v for c, v in before.items() if c not in pairs}
    return dict(out, chunks_after=len(after), lost=sorted(set(want) - set(after)), left=sorted(set(pairs) & set(after)),
                changed=sorted(c for c in want if c in after and after[c] != want[c]), dangling_after=dangling,
                report_after=ws.store.duplicate_report())


if __name__ == "__main__":
    from domvec.workspace import Workspace
    with open(sys.argv[2], encoding="utf-8") as fh:
        todo = json.load(fh)
    with Workspace(sys.argv[1]) as w:
        print(json.dumps(retire(w, todo, "--apply" in sys.argv), indent=1))
