# Consult protocol: open questions, one chat each

Serves PLUGIN_GOAL Addenda 300 a and 302. DeepSeek is asked; its answers are advice, never evidence. No project
names, paths or personal details are sent.

## Rules

1. **One question per chat.** A chat has one question card and at most three rounds. A question that splits
   gets a new card and a new chat.
2. **A question carries a measurement.** It states what we measured, the constraint, and the decision that
   waits on the answer. If no decision waits, it is not asked.
3. **The answer template is fixed** (below), 220 words at most. An answer that breaks it is sent back once
   with "same answer, in the template".
4. **Round 2 pushes back** with our strongest counter-evidence, never "tell me more". Round 3 asks only for
   what would change the answer.
5. **An answer closes only as a test.** Each round ends in one line here: *kept*, *dropped* or *changed*,
   and the test that decides it.
6. **References are leads.** One marked `recalled` is not cited until it has been found by search.
7. **Two chats at a time.** The site refuses a third while two are answering, and the refused message never
   reaches the chat. Send the FULL card again: "answer the question above" got an answer to a question the
   model had guessed (cards 3 and 4).
8. **Check the premise before round 2.** Where our own data can test a claim in minutes, test it first and
   push back with the number (card 3).

9. **Say what we already have.** The card lists the parts, facts and limits already in hand. All four first-round
   answers proposed new machinery, and all four dropped it once we stated a fact the card had left out.

## Question template (version 2, 2026-12-23, 300 b)

```
CONTEXT (at most 60 words)
WE ALREADY HAVE: the parts that could do this now, what each was measured to do, what was ruled out and why
MEASURED - CONSTRAINT - DECISION WAITING
QUESTION: one sentence, asking for the smallest change where one is wanted
Work in this order: first try what we already have; propose something new only if you can name a concrete case
where it fails. Then answer ONLY in this template, 220 words at most:
```

## Answer template (version 2)

```
ANSWER: one sentence, at most 30 words
REUSES: which existing part does the work, or the concrete case where it fails
WHY: at most 2 bullets, 20 words each, each resting on a fact above
AGAINST: the strongest outside evidence against this answer, with its number, at most 30 words
ASSUMES: the one fact, not stated above, that would change this answer
TEST: a measurement we can run in a day, with the number that would prove the answer wrong
REFS: at most 3, author, year, title, tagged [found] or [recalled]
NEXT: the one better question we should have asked, at most 25 words
```

**How version 2 was reached** (two trials, so a direction and not a proof):

- DeepSeek's critique of version 1: no slot for known facts, no reuse-first rule, AGAINST too vague, CONFIDENCE
  carried nothing (72-78 in round 1, 70-82 in round 2). CONFIDENCE is cut. Its KNOWN slot, repeating our facts
  back, was not taken: it spends words and invites invented facts.
- **Trial 1, C2 asked again in a blind chat with version 2:** round 1 gave our final verdict, separated the repeated
  paragraphs, and named as its assumption the very question we had left open.
- **Trial 2, C5, the same facts in both forms:** both gave the same answer. So most of the gain comes from the facts
  on the card, not from the answer form. The old form's AGAINST found a study that reversed our reading; the trial
  form had dropped that line, so it is back.

## Log

One line per chat; the card holds the detail. States: ready, asked, answered, decided, dropped.

| card | question, in short | template | rounds | state | decided by |
|---|---|---|---|---|---|
| C1 | choosing and judging chains | decision v1 | 2 | decided: no model | `chains.mjs --plants` |
| C2 | identity of a moved chunk | decision v1, v2 | 2 + 1 blind | decided: positional ids, carry-over | live section insert |
| C3 | low-support flag for words | decision v1 | 2 | decided: 1.106 for words | `word_support.py` |
| C4 | what each link type adds | decision v1 | 2 | decided for sequence; two types await judgements | activation lost |
| C5 | suggestions as context or limit | decision v1, v2 | 1 | decided: context, no limit | 20 tasks, 4 arms |
| C6 | duplicates across visits | decision v2 | 1 | decided: rule kept, one limit named | `test_revisit_drops_copies.py` |
| C7 | structures for one stream into store and atlas | survey v1 | 2 | decided: no new structure | the keys are the page's own |
| C8 | when the frozen map must be refitted | decision v2 | 1 | decided: refit on our own low-support share | `atlas/drift_signal.py`, 12 arms |
| C9 | a notebook drawn at the cursor's contact (303) | - | 0 | open: one ruling is the user's | - |
| C10 | the driving directions of a multimodal atlas (304) | dossier v3 | 2 | decided: drives measured; variance, drive and shared meaning are three things | `atlas/influence.py`, `spectrum_control.py`, `shared.py` |
| C11 | the web code tool for a person and a small model (321) | dossier v3, 5 models; deep research, 2 | 1 | building: a comment's own words shown where they stand; scored against a wrong line | `cell_hooks.said`, `fused_cells --told` |
| C12 | five-line tasks, notebooks that call each other, memory, self-change (321) | dossier v3, 4 models; deep research, 2 | 1 | open: first test is a past solution of at most 5 lines shown as an example | - |
| C13 | unit and integration tests of the harness, and what 66 tasks can show (321) | deep research, 2, then DeepSeek | 1 | open: order below | `soup_control --luck` |
| C14 | editor helpers that serve a person and a small model at one place (321) | deep research, 2, and DeepSeek | 1 | open: facts in the output over the cell are queued | `fused_cells --told words-above` |
| C15 | one small model for each job, under 8 GB (321, 322) | deep research, 2, and DeepSeek | 1 | open: the two code models are being scored | `DOMVEC_WRITER` |
| C16 | tests for syntax, models, helpers, and all of them in one notebook (321) | deep research, 2, and DeepSeek | 1 | open: how much wording alone moves comes first | - |

