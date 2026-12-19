"""Atlas-placed chunk nodes answer a real pointer as in UMAP (goal: "hover and notes work exactly as now").

Real input: CDP Input.dispatchMouseEvent glides the host pointer onto each atlas-placed node's
screen position; the graph's own pointermove handler must report that node
(`hover3dNode`) and raise its hover panel. Arms:
  umap   -- atlas off, aim at the UMAP place;
  atlas  -- atlas on, aim at the atlas place;
  stale  -- atlas on, aim at the node's OLD UMAP place (planted mis-aim): must mostly miss,
            or the atlas arm proves nothing about placement.
Each arm aims at its own on-screen nodes. `agrees` = the real
pointer's pick equals nodeAtScreen at the same point (occlusion is then the same in both).

  python scripts/atlas_node_hover.py [--n 12]
"""
import json, sys, time
sys.path.insert(0, __import__("os").getcwd())
from domvec.obsidian.live import Live

N = int(sys.argv[sys.argv.index("--n") + 1]) if "--n" in sys.argv else 12
live = Live()
V = "app.workspace.getLeavesOfType('domvec-graph-view')[0].view"
move = lambda x, y: live._cdp("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y})


def targets(use_umap_place, placed=True):
    # canvas-visible chunk nodes, as client coords; ids recorded so every arm scores the same nodes
    return json.loads(live.evaluate("""(() => { const v = %s, g = v.graph, r = v.canvasEl.getBoundingClientRect(); const out = [];
      for (const n of g.graphData().nodes) { if ((%s && !v.chunkAtlas.has(n.id)) || !Number.isFinite(n.x) || (CHUNKS && n.level !== 'chunk')) continue;
        const p = %s ? (n.__umapAt || [n.x, n.y, n.z]) : [n.x, n.y, n.z || 0];
        const s = g.graph2ScreenCoords(p[0], p[1], p[2]);
        if (s.x > 60 && s.y > 60 && s.x < r.width - 60 && s.y < r.height - 60) out.push({ id: String(n.id), x: r.left + s.x, y: r.top + s.y }); }
      return JSON.stringify(out); })()""".replace("CHUNKS", "true" if "--chunks" in sys.argv else "false") % (V, "true" if placed else "false", "true" if use_umap_place else "false")))


def hover(pts):
    hit = agree = 0
    miss = []
    cur = (5.0, 5.0)
    for p in pts:
        for k in range(1, 11):  # glide, as a hand does
            move(cur[0] + (p["x"] - cur[0]) * k / 10, cur[1] + (p["y"] - cur[1]) * k / 10); time.sleep(0.015)
        move(p["x"] + 1, p["y"]); time.sleep(0.35)
        got = json.loads(live.evaluate("JSON.stringify({id: String(%s.hover3dNode && %s.hover3dNode.id), pick: String((%s.nodeAtScreen(%f, %f) || {}).id)})" % (V, V, V, p["x"] + 1, p["y"])))
        hit += got["id"] == p["id"]
        miss.append(got) if got["id"] != got["pick"] else None
        agree += got["id"] == got["pick"]
        cur = (p["x"], p["y"])
    move(5, 5)
    return {"n": len(pts), "hit": hit, "agrees_with_nodeAtScreen": agree, "disagree": miss[:4]}


def set_atlas(on):
    live.evaluate("%s.setAtlasOn(%s)" % (V, "true" if on else "false"))
    time.sleep(3)
    live.evaluate("%s.reframe && %s.reframe()" % (V, V))  # the reader's own "recentre": every arm sees the whole cloud
    time.sleep(3)


idle = live.evaluate("window.__domvec.reader.idleMs()")
if idle < 60000:
    print(json.dumps({"aborted": "reader active", "idle_ms": idle})); sys.exit(1)
out = {}
# --plant: the hover handler drops a move that rests inside its 60 ms throttle (no trailing edge)
live.evaluate("window.__domvecPlantNoHoverTrail = %s" % ("true" if "--plant" in sys.argv else "false"))
# --plant-guard: the 3 px stationary guard holds at rest too (hover keeps a stale node between close nodes)
live.evaluate("window.__domvecPlantHoverGuardAlways = %s" % ("true" if "--plant-guard" in sys.argv else "false"))
set_atlas(True)
at = targets(False)
ids = {p["id"] for p in at[:N]}
out["atlas"] = hover(at[:N])
out["stale"] = hover([p for p in targets(True) if p["id"] in ids])
set_atlas(False)
out["umap"] = hover(targets(False, placed=False)[:N])
# same nodes, UMAP's hover flight off: if agreement rises to the atlas's, the gap is the flight moving the camera
live.evaluate("%s.plantNo3DHoverFly = true" % V)
live.evaluate("%s.reframe && %s.reframe()" % (V, V)); time.sleep(3)
out["umap_noflight"] = hover(targets(False, placed=False)[:N])
live.evaluate("%s.plantNo3DHoverFly = false" % V)  # UMAP draws a different set; parity is per drawn node
set_atlas(True)
print(json.dumps(out))
