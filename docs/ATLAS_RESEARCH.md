# The multimodal activation atlas -- research and a pragmatic design (2026-12-12)

Asked by PLUGIN_GOAL 260-262 and the user's follow-ups the same day: one unified
multimodal activation atlas from a good 2-4B model, covering language/text, audio
(speech, music and sound), vision and code; expressive and precise; "don't just go
off my ideas ... revisit the research that we've done already ... as well as new web
searches"; "stay as pragmatic and realistic ... as we can".

## What already exists here

- `activation-atlas/SURVEY.md` (earlier agy research): apple/embedding-atlas (KDE
  density contours + automatic cluster labels over millions of points, WebGPU),
  poloclub/wizmap (multi-resolution KDE contours + zoom-level keyword summaries),
  xmed-lab/TAM (token activation maps linking text tokens to image patches with a
  rank Gaussian filter), EleutherAI/sparsify (TopK SAE trainer).
- The atlas server already extracts residual-stream activations (`l_out-16`) from
  LFM3-Omni-2B for text tokens and image patches, with a UMAP placement engine.
- EVAL_A measured atlas trustworthiness 0.94-0.96 against 0.83 for the live UMAP.

## What the field says (web, 2025-2026)

1. **The unit should be a feature, not a raw activation.** Sparse autoencoders
   turn residual activations into mostly-monosemantic features; this now works on
   vision models and multimodal LLMs (LLaVA-NeXT, ICCV 2025, where the LMM itself
   labels its features), and on audio: MusicGen (arXiv 2505.18186), audio codec
   latents mapped to pitch/amplitude/timbre (2510.23802), Whisper/HuBERT
   (AudioSAE, 2602.05027). Carter 2019 averaged raw activations per grid cell; an
   SAE gives the same "what this region responds to" with far less blur.
2. **Maps of features: UMAP over activations or decoder directions, with care.**
   Google PAIR builds a global Gemma Scope feature map by UMAP over SAE features.
   Two warnings: UMAP of decoder vectors can be a structureless cloud because the
   directions are near-orthogonal (single-cell atlas, 2603.02952), and UMAP adds
   neighbourhood distortion and overplotting (2511.06048). Mapping the ACTIVATIONS
   (as Carter and our atlas server do) keeps the structure; features then label it.
3. **Density, not tiles.** Embedding Atlas and WizMap show dense regions with KDE
   contours and put labels only at density peaks, at a level of detail that
   follows zoom. That is the modern form of Carter's shrinking edge icons.
4. **The model.** LFM3-Omni-2B (Oct 2026, already in our atlas) takes text, images,
   video with sound and 16 kHz audio in one 2.2B network, ~5 GB of GPU. WeMM-Video
   (2B/4B dense, Qwen3.5 backbone, Qwen2.5-Omni audio encoder) is the alternative.
   No source confirms MUSIC coverage for either; code is text through the same model.

## Embedding atlas vs activation atlas

The user, the same day: "embedding atlas is what we're basically building already
(note if you have deviated to include this)". Right: the UMAP chunk view IS an
embedding atlas -- chunk embeddings projected, drawn with density and links -- and
Apple's Embedding Atlas does the same in 2D. No Embedding Atlas code is in domvec; this
note borrows only its display ideas (density instead of tiles, labels at density peaks).

The activation atlas differs in WHAT it maps, not how it is drawn: the model's own
activations per token, image patch, audio frame and code token -- what LFM3-Omni
sees, reads and hears inside a chunk -- not one embedding per chunk. If it only
re-drew chunk embeddings it would duplicate the UMAP view. The two stay toggled (261).

## Pragmatic design

- **One model, one layer, one space.** LFM3-Omni-2B residual activations at one
  middle layer, for: text tokens, code tokens (the same text path; marked `code`),
  image patches, and audio frames (speech, music, sound clips at 16 kHz).
- **Features on top, later.** First ship the activation atlas; then train a TopK
  SAE (EleutherAI/sparsify, offline on the saved activations) and use its features
  to LABEL regions. Not a blocker for the first picture.
- **Layout:** the atlas server's 3D UMAP of the activations, fitted once and kept
  (object permanence, 261); new points are transformed in, never refitted silently.
- **Drawing in 3D (no tiles, no hull):** the points as soft Gaussian splats --
  instanced sprites with a Gaussian falloff, additive, coloured by MODALITY (text,
  code, vision, audio) and shaded by local density -- so dense regions read as
  bright continuous clouds, as KDE contours do in 2D. At density PEAKS only, an
  exemplar anchored in 3D (fixed orientation): the patch image for vision, the top
  tokens as text for language/code, a play control for audio. Exemplars thin out
  with distance (level of detail), as WizMap's labels do.
- **Hover:** the nearest point's own exemplar plus its chunk's text preview (261:
  "text preview always").

## How we know it is right

- Trustworthiness of the 3D layout against the activation space (the EVAL_A metric),
  with a planted arm (shuffled coordinates).
- Per modality: an exemplar shown at a peak must come from a point inside that peak
  (planted: exemplars assigned at random).
- Coverage: count of points per modality; audio and code must be non-zero before
  the atlas is called multimodal.
- Screenshots reviewed for legibility (text readable at default zoom), crispness
  (images at native resolution), colour variety (not monotone), region coherence.

## Open

- Music coverage of LFM3-Omni-2B is unverified; measure on a few music and sound
  clips before relying on it.
- Audio and code points do not exist in the atlas yet.

Sources: [SAE survey](https://arxiv.org/html/2503.05613v1), [LMMs interpret LMM features (ICCV 2025)](https://openaccess.thecvf.com/content/ICCV2025/papers/Zhang_Large_Multi-modal_Models_Can_Interpret_Features_in_Large_Multi-modal_Models_ICCV_2025_paper.pdf), [vision SAEs (ICCVW 2025)](https://openaccess.thecvf.com/content/ICCV2025W/Findings/papers/Olson_Probing_the_Representational_Power_of_Sparse_Autoencoders_in_Vision_Models_ICCVW_2025_paper.pdf), [MusicGen SAEs](https://arxiv.org/abs/2505.18186v1), [audio latent SAEs](https://arxiv.org/pdf/2510.23802), [AudioSAE](https://arxiv.org/html/2602.05027), [PAIR SAE explorable](https://pair.withgoogle.com/explorables/sae/), [single-cell SAE atlas](https://arxiv.org/pdf/2603.02952), [feature relationships in SAEs](https://arxiv.org/html/2511.06048v1), [Embedding Atlas paper](https://arxiv.org/html/2504.07285v2), [Embedding Atlas README](https://raw.githubusercontent.com/apple/embedding-atlas/HEAD/README.md), [LFM3 release](https://www.marktechpost.com/2026/10/27/liquid-ai-lfm3-open-weight-2b-multimodal-models/), [LFM3-Omni-2B on 5 GB](https://inferencekey.com/research/lfm3-omni-voice-vision-one-model), [WeMM-Video](https://letsdatascience.com/news/wemm-video-releases-open-omni-modal-models-from-2b-to-35b-a3-b572e4c8).
