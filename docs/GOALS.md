# Goal-set (PLUGIN_GOAL 278, 2026-12-12)

The user's four priorities, in their order, turned into goals that can each be **checked**.
Every goal names its verbatim source, where it stands today, and what "done" means: a
live check with a planted arm, or a measured number against a stated budget. A goal is not
done because its code exists.

Status words: **live** (seen working in the app with a check), **built** (code and tests,
not seen live), **open**.

---

## 1. Readouts, notebooks, examples, observability, lag, small code

Source: 270, 272, 273, 275 (1), 276, 277.

| # | goal | today | done when |
|---|---|---|---|
| 1.1 | **One readout record** per run: note, line, inputs, kind (error/value/stdout/none), exact text, atlas placements | live (RESERVOIR_DESIGN 4a; `readout_of`) | a run with real `{ref}` inputs shows them in `/atlas/paths` |
| 1.2 | **Readouts stored in the note** under every cell, any line ending | live (NB-CRLF-OUTPUT) | stays green |
| 1.3 | **Every step 1-5 lines**: `world.web`, `world.links`, `world.sections`, `browser.open`, `ego.note` | live (recipes loop, 6 cells of 1-4 lines) | a second example (not recipes) written in the same tools without adding a helper |
| 1.4 | **Soup-likeness**: one style across chunks and tools (chainable, `find`/`select`/`.text`) | open (two styles today) | the tools return soup objects; one cell per step still holds |
| 1.5 | **Play / pause / stop**, notebook and cell scope | live (NB-PLAY-STOP-FENCE, all arms) | the check's motion audit passes too (see 1.8) |
| 1.6 | **Opened pages as interactive fences** in readouts | live (same check) | the fence is compact on the plane card (one line tall until hovered) |
| 1.7 | **Observability**: every run, traceback, kernel exit, dataflow re-run and refusal visible to the harness | built (`ui_state.notebook`) | kernel exits and lint marks also listed; a check reads them |
| 1.8 | **No lag while a notebook runs** | open: 715 ms frame during a full scan (0 ms script) | 3D frame max < 100 ms over a full notebook run; NB-PLAY-STOP-FENCE motion audit green |
| 1.9 | **Dataflow re-runs and side effects**: cells that browse do not re-run silently downstream | open (user's call asked) | decision recorded; check with planted arm |
| 1.10 | **Examples**: the recipes loop end to end, plus a code-research example | live (recipes, 7 notes) | second example; both runnable by play from a fresh kernel |
| 1.11 | **Perplexity**: a small model can write each step | open | a quantized model, given the tool docstrings, writes 5 of 6 recipe steps that run |

## 2. Activation atlas from the readouts

Source: 264-267, 270, 271, 275 (2). Ledger: `docs/ATLAS_SPLATTING.md` section 7.

| # | goal | today | done when |
|---|---|---|---|
| 2.1 | **Readouts are the samples**: every notebook run places code and readout in the atlas | live (ATLAS-RUN-FEED) | the recipes loop's runs form trails over its cells |
| 2.2 | **Continuous field** (Carter's average kept continuous) | live (SPLAT-CONTINUITY 0.17) | stays green at 1,000+ cells |
| 2.3 | **Splat = activation distribution** (size from activation spread) | live (ATLAS-SPREAD: 1.39 clean, 1.00 planted, 501 cells) | stays green |
| 2.4 | **Modality respect**: radius field from cross-modal agreement | live (ATLAS-RADIUS-FIELD 1.35) using the modality mix | true MNN agreement from the server replaces the mix |
| 2.5 | **Representations**: labels from the model (logit lens), map-style | live (ATLAS-LENS-LABELS 24 vs 0 planted; lens 50/50 vs model argmax) | logit-lens words at `l_out-16`, legibility measured, no overlaps |
| 2.6 | **Synesthetic channel**: sound under the pointer from the same latent | built | continuity check: tone varies smoothly along a pointer path, random arm does not |
| 2.6b | **Continuous beats tessellated where it matters** | measured: splat 0.857 vs grid 0.788 at 64/side, equal at 8-16 (ATLAS_SPLATTING 7.x) | the live layer serves a level where the gain exists, frame budget held |
| 2.7 | **Raster efficiency**: splat rendering cost bounded | measured 2026-12-18: 20,001 splats drawn (41 draw calls), frame p50 8.3 / p95 17.0 / max 41.7 ms idle -- 1 ms over budget at 4x the target count; at 4,999 drawn (drawRange cut, same scene): p50 4.2 / p95 8.2 / max 25.1 ms -- **meets** the 16 ms budget | frame p95 < 16 ms at 5,000 splats; memory per cell <= 16 floats + covariance (271) |
| 2.8 | **Quantization robustness** (271) | blocked 2026-12-18: only the Q8_0 GGUF is local and 290 forbids downloads; no fp16 run to compare. Partial: the dream robustness check (rescale+JPEG) holds +0.110 under Q8_0 | atlas cells and labels agree (> 0.9) between fp16 and int8 runs of the model |
| 2.9 | **Generative enhancement**: activations steer their model | partly | a readout steered from an atlas cell measurably shifts the model's output toward that cell's label | `activation-atlas/atlas/steer_cell.py` (2026-12-19): 4 level-16 cells, 3 prompts, l_out-16 at 0.7x median token norm. Completion re-read cosine to the cell direction: cell 0.272, random-orthogonal 0.234, other cell 0.146, unsteered 0.213; planted random cell vector 0.250. Label-word hits flat (0.08 every arm), so the label shift is NOT shown. The cells here are page-chrome tokens a chat model rarely says. |
| 2.10 | **Research kept current** | ATLAS_SPLATTING 6, 7 | each step cites its prior work and states what differs |

## 3. UMAP projector: pad, chords, materials, textures

Source: 268, 269, 274, 275 (3). State: `docs/PROJECTOR_SOUND.md`.

| # | goal | today | done when |
|---|---|---|---|
| 3.1 | **Ambient pad**: chord follows the hovered node, constant DSP cost | built | live check: chord changes on hover, voice count constant, no frame cost |
| 3.2 | **Embedding spectrum** (16 bands) as timbre | built, live in data (215 nodes) | heard; int8 robustness test green (it is) |
| 3.3 | **Materials** from the projector's channels | live (hsv 3..5 -> PBR) | material check on the fallback path (user: "missing the materials projector addon") |
| 3.4 | **High-detail textures** from the spectrum and research | open | per-node procedural texture from hsv[10..25]; two nodes with different spectra render visibly different textures (pixel diff), planted uniform arm identical |
| 3.6 | (after the atlas -- user, 2026-12-12) **Colours pop** (281: "the bland color issue") | open | saturation/value spread per modality measured; planted desaturate arm reads lower |
| 3.7 | **Arpeggiated pad** over the chord (281) | open | notes stepped from projector dims; constant voice count |
| 3.8 | **Reflectiveness and luminosity as dimensions** (281) | open | metalness/roughness and emissive each driven by a projector channel; check reads them back per node |
| 3.9 | **Glass, never transparent** (281) | open | no node with opacity < 0.9; glassy nodes use transmission + IOR (dense lensing); planted transparent arm caught |
| 3.5 | **Colours stay true** | live (spectrum moved out of pattern slots) | a check that hsv[6..9] stay null or glyph-derived |

## 4. Bug fixes, regularly

Source: 278 (4). Cadence: **every working session opens with a bug pass** before new
goals: the open list below, newest report first. Each fix lands with a planted check.

Open now:

- **Trie links after a capture**: streamed chunks fold back into a collapsed page and their links leave the view (`redrawForce`). Decision needed: keep a captured page expanded?
- **Scan freeze**: 0.7-1.7 s frames during full scans, outside our JS (webview / sync IPC).
- **3D camera framing** pulled by far outliers (the leftovers are gone; framing still uses the full box).
- **Chat**: tool calls run but not yet seen firing live; grounding live.
- **Dataflow re-runs of browsing cells** (1.9).

Fixed this session (for the record): CRLF readouts dropped, kernel import path, chat
freeze on a lost GPU, colours jumbled by the spectrum, leftover chat notes in the ego,
orphaned editor extensions after reloads.

---

How this file is kept: a goal moves to **live** only with the check id or measurement that
saw it; anything else stays **built** or **open**. New direction is transcribed into
PLUGIN_GOAL first, then added here.
