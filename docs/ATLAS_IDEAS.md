# Atlas ideas: how each one has moved

One heading per idea, so specgraph holds one node per idea, linked to the words it came from and to its evidence. Each says where it
stands, what it was before, and what would move it next. Numbers live in `docs/ATLAS_EXPERIMENTS.md`; only the user's words have authority.

**States:** Ruled (the user decided) · Holds (measured, with a planted arm) · Overturned (believed, then measured false) · Proposed (mine) ·
Open (not measured) · Parked. When an idea moves, change its state here and keep the old one under "Before".

## Idea: pictures and words share one space

**Holds**, 2026-12-25. PLUGIN_GOAL 292, PLUGIN_GOAL 305. A picture finds its page's words 0.833, the words around it 0.657, its caption 0.729 (chance
0.5; 997 pictures, 104 sites).
- **Before:** "they barely align at layer 16" (304, 0.603). Overturned: a food-heavy centre and single short sentences hid it.
- **Next:** nothing owed. Compare every method with `atlas/yardstick.py`, on the passage and caption questions.

## Idea: the bridge brings pictures and words together

**Holds for drawing, overturned for matching**, 2026-12-25. PLUGIN_GOAL 292, PLUGIN_GOAL 305. It costs 0.035 to 0.059 on every question; without it the
map splits into a picture island and a word island.
- **Before:** adopted as "best own-page lift, 0.201 against 0.085". That counted own-page items among all neighbours, which any mixing raises.
- **Rule of thumb:** bridge to draw, never to match.
- **Next:** nothing owed. `word_imagery` (A8) matches without it since 2026-12-25.

## Idea: the 3D map decides where, never what

**Holds**, 2026-12-25. PLUGIN_GOAL 304, A10, A22. The map keeps 0.29 to 0.35 of true neighbours, and tells a picture's words from its neighbour's
at chance (0.519). 256 coordinates keep 0.89 to 0.95.
- **Before:** the map was used for both. Tuning its placement (repulsion, offsets) gained at most 0.009: the limit is the map, not the placing.
- **Next:** read retrieval at the cursor from the coordinates.

## Idea: detail sharpens under the cursor, the same samples read finer

**Ruled yes, and built**, 2026-12-25; no person has confirmed it yet. PLUGIN_GOAL 298, PLUGIN_GOAL 303, PLUGIN_GOAL 305, A10, A13. 16, then 64, then 256 coordinates of the same
samples; nothing is swapped. What lights is the contact's own page 0.21, 0.27, 0.29 of the time (0.07 at random, planted 0.06). Check: ATLAS-CONTACT.
- **Before:** feared to be a second zoom level, against 286 and 298 g. The user ruled it is not. Its finest step was 128 until captions showed a
  loss of 0.050 there; 256 loses nothing that can be seen.
- **Next:** from far out, much of what clears is a word not drawn at that distance. Whether the contact may draw it is the user's: it would add to what is drawn.

## Idea: the cursor's contact renders a notebook, real samples first

**Ruled for mixed places, and built**, 2026-12-25; no person has confirmed it yet. PLUGIN_GOAL 303, PLUGIN_GOAL 306, A13. The unlike samples are shown side by side, nothing
generated. Check: ATLAS-MIXED. Of 3,236 drawn places, a real sample stands for 0.56, 0.12 have a lone sample with nothing to
check it by, and 0.33 are mixed: neighbours on the map that are unlike each other (planted: 0.01 stand).
- **Before:** "how often must a notebook be generated?" had no number (consult C9).
- **Next:** whether anything is ever generated there is the user's.

## Idea: a passage with no picture shows what its words look like

**Holds, repaired, and marked**, 2026-12-25. PLUGIN_GOAL 298, PLUGIN_GOAL 306, A8, A21. A picture of its own page beats another's 0.675 (0.603 with the bridge, planted 0.494).
- **Before:** the stand-ins were unmarked, counted as pictures, chosen through the bridge, and chosen from each other: one logo stood in 94 places.
- **Next:** nothing owed. The 692 stand-ins of the 1,254 drawn pictures carry a hatch, as the user ruled.

