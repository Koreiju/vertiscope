# Models as classes, a smol library, runs as linked readouts — design proposal (2026-12-11)

Status: **all questions answered (255, 256); ready to build in §6's order.** Answers PLUGIN_GOAL **254**,
**255** and **256** (verbatim there). This is my reading of them, marked as mine. Nothing below is built
yet beyond §0.

## 0. What exists to build on

| Piece | Where | What it already does |
|---|---|---|
| Fence API as a module | `domvec/fence_api.py` | the names a python cell sees; `connect(base)` |
| Typed roles | `domvec/models.py` | role -> input/output types + a parser (`triplex`, `chat`, `jev`); never coerces |
| JEV | `models.run_jev` | typed decisions from per-option logits via llama.cpp: **the system-one model** (255) |
| The forward map | `graphstore.record_run`: `Run` nodes + `RunInput` edges (G-279) | every cell run recorded with what it read and what it produced |
| Backends | `llama_cpp` 0.3.37 on CUDA; Ollama installed (CUDA on this card) | run any GGUF |
| Atlas | `Atlas` in the fence API, agy's client | activations of a model, addressed by trie address |
| Pull-apart | `pullapart.ts`, PULL-DRAG | a cell becomes its own linked note, a link left in place |

## 1. A model is read from its GGUF header, not from a card

Read from files on this machine (2026-12-11):

| File | Says about itself | So it is |
|---|---|---|
| `LFM3-Omni-2B-Q8_0` | `general.type=model`, `lfm3.context_length=128000`, `tokenizer.chat_template`, `chat_templates=['tts']`, `sampling.temp=0.0` | chat, 128k, with a speech template |
| `mmproj-LFM3-Omni-2B` | `general.type=mmproj`, `clip.has_vision_encoder`, `has_audio_encoder`, `has_gen_audio_encoder`, `image_size=512` | adds image in, audio in, audio out to its base |
| `mtp-gemma-4-E4B-it` | `architecture=gemma4-assistant`, 78M | a draft model for its base |
| `nomic-embed-text-v1.5` | `attention.causal=False`, `pooling_type=1` | an embedder |
| `Llama-3.2-1B-Instruct` | `chat_template`, `context_length` | chat |

Detection (fragment):

    kind = "projector" if type == "mmproj" else "draft" if arch.endswith("-assistant")
           else "embedder" if not causal or pooling_type else "chat" if chat_template else "text"
    io   = {"in": ["text"] + vision*["image"] + audio*["audio"],
            "out": ["text"] + gen_audio*["audio"] + (kind == "embedder")*["vector"]}

A projector or draft joins the model with the same `general.name` in its folder. The scanner meeting
a HuggingFace `.gguf` reads only the header (an HTTP range request), so a search result can say
"chat, 128k, image+audio in" before anything downloads.

## 2. `model` replaces `chat`; classes from a dict

    model.find("vision", max_gb=4)        # cards: local files and search results
    m = model.load("LFM3-Omni-2B")         # card -> REGISTRY[card.kind](card)
    m("what is in this?", image=chunk)     # streams; returns the parsed type
    m.decide(["follow", "skip"])           # JEV: per-option logits, the system-one call

- `REGISTRY = {"chat": ..., "embedder": ..., "vlm": ..., "jev": ..., "kg": ...}`;
  `model.register("kg", KnowledgeGraph)` adds one. A class fixes its input/output types and owns
  its parser; an output that does not parse is an error, never coerced (as `models.py` does now).
- **`model` replaces `Chat` wholesale** (255). Chat is `model.load(...)` of a chat card.
- **Download on click** (255): a search result's card has a download control; when the reader
  clicks it, the file lands and a **new cell** opens holding the loaded object
  (`m = model.load("...")`), its readout showing the object's own `help()` — what it takes, what
  it returns, its helpers. That is the "preview of the library's level at the new model".
