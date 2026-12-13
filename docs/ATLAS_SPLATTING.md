# Activation splatting -- research and design (PLUGIN_GOAL 265)

*My reading and my contributions, marked as such. Authority: 260-265, 265 above
all. Supersedes the drawing half of `ATLAS_RESTART.md` (section 2 there); its
seed (the note-program) and its bug list stand.*

## 1. How well the agy work matches the idea -- my assessment

| work | what it got right | where it diverged |
|---|---|---|
| **agent a** -- cell model on the server (CELLS.md, contract v1.8) | Carter's actual method: a fixed layout used only to cut cells; running mean activation and count per cell; four nested resolutions; O(delta) updates with a 2x2x2 trilinear kernel so a point on a border splits across cells. This is the strongest piece and it carries over whole. | It renders a cell by its **nearest exemplar**, not its mean. Carter rendered the mean (feature visualization). An exemplar is a sample; the mean is the field. The labels were also saved without word spacing ("ap lav in"). |
| **agent b** -- `carter_atlas.ts` | Zoom levels with hysteresis; same-origin image proxy; a planted arm on density sizing. | It drew **cards**: one tile per cell holding text or a thumbnail. That is the thing 264 bans: discrete, gapped, no modality expressivity. The look came from the exemplar choice upstream, and from Carter's 2D grid copied literally. |
| **agent c** -- modalities (MODALITIES.md) | The most important measurement in the project: LFM3-Omni-2B keeps modalities in **separate islands** (same-modality nearest neighbour 1.000), and MNN alignment is the remedy. Audio speech/music/sound probe with honest weak spots. | Nothing wrong; it is simply not drawn yet. Without it, a "multimodal" atlas is four atlases side by side. |
| **me** -- rock, patches, cards, tinting | The plumbing: `/atlas/cells`, the feed beside the world projector, the note-program feed, the checks. | Three visual misreadings in a row (rock, blank patches, cards). Each copied a surface look instead of asking what Carter's picture IS: a rendering of the mean activation over a neighbourhood. |

The shared error: **everyone rendered samples, not the field.** Carter's
atlas is continuous because each cell shows its average activation and
neighbouring averages are close. Every card, thumbnail and label we drew was
one sample out of a cell, and samples are not continuous with their
neighbours.

## 2. The idea that ties it together: a splat render IS Carter's average

A Gaussian splat renderer computes, at each pixel, a weighted blend of the
splats that cover it. If each splat carries an **activation** (compressed)
instead of a colour, then each pixel of the render is a **weighted mean of
activations** over the splats under it -- which is exactly what a Carter
cell is, a mean activation over a neighbourhood.

So "activation splatting" is not a decoration on Carter. It is Carter's
step 3 done continuously:

- **The cell becomes the pixel's footprint.** Carter picks a grid size;
  here the footprint is whatever the camera makes it. Zoom out and each pixel
  averages a wide neighbourhood (coarse, global features); zoom in and it
  averages a narrow one (fine features). Scale-dependence comes for free --
  the "Google Maps" zoom you describe -- with no grid switching and no tile edges.
- **Perspective matters**, as you anticipated from NeRF: the same field seen
  from another angle blends a different set of splats per pixel, so the 3D
  structure (how modalities sit relative to one another) is read by orbiting.
- **It is cheap after placement.** The model runs once per sample, at
  placement. Rendering never calls the model. That answers the cost concern
  in 265: nothing is generated on zoom.

Precedent: Feature 3DGS and LangSplat already attach a compressed feature
(CLIP latents, via a small autoencoder) to each Gaussian and decode it per
pixel. Nobody, as far as I found, has done it with a model's internal
activations, across modalities, as an interpretability atlas.

## 3. Design

### 3.1 Splats from the cells we already have

No new server state is needed to start. Each occupied cell of agent a's grid,
at each level, already holds a count and a running mean activation. Add a
running mean and covariance of its members' **positions** (same O(delta)
update) and the cell IS a splat:

- centre = mean member position; shape = position covariance (anisotropic:
  a cell whose members lie along a ridge draws as an ellipsoid along it);
- weight = count (density); content = the mean activation, compressed;
- levels 8/16/32/64 become the splat **level of detail**, chosen by screen size.

Splats are the data-efficient form of agent a's voxels: a voxel spends a cell
on empty space; a splat spends nothing where there is nothing. Where splats
are dense they overlap and **tessellate** -- neighbouring splats meet like a
Voronoi tiling, which is the "tessellation of activation density" 265 prefers
over fog.

### 3.2 Colour: the shared decoder

