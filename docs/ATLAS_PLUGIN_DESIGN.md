# Activation atlases in the plugin — design proposal (2026-12-07)

Status: **proposal, awaiting answers to §6.** Nothing here is built in the plugin
yet. The atlas itself (`Documents/activation-atlas`, built by agy through NEXT9)
is a separate process with a frozen HTTP contract (`CONTRACT.md` v1.4,
`127.0.0.1:8890`). This document is my reading of 251 and 252–253, marked as
mine; where it guesses, §6 asks.

Verbatim this answers to:

- 251: "the activation atlas as its own apparatus ... a first off test build on
  just the multimodal LFM ... apply the same philosophy of sensory maps on
  activation atlases that unify our unstructured and multimodal web data with
  our activation atlas itself ... activation atlases inform our models as
  stimulation samples to produce 'deep dreams' of the same formal structures".
- 252: "even entire new types of 'things' in our world like activation atlas
  calls" — a fence kind among the others; fences are the tooling.
- 253: the gym API and quantized models doing real work in the tests.

## 1. The one idea

An atlas point is already addressed like everything else in domvec:
`id = <source_url>::<source_xpath>::(chunk|tok:<i>|patch:<i>)`. The first two
parts are exactly a patricia-trie address. So the atlas is **one more projection
of the trie** — beside markdown and the wireframe — whose coordinates come from
a model's activations instead of from the embedder. Everything below follows
from keeping that true: no atlas point exists that the trie cannot resolve.

## 2. Four surfaces, smallest first

| # | Surface | What the reader sees | Reads from / writes to the trie |
|---|---|---|---|
| A | ```` ```atlas ```` fence (G-509) | A fence whose body is one verb call (`near okapi forest`, `points okapi`, `steer ...`). Its exterior shows the NDJSON progress live (`lookup 0/1`, `chunks 3/23`), then the result as chunk rows that open as panels. | reads: results name `cid`s and addresses; writes nothing |
| B | `Atlas` in the gym API | `Atlas.near("okapi", k=5)` in a python fence, returning `ChunkSoup`s like `Browser.chunks`. Same verbs, same stream. | reads |
| C | Activation layer in the 3D world | A bar toggle: token/patch points orbit their chunk node (agy's Step F hierarchy), streamed by `GET /atlas/points?since=` and eased (Step P). | reads; points keyed by address |
| D | Steering / "deep dreams" | The `steer` verb in a fence or the gym: a chat turn generated with a cluster's centroid delta added, the dreamed text written into the note like any chat reply. | writes a reply (a vault:// page) |

A and B are a few hundred lines on our side, because the server already exists. C is
the expensive one: it adds tens of thousands of points to a scene that already
has its 1–2 s freezes unexplained. D depends on the chat model and the steerer
sharing the GPU.

## 3. Process and GPU

- The domvec sidecar supervisor starts the atlas server as a child, as it
  does the worker, and `live_health` reports it. One port (8890), loopback only.
- **One GPU arbiter.** Three tenants now share 8 GB: the chat model (≈4 GB
  at 4,096 context), the embedder, and the atlas capture model, plus Obsidian's
  WebGL. Each has its own 1,536 MiB headroom rule (domvec `chat_cuda`, atlas
  `gpu_guard`), and they don't know about each other. Proposal: the sidecar
  owns a lease (`/gpu/lease`); a tenant asks before loading and is told to
  wait or to evict the idle one. `gpu_events` (already in `/vram`) becomes the
  log of every load and release across both processes.
- The atlas ingest runs **behind** the embedder, asynchronous from the trie
  recursion (the AFFINE_MAP rule), with agy's poller queue bounds (depth 7).

## 4. Pipeline stage and timing

A fourth timed phase after `repairMs`, the trie recursion and the projections:
`activateMs` (capture + project, per chunk), reported by `pipeline_profile`
beside `embedMs`. The lag audit's `at_epoch` and `gpu_events` line its loads up
against any frozen frame.

## 5. Checks (planted arms first)

- `ATLAS-FENCE`: a fence `near okapi` streams ≥1 progress event then one
  result whose cids resolve in the trie. Planted: a result with an address
  the trie does not hold is caught.
- `ATLAS-GYM`: the AGENT-SEARCH routine, with "find the search chunk" done by
  `Atlas.near` instead of scanning controls.
- `ATLAS-LAYER`: points appear and ease without returning nodes or freezes.
  Planted: an epoch reset applied as a jump.

## 6. Questions

1. **Which surface first?** I'd build A (the fence) and B (the gym verb) before C (the 3D layer). Is that the right order?
2. **Fence syntax.** Is the body one verb call per fence (`near okapi forest`), or a small python-like routine (`Atlas.near("okapi").steer(...)`)? Per 252, fences hold "simple code", which suggests the latter.
3. **Where the result renders.** In the fence exterior only, or also as nodes highlighted in the 3D world (like search results are lit)?
4. **The layer's scope.** Tokens and patches for every chunk in the world, or only for the chunks the ego holds (pinned or tagged)? The world has ~370k addresses; the ego has dozens.
5. **Two maps or one.** The world graph is placed by the embedder's UMAP. Should the atlas coordinates *replace* that placement when its mode is on (one map, switchable), or sit as a separate cloud beside it?
6. **Which model is the subject.** agy's first build used the multimodal LFM. Should the atlas capture the same quantized chat model the notebook talks to, so that "activations inform our models" is literally one model?
7. **Deep dreams: output form.** A steered generation written as a chat turn in the note, an image (patch-space dream), or both? And is steering exposed to the chat model as a tool it may call itself?
8. **GPU priority.** When the chat model, embedder and atlas all want the GPU, who yields? My default would be chat first (a reader is waiting), then capture, then embedding backfill.
9. **Process ownership.** May the domvec sidecar supervise the atlas server, or should it stay independently launched, as agy runs it now?
10. **Repo boundary.** Does the atlas code move into this repo (`domvec/atlas/`) once it's stable, or stay a separate repo talking HTTP?
11. **What agy builds next.** I'd give agy: the `/gpu/lease` client side, an `Atlas` python client package matching §2-B, and an image/patch dream verb. Anything to add or drop?
12. **Ego notes as atlas input.** `vault://` notes already map to `scope: "ego"`. Should the reader's own notes be captured (their text activations), or only web chunks?
13. **Deprecation risk.** Is the `atlas`/`embedding` mode toggle a reader-facing control (a bar chip), or an internal setting? Per the standing bans, I'd keep it off the bar unless you want it there.

## 7. What this leaves out

Training or fine-tuning from atlas samples; multi-model comparison views;
anything that writes activations into the trie itself (the trie stays the map
of the page; activations stay a projection of it).