- **Backend: CUDA, by priority** (255). On "does Vulkan provide CUDA links": it does not. Vulkan is
  a separate GPU API; llama.cpp builds for either, and on this NVIDIA card CUDA is the one with
  logits and activations (JEV, atlas). So every quantized model runs on CUDA (llama.cpp, or
  Ollama, which also uses CUDA here), and the **GPU lease** decides who loads when:
  rendering first, then the model a reader is waiting on, then background jobs (capture,
  embedding, atlas). That is ATLAS design question 8, now answered by 255 as I read it.
- Tokens stream from the backend straight to the cell; nothing buffers in between.

## 3. The library a small model can hold

One case, **lowercase**, everywhere (255): instances, not classes, at the top.

    search  browser  vault  model  atlas  note  settings

- **`note` and "panel" are one thing** (255). In the earlier draft `Panel` meant a note's card on the
  plane and `Note` the file; a card IS the note opened in a leaf, so there is only `note`.
  Where it shows (inline, a card, a tab) is not part of the library.
- **Previews are Obsidian's own hover preview** (255): a linked readout is a plain markdown link;
  hovering it shows the note in its notebook form, the core page-preview behaviour. No preview of
  our own is built.
- **`help(x)` stays under 250 tokens** (255); the top level (`dir()` plus each one-line summary)
  under ~1,000, inside the chat model's 4,096-token context.
- `settings` (camera, fly-to, the ego craft) is reached only through `help(settings)`.

## 4. Runs as linked readouts: the reservoir's computation graph, in the graph database

My reading of 255 and 256 against RESERVOIR_DESIGN §1 and §4: a cell is a function node; each run
is a forward call whose readout is a linked note; the links and calls between notebooks are the
**computation graph**, and running it is the rollout.

- **Present-most only** (256): a readout is diffed in place like any note (the inline-diff rule),
  never kept as history. The link under the fence always points at the one current readout; a
  re-run streams its diff into it. Old readouts are not stored anywhere.
- **The graph database holds the computation graph** (256): it is inlaid with the store, not beside
  it. Cells, readouts and the calls between notebooks become nodes and edges there, beside the
  chunks they read. `Run`/`RunInput` (G-279) is the seed: it becomes the current call edge of a
  cell, overwritten per run, not appended.
- **The same stream feeds everything** (256): a readout's diff goes the way a page's does --
  re-chunked, re-embedded, its graph entities and links updated -- so retrieval finds the current
  readouts, and the 3D view places them at the reservoir's perimeter (RESERVOIR §1).
- **The rollout is dynamic** (256): a cell that calls another notebook's cell, or a model that
  writes one, adds a call edge when the code runs; the graph is what the code currently calls,
  re-derived as it changes, not a log.
- Plain values (a number, a short string) stay inline under the fence, as now.

## 5. Checks (planted arms first)

- `MODEL-CARD`: every GGUF on disk gets a card; planted: a projector read as chat is caught.
- `MODEL-LOAD`: a chat card streams its first token under N ms; planted: a buffered backend.
- `SMOL-HELP`: every `help()` under 250 tokens, the top level under 1,000; planted: a bloated
  docstring. One case across names; planted: a capitalised name.
- `ROLLOUT`: a cell run twice leaves one link and ONE readout, diffed in place, with its call edges
  current in the graph database; planted: the second run appends a second readout.
- `DOWNLOAD-CELL`: a clicked download opens a cell whose readout is the object's `help()`.

## 6. Order

(a) GGUF card + registry, `model` with chat, embedder and JEV classes; (b) lowercase names and the
250-token help budget, `chat` folded into `model`; (c) runs as linked readouts (the rollout);
(d) the GPU lease with the 255 priority; (e) download on click; (f) `settings`; (g) the HF scanner.

## 7. Answered (256)

1. **Old names:** rewrite existing notes' cells to the lowercase names; no aliases.
2. **Readouts' home:** the graph database, inlaid with the reservoir's computation graph, with the
   same retrieval and diff streaming into vectors and graph entities as everything else.
3. **History:** none. Present-most is the only thing persisted; diff update streaming rules.
4. **GPU reserve:** a priority queue. Quantized models stream independently, taking the subset
   they need; the remainder goes to the other CUDA jobs, with some free memory kept for the
   balancing between them and a **measured** minimal reserve for rendering (measured from the
   scene, not today's fixed 1,536 MiB).