Activations are compressed once to a small latent (16-d), by PCA fitted on the
corpus and kept, as LangSplat compresses CLIP. The renderer blends latents per
pixel; a fixed decoder maps the blended latent to a perceptual colour
(OKLab). Close activations, close colours -- continuity by construction.

### 3.3 The extra dimension: an activation radius field

Agent c measured that modalities form islands. In 3D, that is visible as
separate lobes. Make it the point of the third dimension:

- a splat's **radius** grows with its **cross-modal agreement**: how many of
  its members' mutual nearest neighbours (agent c's MNN) are of another modality;
- where text, image, code and audio activations agree, splats swell and fuse
  into one lit region; where a modality stands alone, its splats stay small
  and tight.

So the radius field shows integration at a glance: bridges between modalities
are the large, bright regions; islands are small and sharp. That is my
reading of "activation radius field", and it uses a measurement we already have.

### 3.4 Words: a label pyramid from the activations themselves

Text is drawn the way a map draws place names: precomputed per scale,
placed by density, never generated on zoom.

- **Where words come from.** For each splat (cell) at each level, project its
  mean activation through the language model's output head -- the "logit
  lens" -- and take the top tokens. It is one matrix multiply per cell, no
  generation. Coarse cells average many activations, so their top tokens are
  broad, abstract words; fine cells give specific ones. "The activations
  inform the text", and zoom sets the coarseness, as you suggested.
- **Where words show.** A label shows when its splat's projected size passes
  a threshold and it does not collide with a larger label nearby -- the map
  rule, density-aware (Embedding Atlas does density-based labelling for
  embedding maps). Zooming in reveals finer labels as their splats grow.
- **What words are not.** Never a card, never a chunk's raw text. Raw text is
  the hover readout only.

*Open: the logit lens needs the model's unembedding matrix and works best on
later layers. We read layer `l_out-16`; whether its logit-lens tokens are
legible must be measured before relying on it (section 5).*

### 3.5 Images: blended into the field

Vision members contribute their patch pixels into the splat's appearance in
proportion to the splat's vision share, fading with density rather than
framed as thumbnails.

### 3.6 Sound: the uniform channel

Sound does not depend on zoom. The decoded latent under the pointer drives a
continuous synthesised tone (pitch, timbre, brightness), so moving across the
field glides between neighbouring sounds; where audio members are present,
their nearest clip mixes in. This is 265's "sound as the independent
component, continuously and uniformly mapped".

### 3.7 The readouts: balanced, not displaced

The note-program feed (built, `f277a86`) places each cell run's code and
readout. In the splat atlas a run is a short trail of splats from its inputs'
region through the cell to its readout. The reservoir demonstration and the
atlas become one thing: running a notebook visibly lights up and labels the
regions of the model's space it passes through.

## 4. Build order (each step checked live with a planted arm)

1. Server: position mean and covariance per cell (O(delta)); 16-d latent
   per cell; serve both. Check: covariance of a planted ridge is anisotropic.
2. Plugin: one instanced splat renderer (screen-space ellipses, latent
   blended, decoded to colour). Check: adjacent-pixel colour difference
   against a shuffled-latent null arm (continuity).
3. Radius field from MNN agreement. Check: a planted cross-modal cluster
   swells; a planted pure-modality cluster does not.
4. Label pyramid by logit lens; map-style placement. Check: labels change
   with zoom and never overlap; planted arm draws all labels at every scale.
5. Sound under the pointer. Check: tone parameters vary continuously with
   pointer position; planted arm: random per cell.
6. Readout trails from `/atlas/paths`.

## 5. Research still to do and document

- Measure logit-lens legibility at `l_out-16` for LFM3-Omni-2B; if poor,
  label with the nearest vocabulary embeddings instead.
- Survey splat level-of-detail methods (hierarchical 3DGS) for the cell levels.
- Survey density-aware label placement beyond Embedding Atlas.
- Find any prior work on splatting model activations (none found so far).

## Sources

- Carter et al., *Exploring Neural Networks with Activation Atlases*, Distill 2019: https://distill.pub/2019/activation-atlas
- Qin et al., *LangSplat: 3D Language Gaussian Splatting*: https://arxiv.org/abs/2312.16084
- Zhou et al., *Feature 3DGS* (CVPR 2024), compressed feature fields on Gaussians: https://arxiv.org/pdf/2312.03203v2
- Ren, Hohman, Lin, Moritz, *Embedding Atlas* (Apple, 2025): https://arxiv.org/pdf/2505.06386
- Rathore et al., *TopoAct* (neighbourhood distortion in activation atlases): https://arxiv.org/pdf/1912.06332

