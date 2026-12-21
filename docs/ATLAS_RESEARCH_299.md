# Atlas research 299 (extends ATLAS_RESEARCH.md), existing works and syntheses

Serves PLUGIN_GOAL Addendum 299 a: "research through existing works and novel syntheses before really
diving into the code." It extends activation-atlas `SURVEY.md` and `RESEARCH_r1..r5`, and does not repeat
them. Syntheses are marked **[mine]**: they are abductions, without authority, and each names the test it
implies. Papers are cited, not vendored.

## AR-1 O(delta) placement: out-of-sample projection (A22)

**Existing work**
- Sainburg et al., *Parametric UMAP*, <https://arxiv.org/pdf/2009.12981v3>.
  - It learns an encoder, so new points embed in one forward pass and the existing layout stays put.
- The UMAP out-of-sample "repulsion effect", <https://arxiv.org/html/2606.04451>.
  - Points placed by transform drift away from dense regions.
- Local neighbourhood instability in parametric projections, <https://arxiv.org/pdf/2604.21617>.
- S-Isomap, streaming manifolds, <https://arxiv.org/pdf/1611.04067>.

**[mine]** "Maintaining the original samples" (299) means the originals' coordinates are frozen and
only new points move. That is exactly the out-of-sample setting.
- Implied test: place a held-out original as if it were new.
- Measure its distance to its true frozen position, against a shuffled null.
- The repulsion paper predicts the error grows with local density. This should be checked before
  trusting placement of dense text chunks.

## AR-2 Interpolants and masked modality (A21, A23)

**Existing work: centroid imputation**
- TWIN-MoE: per-modality embedding queues, imputing a bounded residual from the centroid,
  <https://arxiv.org/pdf/2610.24014>.
- Cluster-centre filling for missing modalities, <https://arxiv.org/pdf/2606.15743>.

**Existing work: the modality gap**
- First observed by Liang et al. (2022). A centroid-uniformity loss is proposed in
  <https://arxiv.org/pdf/2601.18525>.
- Collapsing the gap fully is not always best, <https://arxiv.org/html/2603.17246>.

**Surveys**
- TMLR survey, <https://arxiv.org/pdf/2409.07825v4>.
- CalMRL, <https://arxiv.org/pdf/2511.12034v1>.

**[mine]** A23's ratio of 0.65 (text alone lands nearer its own images than a shuffled pairing) is a
weak form of centroid imputation. A21's midpoints sit *inside* the modality gap.
- The literature says the gap is a property, not an error, so a midpoint is not a reconstruction.
- Implied test: compare the midpoint, and the image centroid shifted by the mean text→image offset
  (the TWIN-style residual), against the true image embedding of held-out chunks.
- The interpolant to keep is the one that wins that test, and only if both beat the null.

## AR-3 Features to triples: the ontology bridge (I-6)

**Existing work**
- Domain-filtered knowledge graphs from SAE features, <https://arxiv.org/abs/2604.23829>.
- AlignSAE, which binds SAE slots to an ontology, <https://arxiv.org/html/2512.02004v1>.
- SAE-IDF symbolic matching across KGs, <https://arxiv.org/pdf/2610.19636>.
- Cunningham et al., SAEs, <https://arxiv.org/pdf/2309.08600>.

**Gap:** no work found emits RDF/OWL triples directly.

**[mine]** "Operability preceding interoperability" read as data: a triple
`(feature, activates-on, chunk-address)` is operable when it can be checked against the page. It is
interoperable only after that.
- The domvec trie address is already the subject IRI.
- Implied test: every emitted triple's object resolves (`--resolvable`) before any export.

## AR-4 Steering and its deontic side (A20, parked)

**Existing work: visual steering**
- VS2, label-free visual SAE steering, <https://arxiv.org/html/2506.01247v2>.
- Textual steering vectors for MLLMs, <https://arxiv.org/pdf/2506.04706v1.pdf>.
- Monosemantic VLM SAE features (NeurIPS 2025), <https://proceedings.neurips.cc/paper_files/paper/2025/file/89e83382abeee53b932a6df62edbf9cc-Paper-Conference.pdf>.
- Medical VLM SAE steering, <https://aclanthology.org/2026.aacl-long.102.pdf>.

