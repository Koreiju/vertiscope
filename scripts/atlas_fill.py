"""293 / FEEDBACK A5: is the atlas a FIELD (the occupied region filled), or specks over black?

Same camera, the field alone (chunk previews and word labels hidden), two renders:
clean (crop growth: each image sized to its gap to the nearest other image) and planted
`__domvecPlantNoCropGrowth` (every crop at size/3, the specks). Score = share of canvas pixels lit
(luminance > 12) inside the field's own screen bounding box. Planted must score clearly lower.

    python scripts/atlas_fill.py
"""
import base64, io, json, sys, time
sys.path.insert(0, __import__("os").getcwd())
import numpy as np
from PIL import Image
from domvec.obsidian.live import Live

live = Live()
V = "app.workspace.getLeavesOfType('domvec-graph-view')[0].view"


def render(plant):
    live.evaluate("(async()=>{const v=%s,T=v.tileAtlas; window.__domvecPlantNoCropGrowth=%s; if(!v.atlasOn) v.setAtlasOn(true); await T.loadFeatures(); T.cullKey=''; return 1})()" % (V, "true" if plant else "false"))
    time.sleep(3)
    live.evaluate("%s.frameAtlas(true)" % V); time.sleep(2)
    live.evaluate("(()=>{const T=%s.tileAtlas; T.chunkGroup.visible=false; if(T.labelBox) T.labelBox.style.visibility='hidden'; return 1})()" % V); time.sleep(0.5)
    r = json.loads(live.evaluate("JSON.stringify(%s.canvasEl.getBoundingClientRect())" % V))
    png = live._cdp("Page.captureScreenshot", {"format": "png", "clip": {"x": r["x"], "y": r["y"], "width": r["width"], "height": r["height"], "scale": 1}})
    live.evaluate("(()=>{const T=%s.tileAtlas; T.chunkGroup.visible=true; if(T.labelBox) T.labelBox.style.visibility=''; return 1})()" % V)
    return Image.open(io.BytesIO(base64.b64decode(png["data"]))).convert("L")


def fill(im, box=None):
    a = np.asarray(im, np.float32)
    lit = a > 12
    if box is None:  # the field's own extent: rows/cols holding lit pixels (2nd-98th percentile, so a stray speck can't stretch it)
        ys, xs = np.nonzero(lit)
        if not len(ys):
            return {"fill": 0.0, "box": None}
        box = (int(np.percentile(ys, 2)), int(np.percentile(ys, 98)), int(np.percentile(xs, 2)), int(np.percentile(xs, 98)))
    y0, y1, x0, x1 = box
    return {"fill": round(float(lit[y0:y1, x0:x1].mean()), 4), "box": box}


if live.evaluate("window.__domvec.reader.idleMs()") < 60000:
    print(json.dumps({"skipped": "reader active in Obsidian"})); sys.exit(0)
try:
    clean = fill(render(False))
    planted = fill(render(True), clean["box"])  # the same box: the planted field is scored on the clean field's extent
finally:
    live.evaluate("(async()=>{window.__domvecPlantNoCropGrowth=false; const T=%s.tileAtlas; await T.loadFeatures(); T.cullKey=''; return 1})()" % V)
out = {"clean": clean, "planted_no_growth": planted, "pass": clean["fill"] > 2 * max(planted["fill"], 0.01)}
print(json.dumps(out))
