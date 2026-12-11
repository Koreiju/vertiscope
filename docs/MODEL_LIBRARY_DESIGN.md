# Models as classes, a smol library, linked outputs — design proposal (2026-12-11)

Status: **proposal, awaiting answers to §7.** Answers PLUGIN_GOAL **254** (verbatim there). This is
my reading of it, marked as mine; where it guesses, §7 asks. Nothing here is built yet beyond what
§0 lists as already on disk.

## 0. What exists to build on

| Piece | Where | What it already does |
|---|---|---|
| Fence API as a module | `domvec/fence_api.py` (2026-12-11) | the names a python cell sees; `connect(base)` |
| Typed roles | `domvec/models.py` | role -> input/output types + a parser (`triplex`, `chat`, `jev`); never coerces |
| Backends | `llama_cpp` 0.3.37 (CUDA), GPT4All (`Embed4All`, Vulkan), Ollama installed | three ways to run a GGUF already present |
| Atlas | `Atlas` in the fence API, agy's client | activations of a model as a projection of the trie |
| Pull-apart | `pullapart.ts`, PULL-DRAG | a cell becomes its own linked card, a link left in place |

## 1. A model is read from its GGUF header, not from a card

The header is a key/value block before the tensors; a stdlib reader is ~40 lines. Read from files
on this machine today (`scratchpad` dump, 2026-12-11):

| File | Says about itself | So it is |
|---|---|---|
| `LFM3-Omni-2B-Q8_0` | `general.type=model`, `architecture=lfm3`, `context_length=128000`, `tokenizer.chat_template`, `chat_templates=['tts']`, `sampling.temp=0.0` | a chat model, 128k context, with a second (speech) template |
| `mmproj-LFM3-Omni-2B` | `general.type=mmproj`, `clip.has_vision_encoder`, `clip.has_audio_encoder`, `clip.has_gen_audio_encoder`, `image_size=512` | a projector that adds image in, audio in AND audio out to its base |
| `mtp-gemma-4-E4B-it` | `architecture=gemma4-assistant`, 78M, `tags=['any-to-any']` | a draft model for speculative decoding of its base |
| `nomic-embed-text-v1.5` | `attention.causal=False`, `pooling_type=1` | an embedder |
| `Llama-3.2-1B-Instruct` | `chat_template`, `context_length` | a chat model |

Detection is a handful of rules over those keys (fragment):

    kind  = "projector" if type == "mmproj" else "draft" if arch.endswith("-assistant")
            else "embedder" if not causal or pooling_type else "chat" if chat_template else "text"
    io    = {"in": ["text"] + (["image"] if vision) + (["audio"] if audio),
             "out": ["text"] + (["audio"] if gen_audio) + (["vector"] if kind == "embedder")}
    pair  = projector/draft files join the model of the same general.name in the same folder

The **card** is that dict plus size, quant (`file_type`), context and sampling defaults. It is also a
chunk: the browser scanner meeting a HuggingFace `.gguf` link reads only the header (an HTTP range
request), so a search result can say "chat, 128k, image+audio in" before anything downloads.

## 2. Classes from a dict

    REGISTRY = {"chat": Chat, "embedder": Embedder, "vlm": Vision, "draft": None, ...}
    Model.load(path_or_hf_id) -> card -> REGISTRY[card.kind](card, backend=pick(card))

- A class is a role from `models.py` generalised: it fixes input/output types and owns a parser;
  an output that does not parse is an error, never coerced.
- `register("kg", KnowledgeGraph)` adds a class; a class may declare `needs={"in": ["image"]}` and
  the loader refuses a model whose card cannot supply it.
- **Backend** is chosen per card: llama.cpp CUDA for logits and activations (jev, atlas),
  Vulkan (GPT4All / llama.cpp Vulkan) or Ollama for plain streaming. Every class streams tokens as
  they come; nothing buffers between the backend and the cell.
- The GPU lease (`/gpu/lease`, ATLAS design §3) is where `load` waits its turn.

## 3. The library a small model can hold

