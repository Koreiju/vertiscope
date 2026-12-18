"""Atlas streaming latency under a burst: POST n text chunks to the atlas server,
then read delivery latency (server stamp -> applied in the plugin) from
tileAtlas.streamStats. --plant blocks the renderer 300 ms mid-burst; latency must
rise, or the measure cannot see a blocked main thread.

  python scripts/atlas_stream_burst.py [--n=30] [--plant]
"""
import json, sys, time, urllib.request
sys.path.insert(0, __import__("os").getcwd())
from domvec.obsidian.live import Live

N = int(next((a.split("=", 1)[1] for a in sys.argv[1:] if a.startswith("--n=")), "30"))
PLANT = "--plant" in sys.argv
URL = "http://127.0.0.1:8891/atlas/carter3d/chunk"
S = "app.workspace.getLeavesOfType('domvec-graph-view')[0].view.tileAtlas.streamStats"
live = Live()
live.evaluate("(()=>{const S=%s; S.latencyMs.length=0; window.__burstD0=S.diffs; return 1})()" % S)
stamp = int(time.time())
# --images: each chunk carries a real page image the graph already holds, so its billboard is a real crop
IMGS = json.loads(live.evaluate("JSON.stringify([...new Set(app.workspace.getLeavesOfType('domvec-graph-view')[0].view.graph.graphData().nodes.filter(n=>n.level==='chunk'&&/\\.(png|jpe?g)/.test(n.image?.src||'')).map(n=>n.image.src))])")) if "--images" in sys.argv else []
if "--readout" in sys.argv:  # a note running a nested code-driven readout (two chat calls) during the burst
    live.evaluate("(()=>{const p=app.plugins.plugins['domvec-bridge']; window.__burstCell=null;"
                  "p.sidecar.runCell('reservoir/philosophy books.md','chat = model.load(\"chat\")\\nprint(chat(\"name a river\"))\\nprint(chat(\"name a lamp\"))')"
                  ".then(r=>window.__burstCell=JSON.stringify(r).slice(0,200),e=>window.__burstCell='err '+e); return 1})()")
    time.sleep(1)
for i in range(N):
    if PLANT and i == N // 2:
        live.evaluate("(()=>{setTimeout(()=>{const t=performance.now(); while(performance.now()-t<300){}},0); return 1})()")
    body = json.dumps({"cid": "burst-%d-%d" % (stamp, i), "text": "burst probe chunk %d about rivers, bread and lamps" % i, **({"images": [IMGS[i % len(IMGS)]]} if IMGS else {})}).encode()
    urllib.request.urlopen(urllib.request.Request(URL, body, {"Content-Type": "application/json"}), timeout=30).read()
time.sleep(2)
if "--readout" in sys.argv:
    for _ in range(60):
        if live.evaluate("window.__burstCell"): break
        time.sleep(1)
    print("cell:", live.evaluate("window.__burstCell"))
print("kinds: chunk_image diffs included; frames:", live.evaluate("JSON.stringify(window.__domvec.lag.snapshot().frames_10s)"))
print("plant:", PLANT, live.evaluate(
    "(()=>{const S=%s,a=[...S.latencyMs].sort((x,y)=>x-y),q=p=>a.length?+a[Math.min(a.length-1,Math.floor(p*a.length))].toFixed(1):null;"
    "return JSON.stringify({diffs:S.diffs-window.__burstD0,n:a.length,p50:q(.5),p95:q(.95),p99:q(.99),max:q(1),over100:a.filter(x=>x>100).length})})()" % S))
