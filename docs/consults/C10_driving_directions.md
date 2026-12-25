# C10 prompt (dossier v3, 2026-12-25): the driving directions of a multimodal activation atlas

You are the critical reviewer and co-designer of a small research project. Use your full reasoning and a long answer. Search the web where a claim depends on literature. Nothing here is a claim we want confirmed: your first duty is to find where we are wrong.

## 1. The goal, in plain words

We build an "activation atlas" of one small multimodal language model, in the spirit of Carter et al. 2019, but for text, pictures and sound in a single space. We want ONE object that does three jobs at once:

(a) Retrieval and a 3D map: samples that mean alike sit together, and the map shows which features are active where.
(b) Alignment of modalities without pasting one context into another: compare two readouts by where their activation distributions overlap and where they do not, a kind of surface integral over feature space.
(c) The driving directions: a spectral decomposition whose leading terms are what actually moves the model, not merely what varies.

On top of it, a reader's cursor touches a place and a small notebook is rendered there: real web samples first, generated content only where no real sample is near. Detail should sharpen at the point of contact with no loss, and new samples stream in within milliseconds.

## 2. Fixed facts (do not propose changing these)

- Model: a 2B hybrid (short convolutions plus attention) omni model, 24 blocks, width 2048, 8-bit quantised, run through llama.cpp. NO gradients. We can read any layer's output, add a vector to it during generation, and read next-token logits. One forward pass: about 13 ms for a sentence, 200 ms for a picture.
- One gaming PC with 8 GB of GPU memory. No new models, no downloads, no constant background training.
- Samples already drawn never move and are never dropped. No level-of-detail that swaps items as the camera moves.
- Readout: the output of layer 16, averaged per sentence or per picture. 2,864 text samples (7 topics), 1,502 pictures (about 4 in 5 are food), 23 sounds. 23 web pages hold both text and pictures (111 pictures).

## 3. What we measured tonight

A "mode" is an eigenvector of the mean of the two modalities' covariances (each centred, each scaled to unit trace).

M1. Effective rank (participation ratio): text 74, pictures 20.
M2. Share of the pictures' variance inside the text's own top-k modes: k=16: 0.086, k=64: 0.169, k=256: 0.383. Null (random sign per dimension, which keeps each dimension's size): 0.031, 0.067, 0.199. Ceiling (modes of pictures from other pages): 0.602, 0.784, 0.904.
M3. REFUTED by its null: "41 of the top 64 modes carry both modalities in balance". The sign-scrambled data gives 44.
M4. Meaning across modalities: chance that a picture scores its own page's text above another page's text, averaged over 23 pages, 95% interval over pages. All 2048 dimensions 0.603 [0.523, 0.679]. Top 3 modes 0.503, which is 0.099 worse, interval [-0.139, -0.061]. Top 16: 0.557. Top 64: 0.602, difference -0.001 [-0.007, 0.005]. 64 modes, each scaled to unit variance: 0.631, difference +0.028 [-0.010, 0.070]. Pages reassigned at random: 0.46 to 0.51.
M5. What the loudest picture modes are, by eye: logos and flat graphics against food photographs; whole cakes against flat cookies; faces. The text at the same poles: short headings against running prose; machine-learning prose against mythology.
M6. Neighbours kept (recall@15 against all 2048 dimensions), text / pictures: 3 modes 0.04 / 0.18; 16: 0.33 / 0.55; 64: 0.66 / 0.83; 128: 0.79 / 0.90; 256: 0.89 / 0.95. The 3D map we draw (UMAP over both modalities, bridged by mutual nearest neighbours): 0.29 / 0.35.
M7. A text topic held out of the fit, then streamed in. Frozen 64 modes: recall falls from about 0.66 to 0.62. Frozen 128: from 0.79 to 0.75. The frozen UMAP loses about a quarter of its recall on a new topic (a refit gains 0.098 to 0.149).

## 4. What we already tried or ruled out

- Supervised alignment on 21 to 24 paired pages (Procrustes, CCA, learned anchors): strong in sample, at chance on held-out pages.
- Unsupervised per-modality ZCA whitening: mixes the modalities, keeps a little page meaning. Mutual-nearest-neighbour bridging at k=10: own-page rate 0.201 against 0.085 by chance.
- Blending a picture's patch activations with the activations of 24 tokens the model itself writes about it: the best alignment so far, 465 ms a picture. Reading four sentences together instead of averaging them afterwards: also a large gain.
- Adding a global or a local text-to-picture offset does not reconstruct a picture's position in the 3D map.
- Decoding a layer-16 activation back into its picture patch: no better than drawing the mean patch.
- Gradient-free pixel "dreaming": raises the target slightly and looks like a colour tint.
- Steering with an atlas cell's mean at layer 16: word hits no better than a random vector of the same norm (4 cells, 3 prompts: far too few).

## 5. Our present reading (attack it)

R1. Variance is not influence. The loudest eigenvectors are format and style, and the meaning shared by modalities is spread thinly over tens of weaker ones.
R2. So the "single unit" should be a frozen linear basis of 64 to 128 modes: retrieval happens there, UMAP only decides where a sample is drawn, detail at the cursor means reading more coefficients of the same samples, and streaming costs one matrix product.
R3. The driving directions must be found by intervention: push layer 16 along a direction, measure how far the next-token distribution moves, and take the eigenvectors of THAT operator.

## 6. What to deliver (1,800 to 2,800 words, these headings, in this order)

**A. Errors in our reading.** For each of R1 to R3: is it supported by M1 to M7, contradicted, or untested? Name the confound we have most likely missed and the cheapest control for it. Say which of our numbers is least trustworthy.

**B. The object.** Define the one mathematical object that serves (a), (b) and (c), with symbols, in at most 15 lines. Then state exactly what each job reads from it. If no single object can serve all three, prove it with a concrete counterexample and give the smallest pair that can.

**C. Driving directions without gradients.** Give the estimator precisely: the operator, how to choose probe directions, step size and context set, how many forward passes for a stable top 10 at width 2048 after projection to 128 modes, how to test stability, and how 8-bit quantisation noise sets the smallest usable step. Compare against: finite-difference active subspaces, Fisher information pulled back from the logits, activation patching between paired samples, sparse autoencoders, dynamic mode decomposition over generated tokens. Table: method | what it finds that the others miss | passes needed | how it fails here.

**D. The overlap integral.** Give a computable definition of "where two readouts would and would not overlap" for two sample clouds of different modality in the mode space, one that returns a map over places and not a single number. State its null distribution and what it costs per streamed sample.

**E. The contact.** Given a cursor position in the drawn 3D map, give the algorithm that decides between showing real samples and generating, and what the generation is conditioned on. It must state its uncertainty. Say how detail sharpens without any item being swapped.

**F. Five experiments, ranked by information per hour.** Each: question, procedure in 5 steps or fewer, planted arm that must fail, the number that would kill the idea, and hours on this machine.

**G. The strongest case against the whole programme**, as a hostile expert would put it, and what evidence would answer it.

**H. References.** Only ones you use above. Mark each [found by search now] or [from memory]. Give title, year and link where found.

Rules: no praise and no summary of our text. Give numbers with units. Where you are guessing, write GUESS. If two sections conflict, say so. Prefer the smallest change that would settle a question over new machinery.