## Idea: the driving eigenvalues are the model's functional body

**Holds as influence, not as meaning**, 2026-12-25. PLUGIN_GOAL 303, PLUGIN_GOAL 304, A20. Pushing along the first eight moves the next word 5.1 times a random
push on unseen sentences. As a way to match pictures to words they are no better than the loudest directions.
- **Before:** expected to be the shared meaning as well. For one day also "at chance on passages": my error, they were read scaled.
- **Next:** more inputs before any direction is named.

## Idea: the same drives act after a picture as after words about it

**Holds, on 12 unseen pictures**, 2026-12-25. PLUGIN_GOAL 304. Drives learned from captions move the model after a picture 9.8 times a random push; those
learned from pictures, 9.2. Drives learned from plain sentences 3.6, and from the empty prompt 5.3.
- **Before:** pictures seemed to use the sentence drives little (0.1 to 0.4% of their variance). Variance does not show influence.
- **Next:** part of a drive is the prompt's form. Repeat over several forms, to separate form from content.

## Idea: the loudest directions carry the meaning

**Overturned**, 2026-12-25. PLUGIN_GOAL 304. The first three lose most on every question (0.078 to 0.188): style, such as logo or photo, heading or prose.
- **Before:** the usual reading of an eigenvalue. A correction to my own correction: they are weak, not at chance (0.652 on pages).

## Idea: learn an alignment between pictures and words

**Not adopted**, 2026-12-25. PLUGIN_GOAL 292. Neither directions learned from page pairs nor from the model's own descriptions beat the plain reading.
- **Before:** whitening and rotation fitted 24 pages and scored chance on held-out ones.
- **Next:** try again only with far more pages than 201.

## Idea: a sentence is matched with its passage

**Proposed**, 2026-12-25. PLUGIN_GOAL 292, PLUGIN_GOAL 296. Half the sentence's reading and half its passage's gains 0.060 on pages and 0.048 on passages,
and every sentence stays a sample.
- **Before:** paragraphs were found better than sentences on 2026-12-13, and the live atlas still reads lone sentences.
- **Cost:** used on the map it would clump a passage's sentences (0.18 to 0.71 alike). For matching only.

## Idea: a fixed set of directions streams better than a fixed map

**Holds**, 2026-12-25. PLUGIN_GOAL 299, PLUGIN_GOAL 304, A22. A topic never seen loses about 5% of its true neighbours in fixed directions, about 25% on the map.
- **Before:** the map had to be fitted again for every new topic.
- **Next:** wire retrieval to the directions; refit the map only when many new samples have low support.

## Idea: where two readouts do and do not overlap

**Open**. PLUGIN_GOAL 304. The "surface integral" of the note: how much of a place is spoken for by pictures, by words, and by both.
- **Before:** defined, not run. The mixed places of the contact test are where to look first.
- **Next:** at each drawn place, compare the density of the two kinds with their labels shuffled.

## Idea: generate only between real samples, at any scale, without loss

**Open**. PLUGIN_GOAL 296, PLUGIN_GOAL 303, PLUGIN_GOAL 304, A21. An interpolant is a new, marked thing that names its parents; no original is edited.
- **Before:** tessellated tiles, then splats, then the gridless field. Dreams are parked (A20).
- **Next:** waits on the notebook at the cursor, which decides where anything must be generated.

## Idea: sound belongs in the same atlas

**Open: too few samples**. PLUGIN_GOAL 284, PLUGIN_GOAL 304. 23 sounds support no claim of any kind.
- **Next:** none until more sounds are captured by ordinary browsing.

## Idea: materials, textures and sound spectra are the atlas

**Ruled no**, 2026-12-12. They are dimensions of the UMAP projector, a separate line of work from the activation atlas.

## Idea: steer or dream from a place in the atlas

**Parked**. A20, PLUGIN_GOAL 298 f, PLUGIN_GOAL 298 i. Measuring what a push does is allowed; nothing in the app steers.