### Templates, and how they did

| template | for | result so far |
|---|---|---|
| decision v1 | choosing between options | 4 of 4 first answers proposed new machinery and dropped it in round 2 |
| decision v2 | the same, with the facts first | round 1 right in C2 (blind) and C6; wrong in C8, where a one-day test settled it without a round 2 |
| survey v1 | finding prior work for a problem we already solve partly | C7: 5 rows, none survived round 2, because the card did not say the keys are not ours. Now v2 |

| dossier v3 | open research with our own numbers | C10: 6 errors in round 1, all found by checking its algebra and all conceded; its two tests were worth running, and round 2 named the ingredient we lacked |

A template changes only after an answer it got wrong; the change and the card that caused it are written here.

## Survey template (version 2, 2026-12-24)

For "what exists that fits?". Decision v2 forces one answer, which hides the alternatives.

```
CONTEXT / WE ALREADY HAVE / MEASURED - as in decision v2
CANNOT CHANGE: what is given to us from outside (keys, ids, formats), and who gives it
QUESTION: which known structures or algorithms do this job, and where would each beat what we have?
Answer ONLY with this table, at most 5 rows, best first, then two lines:
| name | author, year [found/recalled] | the operation we would use | cost per change | concrete input where ours fails and it does not |
NONE FITS IF: the fact that would make our present structure enough
SMALLEST TRIAL: one row, one day, and the number that would reject it
```

A row whose last column names no concrete input is struck out before round 2.

**Version 2 adds CANNOT CHANGE** (card C7): version 1 said "positions as keys", the model took them for numbers we
assign, and three of its five rows replaced them.

## Cards

Round 1 and 2, 2026-12-23. "Theirs" is the model's answer in brief; the verdict and the reasons are ours.

### C1. How do we choose and judge chains of interactions? (Addendum 300)

- **Round 1, theirs:** a state-machine model of page, chunk, card and view, plus shared-store invariants after
  every step. Confidence 72.
- **We said:** one chain and one invariant ("content is stored once") would have caught the three-month fault,
  and 13 gestures give only 169 ordered pairs.
- **Round 2, theirs:** changed. No state machine: invariants, all 169 pairs, then random long chains. 78.
- **Verdict: kept.** It is the order INTERACTION_HARNESS.md already had, now without a model to maintain.
- **Deciding test:** plant 5 faults (our planted flags) and run 200 steps. If model-guided chains find 2 or
  more that pairs plus random chains miss, the model comes back.
- **Result, 2026-12-23: decided, no model.** A 9-step chain with the invariants names all 5 planted faults, so a
  model has none left to find (`chains.mjs --plants`; the clean chain shows none).
