# Chained interactions: studies, and a design for the harness

Serves PLUGIN_GOAL Addendum 300. Research before code (299 a): nothing here is built. Papers were read as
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
