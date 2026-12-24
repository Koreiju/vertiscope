# Code-as-tools: one suggestion trie, chained rollout, research from the fence

Serves PLUGIN_GOAL Addendum 301; builds on 252 (the fence is the tool, G-503), 255 (lowercase names, help within
250 tokens) and G-447 (suggestions in fences). Section 10 says what is built. **[mine]** marks a reading of the
verbatim, which has no authority.

## 1. Definition

> things that 'live and function with code mirrors for the quantized language models on the fences'

**[mine]** A code tool is an interface (page, search, card, terminal, atlas, model) with a code mirror: every gesture
on the interface is one short call, and every call shows on the interface. The reader and the small model use the
same calls in the same fence.

## 2. What exists, measured 2026-12-23

| Piece | State |
|---|---|
| The kernel's real names (`tool_surface.kernel_names`) | 37 public names |
| What the editor suggests (`code_intel._KERNEL_STUBS`, typed by hand) | 24 names, drifted from the kernel |
| Suggested but gone | `Tools` (retired by 252) |
| Real but not in the typed list | 14, among them `browser` (the name 255 chose), `world`, `soup`, `Atlas`, `invoke`, `commit`, `review` |
| Listed without its methods | `ego` (10 missing), `Vault` (4), `Browser` (2), `Agent` (1) |
| Tool panels (`tool_panels.py`, read from the kernel) | 12 panels, 60 calls; 37 of 60 descriptions are over 8 words, the longest 20 |
| Chains | `Browser.chain()` records steps and runs them; nothing tells the writer what can come next |
| Small-model agent (`agent_tools.py`) | its own hand-written descriptions, a third copy |

The first fault is not a missing feature. The same tools are described in three places, and only one is read from
the kernel. (Jedi and the kernel may still offer some of the 14 by other routes; only the typed list was compared.)

## 3. Levels of precision (first, as the verbatim asks)

A call is completed one level at a time. Each level has one source of truth and one kind of suggestion.

| Level | The writer has | Suggested next | Read from |
|---|---|---|---|
| 1 object | nothing, or a first letter | `browser`, `search`, `ego`, ... | kernel names |
| 2 verb | `browser.` | `go`, `click`, `chunks`, ... | the object's methods |
| 3 argument | `browser.click(` | the live values: this page's button and link labels | the page map, by trie address |
| 4 next step | a finished line | the calls that accept what this line returned | return type, then the page's state |

Level 3 is what a static list cannot do, and it is where a small model invents things: it writes a label the page
does not have. **[mine]**

## 4. The suggestion trie

One trie, keyed by the call as typed: `browser . click ( "Next page"`. A prefix is a subtree, so filtering while
typing is a walk, not a search. Levels 1-2 are written once from the kernel's syntax tree. Level 3 reads the page's
own patricia trie: a control's label leads to its address, so an accepted suggestion always names a real element.

Each row is a call and a few words, at most 6:

```python
browser.click("Next page")      # press a control
browser.fill("Search", "...")   # type into a field
browser.chunks.find("...")      # first matching chunk
```

- **Reader:** the rows are the popup, in every fence and panel.
- **Model:** the same rows are its context. One renderer feeds both, so they cannot drift.
- The 6-word comment is the first line of the call's docstring. A test refuses longer ones.

## 5. Chained rollout as context

After each step the model sees what was taken and what is open, never the whole tool list:

```python
browser.go("example.org")       # done: "Example Docs", 2 chunks
browser.click("Next page")      # done: page 2
# next:
browser.chunks[0]               # read the first chunk
browser.click("Read guide")     # press a control
search("...")                   # look in the store
```

- **Budget:** 250 tokens (255). Done lines shrink to one line each, oldest dropped first; at most 6 next rows.
- **Untrusted text:** labels come from web pages. They appear only as quoted values, never as comments or
  instructions, and are cut to 40 characters.