- **References found by search:** Kuhn, Raunak, Kacker 2023, *Ordered t-way Combinations for Testing
  State-based Systems* ([NIST](https://csrc.nist.gov/pubs/conference/2023/05/29/ordered-t-way-combinations-for-testing/final));
  Holt, Briand, Torkar 2014, *Empirical evaluations on the cost-effectiveness of state-based testing*
  ([record](https://pure.ul.ie/en/publications/empirical-evaluations-on-the-cost-effectiveness-of-state-based-te/)).
  By its abstract, a less precise oracle found only 67% of faults, and tests of UNSPECIFIED behaviour killed 11
  mutants the ordinary ones could not. So for us: invariants before chains, and pairs must include gestures
  that should do nothing.
- **Next question:** which invariants catch the most cross-layer faults with no false alarm?

### C2. What identifies a chunk that moved? (A22: moved chunks are captured again)

- **Round 1, theirs:** content hash plus a stored nonce per occurrence, position as an alias. 78.
- **We said:** the diff already pairs old and new ids (68 of 68 live), and every stored line hangs on them.
- **Round 2, theirs:** changed. Keep positional ids, carry readings over the rename map, and add a nonce only
  where identical text repeats. 80.
- **Verdict: changed, no nonce.** `_page_diff` pairs two chunks only when their markdown digest is equal. If
  two identical copies are swapped, each receives readings of the same text, so the swap cannot be seen in
  them. This is read from the code (`domvec/obsidian/sidecar.py`), not yet measured.
- **Deciding test:** the live section insert again, with a repeated paragraph. Passes at 0 chunks captured
  again out of those renamed (70 before). Planted arm: ignore the rename map.
- **Result, 2026-12-23: decided.** Trie page, live, in a throwaway workspace: 0 of 63 moved chunks read again, and 0 of 72
  with the inserted section standing on the page three times. Planted (carry off): 71 of 71 read again.
- **Next question:** which readings depend on more than the chunk's own markdown, and so cannot be carried?

### C3. Is the low-support flag miscalibrated, or is the page really unfamiliar? (A22: 24% flagged, 10% expected)

- **Round 1, theirs:** miscalibrated by pooling kinds; set the threshold per kind. 75.
- **We measured:** in the 2,864 reference texts, 1-word items flag 0% (n=45), 2-3 words 0% (24), 4-8 words 18%
  (930), 9-20 words 8% (1,351), 21-60 words 2% (511). But a streamed word is the mean of the few tokens that
  spell it inside a passage (`_place_words`), while a reference point is a whole passage. The reference holds
  no points of the streamed kind.
- **Round 2, theirs:** changed. Words cut from reference passages may hide that the map never saw that kind;
  without same-kind data the 90th percentile promises nothing. 82.
- **Verdict: changed.** The 10% expectation was ours and was wrong for words. The flag stays as it is until the
  test; "24% against 10%" is not quoted as drift.
- **Deciding test:** place words of the reference passages the way streamed words are placed. If their
  10/50/90 percentiles are within 5% of 0.897/1.029/1.092 and their own 90th percentile flags 8-12% of
  streamed words, calibrate words on them.
- **Result, 2026-12-23: threshold changed for words, 1.063 -> 1.106.** 1,600 words of reference passages: 1.014 /
  1.073 / 1.106. 1,539 words of stored chunks: 0.928 / 1.050 / 1.105. The old threshold flags 61% and 41% of
  them; the words' own 90th percentile flags 9.6% of the stored ones, inside the 8-12% band. **The 5% clause
  passed at the 50th and 90th percentile and failed at the 10th** (13% off the first streamed sample). Changed
  anyway, because the flag reads only the top tail; that is our judgement, not the test's
  (`activation-atlas/atlas/word_support.py`).
- **References:** not checked by us, so not cited.
- **Next question:** should the flag follow neighbour error instead of a percentile?

### C4. What does each link type add? (the spec network: declared, meaning, sequence)

- **Round 1, theirs:** remove one type, judge the pairs only it reaches, 200 blind judgements. 75.
- **We said:** "only it reaches" depends on a cutoff, and future commits are no independent label, because a
  commit names the requirement it serves.
- **Round 2, theirs:** changed. Contribution = activation lost when the type's weight is zero, with no cutoff;
  fit the weights by logistic regression on the 200 judgements. 70.
- **Verdict: half kept.** The cutoff-free measure is kept; it needs no labels. The fit is not: half its sample
  is random pairs, which are easy negatives and flatter the score. Draw the pairs where removing a type changes
  the RANK most instead.
- **Deciding test:** activation lost per type first. Only a type that moves the ranking goes to judging. The
  judgements would be the user's, so they are asked for, not assumed.
- **Result, 2026-12-23: decided for one type.** From 299 verbatim and requirement nodes, cutting the links only
  that type carries loses, of the activation spreading adds: meaning 79%, declared 34%, sequence 0.9%. Of the
  top 15, replaced: 65%, 23%, 0.4%. Sequence does not move the ranking from a spec node and needs no judging;
  seeds that are messages were not measured. Which of the other two ranks better is open and needs judgements.
- **Next question:** how few judgements separate two weights, if only disputed pairs are judged?
- The code belongs to the spec network's own project; only the question is kept here.

### C5. Should suggestions be context for a small model, or a limit on what it can write? (Addendum 301)

- **Round 1, theirs, both forms:** limit the output to the live valid names. Prompt lists go stale and do not fit.
- **Verdict: changed.** Limit only the NAME being typed (after a dot, inside a label's quotes), never the whole step.
- **Why:** Ray 2026, *The Constraint Tax* ([arXiv 2605.26128](https://arxiv.org/abs/2605.26128)), for models under
  3B: forcing a full schema raised valid output from 61.5% to 100% and cut correct answers from 19.7% to 11.0%; its
  advice is to reason freely and constrain late. Geng et al. 2023
  ([EMNLP](https://aclanthology.org/2023.emnlp-main.674)) found gains from grammars built from the input. Both read
  as abstracts and excerpts.
- **Deciding test:** the 20 tasks of CODE_TOOLS_DESIGN section 8, with a fourth arm: rollout as context plus the name
  limit. It stays if it beats the rollout alone by 2 or more of 20 on CORRECT calls, not on valid ones.
- **Result, 2026-12-23: decided, no limit.** Right first try of 20: no list 3, full list 16, rollout 18, rollout plus
  limit 18. The limit adds 0, so it is dropped. The next question is answered too: a right name was among the 6
  suggested in 15 of 20.
- **Next question:** how often is the right name in the suggested set at all?

### C6. Which rule keeps one stored copy per copy the page draws, on every visit? (Addendum 302)

- **What we found first (rule 8), 2026-12-24.** 378 leftovers were removed by hand from five pages. They had stayed
  because a visit retires a stored chunk only when its text moves DURING that visit. Once two copies exist and the page
  draws one of them unchanged, no later visit looks at the other. A plain read of `_page_diff`, no consult needed.
- **Our rule:** for each text a page draws, the store holds as many copies as the page draws. A stored chunk that is
  not drawn, and whose text is, is retired. The drawn one takes its place in the views and the atlas.
- **Prior work, by search:** Erdweg, Szabo, Pacak 2021, *Concise, Type-Safe, and Efficient Structural Diffing*
  ([PLDI](https://pldi21.sigplan.org/details/pldi-2021-papers/27/Concise-Type-Safe-and-Efficient-Structural-Diffing)):
  every source subtree is a resource used at most once, in linear time. Ours pairs each stored copy once already; what
  was missing is that an unused copy goes. Read as an excerpt.
- **Card to send:**

```
CONTEXT: A browser streams a page's DOM into a store. Each chunk's id is its position plus part number; its content
hash is indexed. The page is captured again after every change and on every revisit.
WE ALREADY HAVE: a diff pairing each stored chunk with a drawn one of equal hash, each used once (68 of 68 moves
paired live). Merkle hashes on subtrees. A store-wide index hash -> chunks. Chunks whose element left the page are
kept on purpose, so feeds stay readable.
MEASURED: 648 of 3,498 stored chunks repeated text of their own page; 378 were proven leftovers of earlier visits.
CONSTRAINT: work per capture proportional to the change; no id scheme change (every stored line hangs on ids).
DECISION WAITING: rule "for each hash drawn, retire stored chunks of that page with that hash that are not drawn".
QUESTION: what is the smallest input on which this rule deletes something it should keep, or keeps something it should
delete?
```

- **Deciding test:** store a page, plant a second copy of one chunk at an address the page lacks, revisit. Passes when
  the copy goes, a text the page draws twice stays twice, and a kept chunk whose text is drawn nowhere stays. Planted
  arm: the old rule leaves the copy.

- **Result, 2026-12-24: passes.** Real route, real store: the planted copy goes on the next visit and stays under the old
  rule (`tests/test_revisit_drops_copies.py`). 300 random histories of five visits keep the count. Writing it found that
  the first version judged a chunk on the text it had when the visit began; it now uses the text it holds.
- **What the rule does not reach:** an old text the page no longer draws anywhere. Of 226 repeats on the last 12 pages, 86
  are of that kind, 99 are the page's own, 29 are leftovers a visit now removes, 12 could not be placed.

- **Round 1, theirs:** two stored copies and one drawn. If the undrawn one is a kept chunk of a row that left the page,
  the rule deletes it.
- **Verdict: rule kept, limit named.** The case is real. The text is not lost, since the drawn copy holds it; its PLACE
  in the row that left is. Of the 29 leftovers on the last pages, 11 are this kind: the same "Choose a recommendation"
  buttons in rows of one book list. Deduplication asks for exactly that, so it stays.
- **Next question:** should a kept row point to the drawn copy, so that it still reads whole?

### C7. Which known structures stream one change into both the store and the atlas? (Addendum 302)

- **Searched first, 2026-12-24.** Prolly trees and Merkle search trees give one shape per content and diffs that skip
  equal subtrees ([Dolt](https://docs.dolthub.com/architecture/storage-engine/prolly-tree)). They solve diffing two
  copies of a SORTED KEY SET. Our keys are positions, so an insert above renames every key below and the diff is not
  small. Our reading: they do not fit keys that shift. Keyed by content hash they would, and that is the index we have.
- **Card to send (survey v1):**

```
CONTEXT: One page change must reach a stored trie (positions as keys) and a 3D map of neural activations, within
milliseconds, with work proportional to the change.
WE ALREADY HAVE: a radix trie on url:xpath:content with two Merkle hashes per node; a content index hash -> chunks; a
rename map (old id -> new id) that both the store and the map consume.
MEASURED: with 63 chunks moved by one insert, 0 were read again by the model; without the rename map 71 of 71 were.
Still O(page): rewriting moved rows, and the page's checkpoint file.
QUESTION: which known structures or algorithms do this job, and where would each beat what we have?
```

- **Deciding test:** the first row with a concrete input is run against our diff on that input.

- **Round 1, theirs:** differential dataflow, order-maintenance labels, RRB trees, a copy-on-write B-tree, a persistent
  radix tree.
- **We said:** the keys are the page's own element paths. An insert changes them in the page, and a stored key must
  still find its element, so 63 changed paths ARE the change.
- **Round 2, theirs:** no row survives; write the 63 rows in one batch and append to the checkpoint.
- **Verdict: no new structure.** The deciding test had no row left to run. What is left is the checkpoint file, rewritten
  per page; its share of the time has not been measured, so nothing is changed yet.
- **Reference found by search:** Dietz, Sleator 1987, *Two Algorithms for Maintaining Order in a List*
  ([abstract](https://www.cs.cmu.edu/afs/cs/user/sleator/www/papers/maintaining-order.html)): constant time per
  operation. It fits where we assign the order, as for cells in a notebook. The other four were not checked.
- **Next question:** what share of a capture is the checkpoint write?

### C8. When must a frozen atlas be fitted again as new content streams in? (Addendum 302; A22)

- **Card to send (decision v2):**

```
CONTEXT: A 3D map (UMAP) of 4,389 activation samples from a small multimodal model is frozen. New web chunks are
placed into it as the reader browses; originals must not move.
WE ALREADY HAVE: out-of-sample placement; recall@15 of true neighbours 0.436 against 0.446 for a full refit; a
nearest-neighbour average scores 0.273 and PCA 0.118. A low-support flag: distance to the 15th sample over the median.
MEASURED: placement in the sparsest third 0.385 against 0.462 elsewhere. 81% of the image samples come from one topic.
CONSTRAINT: originals fixed on screen; a gaming machine, so no constant background fitting.
DECISION WAITING: refit never, on a schedule, or on a signal.
QUESTION: which single signal, computable from the placements we already make, says the frozen map no longer serves
the incoming content?
```

- **Deciding test:** hold one topic out of the fit, stream it in, and see whether the signal rises before recall@15
  falls by 0.05. Planted arm: stream content of a topic the fit has; the signal must stay still.

- **Round 1, theirs:** the share of new points landing in the largest topic. It called our flag blind to one topic
  swallowing the others.
- **Result, 2026-12-24: decided by the test, no round 2** (`activation-atlas/atlas/drift_signal.py`, text samples only).
  Each of 7 topics held out and streamed in, against 5 random samples of topics the fit has:

  | | new topic (7) | known topics (5) | rank correlation with the gain |
  |---|---|---|---|
  | recall@15, frozen map | 0.308-0.376 | 0.428-0.444 | |
  | gained by a refit | 0.098-0.149 | 0.026-0.037 | |
  | share flagged low-support | 14.0-21.7% | 7.6-13.0% | +0.80 |
  | median support ratio | 1.010-1.033 | 0.993-0.999 | +0.77 |
  | theirs: share in the largest topic | 4-17% | 10-14% | -0.54 |

- **Verdict: refit on a signal, and the signal is the flag we have**, read as a share over a batch and not per point.
- **Limits.** The two groups are only one point apart (13.0% and 14.0%), each batch had 321-518 samples, and any
  threshold would be set on the data it was read from. The median ratio parts them too, by 0.011. The clause "rises
  before recall falls" was not tested: each topic came in whole. Images were not tested.
- **Corrects us:** "placement is not the weak part" (0.436 against 0.446) holds for topics the fit has. On a new topic
  the frozen map gives up about a quarter of the recall.
- **References:** arXiv 2608.21779 was not found by search; the 2022 web article was not looked for. Neither is cited.
- **Next question:** how few streamed samples are enough to tell a new topic from a known one?

## Research brief (version 5, 2026-12-27; 321)

For the agy models over ACP and for DeepSeek. User, 2026-12-27: "i shouldn't be seeing results for 'reviewer' agents. these are
research agents". They find out what is known and built in the world, and that informs the design. They do not judge our work,
defend an earlier report, vote, or predict our scores.

```
YOU ARE a research agent. This is your own research task.
1 QUESTION: what is to be found out, in one sentence   2 THE OWNER'S WORDS on it, unshortened: the authority
3 WHAT IT IS FOR: the notebook in a few plain lines, as background; not to be judged
4 FIND: what exists, how it works in practice, who built or measured it, on which models and people, where it failed, what is close to it and less known
5 DELIVER: the findings by subject, each with its source and what it could mean for this notebook; then what stays open. As long as the findings need
RULES: open and read the sources; mark what was read, seen only in an excerpt, or remembered; GUESS where guessing
```

**Round 2** goes deeper into the findings that matter to the owner's words. Our own results stay out unless a finding needs one to be understood.
**Reported** to the user as findings by subject with their sources, never as who agreed or who was right.

## Dossier template (version 3, 2026-12-25; 304 a)

For attacking one worked-out proposal of ours, and only when the user asks for a review. Open research uses the brief above.

The short templates stay for choosing between options: their word limit
does not apply here. Prompts are kept whole in `docs/consults/`; that folder is the pattern to copy.

**Before writing it:** a battery in specgraph on the question, our past failures and the user's rulings; then the measurement,
with its nulls. A dossier without fresh numbers of ours gets a survey back.

```
ROLE: critical reviewer; the first duty is to find where we are wrong
1 GOAL in plain words, each job lettered   2 FIXED FACTS that may not be changed, costs per operation included
3 MEASURED, each result numbered, with its null and interval, refuted ones too   4 TRIED OR RULED OUT, with the number
5 OUR READING, numbered, "attack it"   6 DELIVER: named sections, each with its form (table, 15 lines, pseudocode) and a word range
RULES: no praise, no summary, GUESS where guessing, say where sections conflict, references [found now] or [from memory]
```

**Round 2** opens with numbered corrections to its answer ("agreed, or show our error"), then the results of the tests it proposed,
then new sections. It ends with "what you would now retract".

**Check its algebra by hand before running anything.** In C10 a null that could not change what it tested, an inverted operator and
an impossible counterexample all read as authority. DeepThink and Search on; read the last answer block only once it stops growing.

### C9. What does the cursor's contact with the atlas render? (Addendum 303)

Not sent. What the note adds to the standing atlas verbatim, in our reading:

- a flat, procedural ground, which gains detail only where the cursor is;
- a notebook panel beside the cursor, one per contact, that keeps restructuring itself, with a history of the ones drawn;
- real web samples first, and generated notebooks only where there are none.

**One ruling is the user's:** 286 and A10 keep one finest level, with no patches swapped by the camera. Detail that rises
under the cursor is a second level, though the cursor calls it and not the camera. Does 303 replace that, or refine it?

**What we can test without the ruling:** how often a contact has a real sample near enough. Deciding number: the share of
hover points whose nearest stored chunk passes the low-support flag. Where it fails, a notebook would be generated, and
it must say so.

### C10. Which directions drive the model, and can one object hold the map, the alignment and the drives? (Addendum 304)

Prompts: `docs/consults/C10_driving_directions.md`, `docs/consults/C10_round2.md`. Numbers: `docs/ATLAS_EXPERIMENTS.md`, 2026-12-25.

- **Round 1, kept:** copies and same-page neighbours might inflate our scores (tested: they do not); measure influence with a
  Fisher matrix from pushes (done: 5.06 times random on unseen sentences); claim nothing about sound from 23 samples.
- **Round 1, dropped:** six errors, conceded in round 2. The sign-scrambled null is a rotation; permuting pages cannot change a map
  that uses no pages; a Fisher matrix has no negative eigenvalue; the whitened operator was inverted; UMAP can place new points;
  the overlap was not bounded by 1.
- **Round 2, kept as a test:** directions shared by a picture and the model's own description of it. Result: real against the
  shuffled arm (0.574 against 0.495), no better than the picture as it is (0.588). Not adopted.
- **Round 2, dropped:** its plant for G after a picture (shuffling the order of the pictures) cannot change G. Ours: two halves of the
  pictures, against random subspaces.
- **Verdict:** no single spectrum serves all three. One set of coordinates, read several ways.
- **Its remaining objection, which stands:** "a display convention, not a shared mechanism", until one alignment claim passes a
  yardstick strong enough to fail it.

### C11 to C13. The harness, 2026-12-27 (Addendum 321)

Asked: Opus 5.5, Gemini Neon, Hydrogen and Helium over ACP, and DeepSeek; then Neon and Hydrogen at their highest effort, three deep-research jobs each.

- **Deep research brief, version 4:** deciding questions first, two wordings each, evidence against its own answer, every number marked read, excerpt only or memory, design last.
  It worked as a form. **What failed:** agents over ACP can search but not open a page, so every number they gave is from a search excerpt. A number is used here only after the source is read.
- **C11, all agree:** link the comment's words to the page before the model writes; facts ("in li, a"), not a finished call, which a small model copies; what is to be typed is not looked for; menus come last; silent when a word is everywhere.
  **They were wrong** that unknown names cause the missing-attribute errors: in 19 of 21, `find` had found nothing.
- **C12, all agree:** a called notebook runs in a fresh copy that can be opened and stopped; its inputs are the plain values in its first cell; a cycle is refused. Past solutions of at most 5 lines, kept only after they worked, are the memory to try first.
  Tests of a cell that changes itself are locked away from it, and a person accepts.
- **C13, both agree:** results are compared task by task; "no difference found" is not "the same"; the sealed tasks are run once, for few questions. Worked out here: on 66 tasks a part that mends 10% and breaks none is seen 8 times in 10; one that mends 15% and breaks 3%, 6 or 7 times in 10.
  So the sealed run answers one question (everything together against soup alone); the parts switched off in turn are shown, and called undecided unless the gap is that large.
- **To do first, cheap:** a right answer is run again on a slightly changed page, to catch answers right by luck; a chooser's options read backwards; text written into the cache against the same text read afresh.
- **C13, DeepSeek:** kept: a test stays only if it alone catches a fault, or guards a fault we have had; five numbers for simplicity (kinds of extension, help shown against code written, interruptions a cell, steps outside the notebook, a person's
  edits before accepting), kept in the run's log and never shown in the notebook. Corrected the other two: the "deterministic" build option of llama.cpp is an open proposal, not in the program.
  Dropped: "reject an answer that changes when the page changes" is backwards; it must change with the page.
- **Done from this:** right answers tried again on thinned pages. Of 116, 34 could be told; 1 did not read the page.

### C14 to C16. Helpers, small coding models, tests: round 2, 2026-12-27 (Addendum 321)

**Asked in the wrong role (user, 2026-12-27):** the briefs made them reviewers of our results and forecasters of our scores, so each report opens by defending itself. The findings below stand as leads; the forecasts say nothing about the design.

Asked: Hydrogen and Neon at their highest effort, three briefs each, and DeepSeek. Each was given our result against their own advice (a comment's facts at the cursor: 106 right to 65), and asked to predict the code models before the scores were known.

- **C14 helpers, agreed:** facts stand in the output over the cell or at the hook, never as text at the cursor. To build: facts in the output, hooks on an argument that matches nothing, a call's second argument narrowed by its first, snaps, the value of the current line in grey.
  Not to build: lines over the cell (code lens), structure editors, next-edit prediction for a frozen 7B.
  Undo: a snap is a step of its own, the model's whole cell another; what the person changed or undid is not touched again.
  **They differ:** DeepSeek puts the facts in a variable first and the output last; and wants no helper to change a cell without a yes.
- **C15 models, agreed:** a code model as the writer; Qwen2.5-Coder 1.5B (base, about 0.9 GB, Apache 2.0, checked on Hugging Face) for filling in at the cursor; plain programs for repair and for judging an answer; no grammar-bound writing; the 3B's licence is for research only (checked).
- **C16 tests, agreed:** one wording cannot show a gain of 5 in 100: it takes about 520 tasks. With 251 tasks 6 to 11 wordings are needed (they differ), and the changes that leave the text above alone (snaps, hooks) need far fewer.
  The 66 sealed tasks show a gain of about 11 in 100 with 5 to 8 wordings, 15 to 17 with one. New: a useless line of the same length as the baseline of every change to the text; the 251 split by page, a rule written on four parts and tried on the fifth.
- **Wrong, checked:** DeepSeek takes the 42 answers moved by a useless line for the noise of every helper, and so calls the chooser's 10 unproved: task by task it is 10 to 0. Its table of tasks counts runs, not tasks (3 wordings: 398 tasks, not 1,195).
  Hydrogen quotes a study of 20 students reading code with an AI beside them (2611.12019) as evidence against code lenses; it is about neither. The `--deterministic` switch of llama.cpp is named again; it is not in the program.
- **DeepSeek, the same briefs in full:** it opened its sources, which the other two cannot. New from it: an instruct model fills in at the cursor badly (extra code in 48% of its failures, 10% for the base model; 2606.08676, not checked here), so a base model is needed there;
  about half of all suggestions are never looked at. Its example cells still ask for a class, which it had been told our pages do not keep.
- **How many tasks for a gain of 5 in 100, one wording:** Hydrogen 523, Neon says one wording can never do it, DeepSeek 249 to 469 by how many answers flip. With more wordings: 6 on 251 (Hydrogen), 9 to 11 on 251 (Neon), 4 on 500 (DeepSeek).
  Ours, before any of it: measure how far five harmless wordings move the 251, and take the number from that.
- **Predictions against the score** (Qwen2.5-Coder 7B, 4-bit; Mistral 90 and 106):

| | no outline | outline |
|---|---|---|
| **scored** | **113** | **122** |
| Neon | 114 | 138 |
| Hydrogen | 122 to 136 | 142 to 158 |
| DeepSeek, first chat | 146 | 161 |
| DeepSeek, second chat | 96 | 112 |

  All but one were too high, and one model gave 146 and 96 to the same question: a forecast from any of them is a guess. What they agree on is worth a test, no more.

### C17 to C19. Complete list of editor helpers, shortest library calls, harness parts for small models, 2026-12-28 (Addenda 326, 327)

The same three questions to three Hydrogen agents and to DeepSeek. Nearly every figure is from a search excerpt or a paper's
abstract page, not from a paper read whole: **leads, not evidence**. Nothing here is built before the user has chosen.

| Part of a harness | Reported effect, models of 7B or less | Said by |
|---|---|---|
| Only names that exist are offered while writing | compiles 22 to 25% more often at 1.1B and 2B (MGD, 2306.10763); picking a tool name +28.6 points at 7B, but -22.7 at 3B on another test (PA-Tool, 2510.07248) | both |
| A small model shortens the list before the choice | step success 17.5 to 41.5% at 250M (MindAct, 2306.06070) | Hydrogen |
| A decision model picks alone, with no "not sure" | -19 points against the writer alone; with a fitted threshold 91.5% against 82.0% (JevAgentHarness; the writer was a large model) | DeepSeek |
| Help text given up front, clean and short | +5 points on average, +10 in a terminal, at 3B (Meta-Tool); retrieved, noisy help: up to -52% (Gorilla) | both |
| The format forced on the whole answer | harm: 75 to 49% at 8B (2408.02442) | Hydrogen |
| The model shown its own failed code | harm below 7B: -6 to -7 points (Try Again) | DeepSeek |
| Cells that worked, kept as examples | disagree: +21.5 points on average (Meta-Tool, five examples), nothing (Try Again), both ways (Synapse) | both |
| Near misses put right after writing, by rule | nobody has measured it at 7B or less | both |
| Inlay hints, rename, code lens, semantic colours, postfix and live templates, inline values | nobody has measured them for a model | both |

**Library calls.** No benchmark says which web, model or vector-store calls a 2 to 4B model knows by heart. The wrong names come from
older versions and neighbours: `findAll`, `text=`, `class=`, `find_element_by_*`, `type()` for `fill()`, `append_text`, `collection.search`,
`ChatCompletion.create`. `domvec/cell_snaps.py` has the web ones among them already.

### C20 to C24. The snap space: calls of our own made from other calls, 2026-12-30 (Addendum 337)

Five DeepSeek agents, one question each, with the user's words whole: the moments of writing, calls made of calls, snapping as in CAD, names and
values, Python's own library. **Read at its source by me:** the four marked *read*; the rest are leads. Nothing is built before the user has chosen.

| Finding | Figure | Source |
|---|---|---|
| A toolset that only grows gets worse | success 42.7% with 200 skills, 35.9% with 2,000; looked after, 79.5 to 83.8% | SkillOps, 2605.13716, *read* |
| Kept small by dropping what nobody uses | 79 to 98% smaller, and more often right | TroVE, 2401.12869, *read* |
| More harness does not help a 4B model by itself | 44.7 to 45.3% whatever was added; calling tools by schema 6.7% | Growing Harness, 2609.26760, *read* |
| What a model needs for a call it has never seen | a usage example most; with the signature nearly all there is to gain; picked from a pool it does worse than given the one right call | NovelAPIBench, 2606.03657, *read* (abstract, version 2) |
| What people use of Python | os, sys, re lead in 129 projects; the 50 most used functions cover 20% of 240,000 Kaggle programs, 90,665 occur | Ito 2022; Ikegami 2021 |
| Counts per function of the standard library in notebooks | nobody has them | gap |
| Whether a borrowed name (as in pandas) or dots instead of nesting helps a small model | nobody has measured it | gap |

**Agreed by all five:** the least record of a call is its name, a comment of a few words, its blanks with their types, what it gives back, one example, how
often it was used, a version. In when it has run once and says what it does; out when its example fails or a name under it changed; always undoable.
**Not in our tools, and in CAD:** the reach of a snap is seen, one key lets it pass once, and a snap may stay as a tie that follows later changes.
