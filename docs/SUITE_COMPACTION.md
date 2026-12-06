# Live-suite compaction (PLUGIN_GOAL 250)

> "ideally we can also compact some of our test suite together so that we only have to run a
> handful of carefully designed in-plugin tests. Perhaps at least a 2x or 3x compaction, if not
> more per your own insights." — 250
>
> "full suite and then evaluate comprehensively vs piecemeal. much more efficient at greater
> scale that way." / "let's stop them and do the test compaction now, reviewing the current
> failures for hints as well" — 2026-12-06

## What the suite costs now (measured, run 1 of 2026-12-06, 158 of 461 checks)

- 35 s per check on average; ~9 h for the full suite at that rate.
- 54 pass, 104 fail. Of the failures: 80 on the check's own bar, 16 on the motion audit
  alone, about 30 THREW before measuring (private internals renamed or removed:
  `d.canvas.render`, `leaf.view.getMode`, null panels).
- Static census of `checks/live.mjs`: 461 checks, 337 with a planted arm, ~1,700 s of fixed
  `sleep()` in the code paths.
- Families (by what a check loads and touches): 2D plane / notebook / chat 176 checks (44 of 55
  run failed, 1,255 s); app-only 132 (1,451 s); page-loading families of 5-11 checks each
  (DuckDuckGo 453 s for 4, busy_feed 464 s for 6, practice_rows 414 s for 6, Julia 281 s for 3,
  Wikipedia Trie + Radix_tree 380 s for 9).
- The slowest checks failed by WAITING: G-123 316 s ("not placeable in 60 s", both arms),
  G-130, G-59 the same. A precondition that does not hold costs every check that needs it.

## The shape

The requirement id stays the unit of verdict (`live_confirmations.md` and `design_state.md`
are keyed by it). What changes is what an id costs.

1. **Recordings, shared.** A family's page is loaded ONCE per arm and everything its checks
   assert on is recorded in that session (`share(key, fn)`, memoised per run). Precedent:
   `streamLife()` already records the Julia stream once for G-92, G-97 and G-98.
2. **Gates, shared.** A precondition (graph fitted, plane up, browser cell live, the projector
   places a fresh fixture page, a chat cell mounts) is probed once per run. A check that needs a
   failed gate fails at once with the gate's name and evidence -- one cause, named once, not
   forty timeouts.
3. **One surface.** Checks read the app through a small set of stable helpers (graph, plane,
   browser, chat, store), never private fields. A rename breaks one helper, loudly, not thirty
   checks silently.
4. **Polls, not sleeps.** A wait names the condition it waits for and its ceiling.
5. **Planted arms kept.** Every id keeps its planted arm (non-vacuity). Within a recording, a
   plant re-runs only the stage it plants.
6. **Motion audited once per recording**, charged to the recording's ids.

## Order (by cost x failure)

1. Infrastructure: `share`, gates, the surface helpers, the runner charging a gate failure.
2. Plane / notebook / chat (176): one plane session; the rotted internals re-based or retired
   against the verbatim.
3. Page families: Julia stream, Wikipedia Trie/Radix_tree, DuckDuckGo, busy_feed,
   practice_rows -- one recording each.
4. App-only checks: batched behind the graph gate; sleeps to polls.

Target: the full sweep under one hour; a fast tier of the recordings alone in minutes.
