# Atlas multimodal experiments — the return point

Parked 2026-12-17 in favour of the reservoir (user: "work on the reservoir first to generate tons of
samples from the readouts … before we go back to activation atlas"). This file is how to pick the
atlas back up: what is built, how each experiment is run and judged, what each measured, and what is
open. Goal text: `PLUGIN_GOAL.md` addenda 296–298. Older context: `ATLAS_RESTART.md`.

## Read first, write back

The atlas's thinking is spread over 60 docs and three months of transcripts. Do not trust this file alone: run a battery in
specgraph (`spec(qs=[...], project="domvec")`, shown in its window) before an experiment and before its conclusion, and look
for a ruling (A20 parks steering and dreams; 298 g keeps one level). Results go here with their null arm, surprises included.

## Bring it up

```powershell
cd C:\Users\isaac\Documents\activation-atlas; python -X utf8 -m atlas.stream 8891   # the live atlas server
```
```powershell
cd C:\Users\isaac\Documents\activation-atlas; python -u scripts/agy_acp.py serve --cwd . --names r1,r2,r3 --port 8899   # research broker (optional)
```

The plugin connects by itself (`TileAtlas.stream`). `ATLAS_PARKED` in `obsidian-plugin/src/graph.ts`
removes the whole atlas from the app in one line.

## How an experiment is judged

1. **Research before judgement.** A question goes to an agy session (r1/r2/r3) as a STATUS task with a
   null arm, or into `scripts/`; the verdict is re-run by me before adoption (`STATUS_21_r1` was
   reproduced exactly before its label rule shipped).
2. **Every live change has a planted arm** that must move the number (table below).
3. **Firsthand look.** Zoom in and read the crops and words; judge screenshots for FINE and DISTINCT
   features (memory `feedback_atlas_screenshot_yardstick`) — not a colour wash, not a coarse mosaic.
4. **Accuracy, consistency, continuity before speed** (user, 2026-12-13).

## The experiments

| Experiment | Where | Measured | Planted arm |
|---|---|---|---|
| Continuous field: all 15,928 features, each splat sized by its 5-NN spacing | `tileatlas.ts loadFeatures` | full map, no gaps | `__domvecPlantNoCull = "field"` (sparse) |
| Runoff: one wide blurred splat per 3 image features | `tileatlas.ts` | frame p50 36 → 16 ms, p95 65 → 27 ms | `__domvecPlantFullRunoff` |
| Tile lookup fix (85 tiles a row, not 85.33) | shader `unit` | words whole, crops correct | — |
| Words as DOM text, culled against chunk labels | `drawLabels`, `cullFeatures` | 0 overlaps, ~3 ms | `__domvecPlantWordTiles` (0 labels) |
| Chunk labels = first-sentence/heading nouns | `atlas/labels.py` | title p@3 0.128 vs strength 0.087, random 0.095 (STATUS_21_r1) | `ATLAS_LABEL_BY_STRENGTH=1` |
| Chunk image crop = 60%-area window on the best text-matched patch | `stream.chunk_image` | accuracy peak (STATUS_21_r3) | `ATLAS_CROP_PATCH=1` |
| True samples sharp, runoff halo under them | `setChunkPreview` | sharpness median 1.000, planted 0.474 | `__domvecPlantBlurSamples` |
| Words → imagery for image-less chunks (298) | `stream.word_imagery` | cookies: 4 right tiles; mythology: 1 statue; motorcycle: unrelated (corpus has none) | `ATLAS_NO_WORD_IMAGERY=1` |
| Spread positions only | `toWorld` | ×1.6 | `__domvecAtlasSpread` |
| Mute | `projsound.setMuted` | every voice checks one switch | — |
| Anchored GPU UMAP refinement | `atlas/feature_refine.py` | trust 0.912 → 0.923–0.935, family 0.423 → 0.38–0.40 | not adopted |

## Open, in order

1. **Word-imagery honesty gate.** `ATLAS_WI_MIN_Z` (best-match z over the chunk's own similarity
   spread) is wired but defaults to 0 -- and z does NOT discriminate. Measured 2026-12-17: mythology
   6.84 (right), cookies 3.50 (right), motorcycle 5.16 (wrong), university 4.83 (weak), lasagna 3.63,
   trie 4.42. Needs a different signal (e.g. a held-out null: the same text's match against a
   shuffled-modality corpus) before "motorcycle" can keep its colour instead of filler.
2. **Corpus balance.** 81% of image features are christmas baking; diverse readouts from the reservoir
   are the fix, which is why the reservoir comes first.
3. **Labels.** Field words still crowd; chunk labels of pure navigation chunks ("Donate · Special ·
   CreateAccount") slip the chrome filter.
4. **Hover parity** with the UMAP view: the pointer probe registered 0 hits in BOTH views, so the probe
   is wrong, not the atlas — rebuild it on the graph's own hover path.
5. **Streaming cost of new artifacts** -- measured 2026-12-18. 60-chunk burst (6 concurrent): server
   round trip p50 292 ms (capture-bound, ~14 chunks/s), delivery p50 1.2 / p95 11.8 ms, apply max 0.7 ms.
   Under a nested readout (a notebook cell making 2 chat calls, 10.3 s, while 40 chunks streamed):
   delivery p50 0.8 / p95 2.7 / max 2.9 ms; frame p50 6.2 / p95 11.4 ms, but ONE 465 ms hitch -- open.
6. ~~Field diffusion held at the samples' values~~ -- done 2026-12-18: a true sample is HELD at its own
   activation coordinate (`Atlas.relax` no longer pulls it). Measured: a new chunk moves 0.0 after
   streaming, 0.142 with the planted pull (`ATLAS_RELAX_SAMPLES=1`), 0.0 again after.
7. **Deep dream, seeded by real samples (298 d; user: "consider the deep dream aspect as well,
   whenever possible").** The capturer is llama.cpp (no gradients), so classic gradient ascent is out.
   Gradient-free instead: start from the chunk's REAL image (or, image-less, from its word-imagery
   tiles); each step perturbs it (noise / jitter / small affine), captures (~20-60 ms), and keeps the
   step only if the target rises -- target = cosine, in the matched per-modality-centred space, between
   the image's activation and the chunk's TEXT direction. ~200 steps ~ 10 s a dream, streamed as image
   diffs. Null arm: the same perturbations with no selection; a dream counts only if it beats the
   null's target AND a held-out word-match AUC (STATUS_21_r3's harness). Audio and language dreams
   follow the same loop where a capture exists.

   **Measured 2026-12-18** (`POST /atlas/carter3d/dream {cid, steps, amp, null}`, cookies chunk seeded by its
   word-imagery tiles, Q8_0):
   - capture is deterministic (the same image scores 0.2523 five times);
   - pixel noise + 1-3 px shifts: kept 0/60; smooth (10x10 upscaled) proposals at amp 0.15: kept 0/120 --
     the score falls smoothly with amplitude (0.005: -0.007, 0.02: -0.036, 0.05: -0.113);
   - selection at amp 0.02, 200 steps: 0.252 -> 0.312 (12 kept); null walk: 0.252 -> -0.155;
   - **quantization check** (user: "account for the fact that we're quantized"; only Q8_0 is on disk, so
     no cross-quant check without a download): after a 0.9x rescale + JPEG of both, seed 0.299 vs dream
     0.315 -- only +0.016 of the +0.060 survives. Most of the climb fits this exact input, not a feature;
   - to the eye the dream is the seed with a slight colour shift: none of deep dream's look.

   Verdict: gradient-free pixel dreaming on Q8_0 is not the route. Real deep dream needs gradients (a
   torch vision tower: a download). The route that fits the atlas and is quantization-robust by
   construction: **dream in feature space** -- compose the dream from REAL crops (atlas features),
   choosing and arranging them so the composite's activation moves toward the target; every piece stays
   a true sample. The word-imagery tiles are its zero-step form.

   **Quantized gradient approximation on the 2B LFM (298 e), measured 2026-12-18** (`mode: "es"`):
   antithetic finite differences over low-frequency directions (K pairs a step), every probe scored
   through a random rescale 0.85-1.0 + JPEG 70-95 (expectation over transformation), sigma above the
   Q8_0 step. Same seed, ~45 ms an evaluation:
   - 20 steps, K=4: 0.252 -> 0.307; robust check +0.019. Null (random directions): -> -0.142.
   - 40 steps, K=6, lr 1.5, sigma 0.08: **0.252 -> 0.395; robust check 0.299 -> 0.409 (+0.110)** --
     the first dream gain that survives the quantization check (greedy pixel search kept +0.016), and
     still rising. To the eye: a warm/pink tint, not yet deep dream's look -- needs more steps or a
     larger lr.
   Next: the gradient's per-pixel magnitude as the billboard's alpha (user: "gradients informing
   opacity of the image"), against the plain bounding-box crop as baseline.

## Files

- `activation-atlas/atlas/stream.py` — server: chunk, chunk_image, word_imagery, relaxer.
- `activation-atlas/atlas/feature_layer.py`, `atlas/labels.py`, `atlas/feature_refine.py`.
- `obsidian-plugin/src/tileatlas.ts`, `src/graph.ts` (`chunksIntoAtlas`, `placeChunksInAtlas`).
- Research: `activation-atlas/STATUS_20_r{1,2,3}.md`, `STATUS_21_r{1,3}.md`, `NEXT20.md`.
- activation-atlas is NOT under git: its changes live on disk only.

### Activation-dream with transparency (2026-12-18)
- ES dream (40 steps, K=6, lr 1.5, sigma 0.08): 0.252 -> 0.395; robust 0.299 -> 0.409.
- Alpha = per-patch matched score of the final dream (p10..p95, bicubic). Alpha from summed ES gradient was uniform (rejected).
- Seen: the mask is patchy and follows the seed's tile seams more than the objects; it does not yet single out the activated object. Not yet compared with a plain bounding box.
- Cost: ~45 ms/eval, ~23 s per 40-step dream: fine for background per-chunk work, not for per-frame streaming.
- 2026-12-18: user chose real-time image/bbox billboards over dream transparency (PLUGIN_GOAL 298 f). Dream work parked.

## Field rebuilt from the scan (2026-12-19, 298 h)

The background field had been a Dec-13 snapshot of an old recipe crawl (15,928 features), and its crops and words were picked by raw activation strength. It is now rebuilt per chunk from the reader's scan, through the server's preview path (`activation-atlas/atlas/scan_feed.py`, then `POST rebuild_field`):
- **Scope:** 1,771 sidecar chunks (17 failed), 1,831 image sources.
- **Result:** 7,467 features: 519 text-matched crops and 6,948 distinctive words, each placed at its own tokens' activation.
- **Source check** (`atlas.field_source_check`): 7,467/7,467 trace to a chunk in the scan. Planted arm, the old crawl's samples: 59/4,930 (1.2%).

Open:
- the field is rebuilt in one batch, not yet one diff per new chunk;
- only 519 of 1,831 images gave a crop;
- the Dec-13 feature files were overwritten (they can be regenerated from `results/tokens_all`).

## Field streams per chunk (2026-12-19, 298 h step 2)

A chunk not yet in the field sends one `field_add` diff: its words, and its crop when the image pass finishes. The plugin appends them to a live texture page and to the word labels, with no reload. Graph page/path nodes are excluded.

Measured with a new lasagna chunk:
- **Words:** 4 (Italian, Classic, layers, pasta).
- **Crops:** 1, arriving 909 ms after the post.
- **Plugin apply:** 0.3 ms per diff.
- **Planted** `__domvecPlantNoLiveField`: 0 added.

Open:
- removing or changing a chunk does not yet retract its features;
- the live page holds 441 features before the next rebuild;
- server crop latency is ~0.9 s.
- **Change test:** when a chunk's text changes, a `field_remove` retracts its old features before the new ones are added. Gingerbread to Schopenhauer: 4 old words became 4 new. Planted `__domvecPlantNoFieldRemove`: all 8 stay.

## Field crops fade radially (2026-12-19, 298 h step 3)

Crops now fade out radially (smoothstep 0.12 to 0.5 of radius) instead of drawing as rounded squares. `scripts/atlas_mosaic.py` scores the field alone, with chunk previews and word labels hidden, from the same camera:

| Arm | Strong-edge pixels | Axis-aligned share |
|---|---|---|
| Clean | 19,924 | 0.750 |
| Planted `__domvecPlantSquareCrops` | 23,133 | 0.771 |

Pass, but by a small margin: the crops' own content (UI screenshots, text) is itself square-edged.

## Words world-sized, never swapped (2026-12-19, 298 g)

Word labels used to be chosen by on-screen overlap each frame, so they popped in and out as the camera moved. They are now world-sized: font is 7000/depth, drawn at 8 px or more, fading in from 8 to 12 px.

Dolly test from outside the cloud (8 steps), counting words near the centre of view that dropped between steps:

| Arm | Dropped | Words shown per step | Label pass |
|---|---|---|---|
| Clean | 34/3,576 (0.95%) | 0 to 2,775 | up to 24 ms |
| Planted `__domvecPlantLabelCull` | 27/229 (11.8%) | 35 to 84 | about 3 ms |

Open:
- the label pass rebuilds every span and exceeds the 16 ms frame budget close up (span reuse is the fix);
- far views show no words until the camera closes in.

Pooled spans, moved by transform (planted `__domvecPlantLabelRebuild`: the old innerHTML rebuild):
- **Dolly:** 0 of 3,574 words dropped (the earlier 34 were a test artifact).
- **Close orbit (4,306 words):** label pass 11 to 25 ms, against 24 to 49 ms rebuilding.
- **Still open:** over the 16 ms budget on some frames. The overlap cull still runs every camera move, though it no longer decides words.

## Words packed again, fixed priority (2026-12-19, after the user reported strobing and smears)

World-sized words never separate, because their font and their spacing both scale with 1/depth. Dense regions became unreadable smears. Words are back to 11 to 16 px, packed without overlap. Priority is fixed (the word's own strength, plus hysteresis for words already shown), no longer depth.

Dolly test, centred words dropped between steps:
- **Clean:** 65/309 (21%).
- **Planted old depth-weighted cull:** 56/274 (20%).

Permanence is NOT met. My unchecked guess is that chunk-preview boxes, packed first and growing with zoom, cover words.

The strobing was my own bulk re-feed: every re-posted chunk retracted and re-added its features live. Bulk feeds now post `quiet` and replace the field once at the end.

## Removed chunks leave the field; crop placement; image yield (2026-12-19)

- **Removal:** `scan_feed --sync` posts the scan's current ids. Each field chunk not among them gets a live `field_remove` and is dropped from the stored field. `atlas.sync_check` omits 3 chunks: their 12 features leave. Planted `ATLAS_NO_FIELD_SYNC`: 12 stay. Run for real, it retracted the one chunk the store had dropped, and the source check went back to 7,410/7,410.
- **Crop placement:** crops were placed at the whole image's mean, so every crop of an image landed at the same spot whatever region was cut. They now sit at their own window's patches.
- **Alignment check** (`atlas.align_check`), crop against its own words vs another chunk's: text-matched 67.6%, planted strength-picked 68.7%. FAIL: text-matched crop selection shows no advantage on this measure.
- **Image yield** (agy r1, `STATUS_22_r1.md`): 1,170 of the 1,341 missing crops are external images the sidecar never cached. Fetching them would be a download (rule 290). The rest: the 4-per-chunk cap (115), SVGs (45), stale 1x1 placeholders in the old media roots (6), a crash killing later slots (2), one image overflowing n_ctx (1). The last three are fixed in the server.

## Hover parity on the rebuilt field (2026-12-19)

Chunk-node hover had fallen to 12/20 against 19/20 in UMAP. Cause: the 3 px stationary-pointer guard (G-445) held at rest, so a 2 px move between close atlas nodes kept the stale node. It now applies only while the camera flies.

Real-pointer probe, chunk nodes (`atlas_node_hover.py --chunks`):
- **Atlas:** 20/20.
- **UMAP, flight off:** 18/20.
- **Planted** `--plant-guard`: atlas 15/20.

## Client latency on the new pipeline (2026-12-19)

The burst p95 had risen to 114 ms (24 diffs over 100 ms). Cause: each chunk diff waited ~30 ms on the server while its words were placed, after being timestamped. It is now sent first.

Burst of 120 diffs with images, during a two-call chat readout:
- **Clean:** p50 1.0, p95 3.1, max 4.1 ms; 0 over 100 ms; worst frame 12.4 ms.
- **Planted 300 ms renderer block:** p95 135, max 299 ms; 21 over 100 ms.

## Alignment check, corrected (2026-12-19, agy r1 STATUS_23_r1)

The strength-picked build was not a valid planted arm. Its 77.5%-side windows overlap the text-matched ones (mean IoU 0.61, vector cosine 0.94), and a single random partner adds 1.8 pp of noise per seed.

`atlas.align_check` now scores all pairs, with each modality centred, and builds in a planted arm (crops shuffled onto wrong chunks):
- **Clean:** 73.1%, margin 0.168, n=412.
- **Planted shuffle:** 50.6%, margin 0.006.
- **Verdict:** PASS.

Still true: text-matched selection does not beat strength-picked selection. r1's Proposal B (centre patches per image; subtract the scan's own text mean) predicts +2.6 pp at the 60% window. It also warns that smaller windows or single patches "pass" by winner's-curse leakage.

## Sharpness re-measure and label-drop cause (2026-12-19)

Sharpness on the new pipeline:
- **Clean:** median 1 (n=42).
- **Planted blur:** median 0.001 (n=16).
- **Restored:** median 1 (n=16).

Label drops on an 8-step dolly, in the centre half of the screen:
- **Previews on:** 60 dropped, 227 kept.
- **Previews hidden:** 60 dropped, 227 kept.

So preview boxes do not cause the ~21% drop; the guess is refuted. The drops come from the label packer itself. Permanence is still open.

## Label permanence: the priority order was dead (2026-12-19)

**Cause:** on the score line, a `//` comment swallowed `if (s0 < lo) lo = s0; if (s0 > hi) hi = s0;`. With `lo`/`hi` stuck at ±Infinity, every word fell into one bucket. The packer then ran in index order, ignoring both the strength and the "already shown" bonus.

**After the fix,** on the same 8-step dolly:
- **Clean:** 20 dropped, 268 kept (7%, down from 21%). Re-run: same.
- **Planted `__domvecPlantLabelCull`:** 26 dropped, 226 kept (10%).
- **Previews hidden:** 20 dropped, so previews are still not a cause.
- **Remaining drops:** 19 of 20 sit next to a word that stayed shown. These are parallax crossings, where words at different depths slide past each other.
- **Label pass:** 2.3–3.1 ms at dolly range. The close orbit has not been re-measured.

## Server: text chunk under 100 ms (2026-12-19, agy r1 STATUS_24_r1)

**Cause, per r1:** `place()` cached the build rows on its bridged path, but its unbridged fallback still copied `U0[im]` and `U[im]` on every call (~47 MB). r1 measured 63% of text chunks and 93% of label words taking that path.

**Fix:** the fallback now reuses `_build_rows(modality)`, and indexes `U[im[top]]` (5 rows).

Measured with `python -m atlas.chunk_latency`: POST /chunk wall time, bench cids that stay out of the field.
- **Before (old server):** wall p50 156, p95 376 ms; align p50 21 ms; 20 of 20 over 100 ms.
- **After, warm (n=30):** wall p50 61, p95 156 ms; align p50 1.4 ms; 2 of 30 over 100 ms.

**Not done yet:**
- r1's batching of the 4 word locates into one transform.
- The image path. r1 found ~0.9 s per image: the vision encoder falls back to CPU with 83 MiB of VRAM free, and the 1600 px cap gives up to 2,025 tokens. Its proposal is a 512 px cap.

## Server: image cap 1600 -> 512 px (2026-12-19, r1 STATUS_24_r1)

Every image is now thumbnailed to 512 px before capture. Planted arm: `ATLAS_IMG_CAP=1600`, the old cap.

Measured with `python -m atlas.chunk_latency --images 12`: time from the post to the chunk_image diff arriving on /stream.

| Run | Post to crop p50 | Post to crop p95 | Capture p50 | Capture p95 |
|---|---|---|---|---|
| Old cap (1600) | 161 ms | 738 ms | 72 ms | 195 ms |
| 512 cap, cold | 140 ms | 663 ms | 71 ms | 147 ms |
| 512 cap, warm | 158 ms | 217 ms | 76 ms | 94 ms |

- The vision encoder ran on the GPU after the restart (capture ~70 ms), not the ~0.9 s CPU fallback r1 predicted at 83 MiB free.
- The cap cuts the tail, not the median.
- Text, same server, warm (n=30): wall p50 74 ms, p95 94 ms; 1 of 30 over 100 ms.
- Not re-measured: alignment and sharpness at the smaller source size.

## Server: label words placed with one UMAP transform (2026-12-19, r1 STATUS_24_r1)

`locate_many` aligns each word, then projects all of them in one `reducer.transform`. Planted arm: `ATLAS_PLANT_SERIAL_WORDS=1`, one transform per word as before.

`atlas.chunk_latency 30`, after 10 warm-up chunks:

| Run | Wall p50 | Wall p95 | Over 100 ms |
|---|---|---|---|
| Batched | 55.0 ms | 70.8 ms | 0 of 30 |
| Planted serial | 62.1 ms | 75.0 ms | 0 of 30 |

- The batching itself saves about 7 ms.
- Part of the earlier gain (74 ms down to 55 ms p50) is warm-up and load variance.
- The text goal (a new chunk fully placed within 100 ms) holds in both arms.

## Side rebuild with 512 px crops (2026-12-19)

Built with `scan_feed --fresh --out features_512`. `fresh` is a new body flag that skips the per-chunk cache, so every image is re-captured. The live `features/` was left alone.
- **Feed:** 1,760 chunks in 185 s, 0 failed, 1,852 images. The result is 7,422 features (518 crops), against 7,410 (510) live.
- **Alignment (`align_check`):** 73.2%, margin 0.171, against live 73.1%. Planted shuffle: 49.1%. PASS. The 512 cap costs no alignment.
- **Bug found and fixed:** a re-asked chunk that holds images crashed the server's JSON response, because the cached entries hold NumPy values. 62 of 69 repeats failed. The JSON writer now converts NumPy values, and the 2048-d `u` vector is dropped from cached images. Now 69 of 69 succeed, with 0 errors in the log.
- **Frontend snapshots** before, during and after the feed, across three server restarts, were identical:
  - the stream stayed connected (readyState 1), with 7,410 field features;
  - the quiet feed changed nothing on screen, as intended.
- **Seen in those snapshots:**
  - the graph is at 49 nodes, not chunk level;
  - repeated words fill the field ("Continue" ×5, "Redo" ×4, "Recipe" ×5);
  - the image crops render as specks next to the words.

## One copy of each word on screen (2026-12-19)

The packer now skips a word whose text is already shown. Order is by strength, so the strongest copy stays. Planted arm: `__domvecPlantDupWords`.

On the 8-step dolly:
- **Clean:** 0 duplicates in 400 shown; 20 dropped, 150 kept.
- **Planted:** 7 duplicates in 403; 21 dropped, 150 kept.
- **Re-run:** 0 duplicates.

The snapshot after framing shows "Continue" once, with crops visible. A solid blue square crop near "christmas · dinner" looks like a blank image; not yet traced.

## Word imagery in the field (2026-12-20, 298 / FEEDBACK A8)

A chunk with no image of its own already got a picture on its node: what its words activate in the visual feature map. That picture now also enters the field, at the chunk's own atlas place. Planted arm: `ATLAS_WI_OUT_OF_FIELD=1`, node only, as before.

Side build `features_wi`, against `features_512`:
- **Image features:** 1,254 against 518. They cover 1,148 chunks, against 418.
- **Flat crops:** 0. The flat-crop guard is on in this build; `features_512` was built before it and had 1.
- **Alignment:** 84.9%, margin 0.447. Planted shuffle: 51.3%.
  - The rise is partly circular, because word imagery is chosen by matching the text.

Not live. Waiting on FEEDBACK C1 (word imagery, crop growth, or both).

## Crop growth (2026-12-20, FEEDBACK C1: word imagery + growth, now live)

**Cause of the specks:** crops were sized from a `d` field the server never sends, so every crop sat at `size/3`.

**Growth, attempt 1:** size each crop from its nearest image neighbour in 3D.
- Fill 41.8% against 39.1% planted (`atlas_fill.py`, field only, same box).
- The images crowd together in 3D, so the nearest gap is tiny.

**Growth, attempt 2:** size each crop from its 6th-nearest neighbour.
- Fill 40.7% against 30.3% planted (no growth).
- Still short of the 2x bar I set. The planted render already lights ~30% through word points and runoff halos, so 2x may be the wrong bar.
- The snapshot shows image texture through the whole occupied column, where before there were dots. But the atlas still occupies only a narrow vertical strip of the view, with most of the frame black.

**Also fixed:** `loadFeatures` stacked a stale copy of every point set on each reload (32,632 points for 8,158 features).

**Live:** `features_wi`, 8,158 features, 1,254 images, 0 flat, all in the scan. The previous field is kept as `features.before_wi`.

**Next:**
- The strip shape: the layout's 3D extent is narrow on two axes.
- The solid blue square near "christmas · dinner": it's a chunk preview, not a field crop.

## Frame fitted per axis (2026-12-20)

**Cause:** the frame came from the manifest's min/max with one shared half-width, so a few outliers in x set the scale. 90% of features sat in a third of x, which drew a strip.

**Fix:** the frame is now fitted to the features' own 2nd-98th percentile on each axis separately. Planted `__domvecPlantFullExtent` restores the old frame.

**Measured** with `scripts/atlas_fill.py --force`, on the domvec window with the kerbal-based-brogram scan:

| arm | field area (share of view) | lit share of view | fill inside the field |
|---|---|---|---|
| fitted frame | 49.9% | 23.0% | 42.5% |
| old full-extent frame | 44.9% | 20.4% | 41.9% |
| fitted frame, no crop growth | 49.9% | 14.3% | 26.2% |

**Verdict:** both fixes help, but by less than the bars I set.
- The fitted frame spans 1.11x the area of the old one; the bar was 1.5x.
- Crop growth lights 1.62x the pixels of no growth; the bar was 2x.
- **Where the empty space comes from now:** the black is gaps between features inside the field, not a squeezed frame.

## Crop growth factor sweep (2026-12-20)

Tested the factor that multiplies each crop's 6th-nearest-image gap, using `atlas_fill.py --force --grow=X` with the fitted frame.

| factor | fill inside the field | lit share of view | field area |
|---|---|---|---|
| 1.15 (current) | 43.4% | 23.2% | 49.2% |
| 1.6 | 44.6% | 25.2% | 52.1% |
| 2.2 | 45.4% | 27.2% | 55.4% |

Nearly doubling crop size raises fill by only 2 points. The black inside the field is not undersized crops. It is the field itself being sparse: 1,254 image features spread over the frame. The next lever is more image features, or text features drawn as imagery, not bigger crops. The default stays 1.15.

## More image features per image: built, not yet run (2026-12-20)

**Why:** the crop-size sweep showed the field is sparse, with too few image features; bigger crops don't fix that.

**What it does:** `ATLAS_CROPS_PER_IMAGE=K` in `atlas/stream.py` `chunk_image` adds the next K-1 best patches of each image as extra field features.
- Each extra crop is a 45% window whose centre lies outside every window already cut.
- Each sits where its own patches activate.
- Flat crops are dropped.
- Extras never become the chunk's preview.

**Default 1:** the live server is unchanged.

**Next:** a side build with K=3, scored with `atlas_fill.py` against the live field. It should show more image features and higher fill, and the planted arm is K=1.

## ATLAS_CROPS_PER_IMAGE=3 side build (2026-12-19)

`scan_feed --images-only --fresh --out features_k3`: fed 1023 of 1761 chunks, 1852 images.
Vision features 1512 vs 1254 live at K=1 (+21%); most extra crops fell inside boxes
already taken or were flat and were skipped. Text 4089 (partial feed, not comparable).
Not swapped live; fill not yet scored. Verdict: K=3 is a weak lever for fill.

## One copy of each image crop (2026-12-20, STATUS_26_r1 / A6)

`rebuild_field` keys each image crop by its bytes, keeps one copy and carries every owning chunk in `cids`
(as G-25 does for the projector). Side build `features_dedup`: image features 555 -> 457 (98 copies merged
into 54 images, up to 12 chunks on one crop); r1 measured ~103 copies stacked at distance 0, so the field loses
almost no coverage. Planted arm: `ATLAS_DUP_IMAGES=1` keeps every copy. Not yet: shifted crops of the same
file (~29) stay; the live stream between rebuilds does not apply the rule; fill not re-measured; not live.

## 2026-12-21 -- the atlas end to end, measured through the harness (PLUGIN_GOAL 299)

The atlas server now keeps a profile ring (`GET /atlas/carter3d/profile`: each `/chunk` call's phases, every field
emit with its chunk and feature count), and the domvec harness's `pipeline_profile` folds it in as an `atlas`
stage, reset at the start of the same run.

| Run (pipeline_profile) | chunks captured | total p50 / p95 ms | capture p50 / p95 ms | project p50 / p95 ms | features touched |
|---|---|---|---|---|---|
| Radix_tree, navigate + 6 scrolls | 119 | 92.1 / 227.9 | 53.2 / 137.3 | 12.5 / 32.5 | 303 added, 0 removed (76 chunks) |
| Trie, navigate + 6 scrolls | 102 | 98.0 / 223.0 | 54.4 / 112.8 | 12.2 / 80.7 | 385 added, 0 removed (97 chunks) |
| **Null arm**: same page, no navigation, no scroll | 0 | -- | -- | -- | 0 |

**One DOM mutation** (a paragraph's text replaced in the browser cell, A22):
- Radix_tree: exactly one chunk captured (56 ms; capture 26 ms), 4 features added for it, none removed anywhere;
  field size unchanged (8,158).
- Trie: no chunk feature moved within 15 s, but the graph re-sent **28 `path:` nodes** for capture (2.4 s of model
  time). Field features stay O(delta); capture work does not. Open: `chunksIntoAtlas` re-asks path nodes after the
  graph re-adds them.
- The mutated paragraph's OLD chunk keeps its features until the next `field_sync`.

**Masked modality** (A23, no GPU, on the served field): across 1,148 chunks with both modalities, text features sit a median
2.91 from their own image features vs 4.45 for a shuffled pairing (ratio 0.65; null 5th percentile 4.32).

**Screenshots** (build_analytics/): `app_20261220_221357.png` (Radix page placed; status line showed
`TypeError: float() argument must be a string or a real number` with 1 chunk, 0 placed: an open defect);
`app_20261220_221447.png` (Trie page placed among the existing features; Christmas and recipe originals unmoved);
`app_20261220_221524.png` (after the Trie mutation: graph 158 -> 186 nodes, the 28 re-sent path nodes; field unchanged).
Corpus balance is still the dominant visual: Christmas/recipe features fill the centre.

## 2026-12-20 -- held-out placement vs a shuffled null (A22; ATLAS_RESEARCH_299 AR-1)

`activation-atlas/tests/test_heldout_placement.py`: refit the build UMAP (same params, seed 0) without 438 of
4,389 points, transform them in, score recall@15 of their full-fit build neighbours.

| arm | recall@15 mean | median |
|---|---|---|
| held-out placement | 0.547 | 0.600 |
| shuffled null (50 perms) | 0.0053 (p95 0.0088) | -- |
| planted: another point's vector | 0.0053 | -- |

Spearman(sparsity, recall) = -0.465: SPARSE points place worse, dense ones better -- the opposite of the
repulsion-effect prediction for this build. About half of a new point's true neighbourhood is recovered;
the rest is the cost of not refitting. 2 passed, 70 s, CPU only.

## 2026-12-20 -- masked modality: TWIN-style offset vs text alone (A23; ATLAS_RESEARCH_299 AR-2)

`activation-atlas/tests/test_twin_offset.py`, 1,148 chunks with both modalities, 5-fold by chunk (offset
learned on 4 folds, scored on the 5th), distances in the served 3D field.

| arm | median distance to true image centroid |
|---|---|
| text centroid alone (A23 baseline) | 2.906 |
| text + mean text->image offset (TWIN-style) | 2.940 (wins on 48.3% of chunks) |
| shuffled null (200) | 4.414 (p5 4.299) |
| planted: offset with wrong sign | 2.968 |

The global offset does not help: its norm (0.59) is small beside the per-chunk residual (~2.9), so this
field has no single gap direction to subtract -- the gap is local. Both predictors beat the null; a
reconstruction worth keeping would need a LOCAL offset (per neighbourhood), which is the next thing to test,
not a reason to adopt TWIN's global form.

## 2026-12-20 -- masked modality: per-neighbourhood offset (A23; AR-2 follow-up)

Same file and folds. Offset = mean (image - text) over the k training chunks nearest in text position.

| k | median distance | vs text alone 2.906 | chunks won |
|---|---|---|---|
| 5 | 2.875 | -1.1% | 51.3% |
| 10 | 2.917 | +0.3% | 51.4% |
| 25 | 3.020 | +3.9% | 50.7% |
| 50 | 3.035 | +4.4% | 49.7% |
| planted: k=10 random neighbours | 2.992 | +2.9% | -- |

Neighbours carry some signal (real beats random, 2.917 vs 2.992), but no offset, global or local, reconstructs
the image centroid meaningfully better than the text centroid alone. In this 3D field the text position IS
the best estimate of where its images are; the ~2.9 residual is not a learnable shift. The test now guards
the negative result (fails if a local offset ever gains >5%). Open: whether the same holds in the 2048-d
space before UMAP, where an offset could survive that the projection erased.

## 2026-12-20 -- masked modality offsets BEFORE the projection (A23; AR-2)

`activation-atlas/tests/test_offset_highdim.py`, 5-fold by chunk, local k=5. Distances are per space, not comparable across rows.

| space | chunks | text alone | global offset | local offset | shuffled null | chunks won (g / l) |
|---|---|---|---|---|---|---|
| z128 (PCA of served features) | 1,148 | 0.780 | 0.772 (-1%) | 0.657 (-16%) | 1.185 | 60% / 74% |
| raw 2048-d, L2-normed, unaligned | 60 | 0.922 | 0.499 (-46%) | 0.523 (-43%) | 0.932 | 100% / 100% |
| 3D field (earlier entries) | 1,148 | 2.906 | 2.940 (+1%) | 2.875 (-1%) | 4.414 | 48% / 51% |

Planted wrong-sign arm is worse than text alone in both spaces (4 passed).

Reading: in the raw space the modality gap dominates -- text alone is AT the null (0.922 vs 0.932), and one
global shift halves the distance, so TWIN's centroid offset is right there. In z128 the gap is partly
removed and what is left is local (16%). The build's bridge + UMAP remove the rest, so in the 3D field no
offset survives. Consequence for "reconstruction of partially occluded modalities" (299): reconstruct in
z128 with a local offset, then place, rather than reconstructing in the field. Caveat: raw is 60 chunks.

## 2026-12-20 -- held-out placement with lower repulsion at transform time (A22; AR-6)

`test_heldout_placement.py::test_lower_repulsion_at_transform`, same 438 held-out points, the refit's
negative_sample_rate / repulsion_strength changed for `transform` only (umap-learn 0.5.9 reads both there).

| nsr | repulsion | recall@15 | sparsest third | rest |
|---|---|---|---|---|
| 5 (fit) | 1.0 | 0.547 | 0.401 | 0.620 |
| 2 | 1.0 | 0.552 | 0.403 | 0.626 |
| 1 | 1.0 | 0.556 | 0.400 | 0.634 |
| 5 | 0.5 | 0.550 | 0.398 | 0.626 |
| 5 | 0.1 | 0.553 | 0.403 | 0.627 |
| 1 | 0.1 | 0.552 | 0.403 | 0.626 |
| 0 (attraction only) | 1.0 | 0.551 | 0.401 | 0.626 |

Repulsion is not the bottleneck: the best setting gains 0.009, and the sparsest third stays at 0.40 under
every setting, even with no repulsion at all. That supports the consult's "lack of support" reading: sparse
points have too few close build neighbours for any transform-time knob to fix. Remaining candidates:
parametric UMAP or landmark correction, or accepting it and flagging sparse placements by their kNN distance.

## 2026-12-21 -- placement scored against high-d neighbours, and the low-support flag (A22; AR-7)

`test_heldout_placement.py::test_against_high_d_neighbours_with_baselines`, 438 held out, recall@15 of the
high-d neighbours:

| placement | all | low-support third | rest |
|---|---|---|---|
| umap.transform | 0.436 | 0.385 | 0.462 |
| full fit (ceiling) | 0.446 | 0.396 | 0.471 |
| kNN barycentre | 0.273 | 0.162 | 0.329 |
| PCA-3 linear | 0.118 | 0.058 | 0.147 |
| planted: shuffled | 0.004 | -- | -- |

Placement is within 0.01 of the full map, which is just as weak in sparse regions, so the shortfall belongs to
the map, not to `transform`. Both baselines are much worse. Support ratio vs transform error: spearman +0.23.

**The flag** (`atlas/stream.py`, `Atlas.support`):
- Each placed feature carries `sup` = the k-th (15) build-neighbour distance over the build median.
- `lo: true` past the build's own 90th percentile (`ATLAS_SUP_TAIL`).
- It applies to the text words, the image crop and the extra crops.
- Planted `ATLAS_PLANT_NO_SUPPORT=1`.
- `tests/test_support_flag.py`, 4 pass.

Choosing the space was a measurement, not a choice. Off-manifold vectors were sampled with the build's
per-dim spread, then scored against the build's 90th percentile:

| space | build p90 | off-manifold median | off-manifold flagged |
|---|---|---|---|
| aligned space | -- | 1.05 | not flagged |
| ZCA space | -- | 1.04 | not flagged |
| raw centred | 1.071 | 1.162 | 100% |
| raw uncentred | -- | -- | 14% |

Not done: the plugin does not yet draw `lo` features as uncertain. The atlas server was down, so the flag
is live only from its next start.

## 2026-12-23 -- one page change, live: moved chunks and path nodes (A22)

Trie page, one section inserted above eight siblings, through the browser cell, 24 s window.

| | before the fix (3 captures) | after |
|---|---|---|
| chunks renamed | 213 | 68 |
| old copy still in the store | 213 | 0 |
| old node still drawn | 75 (at the first capture) | 0 |
| old features dropped from the atlas | 0 | 62 |

The cause was upstream: `GraphStore._reconcile` rebound its `removed` parameter (19a5ff6), so the store never
deleted a moved chunk. `/field_drop` then retracts what each retired chunk streamed; the built samples stay.

Path nodes: the same text is read once (`_capture_node_text`). A shifted node came back in 0 ms, but a node
whose TAG INDEX shifts (`section[5]` -> `section[6]`) has new text and is still read: 19 nodes, 1,067 ms.

Still not O(delta): the 68 moved chunks have unchanged text and were captured again under their new ids (70
captures). Carrying the reading over by the diff's `renamed` map is the next step.

The `lo` flag, live: 99 of 407 streamed features (24%, against a 10% build tail) drew at 0.6 size; the planted
switch reads them as ordinary. The half-opacity word label was not on screen, so it is not confirmed.
Tests: `activation-atlas/tests/test_path_text_reuse.py` (4), `test_field_drop.py` (3).

## 2026-12-23 -- a moved chunk keeps its reading; words get their own support threshold

**Carry-over.** `/field_drop` now takes the diff's `renamed` map. The entry read under the old cid is re-keyed, its features
leave and return under the new cid, and `/chunk` answers from it. An image still being read lands on the new cid.
Trie page, one section inserted above its siblings, live:

| | moved | read again |
|---|---|---|
| before | 68 | about 70 |
| carry on | 63 | 0 |
| carry on, the inserted section three times on the page | 72 | 0 |
| planted `ATLAS_NO_CARRY=1` | 71 | 71 |

Not carried: chunks whose text moves into an id that already existed (a section goes). They are not asked again either, so
those nodes keep the reading of the text they held before.

**Low-support threshold for words: 1.063 -> 1.106** (`atlas/word_support.py --write`, read back at start-up only for the same
build). It was the 90th percentile of whole passages. 1,600 words of reference passages: 61% above it; 1,539 words
of stored chunks: 41%. At the words' own 90th percentile the stored words flag 9.6%.

Tests: `activation-atlas/tests/test_field_drop.py` (5), `test_word_support.py` (2). Backup of the old server file:
`activation-atlas/backup_20261223/`.

## 2026-12-25 -- 304: what varies, what drives, what is shared

**Corrected the same day by 305 (below): every picture-to-text score in this section came from a yardstick that was too weak and
badly centred. "Chance" for the top 3, "64 modes hold all of the signal" and "text and pictures barely align" do not hold.**

The note of 303 and 304 asks for the "driving eigenvalues", the latent common drives of the model. Three modules, each with a
null or planted arm: `atlas/spectrum.py`, `atlas/spectrum_control.py`, `atlas/influence.py` (results of the same names).
Samples: 2,864 sentences, 1,502 pictures, layer 16. A mode is an eigenvector of the two modalities' averaged covariance.

**Three things that were expected to be one are three.**

| directions | what they are | push of 1, on 16 unseen sentences | picture finds its own page's text (AUC) |
|---|---|---|---|
| loudest 1-8 (variance) | logo or food photo, whole cake or cookies, heading or prose | 1.26 x random | top 3: 0.503, chance; loudest 32: 0.591 |
| driving 1-8 (measured) | instruction or narrative, people, institutions or chat reply, media | **5.06 x random, 16 of 16** | driving 32: 0.554, worse than all (-0.098 to -0.001) |
| least driving 8 | - | 0.32 x random | least driving 32: 0.580 |
| planted: G shuffled | - | 1.02 x random | - |
| all 128 modes | - | - | 0.603 (0.523 to 0.679) |

**Unexpected, and useful**
1. **The model's drives can be measured on our quantised model without gradients:** 6,144 passes, 108 s. Each mode is pushed
   both ways and the change of the next word's probabilities gives the Fisher matrix G. Halving the push changes its trace by
   3%. Two halves of 12 sentences agree 0.53 on the top ten (chance 0.08): more sentences are needed before a name is final.
2. **The loudest eigenvalues are not the meaningful ones.** The top 3 modes are 0.099 worse at matching a picture to its page
   (-0.139 to -0.061). 64 modes hold all of the signal there is (0.602 against 0.603).
3. **A frozen set of directions streams better than the frozen map.** A topic never seen: 128 modes keep 0.75 of the true
   neighbours against 0.79 refitted; the frozen UMAP gives up about a quarter. Placing a sample costs one matrix product.
4. **The drawn 3D map keeps 0.29 (text) and 0.35 (pictures) of the true neighbours; 128 modes keep 0.79 and 0.90.** So the map
   should decide where a sample is drawn and nothing else. Retrieval and detail belong in the modes.

**Refuted or not shown**
- "41 of the top 64 modes are shared by text and pictures" means nothing: data with scrambled signs gives 44.
- Text and pictures overlap little at layer 16: the text's top 64 modes hold 0.169 of the pictures' variance (null 0.067, other
  pictures' modes 0.784). A physical fusion is not already there to be drawn.
- Scaling the modes to equal strength: 0.631 against 0.603, interval -0.010 to 0.070. Not shown.
- At the size a direction naturally varies, G adds little: 6.0 x a random fluctuation, 5.5 x for the loudest modes, 5.2 x for
  the plant. The drives lead per unit of push, not per ordinary fluctuation.

**Controls.** 58 copied pictures and 29 copied sentences removed, and neighbours from the same page struck out: 128 modes give
0.780 (text) and 0.904 (pictures) against 0.793 and 0.901. The planted copies did not raise the plain score, so this measure
cannot see one copy per sample; the removal itself is the evidence.

**Limits.** G was measured on sentences only, at the last word. Pictures have 0.1 to 0.4% of their variance along each of the
first 8 drives, text 1.1 to 2.3%; whether that is the pictures or the measuring is open. 23 pages hold both modalities. 4 in 5 pictures are
food. 23 sounds support no claim about sound.

A20 stands: this is a measurement; nothing in the app steers.

**The CPU route fails:** 0.2 s a pass, and the process dies after some 250 pushed passes. On the GPU it needs about 2.7 GB, so
the atlas server is stopped for two minutes and started again.

### What a picture shares with the model's own description of it (`atlas/shared.py`)

Proposed by the C10 consult: learn paired picture and text directions from a picture and the 24 tokens the model writes about it,
with no page labels. Learned on 300 pictures from the cache, scored on 122 others from 24 pages that share no address with them.

| arm | picture finds its own page's text (AUC) | against the picture as it is |
|---|---|---|
| the picture as it is | 0.588 (0.503 to 0.667) | |
| its description alone | 0.596 | +0.008 (-0.030 to 0.044) |
| 32 shared directions | 0.574 | -0.013 (-0.084 to 0.056) |
| 32 shared + the picture | 0.588 | +0.001 (-0.047 to 0.046) |
| 32 shared, descriptions shuffled (20 draws) | 0.495, at most 0.540 | |

- **Real:** above the shuffled arm, with leading values of 0.97 to 0.93 against 0.73 to 0.67. The pairs read well: portraits with
  names and biography, cookies with recipe steps, rooms with fashion and trend writing.
- **No gain:** it does not beat the picture as it is, so no third ingredient is adopted.
- **The yardstick is suspect.** The model's own words about a picture score no better than the picture. Many of the pictures are
  logos and portraits of authors, which do not say what their page is about, and 24 pages leave an interval 0.16 wide.

### One unit, as far as the numbers carry it (304; my proposal, no authority)

One set of 128 frozen coordinates per sample, read in four ways. Nothing is swapped by the camera (286, 298 g).

| the note asks for | read from | state |
|---|---|---|
| a place in 3D | the frozen UMAP: position only | built |
| retrieval | nearest in the 128 coordinates, 0.78 to 0.90 of true neighbours against 0.23 to 0.35 on the map | measured, not wired |
| detail that sharpens at the cursor without loss | the same samples read with 16, then 64, then 256 coordinates (305: 128 loses captions, 256 does not) | 0.33, 0.66, 0.89 of text neighbours; ruled yes (305); not wired |
| streaming | one matrix product; a new topic costs 5% and not a quarter | measured, not wired |
| the driving eigenvalues | G: what a place makes the model likelier to say | measured on sentences, pictures and captions |
| where two readouts do and do not overlap | densities of text and pictures at each place; null: modality labels permuted | defined, not run |
| real first, else generated | the low-support flag at the point of contact | flag built; contact not tested |

**Next, in this order**
1. Done (305, below). A stronger yardstick: pair pictures and text over the store's own pages, without logos and portraits.
2. G after a picture. If its drives match the sentences' drives, they are the output layer's geometry; if not, they are content.
3. How often a cursor contact has a real sample near enough. It needs no ruling, and decides how much must be generated.

## 2026-12-25 -- 305: a picture does find its own words (`atlas/yardstick.py`)

Asked for in 305: "build the stronger picture-to-text test". **997 pictures, 201 pages, 104 sites** (before: 111 to 122 pictures, 23 or 24
pages), from the page records and cached pictures domvec already keeps in all its workspaces. Nothing was downloaded. Left out: logos
and other flat pictures, single large faces, small ones, strips, pictures on more than one page, copies. A sheet of 96 kept pictures
shows no logo and about one face close-up in twelve.

Three questions, each 0.5 by chance. One vote per page, then per site; intervals resample whole sites.

| question | score | pictures / sites | planted: a picture from another page (20 draws) |
|---|---|---|---|
| page: its page's passages against other sites' | **0.833** (0.812 to 0.855) | 997 / 104 | 0.506 (0.488 to 0.524) |
| passage: the words around it against those around other pictures of the same page | **0.657** (0.605 to 0.708) | 425 / 49 | 0.493 (0.447 to 0.546) |
| caption: its alt text against the other pictures' on the same page | **0.729** (0.680 to 0.778) | 339 / 44 | 0.501 (0.435 to 0.557) |

Out of all 379 captions the right one is in the first ten for 42.5% of the pictures (chance 2.6%), and first for 16.6%.

**It can see small gains.** With 2% of a picture's own words mixed into it, passage rises 0.057 (0.032 to 0.086) and caption 0.031
(0.017 to 0.046). The page question is now nearly blind to such gains (0.004): use passage and caption to compare methods.

**Why the old test said 0.603.** Same old samples, one change at a time; the published 0.603 comes back exactly.

| change | score |
|---|---|
| as published | 0.603 |
| each page weighs the same in the centre, not the food-heavy mass of cached pictures | 0.696 |
| and the text as passages (8 a page), not single sentences (median 72 characters) | 0.790 |
| and the text as one mean per page | 0.823 |

The second is the same finding as `RESEARCH_r2_assoc.md` 3 ("paragraph-mean vs. sentence-mean words"), reached there on other samples.

**What the new test says of the 304 claims** (change against every dimension; bold where the interval leaves out zero)

| read with | page | passage | caption |
|---|---|---|---|
| loudest 3 | **-0.182** | **-0.078** | **-0.188** |
| loudest 16 | **-0.089** | **-0.081** | **-0.120** |
| loudest 64 | **-0.026** | **-0.048** | **-0.079** |
| loudest 128 | **-0.015** | **-0.029** | **-0.050** |
| loudest 256 | **-0.007** | -0.013 | +0.003 |
| loudest 512 | **-0.002** | +0.008 | +0.007 |
| driving 32 (corrected, see below) | **-0.096** | **-0.066** | **-0.087** |
| 32 learned from page pairs, scored sites held out | **-0.098** | -0.048 | **-0.189** |
| 32 shared with its own description | **-0.089** | -0.046 | **-0.057** |
| the live atlas's own centres | **-0.012** | **+0.038** | +0.004 |

- **Overturned:** "text and pictures barely align at layer 16". They align well. What was weak was the test.
- **Overturned:** "the top 3 modes are at chance". They score 0.652 on the page question; still far the worst.
- **Overturned:** "64 modes hold all of the signal". 128 still loses 0.050 on captions. **256 loses nothing that can be seen there.** So
  the finest reading under the cursor is 256 coordinates, and keeps 0.89 of the text and 0.95 of the picture neighbours.
- **Stands, less firmly than first written:** the driving directions are not where the meaning is. They match about as well as the loudest 32, and
  worse than the whole reading. *Corrected the same day:* this row first read "at chance (0.519)" because the drives had been read scaled by their
  natural size; as plain directions they score 0.591 on passages.
- **Stands:** neither learned nor shared directions beat the plain readout. No alignment step is adopted.
- **The live atlas's centres are sound.** The food-heavy centre was in the research module, not in the app.

**What it means for the atlas (292: "text and images must associate").** The model already ties pictures to words. The live atlas
loses part of it by holding text as single short sentences. Proposal, not adopted: keep every sentence (296), and match pictures against
the passage each sentence came from.

**Checks.** 80 readouts repeated in random order match the first reading (cosine 1.0), so no readout leaks into the next. `check` runs the
scoring on made-up activations with a known answer, and a picture that shares only its page scores 0.5 below page level.

**Limits.** The passage and caption questions rest on 49 and 44 sites. The sites are what was browsed: food is still common. I expected the
caption in the picture's place to be a ceiling; it is not (page 0.706, passage 0.657), so the best possible score is unknown. The learned
directions had 201 pages to learn from; more could change that verdict.

**Next:** the live atlas's own steps, and sentences matched through their passage: both done, next section. G after a picture, and
how often a cursor contact has a real sample near enough: done too, the last two sections. How the ideas moved: `docs/ATLAS_IDEAS.md`.

### Where the live atlas loses the match (`atlas/yardstick_live.py`)

The same pairs through the live server's own code (`stream.place`, then its fitted 3D map). Chance is 0.5; the change is against the first
row, bold where the interval over sites leaves out zero.

| step, words read as lone sentences (as live) | page | passage | caption |
|---|---|---|---|
| centred | 0.764 | 0.604 | 0.733 |
| bridged (40% toward its mutual neighbours of the other kind) | 0.714 (**-0.050**) | 0.569 (**-0.035**) | 0.674 (**-0.059**) |
| planted: another picture's bridge | 0.675 (**-0.089**) | 0.561 (**-0.043**) | 0.651 (**-0.082**) |
| drawn in 3D | 0.631 (**-0.133**) | 0.519 (**-0.085**), near chance | 0.540 (**-0.193**), near chance |

**Unexpected: the bridge costs match.** It was added to bring pictures and words together. It moves every picture toward its neighbourhood's
average words, so they are nearer to words in general and less near to their own.
- The cost grows with its strength: page 0.821 without it, 0.806 at 0.1, 0.789 at 0.2, 0.762 at 0.4 (the live value).
- It holds on the 111 pictures the atlas was built with: 0.634 centred, 0.600 bridged (-0.056 to -0.013).
- The earlier gain (own-page 0.085 to 0.201) counted own-page items among ALL nearest neighbours. Unbridged, a picture's nearest neighbours
  are all pictures, so any mixing raised that count.

**But the map needs it.** Two maps fitted alike on the build:

| map | words among a picture's neighbours | page score |
|---|---|---|
| fitted with the bridge (as live) | 0.41 | 0.661 |
| fitted without it | 0.001: two islands | 0.471, chance |

**So: bridge to draw, never to match.** Position from the bridged map; every question of what belongs with what from the centred
coordinates. No 3D map tested tells a picture's words from its neighbour's, so that detail has to come from the coordinates (305).

**Where the app matches with bridged coordinates today:** `stream.word_imagery`, which picks four picture features for a chunk without a
picture (A8). Picture crops (`_matched`) already use centred ones. Not changed yet.

### A sentence read with its passage

| a sentence is read | page | passage | nearest lone sentence is its own | cosine with the next sentence |
|---|---|---|---|---|
| alone (as live) | 0.764 | 0.603 | 0.998 | 0.18 |
| inside: its own tokens, the passage before them in view | 0.802 (**+0.038**) | 0.619 (**+0.015**) | 0.822 | 0.48 |
| mixed: half alone, half its passage | 0.824 (**+0.060**) | 0.652 (**+0.048**) | 0.997, by construction | 0.71 |
| its passage's reading, the same for every sentence | 0.832 (**+0.068**) | 0.676 (**+0.073**) | 0.000 (chance 0.238) | 1.00 |

- **Mixed gets most of the gain and keeps each sentence apart**, but draws the sentences of a passage together (0.18 to 0.71). Good for matching;
  on the map it would clump them, which the screenshot yardstick ("fine and distinct") would reject.
- Every sentence stays a sample (296). Only the vector used for matching changes, at the cost of one more reading per passage.

**Proposal, no authority:** each sample keeps three things. Its place, from the bridged map. Its own reading, for what it is. For a sentence, its
passage's reading as well, used only when matching to pictures.

**Limits.** The live map was built from 24 pages' text and mostly food pictures, and these samples are new to it. A map fitted on a wider build may do
better on the page question; that is not tested. Only UMAP with the live settings was fitted.

### Do the same directions drive the model after a picture? (`atlas/influence_pictures.py`)

24 pictures to learn from, 12 to test on, one a site; each also as its own caption, in the same chat turn; and the empty turn, for what the form does alone.
Pushes of 1 along the first eight directions, in times a random push (geometric mean over the 12):

| directions learned from | on unseen pictures | on unseen captions |
|---|---|---|
| pictures | 9.2 | 3.8 |
| captions | **9.8** | 7.8 |
| plain sentences (304) | 3.6 | 4.0 |
| the empty turn | 5.3 | 5.2 |
| the loudest modes | 0.9 | 0.9 |
| planted: pictures' own, shuffled | 0.7 | 0.8 |

- **What moves the model after words about a picture moves it after the picture itself.** Pictures and captions share 0.261 of their first ten
  directions; two halves of the pictures share only 0.312 (chance 0.078), so the test cannot tell the two groups apart.
- **It does not run evenly both ways:** picture directions move captions 3.8, half of what captions' own do.
- **Part of a drive is the form of the prompt:** the empty turn alone gives 5.3.
- **The loudest directions do nothing here** (0.9). Variance is not influence, for pictures as for sentences.
- So 304's "pictures have little variance along the sentence drives" did not mean pictures are driven by something else.

**A trap, kept as a guard.** The first run used a bare picture followed by "This shows". The model fell into " shows shows shows" and what was measured was that
loop; it looked like a clean result (two halves of the pictures agreed 0.92). The module now refuses a prompt whose next word repeats its last.

**Limits.** 24 and 12 inputs, one question, one opening of the answer. No single direction should be named yet.

### Does a real sample stand where the cursor lands? (`atlas/contact.py`; 303, consult C9)

A contact is the centre of a drawn cell, all 3,236 of them. Every drawn cell has a sample in reach by construction, so nearness proves nothing. Asked
instead: does the nearest sample agree with the others of its kind around the contact, more than 99 in 100 of the atlas's samples do?

| the place | share | asked of other pages only | planted: places shuffled |
|---|---|---|---|
| a real sample stands for it | **0.556** | 0.456 | 0.010 |
| mixed: the samples there are unlike each other | 0.327 | 0.388 | 0.873 |
| lone: one real sample, nothing to check it by | 0.117 | 0.155 | 0.117 |

- In about two places in three there is a real sample to show, which is what 303 asks to favour. **One place in three is mixed.** That is the map's doing: it
  puts unlike things side by side. There the honest contact shows the unlike samples together, or says the place is mixed.
- Text (0.581) and pictures (0.496) behave alike. Five contacts are sounds: no claim.

**Limit.** Every drawn cell counts once, not by where the user really points.

### The same samples read finer under the cursor, live (`atlas/coords.py`, `tileatlas.ts readContact`; 305)

Rest the pointer on a drawn sample for 300 ms. The plugin reads every drawn sample against it on 16, then 64, then 256 of their own unbridged
coordinates. What belongs with it clears up where it already is; the rest recedes. Nothing is added, moved or taken away.

**The coordinates had to be read again.** The field kept only where each sample is drawn. Each was read by the server's own code and kept only if it landed
on its drawn place (2% of the field's width): 6,680 of 6,904 words and 434 of 1,254 pictures. The rest of the pictures led to the next finding.

| | lit samples | from the contact's own page | planted: another sample's coordinates |
|---|---|---|---|
| 16 coordinates | 130 | 0.21 | 0.06 |
| 64 | 75 | 0.27 | 0.06 |
| 256 | 64 | **0.29** | 0.06 |

At random 0.07; medians over 600 contacts. Live check `ATLAS-CONTACT`, over 160 samples: 0.311, planted 0.062, no sample lost, at most 15 ms a reading, nothing read
while the pointer crosses the field, the field given back on leaving. Second planted arm (what does not belong is taken away): 1,242 samples lost, caught.

- **Each kind is centred on what is drawn of it.** Without that the 16-coordinate reading lights 0.12 of the page, not 0.21.
- **Words are held to a rising bar (2, 2.5, 3 sd), pictures to 2.** Between a word and a picture a higher bar buys nothing (own site 0.20 at 2, 0.22 at 3,
  0.12 at random) and leaves four words in ten with no picture.
- **From a word to a picture the reading is weak**, under twice chance. Between words it is strong (own site 0.61 against 0.14 at 3 sd).

**Limits.** From far out most of what clears is a word the packing does not draw at that distance, so the reader sees mainly the rest receding. Seen by no person yet.

### Over half of the drawn "pictures" are stand-ins, and the bridge chose them badly (A8, 298)

692 of the 1,254 drawn pictures belong to chunks that hold none: A8's word imagery, which a rebuild had put in the field without a mark. (24 more could be neither read nor
shown to be stand-ins.) Two faults:

- **They fed on themselves.** Once in the field, a stand-in could be chosen as the picture for the next one.
- **The bridged match picked the same few.** One purple logo stood in 94 places.

Now `_look` chooses only among pictures the pages hold, on unbridged coordinates, with passages centred on the passages. The 692 were chosen again, in place; the old field is
kept as `results/carter3d/features.before_305`. Asked of the 1,124 chunks with no picture of their own:

| chosen by | a picture of its own page beats another's | best 4 from its page |
|---|---|---|
| the bridge, as before | 0.603 | 0.101 |
| the bridge, passages centred on the passages | 0.616 | 0.099 |
| 256 unbridged coordinates | **0.675** | 0.128 |
| the same, passages not centred on the passages | 0.628 | 0.106 |
| planted: pictures given another page | 0.494 | 0.039 |

Different pictures among the 692: 601, from 336. The most repeated: 30 places, from 94.

**What this corrects.** Earlier counts of "image features" (1,254) counted stand-ins. Real pictures number at most 562. **Limit:** the
choice is among 434 pictures, many of them logos: what the store holds bounds what a passage can look like.

### Stand-ins carry a hatch; a mixed place shows its unlike samples (306)

**The mark** (`stream.py _mark`). A diagonal hatch, a dark line with a light edge, drawn into the stand-in where it is made, so the field and the node previews both carry it. It
keeps the colours: greying was ruled out by 281 ("colours that pop") and A18 (no colour wash). Read back from the drawn pages, the 692 score above the real
pictures 1.00 of the time; the same stand-ins without the mark, 0.54. Under about 50 px on screen the hatch cannot be seen, and neither can the picture.

**The card** (`tileatlas.ts mixedAt`, `showUnlike`). After the 256 reading, the sample under the cursor is compared with its 12 nearest of its kind from other chunks. When more than one in
twenty samples would fit that company better than it does, the place is mixed: the sample is shown beside up to three neighbours, each the least like those already shown.
Words come with the line they sit in and the site; pictures with the site.

| | places that read as mixed |
|---|---|
| as drawn | 0.356 |
| planted: samples at each other's places | 0.975 |

It agrees with the 0.327 measured on the build's own cells. Live check `ATLAS-MIXED`: one card, in view, steady, gone with the pointer, none where samples agree, never beside a chunk's own note.

**What looking found that the first passing check had missed:** link addresses in the page lines, and a chunk's note opening over the card (A13). Both are now in the check.

**Limits.** Beside a chunk's node its own note wins, and pictures often lie there: four of the five pictures the check stopped at showed the note. A field picture is 48 px, so it is soft at card size.
The 1 in 20 and the 12 are my choices. No person has confirmed either yet.
