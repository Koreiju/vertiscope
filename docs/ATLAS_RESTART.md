# The activation atlas, restarted from Carter (PLUGIN_GOAL 264)

*Design before code. Authority: your words in `PLUGIN_GOAL.md` 260-264, 264
above all. This file is my reading; where it and the verbatim differ, the
verbatim wins. Nothing here is built yet. Section 6 is yours to decide.*

## 0. What 264 throws out, and why

What was built on 2026-12-12 (`carter_atlas.ts`, commits `14d856c`..`5baf568`)
draws one **card** per cell: a tile holding the nearest chunk's text, or its
picture. 264 bans cards outright:

- they break the atlas's **patch-wise continuity**: discrete tiles with gaps,
  each a separate object, where Carter's atlas reads as ONE image whose
  neighbouring patches blend;
- they carry **no modality expressivity**: a text label looks like every
  other text label, whatever the activation behind it;
- they have **no sensor synesthesia**: the colour, the picture, the sound
  and the words of a region do not come from one shared source.

What stays, because it is Carter's method and not its drawing:

- the layout reduction, fitted once and kept (the fixed frame), used ONLY to
  cut cells (263);
- multi-resolution cells holding a running mean activation and a count,
  updated O(delta) from the stream (agent a's server, contract v1.8, `/atlas/cells`);
- zoom levels: coarse cells globally, finer cells emerging on zoom-in;
- the cross-modal alignment work (agent c's MNN) and the audio and code
  points with their snippets.

## 1. Carter, as the base

Carter et al. (2019), stripped to the steps:

1. Run the model over a large corpus; collect one activation vector per
   input patch at a chosen layer.
2. Reduce the activations to a low-dimensional layout (2D in the paper).
3. Lay a grid over the layout. Each occupied cell averages the activations
   that land in it.
4. **Render each cell's average activation as a feature visualization**: an
   image optimised to make the model produce that activation. This is the
   step that makes the atlas continuous: neighbouring cells have similar
   averages, so their renderings blend into one another.
5. Size or prune cells by density; repeat at several grid sizes for zoom.

The card build skipped step 4. It put a retrieved example in each cell (a
chunk's text or picture), and an example is not continuous with its
neighbour. Step 4 is the whole problem.

## 2. Step 4 for our model: one activation, rendered into every sense

Gradient-optimised feature visualization is not practical for a 2B
quantized multimodal model on this machine, and it is undefined for text.
So the rendering has to come from the activation itself, deterministically,
in a way that preserves similarity: **close activations must render alike in
every sense**. That one property gives both continuity and synesthesia.

**The synesthetic decoder.** One fixed, shared projection `P` (fitted once
on the corpus, like the layout, and kept) maps a cell's mean activation to a
small set of perceptual parameters. Every sense reads from the same
parameters, so a region's colour, texture, sound and words agree:

| sense | drawn from the cell's parameters | continuity |
|---|---|---|
| **colour** | the first three components of `P(a)`, in a perceptual space (OKLab) | adjacent cells' means differ little, so their colours do |
| **texture** | the next components drive a procedural field (frequency, orientation, grain) tiled edge-to-edge across cells and interpolated across cell borders | one shader over the whole atlas, sampled per pixel from the kernel-weighted neighbouring cells: no tile edges |
| **vision** | where a cell's members include image patches, their pixels are blended into the field at the weight of the vision share of the cell (`modality_mix`) | patches fade in and out with density rather than appearing as framed thumbnails |
| **sound** | the same parameters drive a short synthesised tone (pitch, timbre, brightness); where the cell holds audio, its nearest clip is mixed in by the audio share | hovering across the atlas glides between neighbouring sounds |
| **text** | never on the surface; on hover, the readout panel shows the cell's words (exemplar spans, nearest notes) | the surface stays an image; language is the readout |

So the atlas surface is **one continuous field**, drawn by a single shader
over the grid, not a set of tiles. Zooming swaps the grid level the shader
samples; a finer level shows finer variation in the same field.

*Read with care: "sensor synesthesia integration" is your term; the table
above is my reading of it. Section 6 asks whether it is the right reading.*

## 3. The seed: the note-program and its readout

264 says the atlas's data is not more browsed pages. It is **a fully
expressive note-program with readout**: notebooks as quantized workflows.
The reservoir design (`RESERVOIR_DESIGN.md` §1, §4) already has the pieces:

- a **cell** is a function node: its fenced inputs (chunks, notes, code
  symbols by trie address) are bound into the kernel; the run is the forward
  call; the stored output block is the **readout**;
- every run writes the **forward map** (inputs to output), the computation
  graph's own record;
- running a graph over a stream is the **rollout**: readouts settle
  asynchronously and stream to 3D as deltas.

The atlas becomes the place those readouts land:

1. **What is activated.** Every input bound into a cell, and every readout a
   cell produces, goes through the one multimodal model. Text, code, images
   and audio in a note are all inputs, because world and ego notes are both
   multimodal and tooled alike (264 c).
2. **Where it lands.** Its activations are placed into the fixed layout and
   update the cells they touch, O(delta), exactly as a browsed chunk does
   today (`atlas_feed`, `4d8e92e`).
3. **What the reader sees.** Running a notebook makes regions of the atlas
   brighten as its inputs and readouts land. The forward map draws as a
   path across the atlas: from the region its inputs occupy to the region
   its readout occupies. That path is the computation graph seen through
   the model: the "recursive-iterative readout effect".
4. **Why small models.** Cells are small, orthodox Python with short
   instructions; the fence carries the context, so a small quantized model
   can run or write one with very little context. The atlas then shows, at
   a glance, where in the model's space a workflow's steps fall, and which
   steps sit far from anything the model has seen.

## 4. What changes in the code (outline only)

- **Server (activation-atlas)**: unchanged contract; add `P` (fitted once,
  persisted) and return each cell's parameter vector beside its mean, so the
  plugin never sees raw 2048-d activations. Keep exemplars, for the hover readout only.
- **Plugin**: `carter_atlas.ts` card drawing is replaced by one field
  shader over the active grid level (a texture of cell parameters, sampled
  with the same trilinear kernel the server uses); vision patches blended
  in; WebAudio synthesis from parameters on hover; the hover readout panel
  shows words and nearest notes.
- **Note-program feed**: the kernel's run hook posts each bound input and
  readout to the atlas feed, with the forward-map edge; the atlas draws
  that edge as a path on the field.
- **Checks**: continuity (adjacent-cell colour difference against a
  shuffled-layout null arm), synesthesia (colour, texture and sound distances
  between cells rank-correlate with activation distance; planted arm:
  independent random parameters per sense), and a readout-path check (a
  planted cell run with no forward-map edge draws no path).

## 5. Bugs tracked alongside (revisit intermittently, per 264 a)

- a real-pointer hover on the atlas, not re-seen since `2120606`;
- Canadian Living carousel images (the chunk never held them; recapture);
- the empty-store moment of the projector (`426407e`), not caught by the fresh run;
- agent a's word-spacing fix in the saved point table (labels after a restart).

## 6. Yours to decide

1. **Synesthesia.** Is section 2 the right reading: one activation driving
   colour, texture, sound, with images and audio blended in by modality
   share and words only on hover? Or do you mean something else by sensor
   synesthesia?
2. **2D or 3D.** Carter's atlas is a flat image. 261 asked for an orientable
   3D object, 262 for Carter "in 3D". A continuous field fits a surface
   best: a 2D sheet you can tilt, a curved sheet, or a volume rendered as
   fog? I would start with a tiltable sheet.
3. **The first note-program.** Which workflow should seed it? A notebook
   over your own ego notes and fences, so the first atlas is of your own
   work, is my suggestion.