**Existing work: steering audits**
- Steering toward normative goals can misalign, <https://proceedings.mlr.press/v356/saraiya26a.html>.
- CAA erodes safety, <https://www.alphaxiv.org/abs/2603.24543.md>.
- Off-target competence loss (99.6%→40.4%), <https://huggingface.co/papers/2608.29431.md>.
- SteerCheck attribution leakage, <https://arxiv.org/pdf/2608.24335>.

**Gap:** no work combines deontic constraints with provenance and reversibility.

**[mine]** The deontic component (299: "when the generative steering affects the output of its
original") is a guard on the originals.
- A steered output may be stored only as a new node with a `steered-from` parent.
- The original stays byte-identical. This is the A21 invariant, reused.
- The audits supply the second test: off-target drift on chunks the steer was not aimed at, against
  an unsteered null.
- Stays parked under A20 until the user lifts it.

## AR-5 GPU duty on a shared gaming machine (A24)

**Existing work**
- The NVIGI llama.cpp CIG patch, <https://docs.nvidia.com/nvigi-sdk/1.6.0/docs/nvigi_core/docs/llamacpp_CIG_patch.html>.
  - Upstream llama.cpp does not configure the scheduler for games.
  - The patch exposes stream priorities.
- Priority streams still compound delay under contention, <https://ar5iv.labs.arxiv.org/html/2110.00459>.
- CUDA graphs in llama.cpp are limited to batch size 1, <https://developer.nvidia.com/blog/optimizing-llama-cpp-ai-inference-with-cuda-graphs>.
- Stream concurrency PR, <https://app.semanticdiff.com/gh/ggml-org/llama.cpp/pull/16991/overview>.
- Token generation discussion, <https://github.com/ggml-org/llama.cpp/discussions/17621>.

**[mine]** Stream priority is not enough, per the study above. The control that works is the
existing duty cap: yield when the GPU is busy (A24, nvidia-ml-py).
- Implied test: frame-time p95 of a GPU load with the atlas idle vs streaming.
- That measurement is owed and has not been taken.

## AR-6 Consult: DeepSeek (chat.deepseek.com, 2026-12-20), on AR-1/AR-2 results

Advice from another model, not evidence; each point names the test that would check it.
- Why the offset vanishes: UMAP keeps local kNN structure only; a rank-one global offset has no 3D analogue,
  and the MNN bridge already encodes the correspondence. Cites "The Geometry of Compromise" (arXiv 2604.00279:
  removing the centroid gap is superficial) and "One Geometry, Different Outcomes" (arXiv 2609.36101).
- PCA-128 reconstruct-then-`transform`: a sound baseline, not principled. Check: held-out cross-modal 15-NN
  in z128 BEFORE placement; fit PCA jointly on paired data.
- Sparse points placing worse is a different failure from repulsion (lack of support, not periphery
  push). Cheap fixes, each testable on test_heldout_placement: (a) lower negative-sampling/repulsion at
  transform time (reported in arXiv 2606.04451), (b) parametric UMAP, (c) landmark residual correction.

## AR-7 Consult: DeepSeek on sparse placement (2026-12-21), after the repulsion sweep

Advice, not evidence; each point has its check.
- **The yardstick is partly circular.** Recall@15 against the full fit scores agreement with another
  approximate map, and that map is weakest exactly where the points are sparse.
  - Check: score trustworthiness and continuity @15 against the high-d neighbours, per density stratum.
  - Add two baselines alongside UMAP-transform: weighted barycentre and PCA/linear.
- **Rank of cheap fixes under O(1), frozen originals and a small budget:**
  1. Weighted kNN barycentre plus a regularised local affine correction, gated by local density.
  2. Landmark residual correction, only if the residuals are spatially smooth.
  3. Raising `n_neighbors` at transform time: small gain, over-smooths. umap-learn has no transform-time
     knob for it.
  4. Parametric UMAP: still extrapolates outside the build's support.
- **Flag low support rather than fake precision.** Support is d_k(x) / median d_k(build) from the same kNN
  query, so it is free. A placement in the low-support tail is drawn as uncertain, or falls back to the
  barycentre.
  - Check: d_k ratio vs placement error, the same Spearman test as A22.
