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