## 6. Splats as distributions (266) -- further research and what it changes

### 6.1 What exists

- **Splatting as dimensionality reduction already exists.** Topo-GS (2026) treats a
  projection as a volumetric reconstruction with 3D Gaussian splatting, to show
  continuous density instead of points. A 2020 visual-analysis paper summarises
  high-dimensional data as Gaussian mixtures and draws them by splatting
  anisotropic 3D Gaussians. So, as you suspected, "splat the data" is not new.
- **Concepts as distributions already exist.** Gaussian embeddings (Vilnis and
  McCallum, 2015) give each word a mean AND a covariance: broad concepts get
  large Gaussians that enclose narrow ones, and the asymmetric KL divergence
  between them reads as containment ("lion" inside "animal"). Mixtures
  (word2gm) give a polysemous word one Gaussian per sense.
- **Activation maps exist without splatting.** VISTA (2024) maps a Gemma-2-2B
  residual layer as a visual cartography; Google PAIR and Neuronpedia map
  sparse-autoencoder features with UMAP; HUMAP builds multi-resolution UMAP
  hierarchies; Utah's SAE study warns that UMAP compresses and distorts.

What I did not find: anything that splats a model's **activation
distributions**, multimodal, as an interpretability atlas -- and nothing that
splats the distributions produced by **computation readouts**. That is where
the novelty sits.

### 6.2 What 266 changes in the design: a splat IS a distribution

Section 3.1 built a splat from its members' POSITIONS. 266 asks for more: the
splat captures the distribution of ACTIVATIONS. Gaussian embeddings say what
that means:

- **Size = activation spread.** A splat's size comes from how varied the
  activations in it are (the trace of their covariance in the latent), not
  only from where they sit. A broad region (many different activations: a
  general concept, a mixed modality) draws large; a tight one (near-identical
  activations: a specific token, a repeated pattern) draws small and sharp.
  This is Gaussian embeddings' "broad concepts enclose narrow ones", read off
  the model instead of trained.
- **Shape = activation principal direction.** The splat's long axis follows the
  activation covariance's leading direction, mapped through the layout.
