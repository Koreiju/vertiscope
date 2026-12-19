"""298 h step 3: is the field laminar, or a mosaic of square crops?

Same camera, two renders of the atlas canvas (CDP screenshot clipped to the graph canvas):
clean (radial-falloff crops) and planted `__domvecPlantSquareCrops` (the old rounded squares).
Score = share of strong-gradient pixels whose gradient is axis-aligned (one direction strong,
the other weak): square crop borders are horizontal/vertical edges. Planted must score higher.

    python scripts/atlas_mosaic.py
"""
import base64, io, json, sys, time
sys.path.insert(0, __import__("os").getcwd())
import numpy as np
from PIL import Image
from domvec.obsidian.live import Live

live = Live()
V = "app.workspace.getLeavesOfType('domvec-graph-view')[0].view"


def render(plant):
    live.evaluate("(async()=>{const v=%s,T=v.tileAtlas; window.__domvecPlantSquareCrops=%s; if(!v.atlasOn) v.setAtlasOn(true); await T.loadFeatures(); T.cullKey=''; return 1})()" % (V, "true" if plant else "false"))
    time.sleep(3)
    live.evaluate("%s.frameAtlas(true)" % V); time.sleep(2)
    # the field alone: chunk previews (sharp by design) and word labels (DOM text) hidden for the capture
    live.evaluate("(()=>{const T=%s.tileAtlas; T.chunkGroup.visible=false; if(T.labelBox) T.labelBox.style.visibility='hidden'; return 1})()" % V); time.sleep(0.5)
    r = json.loads(live.evaluate("JSON.stringify(%s.canvasEl.getBoundingClientRect())" % V))
    png = live._cdp("Page.captureScreenshot", {"format": "png", "clip": {"x": r["x"], "y": r["y"], "width": r["width"], "height": r["height"], "scale": 1}})
    live.evaluate("(()=>{const T=%s.tileAtlas; T.chunkGroup.visible=true; if(T.labelBox) T.labelBox.style.visibility=''; return 1})()" % V)
    return Image.open(io.BytesIO(base64.b64decode(png["data"]))).convert("L")


def squareness(im):
    a = np.asarray(im, np.float32)
    gx = np.abs(np.diff(a, axis=1))[:-1, :]; gy = np.abs(np.diff(a, axis=0))[:, :-1]
    strong = np.maximum(gx, gy) > 40
    axis = strong & (np.minimum(gx, gy) < 0.25 * np.maximum(gx, gy))
    return {"strong_px": int(strong.sum()), "axis_share": round(float(axis.sum() / max(1, strong.sum())), 4)}


if live.evaluate("window.__domvec.reader.idleMs()") < 60000:
    print(json.dumps({"aborted": "reader active"})); sys.exit(1)
out = {"clean": squareness(render(False)), "planted_square": squareness(render(True))}
render(False)  # leave the clean field drawn
out["pass"] = out["clean"]["axis_share"] < out["planted_square"]["axis_share"]
print(json.dumps(out))
