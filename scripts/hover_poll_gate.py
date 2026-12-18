"""The hover poll runs only with the pointer over the page (aab9b3c). A real input
event (CDP Input.dispatchMouseEvent on the host window) moves the pointer over
the browser cell, then off it; the poll's read count must grow over the page and
stay flat off it. Null arm: pointer off the page throughout.

  python scripts/hover_poll_gate.py
"""
import json, sys, time
sys.path.insert(0, __import__("os").getcwd())
from domvec.obsidian.live import Live
live = Live()
V = "app.workspace.getLeavesOfType('domvec-browser-view')[0].view"
reads = lambda: live.evaluate("%s.pipebox.hoverReadMs.length + (window.__hpgN||0)" % V)
live.evaluate("(()=>{const pb=%s.pipebox,a=pb.hoverReadMs; if(!a.__wrapped){const p=a.push.bind(a); a.push=(...x)=>{window.__hpgN=(window.__hpgN||0)+1; return p(...x)}; a.__wrapped=1} window.__hpgN=0; return 1})()" % V)
r = json.loads(live.evaluate("JSON.stringify(%s.webview.getBoundingClientRect())" % V))
move = lambda x, y: live._cdp("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y})
out = {}
for arm, (x, y) in (("off_page", (5, 5)), ("over_page", (r["x"] + r["width"] / 2, r["y"] + r["height"] / 2)), ("off_again", (5, 5))):
    if "--jump" not in sys.argv:  # a real pointer glides; --jump teleports
        cur = json.loads(live.evaluate("JSON.stringify(window.__domvecHostPointer||[5,5])"))
        for k in range(1, 21): move(cur[0] + (x - cur[0]) * k / 20, cur[1] + (y - cur[1]) * k / 20); time.sleep(0.02)
    move(x, y); time.sleep(0.3); n0 = live.evaluate("window.__hpgN")
    for _ in range(10):
        move(x + (_ % 2), y); time.sleep(0.1)
    out[arm] = {"host_pointer": live.evaluate("JSON.stringify(window.__domvecHostPointer)"), "poll_reads": live.evaluate("window.__hpgN") - n0}
print(json.dumps(out))
