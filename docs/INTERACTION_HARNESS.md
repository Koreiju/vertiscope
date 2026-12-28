# Chained interactions: studies, and a design for the harness

Serves PLUGIN_GOAL Addendum 300. Sections 1-4 are the research and design; section 5 is what was built. Papers were read as
search excerpts, not in full. Syntheses are marked **[mine]** and carry no authority.

## 1. The questions, and the study that answers each

| Question | Study | What it gives |
|---|---|---|
| Do features change each other when combined? | Feature interaction problem: [Calder et al. 2002](https://www.cs.stir.ac.uk/~mko/fiwcomnet.pdf), [Zave, Dagstuhl 14281](https://dagstuhl.de/14281) | The name of the problem. Possible interactions grow exponentially with features. |
| Which chains are worth running? | Event-flow graphs: [Xie & Memon 2008](https://www.cs.umd.edu/~atif/pubs/XieMemonTOSEM2008.pdf), [Yuan, Cohen & Memon 2011](https://www.cs.umd.edu/~atif/papers/YuanCohenMemonTSE2011.pdf) | A graph of which event can follow which. Longer chains find faults that pairs miss. |
| How few runs cover every order? | Sequence covering arrays: [NIST, Kuhn et al.](https://csrc.nist.gov/projects/automated-combinatorial-testing-for-software/combinatorial-methods-in-testing/event-sequence-testing) | Every order of any 3 of 10 events in 14 runs, by their report. |
| What must hold after every step? | Model-based testing: [fast-check](https://fast-check.dev/docs/advanced/model-based-testing/) | A small model runs beside the app. A failing chain is shrunk to its shortest form and replays. |
| What must hold over time? | Temporal logic: [Quickstrom, O'Connor & Wickstrom 2022](https://arxiv.org/abs/2203.11532v1) | "Eventually settles", "stays until closed". It found bugs in almost half of the TodoMVC apps. |
| What are an entity's legal states? | Statecharts (Harel 1987; cited from memory) | Nested and parallel states with named events: the entity diagram as a testable object. |

## 2. What exists

- `harness.ts`: `act()` runs 13 named gestures through the app's own paths; `ui()` returns the interface as
  data; `trace` holds the backend calls each gesture caused.
- `checks/live.mjs`: 434 checks. Each drives one feature, and most restore the state they started from.
- `Verifier.watchMotion` and the leak audit already run around every check, whatever it tests.

**Gap:** no check asserts the whole app after a CHAIN. Restoring state between checks hides exactly the faults
that live between features.

**Evidence (2026-12-23).** Three layers were each green alone, and wrong together:
- the page diff named moved chunks as retired;
- the store never deleted them (`GraphStore._reconcile`, since 2026-10-04);
- the view and the atlas kept drawing both copies.

One invariant after "insert above, then settle" would have caught it: *a chunk's content is stored once*.

## 3. Design **[mine]**

One model file, one runner, three uses.

**Entities and their states** (a statechart each):

| Entity | States |
|---|---|
| chunk | streaming, stored, embedded, placed, moved, kept |
| card | closed, open, pinned, dragged, in a tab |
| page | loading, folding, settled, left |
| view | atlas or umap; level; camera |

**An event** is one row: `name`, `when` (legal from which states), `act` (an existing `act()` gesture),
`then` (the change to the model). `reload plugin`, `restart sidecar` and `close and reopen the pane` are
ordinary events. That makes persistence a transition tested everywhere, not a separate test.

**Invariants** run after EVERY step, whatever the step was:
1. A chunk's content is stored once per page, and every drawn node is a stored chunk.
2. Store, graph, chunk map, projector and atlas agree on the set of ids.
3. A card's text is the same on the plane, in a tab and on disk.
4. Nothing the reader pinned or opened disappears without their gesture.
5. Eventually the app is still: no motion, no request in flight, and no orphan element or listener.

**Three uses of the one model**
- *Coverage:* the adjacent pairs of legal events that have run. 13 gestures give at most 169 pairs. This is
  the number to track, by feature, in `design_state.md`.
- *Search:* seeded random chains, each with a time budget. A failure prints its seed and is shrunk.
- *Regression:* each shrunk failure is kept as a named chain.

**Non-vacuity:** each invariant gets a planted flag that breaks it and must be caught. The planted flags the
checks already have are ready-made mutants: the score is the share of them a chain run catches.

**Trace to specs:** an event row cites its requirement ids. A failing pair then names the two requirements
that interact, which specgraph can hold as a new measured link between them.

## 4. Order of work

1. Invariants 1 and 2 as one function, `integrity()`, over `ui()` and the sidecar. Run it after the existing
   checks. No new gestures.
2. The event table for the 13 gestures plus reload and restart, and the pair-coverage count.
3. The seeded runner with shrinking, as an MCP tool. Written in-house first (delete steps while it still
   fails); fast-check only if that proves weak, since it is a new dependency.
4. Temporal invariants 4 and 5.

**Risks**
- Live chains act on the reader's own store. They must run in a throwaway workspace.
- A model that copies the app tests nothing. Keep it to ids, states and text.

## 5. Built, 2026-12-23

`integrity()` (`obsidian-plugin/src/integrity.ts`, `GET /integrity` in the sidecar) is design invariants 1, 2 and part of 4:
content is stored once, what is stored is what the page has, every node, link, pin and card names something the store
holds. It also says how much each view HELD, because a view holding nothing agrees with everything.

`node obsidian-plugin/chains.mjs` runs the 13 gestures in a throwaway workspace. After every gesture the page itself
changes: a section comes in above, a line goes, the section goes again. Integrity is asked 0.5 s later.

    --plants                 five planted faults; each counts only when it is NAMED as itself
    --pairs                  all 169 ordered pairs, in one walk of 170 steps (about 7 minutes)
    --random 5 --steps 40    seeded chains
    --chain a,b,c            a repro, with the store's own diffs

The gesture `level` had no switch behind it and did nothing; `view` (atlas or map) replaces it. There is no state model
(CONSULT_PROTOCOL C1) and no shrinking: a failure prints its step, and `--chain` replays it by hand.

**Five of five planted faults are caught; the clean chain has none.** Three earlier versions of this runner were worth
nothing, each for its own reason: the page changed before the first capture; the graph had not placed anything, so its half
of the check was empty; and a plant counted as caught by an ordinary write still under way.

**Real faults it found, all fixed**

| Fault | Repro | Guard |
|---|---|---|
| Unfolding a page did nothing: `/unfold` failed on every page whose chunks carry the sound spectrum (26 colour values into 6). In the reader's store too | `navigate,scan,unfold` | `tests/test_unfold_spectrum.py` |
| A section goes, every text moves up one address, and the last one stayed stored twice | `navigate,scan` | `tests/test_central_diff.py` |
| A pin whose chunk moved onto an already pinned one stayed, naming a chunk that is gone | seed 5 step 12, seed 3 step 8, pairs step 28 | the same seeds |
| 9 chunks named a deleted group lead and were drawn nowhere | the reader's store | `tests/test_store_integrity.py` |
| The throwaway workspace's port was the atlas server's; its health check accepted a worker still starting | first run | `session.ts`, `verify.ts` |

**Listed, not fixed: half-states that heal within 1.3 s.** A write under way reads as "other text than the page has"; a link
or a node of a retired chunk is drawn until the next pass. The report counts them with how long each lasted.

## 6. Lag, chunk views, every element, real pages: 2026-12-28 (Addendum 327)

    --lag [--busy]           every gesture several times, over a copy of the reader's store and twelve real pages
    --twice --chain a,b      the same chain twice: do states and places agree?
    --lag-plants             a slow preview, a gesture that moves what is not its own, a second run that differs
    --pages URL,URL          these pages instead; --shim: the runner's own page (always so for planted faults)

`src/track.ts` follows every step frame by frame: each drawn node's place, the level, view, page, preview, panels, pins, cards, fences,
search, menus. A gesture that changes an element it has no business with is a fault (`MAY` in `chains.mjs`). A frame over 150 ms names
what ran in it. The server's phases are printed apart. New gestures: `hover`, `level` (pages or chunks), `fence` (a chunk fence in a note).

**Faults it found, fixed**

| Fault | Guard |
|---|---|
| A chunk standing exactly on its page was thrown 16 billion units away: its direction was divided by a length of nothing | the runner's THROWN line; planted `__domvecPlantHoleThrow` |
| A chunk that took over a neighbour's unchanged lines, or was split off with them, was not rewritten: "other text than the page has", "not stored". **The runner's own page never showed it; w3schools, Wikipedia and DuckDuckGo did within minutes** | `tests/test_written_is_drawn.py`: 167 wrong chunks on 40 random pages before, 0 after |
| 7 links to nodes that were left out of the world (this project's own docs) | `integrity()` |
| A page whose text another page had first is drawn by that page's chunks (G-97): the check called them gone | `tests/test_store_integrity.py` |
| Pages to chunks: the common node size took 252 ms, 38 now, the same number | the `level` row |

**Open.** Pages to chunks still holds one frame of 0.2 to 0.6 s with no script in it: the graph is thrown away and built anew, and the
graphics card compiles its shaders again. One frame of 1.4 s on Hugging Face came once and not again.
