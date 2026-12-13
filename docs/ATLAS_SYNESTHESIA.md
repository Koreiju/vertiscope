# Atlas synesthesia -- what it has to mean, and how it is measured

Verbatim roots: PLUGIN_GOAL 266 ("the matching network as the central multimodal hub and a
synesthesia oriented activation atlas"), 270 ("a singular, integrated, synesthetic digital interface
of perception-based-knowledge"), 275 (2: "synesthetic activation ... modality-respect"), and the
user's 2026-12-13 reminder to "spend ample time on getting the atlas synesthesia concept right".
Everything below the quotes is my reading, to be checked against them.

## 1. The concept, in three claims

**S1. One distribution, every sense.** A cell's activation distribution (its splat: mean, spread,
latent) is the single source of everything a reader perceives about it: where it sits, its colour,
its size, the sound under the pointer, its label. No sense is decorated independently.

**S2. Coherence across senses.** If two cells are near in activation space, they must look near AND
sound near; if far, both far. The senses agree with each other because they agree with the
activations. A reader who learns "this timbre means this colour" is learning something about the
model, not about our mapping.

**S3. Modality respect, bound by the matching network.** Each modality keeps its native form -- an
image cell shows its patch, an audio cell plays its own audio, a text cell shows the model's own
words (logit lens) -- and the SHARED channels (hue, pitch, size) come from the shared latent. The
MNN matching network is what binds them: a text cell and the image it is matched to read as the
same colour and the same note, because they are the same activation neighbourhood.

## 2. Measures (each with a null arm)

| claim | measure | null arm |
|---|---|---|
| S1 | every perceptual channel is a function of the splat only: change the latent, every channel moves; freeze it, none does | mapping fed shuffled latents |
| S2 | rank correlation between latent distance and (a) colour distance (b) pitch distance (c) colour vs pitch, over cell pairs | same with each channel's cells permuted |
| S3 | for MNN-matched cross-modal pairs, colour and pitch distance vs random cross-modal pairs | pairs shuffled |

Today's mapping (before any change): colour = `latentColour(latent)` (several latent axes); pitch =
`toneHz(latent[0])` (ONE axis, pentatonic). S2 predicts pitch will track latent distance far worse
than colour, and colour and pitch will barely agree with each other. Measure first.

## 3. Open (for the user)
- Should pitch carry the same axes as hue (strong binding), or complementary ones (more information,
  weaker binding)? S2 asks for agreement; information asks for independence.
- Audio cells: play the cell's own audio (native) AND a tone (shared), or the native audio only?

## 4. Status
- **S2 measured (2026-12-13, live plugin, `SplatLayer.senses` = the app's own mappings; 234 cells at the
  finest level, 4,000 random pairs, Spearman):** latent->colour **0.778**, latent->pitch **0.543**,
  colour<->pitch **0.452**; null (each sense's cells permuted) -0.054 / -0.068 / -0.024.
  Reading: colour is a faithful sense; pitch is the weak one -- one latent axis, quantised to
  **7 distinct pitches** over 234 cells -- so the two senses agree only moderately. A reader would
  hear the same note over regions that look clearly different. That is the first S2 defect.
- S3 needs real vision activations (see ATLAS_SPLATTING retraction, 2026-12-13); text-only until then.
