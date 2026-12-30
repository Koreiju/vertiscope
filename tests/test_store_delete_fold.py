"""A link is folded into the file before it is deleted (D-48, 2026-12-29).

Deleting a link written since the last CHECKPOINT corrupts kuzu's memory: the
next CHECKPOINT ended the process 17 times on 2026-12-28. The crash kills the
process it happens in, so it is asked of a child (`store_crash.py --child`)."""

import os
import subprocess
import sys

import pytest

from domvec.graphstore import GraphStore

PAGE = "https://a.test/p"
DROP = "MATCH (c:Chunk {cid: $c}) DETACH DELETE c"


def _page(gs, n=0, url=PAGE):
    rows = [{"cid": "c%d_%d" % (n, k), "u": url} for k in range(5)]
    gs._execute("MERGE (p:Page {url: $u})", {"u": url})
    gs._batch("UNWIND $rows AS r MERGE (c:Chunk {cid: r.cid}) SET c.url = r.u", rows)
    gs._batch("UNWIND $rows AS r MATCH (p:Page {url: r.u}), (c:Chunk {cid: r.cid}) MERGE (p)-[:HasChunk]->(c)", rows)


def _folds(gs):
    return gs.fold_stats["folds"]


@pytest.fixture
def gs(tmp_path):
    gs = GraphStore(tmp_path / "g.kuzu")
    gs.checkpoint()
    yield gs
    gs.close()


def test_a_deletion_folds_only_the_links_it_takes(gs):
    _page(gs)
    gs._execute(DROP, {"c": "c0_0"})
    assert _folds(gs) == 1
    gs._execute(DROP, {"c": "c0_1"})            # folded with the first
    assert _folds(gs) == 1
    _page(gs, 1, PAGE + "/2")
    gs._execute(DROP, {"c": "c0_2"})            # new links, but not this chunk's
    assert _folds(gs) == 1
    gs._execute(DROP, {"c": "c1_0"})
    assert _folds(gs) == 2
    assert gs._rows("MATCH (:Page)-[e:HasChunk]->(:Chunk) RETURN count(e)") == [[6]]


def test_a_page_is_deleted_by_url_and_its_new_links_are_found(gs):
    """The link's statement names the chunk and the address, the deletion only the page."""
    gs._execute("MERGE (c:Chunk {cid: 'k'}) SET c.url = $u", {"u": PAGE})
    gs._execute("MERGE (a:Address {aid: 'k1'}) SET a.url = $u", {"u": PAGE})
    gs.checkpoint()
    gs._batch("UNWIND $rows AS r MATCH (c:Chunk {cid: r.cid}), (a:Address {aid: r.aid}) CREATE (c)-[:Anchors {ord: r.ord}]->(a)",
              [{"cid": "k", "aid": "k1", "ord": 0}])
    gs._execute("MATCH (a:Address {url: $url}) DETACH DELETE a", {"url": PAGE + "/other"})
    assert _folds(gs) == 0
    gs._execute("MATCH (a:Address {url: $url}) DETACH DELETE a", {"url": PAGE})
    assert _folds(gs) == 1


def test_a_node_without_links_needs_no_fold(gs):
    _page(gs)
    gs._execute("MERGE (p:Page {url: 'https://alone.test/'})")
    gs._execute("MATCH (p:Page {url: $u}) DELETE p", {"u": "https://alone.test/"})
    assert _folds(gs) == 0


def test_a_log_left_behind_may_hold_any_link(tmp_path):
    path = tmp_path / "g.kuzu"
    (tmp_path / "g.kuzu.wal").touch()
    gs = GraphStore(path)
    assert gs._fresh_unknown
    gs.checkpoint()
    assert not gs._fresh_unknown
    gs.close()


@pytest.mark.parametrize("statement,link", [
    ("MATCH (a:Cell {key: $a}), (b:Cell {key: $b}) CREATE (a)-[:Calls {names: $x}]->(b)", True),
    ("UNWIND $rows AS r MATCH (c:Chunk {cid: r.cid}), (p:Page {url: r.url}) MERGE (c)-[:LinksTo]->(p)", True),
    ("MATCH (:Cell {key: $k})-[e:Calls]->() DELETE e", False),
    ("MERGE (c:Cell {key: $k}) SET c.note = $n", False),
])
def test_what_writes_a_link(statement, link):
    assert bool(GraphStore._LINK_WRITE.search(statement)) is link


@pytest.mark.skipif(sys.platform != "win32", reason="the exit code is Windows'")
@pytest.mark.parametrize("planted", [False, True])
def test_pages_written_and_deleted_do_not_end_the_process(tmp_path, planted):
    path = tmp_path / "g.kuzu"
    gs = GraphStore(path)
    _page(gs)
    gs.close()
    env = dict(os.environ, DOMVEC_PLANT_DELETE_UNFOLDED="1" if planted else "", OMP_NUM_THREADS="2")
    got = subprocess.run([sys.executable, "-m", "domvec.analytics.store_crash", "--child", "--store", str(path),
                          "--seconds", "12", "--arm", "pages_purge"], capture_output=True, text=True, env=env, timeout=120)
    assert (got.returncode == 3221225477) is planted, (got.returncode, got.stdout[-300:], got.stderr[-600:])