- **Same table as the test harness:** "which gesture may follow which" is the table INTERACTION_HARNESS.md needs for
  its 169 pairs. Written once, it drives suggestions and tests. **[mine]**

## 6. Research from the fence

specgraph already is the research store: a markdown file saved in either project becomes linked nodes at the next
rebuild (the four consult cards did, today). So documents, notes and ideas need no new write tool; they need:

1. **An honest age.** From 2026-12-21 00:19 to 2026-12-23 19:58 the network did not rebuild, because its embedding
   cache was ruined, and every `spec()` answer looked normal. Fixed in specgraph 6329677. `spec()` should also say
   when its sources are newer than the network.
2. **One code tool, `notes`:** `notes.search("...")`, `notes.read(id)`, `notes.add(title, text)`. It calls
   specgraph's own server and writes a markdown file in the project's docs. The two stores stay apart: a note may
   cite a chunk by its trie address, and a chunk never enters the spec network.
3. **A web trace:** `browser` and `search` steps in a research fence are kept as that fence, so a note names the
   pages it read.

One caution for ranking: addendum numbers collide with ordinary numbers. Intent 301 shows two "declared" code links
(`_render_sized`, `PageProjector`), code written before the addendum existed.

## 7. Prior work

- **Monitor-guided decoding**, Agrawal et al., NeurIPS 2023
  ([arXiv 2306.10763](https://arxiv.org/abs/2306.10763v2)): static analysis proposes the valid names after a dot
  while the model writes; the abstract reports better compile rates across model sizes. This is our level 2.
- **Synchromesh**, Poesia et al., ICLR 2022 ([arXiv 2201.11227](https://arxiv.org/abs/2201.11227)): a completion
  engine limits each step to valid programs, with no retraining. Our trie could be such an engine.

Read as abstracts and search excerpts, not in full. Both ENFORCE the suggestions during decoding; 301 asks for them
as context. Which one a small model needs is the open question below.

## 8. Order of work, each with the number that decides it

1. **One source.** Suggestions, panels and agent descriptions all come from the kernel. Passes at 0 names suggested
   but gone and 0 real but unlisted (now 1 and 14). Planted arm: a method added to the kernel and nowhere else
   must appear in all three.
2. **Short comments.** 0 of 60 over 6 words, after a rewrite.
3. **Live arguments (level 3).** Every suggested label resolves to an address on the open page. Planted arm: a
   removed button leaves the list after the page changes. Under 50 ms at the 95th percentile.
4. **Rollout.** 20 fixed tasks on the local model, three arms: no list, the full list, the rollout. It stays only
   if first-try correct calls beat the full list by at least 4 of 20.
5. **`notes`**, and the age line in `spec()`.

## 9. Context or constraint (consult card C5)

Both, at different places. The rollout is context; only the name being typed is limited to the suggestions. Forcing a
whole step costs small models correct answers (arXiv 2605.26128). Step 4 got a fourth arm for it.

**Decided 2026-12-23:** the name limit added 0 correct calls of 20 over the rollout, so there is only context.

## 10. Built since (2026-12-23)

- **Step 1, half:** the editor's suggestions are generated from the kernel and checked against a really booted cell: 0
  missing, 0 gone (`tests/test_one_tool_source.py`). That test found two names the kernel scan also missed, `atlas`
  and `vault`. `model` is not covered. The agent's own descriptions are still a separate copy.
- **Step 5, `notes`:** built on both sides, and a search from the fence module reached the live network.
- **Steps 1 and 2, whole:** suggestions, panels, cards and the agent's descriptions read one kernel table; 0 over 6 words.
- **Step 3:** 32 of 32 labels resolve on the open page, 40 ms at the 95th percentile, a removed control leaves.
- **Step 4:** none 3, full list 16, rollout 18, rollout plus limit 18 of 20. The rollout is kept for 315 prompt tokens
  against 810, NOT for its score: its lead is 2 of 20, under the 4 asked for above.