The fence API stays **flat and short**: about a dozen names at the top, each with a one-screen
`help()`. Deeper things hang off them rather than beside them.

    Search  Browser  Vault  Chat  Model  Atlas  Panel  Note  settings
    help(Browser)  -> 8 lines: what it is, 5 verbs, one example
    Model.find("vision", max_gb=4) / Model.load(...) / m("prompt", image=...)

Rule for the shape: a small model's context sees `dir()` plus the `help()` of what it is using —
never the whole library. A measurable target: every `help(x)` under ~400 tokens, the top level
under ~1k (a check can count them, against the 4,096-token chat context).

## 4. Outputs as linked panels by default

Today a cell's output is written under its fence, so one cell that opens a browser, streams a model
and writes a table makes one long note. Proposal: **an output that is a live thing becomes a linked
panel**, its link left under the fence — the same mechanics PULL-DRAG uses for a cell.

- `Browser.go(...)` in a cell -> a browser card linked from the cell, navigating where it is seen.
- A model stream -> a card that fills as tokens arrive; the note keeps the final text.
- Plain values (a number, a short string) stay inline under the fence, as now.
- The note stays short for the model reading it; the plane shows everything happening.

This is the "dynamic linked cell" default. The open part is the flow: when a cell re-runs, its
cards are reused (same link) rather than multiplied.

## 5. settings as a module

Camera, flying to nodes and the ego craft are not research verbs, so they leave the top level:
`settings.camera.fly_to(cid)`, `settings.ego.move(...)`. A small model never sees them unless it
asks for `help(settings)`.

## 6. Checks this would get (planted arms first)

- `MODEL-CARD`: every GGUF on disk gets a card; planted: a projector read as a chat model is caught.
- `MODEL-LOAD`: `Model.load` of a chat card streams its first token in under N ms; planted: a
  buffered backend (first token only at the end) is caught.
- `SMOL-HELP`: `help()` sizes under budget; planted: a bloated docstring is caught.
- `LINKED-OUTPUT`: a cell calling `Browser.go` makes one linked card and no inline dump; re-run
  reuses it; planted: inline output.

## 7. Questions

1. **Order.** My order: (a) GGUF card + registry, (b) `Model` in the fence API with one chat and one
   embedder class, (c) linked-panel outputs, (d) `settings`, (e) the HF scanner reading headers.
   Is that right, or should linked outputs (c) come first, since they change what every cell looks like?
2. **Backend default.** CUDA llama.cpp is what runs today and the only one with logits/activations.
   Should Vulkan or Ollama be the default for plain chat (freeing CUDA for the atlas), or only a fallback?
3. **Ollama's role.** Use it as a backend only (its HTTP stream), or also as the model store
   (`ollama pull`) instead of the HF cache?
4. **Downloads.** May a cell download a model it found (`Model.load("hf:...")`), or does a download
   always need the reader's click?
5. **Which classes first.** Chat, embedder, vision-language, knowledge-graph (triplex), and
   "system-one" — what do you mean by a system-one model: a fast small model answering without
   reasoning (draft / jev style), or something else?
6. **Linked panels default.** For every output, or only for live ones (browser, stream, image)?
   And where does the card land on the plane: beside its cell, or stacked in one place per note?
7. **Re-runs.** When a cell runs again, should its panels be reused in place (same link) or kept as
   history (a new card per run, older ones folded)?
8. **What a small model reads.** Is `dir()` + `help(x)` the right budget, or do you want a fixed
   "library card" note (one page) that every agent cell gets in its context?
9. **Agents creating agents.** When a cell's model writes a new cell (an agent writing code), does
   that cell appear as a new linked card automatically, and does it run without a click?
10. **settings scope.** Besides camera, fly-to and the ego craft, what else moves to `settings`
    (theme, plane layout, the bar's toggles)?
11. **Atlas joins this.** Should `Atlas` become a class in the same registry (a model with an
    `activations` output), so any loaded model can be atlased, not just LFM?
12. **Where cards are kept.** The model card as a vault note (`models/LFM3-Omni-2B.md`, frontmatter
    = header keys) so the reader can see and link it, or only in the store?