- **Readout distributions.** A notebook cell run over a stream of samples (the
  reservoir's rollout) produces a DISTRIBUTION of readouts, and so of
  activations. That distribution is one splat: its mean placed in the atlas,
  its covariance its shape. A cell whose outputs vary widely is a large splat;
  a deterministic cell, a point. Containment between splats (KL, as Gaussian
  embeddings use it) then says which computation steps' outputs fall inside
  another's -- the computation graph read as nesting distributions.
- **The MNN hub.** Agent c's mutual-nearest-neighbour matching stays the
  multimodal hub: the radius field (3.3) is where modalities' distributions
  overlap.

### 6.3 Next steps

1. Server: per cell, the covariance of its members' activations in the 16-d
   latent (trace for size, leading direction for shape), O(delta) like the mean.
2. Plugin: splat size from activation spread; check: a planted cell of
   identical activations draws small, a planted mixed cell draws large.
3. Readout splats: a cell run over N samples posts its readouts' latent mean
   and covariance as one splat (extends the note-program feed, `f277a86`).
4. Containment by KL between readout splats, drawn as nesting.

### 6.4 Sources (section 6)

- Topo-GS (2026): https://arxiv.org/pdf/2605.17011
- Gaussian-mixture summaries splatted as anisotropic 3D Gaussians (2020): https://arxiv.org/pdf/2008.09544
- Vilnis and McCallum, *Word Representations via Gaussian Embedding*: https://arxiv.org/pdf/1412.6623
- word2gm (Gaussian mixtures for polysemy): https://www.github.com/benathi/word2gm
- VISTA, visual cartography of neural representations: https://arxiv.org/pdf/2412.02412
- Google PAIR SAE explorable: https://pair.withgoogle.com/explorables/sae/
- Visual exploration of SAE feature relationships (Utah, 2025): https://arxiv.org/pdf/2511.06048
- Splats as two-layer networks (2025): https://arxiv.org/pdf/2511.14042

## 7. Progress ledger against Carter and the multimodal work after it (2026-12-12)

Precise state, step by step. "Live" means seen in the running plugin; a step
without its planted-arm check is not done, whatever else it shows.

| step | Carter 2019 did | we have | live evidence | missing |
|---|---|---|---|---|
| 1 cells | ~1M activations (InceptionV1, random spatial positions), UMAP to 2D, grid, **average activation per cell** | server cells with position mean + covariance and a 16-d latent of the mean activation, fixed PCA basis (`cells.py _splat_locked/_latent_locked`) | 250-394 cells over 3 levels; ridge test anisotropic (3 pass) | per-cell activation **covariance** (266: size from activation spread, not position spread) |
| 2 render | feature-visualise each cell's average -> one icon per cell | one Gaussian splat per cell, latent -> OKLab | SPLAT-CONTINUITY: neighbour colour delta 0.042 vs 0.294 shuffled (ratio 0.14), planted arm caught | colour is 3 of 16 latent axes; Carter's icon carries the whole vector |
| 3 radius | cell size = activation density | radius x (0.75..1.5) by entropy of the cell's modality mix | 71 of 250 cells mixed, they grow | MNN agreement itself (mix is a stand-in); planted cross-modal-cluster check |
| 4 labels | class attribution per cell, shown at zoom | most-populous cells named per level (6/12/24) | labels 6/12/24 in the scene | logit-lens words; overlap check; planted all-labels arm; legibility at close zoom not yet looked at |
| 5 sound | (none) | 0.2 s tone, pitch from latent axis 0 | 6 cells -> 5 distinct pitches | continuity check (pointer path vs random-per-cell arm) |
| 6 trails | (none; Carter's paths are class-filter overlays) | each notebook run a line code -> readout | 1 trail from a real kernel run (ATLAS-RUN-FEED pass, planted 0) | multi-step paths; the 267 recipe loop as a source |

What carries over from prior work, and what does not:

- **Carter's average is the right primitive.** The averaged activation per
  cell is what makes the atlas legible; a splat is that average with its
  spread kept (section 2). Our cells already average; what we drop is
  Carter's per-cell feature visualisation (no image model to invert for
  text/code), which is why labels and colour must carry the meaning.
- **Scale in Carter is grid resolution.** Zoom levels = coarser grids of
  the same 2D layout. Ours: 8/16/32 levels picked by camera distance
  (`selectLodLevel`) -- the same idea, in 3D.
- **Multimodal is the step Carter did not take.** CLIP's multimodal neurons
  (Goh et al., Distill 2021) showed one unit answering to a concept across
  photo, drawing and text -- the evidence that a shared space exists to map.
  Our atlas places text, code, vision and ego readouts in one frame; agent c
  measured the modalities as islands (`same_modality_nn1` = 1.0), so the
  cross-modal MNN hub (266 (b)) is what must stitch them, and the radius
  field is where that stitching becomes visible.
- **TopoAct** (Rathore et al.) warns that the 2D/3D layout distorts
  neighbourhoods; the continuity metric above measures colour continuity,
  not neighbourhood preservation -- a trustworthiness score is still owed.

Next, in order: planted check for step 3; per-cell activation covariance
(266); logit-lens labels with an overlap check (step 4).

UMAP projector items (268, 269) are recorded in `docs/PROJECTOR_SOUND.md`,
not here: they are the projector's, not the atlas's.

### 7.x Continuous vs tessellated clarity, measured (2026-12-12, PLUGIN_GOAL 279)

`activation-atlas/atlas/clarity.py`: 60,000 atlas points (text 53,980, vision 6,020), 20% held out.
Each held-out point's modality is read from the rendering alone: **grid** = its cell's majority
(Carter), **splat** = argmax over modalities of summed per-cell gaussians (mean + covariance of
members). Both read prior-free (divided by modality share), scored by balanced accuracy.
Null arm: training labels shuffled.

| cells/side | cells | grid | splat | null (grid / splat) |
|---|---|---|---|---|
| 8 | 77 | 0.631 | 0.630 | 0.494 / 0.488 |
| 16 | 280 | 0.675 | 0.673 | 0.465 / 0.483 |
| 32 | 1,190 | 0.762 | **0.781** | 0.480 / 0.485 |
| 64 | 4,416 | 0.788 | **0.857** | 0.452 / 0.475 |

Reading: at coarse levels the two are the same; continuity pays from 32/side up, +7 points at 64,
where cells are sparse and a grid cell's vote rests on few members while overlapping splats pool
neighbours. The live layer currently serves 16/side (88 occupied), where the gain is zero --
the next step is serving a finer level to the splat layer. First version without the prior
correction had splat below grid (0.62 vs 0.65 at 32): raw-count splats let the 90% text majority
bleed into every region. Only text and vision were present in the sample (no audio/code points).

**Correction, same day (user: "for text-mostly samples, i would expect the image component to still
relate to what the text represents").** Modality separability is the wrong denominator for a
multimodal atlas: an aligned atlas puts a picture beside the text it illustrates, so modality
*should* be hard to read off the map. The question the rendering is answerable for is what a point is
ABOUT, across modalities. Cross-modal arm: 86 pages holding both text (>= 20 points) and vision;
the field is built from text points only, and each of the 6,020 vision points is read for its
source page. Chance 0.012; shuffled arms 0.013-0.024.

| cells/side | grid | splat |
|---|---|---|
| 16 | 0.213 | **0.251** |
| 32 | 0.092 | **0.166** |
| 64 | 0.037 | **0.105** |

Splats beat the grid at every level, and the gap widens with resolution: an image often lands in a
cell holding no text from its page, where the grid has nothing to say and an overlapping splat
still does. Both peak coarse (16/side), ~20x chance. That modality is ALSO separable (0.86 at 64)
says images still sit partly apart from their text -- the modality gap (RESEARCH_r3: per-modality
centering, mutual-NN bridging) -- which is the alignment problem to attack next, not a rendering one.

**Live feed and alignment wired (2026-12-12).** The atlas server never started its domvec poller
and pointed at 8796 (domvec is on 8797); a 194k multimodal state lived in memory only and was lost.
Now `python -m atlas.server` starts the poller (`--no-poll` to disable) and places each new
activation with `_AnchorPlacer`: per-modality centring, then the similarity-weighted mean of the
store coords of its 8 nearest stored activations -- the store's own frame, no second fit
(a separately fitted streamer mapped by Procrustes left a 0.99 residual: two UMAP fits are not a
rotation apart). `AtlasProjector` also centres per modality at fit and transform. Tests
(activation-atlas `tests/test_modality_centering.py`, 3 pass): synthetic paired concepts with a
large modality gap -- centring puts unseen images by their own concept's text 1.00, planted
centring-off and shuffled-anchor arms fail. Live: domvec's request log shows the poller reading
`/projector/delta`; the store gains points as pages are captured. Not yet: state persistence
(`--snapshot-dir`) and image patches from captured pages (NEXT13).

**RETRACTION (2026-12-13): the cross-modal table above is not evidence of alignment.** The atlas's
placement engine was built with no model capturer, so every chunk domvec placed was a 128-d
hashed word vector, and every image became four "patches" equal to the page's own text vector
plus noise, labelled vision. "An image sits by its page's text" was true by construction. The
6,020 vision points scored above were very likely those. Fixed: no vision point without a vision
model (planted `plant_placeholder_patches` restores the old behaviour; test asserts both); the
server builds one real `ActivationCapturer` (vision loaded) shared by placement and the poller.
The cross-modal measurement has to be rerun once real image activations exist in the store.
The modality-separability table is suspect for the same reason.

Logit-lens labels (GOALS 2.5) live: activation-atlas NEXT12 (agy r1; I re-ran its 6 tests):
top-1 agrees with the model's argmax 50/50 (planted skip-norm 30/50); 31% of cells share a word
with their exemplar vs 4.8% shuffled; 6 ms/cell, 500 MiB CPU. The plugin draws whole lens words
(`lens_words`: word-initial tokens, 3+ Latin letters); live check ATLAS-LENS-LABELS: 24 lens
labels clean, 0 planted.

## 8. Carter reproduced in 3D on our quantized model (282 / 282 b, 2026-12-13)

User: "the visual precision of the atlas is significantly lower than carter's" -- the splat view drew
blurred latent-coloured blobs with logit-lens words (junk: lens of a cell MEAN), over cells sampled
mostly from page chrome. Reproduction instead, on OUR model: LFM3-Omni-2B Q8_0 vision path,
l_out-16 patch activations (4,743 real patches, 18 captured pages, NEXT13 snapshot) -> UMAP cosine to
3D -> voxel grids 8/16/32 -> per voxel the mean activation -> its tile. No gradients through a
quantized llama.cpp model, so each tile is Carter's DATASET EXAMPLES: a 2x2 mosaic of the real
patches nearest the voxel mean (activation-atlas `atlas/carter3d.py`; 58/184/505 tiles).
Contact sheet (16/side, top-down) organises like Carter's: baked goods, skin and hair, red check
fabric, white plates, dark chocolate each in their own region. Plugin: `TileAtlas` draws each voxel
as a sharp camera-facing tile (nearest-filter, no mipmap smear) edge to edge, opacity by density,
Carter's zoom by camera distance; it replaces the splats when loaded. Live: 747 tiles loaded, 0
failed; 184 drawn at 16/side from 700 units. Not yet: a planted-arm live check, text cells (need
content-only sampling, not chrome), and more images.
