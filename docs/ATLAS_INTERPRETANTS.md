# Atlas interpretants: readings of PLUGIN_GOAL Addendum 299 (2026-12-21)

These are Claude's abductions from the network: hypotheses about what the verbatim asks, drawn from what
`spec(q=...)` lit up. They have **no authority**. The verbatim in `PLUGIN_GOAL.md` Addendum 299 does. Each one names
the clause it reads and the sources it was abduced from, so a wrong reading can be traced and dropped.

## I-1. One delta, two writes: the atlas is fed by the same O(delta) stream as the trie

- **Clause:** "O(delta) diff streaming shadow DOM nodes to the activation atlas while maintaining representational
  and multimodal accuracy under millisecond time constraints".
- **Abduced from:** `S-1` (shadow DOM linked in millisecond O(delta), Done, seen live 2026-09-20);
  `ATLAS_PLUGIN_DESIGN.md` §4 (pipeline stage and timing); `ATLAS_EXPERIMENTS.md` (client latency on the new
  pipeline).
- **Reading:** S-1 already proves the trie side is constant-time per delta. The open half is the atlas side: a
  mutated chunk should re-embed and re-place only its own features. Today a chunk change re-runs that chunk's
  capture and then `_emit_field` for its cids, so the field side is already per-chunk. What is unmeasured is the
  latency from one DOM mutation to its atlas features moving.
- **Test it implies:** a single mutation counts the atlas features touched, which must equal the mutated chunk's.
  Phase times run against a no-mutation null arm.

## I-2. Originals are never overwritten; interpolants are a separate, marked layer

- **Clause:** "maintaining the original samples of the activation atlas while continuously interpolating the atlas
  over various partially masked features, oftentimes like midpoints or centroids between multimodal chunks as
  activation artifacts".
- **Abduced from:** `RESEARCH_r5` synthesis 1 (averaged cell vectors as splats); `RESEARCH_r2` synthesis 1 (density
  plus explicit outliers); `ATLAS_EXPERIMENTS.md` (one copy per image: duplicate crops merged, sha1-keyed `src`).
- **Reading:** an interpolated feature, such as the centroid of a text chunk and its image crops, is a new
  artifact with its own id, provenance (the parents' cids) and an `interp` flag. It is never folded into a parent.
  The one-copy dedupe keys on the source file, so interpolants must key on their parents' set to stay deduplicated.
- **Test it implies:** after interpolation, every original feature is byte-identical and every interpolant names
  ≥ 2 parents.

## I-3. Reconstruction under a masked modality is measured against the base chunk

- **Clause:** "the reconstructive property of partially occluded modalities like text without images, while
  maintaining the modal accuracy of the activation artifact with its base chunk as its unstructured markdownified
  web data".
- **Abduced from:** `ATLAS_EXPERIMENTS.md` "Open, in order" 1 (word-imagery honesty gate: z does not discriminate;
  it needs a held-out null); `NEXT15.md` (text tiles and image↔chunk binding).
- **Reading:** "text without images" is a masking experiment. Drop the image modality of a chunk, place it from text
  alone, and score how close it lands to its unmasked position, against a shuffled-modality null. That is the same
  held-out null that the open honesty-gate item already asks for. One measurement serves both.

## I-4. "Operability preceding interoperability" is a test order, not only a philosophy

- **Clause:** "this idea of 'operability' preceding interoperability" and "representations are accurate to the
  entities they imbibe".
- **Abduced from:** `SURVEY.md` "Recommended Minimal Stack" (Step 1 proven, Step 2 lens and steering, Step 3 SAE);
  `CONTRACT.md`.
- **Reading:** a representation must first operate (reproduce its own entity: a feature decodes back to its chunk)
  before it is wired to other systems (steering, SAEs, other models). The test ladder's rungs follow that order:
  1. a feature round-trips to its chunk;
  2. a chunk's features are placed;
  3. a masked chunk reconstructs;
  4. only then does steering or interop get measured.

## I-5. Research topics map onto the survey's already-licensed stack

- **Clause:** "gpu interoperability and memory profiling and control over clocks and parallel streams ... quantized
  fine-tuning or specialized modal sampling ... multimodal retrieval, generative steering on the embedding space".
- **Abduced from:** `SURVEY.md`. These are all permissive licences:
  - `jlens-gguf` (Apache-2.0): GGUF `cb_eval` readout and live steering;
  - `vgel/repeng`: control vectors via `llama_apply_adapter_cvec`;
  - `xmed-lab/TAM` (MIT): token-to-patch attribution;
  - `EleutherAI/sparsify` and `SAELens` (MIT): SAEs, offline on the `.npy` memmaps.
- **Reading:**
  - **Steering:** "steering on the embedding space" is survey Step 2 (control vectors through `cb_eval`).
  - **Quantized self-organizing foundation:** this is Step 3, an SAE over the activations already captured.
  - **GPU clocks and streams:** this is a profiling task (`nvidia-smi` clocks plus CUDA stream overlap in
    `llama.cpp`) that the 2026-12-20 gaming constraint makes concrete: embedding work held the GPU at 81% until it
    was duty-capped.
- **Order:** profile first (the cheapest, and it bounds everything else), then steering, then SAE.

## I-6. The "deontological" component: steering must be reversible and recorded against the original

- **Clause:** "enable a deontological component when the generative steering affects the output of its original".
- **Reading** (the most speculative here): when steering changes what a sample generates, the atlas should hold
  both the original and the steered output, linked as an RDF-style triple (original, steered-by vector, result).
  The effect of the obligation can then be inspected and undone. This keeps the "simple RDF triple data model" the
  clause names.
- **Test it implies:** steering a sample writes a triple, and removing the vector restores the original
  byte-for-byte.

## I-7. The test ladder (item 3)

- **Clause:** "running simple tests in the terminal and building up to larger and more comprehensive tests until you
  arrive at the end-to-end pipeline".
- **Rungs, each naming its A-row and carrying a planted arm:**
  1. **Unit:** feature dedupe and provenance (exists: `test_field_one_copy.py`, A6).
  2. **Unit:** an interpolant has ≥ 2 parents and leaves its parents unchanged (I-2).
  3. **Integration:** one chunk → capture → field, timed per phase (I-1).
  4. **Integration:** masked-modality placement against a shuffled null (I-3).
  5. **End to end:** page → sensor → chunk → atlas field through the MCP harness, with a latency profile, a null
     arm and screenshots.
