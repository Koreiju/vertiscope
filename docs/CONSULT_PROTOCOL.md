# Consult protocol: open questions, one chat each

Serves PLUGIN_GOAL Addendum 300 a. DeepSeek is asked; its answers are advice, never evidence. No project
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
- **Next question:** how often is the right name in the suggested set at all?
