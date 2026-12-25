We ran your experiments 1 and 3 and checked your derivations. Some of your answer was right, some was wrong. Address each point; do not repeat your first answer.

## Corrections to your answer (say "agreed", or show our error)

E1. You said the sign-scrambled null "destroys within-modality covariance" and asked for a rotation instead. It replaces C by S C S with S a diagonal of plus and minus ones. S is orthogonal, so this IS a rotation: the spectrum and the whole within-modality structure are kept exactly, and each dimension keeps its variance. It is stricter than a random rotation, which would score only k/2048. So M3's refutation stands.
E2. Your null for the overlap map permutes page labels. O(u) is built from the two densities, which never use pages, so it cannot change under that permutation. The labels to permute are the modality labels, or the picture cloud must be rotated.
E3. Your counterexample uses A = [[0,1],[1,0]], which has eigenvalue -1. A Fisher matrix is positive semidefinite, so it cannot occur. (A = [[1, 0.5],[0.5, 1]] makes your point.)
E4. Your operator is inverted. In whitened coordinates y = S^(-1/2) x, the Fisher metric becomes S^(1/2) A S^(1/2), not S^(-1/2) A S^(-1/2). Yours ranks influence per unit of variance, which rewards directions that hardly ever vary.
E5. UMAP does have an out-of-sample transform; ours places a new sample in 1 to 20 ms with the old points fixed. The modes were chosen without any page label, so M4's top 3 is not an in-sample selection on pages.
E6. Your O(u) is a harmonic mean of two densities. It is not bounded by 1 unless they are normalised first.

## New measurements

N1. Copies and page leakage (your experiment 1). Copies removed and same-page neighbours struck from both lists, recall@15 at 128 modes: text 0.793 to 0.780, pictures 0.901 to 0.904. The drawn 3D map: text 0.286 to 0.232, pictures 0.346 to 0.323. Not inflated.
N2. Pictures' effective rank with one picture per page: 14 (118 pages); text with one sentence per page: 31 (64 pages). We cannot balance food: no other topic has enough pictures.
N3. Driving directions (your experiment 3, with full probing instead of 20 probes). 128 modes, both signs, 24 sentences from 24 different pages, push of length 1 at layer 16 on every token (an ordinary token there has length about 8), top 4,000 next tokens. 6,144 passes in 108 s. G is the pulled-back Fisher matrix.
   - Linear: at half the step the trace of G changes by 3%; the top-10 subspace agrees 0.87. On the CPU backend a push under 0.5 was visibly noisy.
   - Stable: top-10 subspaces of two halves of 12 sentences agree 0.53; chance is 0.08.
   - Spread: top 1 holds 5% of the influence, top 10 35%, top 30 64%.
   - HELD OUT, 16 sentences from other pages, equal length pushes, KL against a random direction: driving 1-8 5.06 times (16 of 16 sentences); loudest modes 1-8 1.26 times; modes 57-64 1.04; least driving 8 0.32; planted G with its modes shuffled 1.02.
   - Rank correlation of a mode's influence with its variance: 0.51.
N4. At natural size (one ordinary fluctuation, the operator S^(1/2) G S^(1/2)): its top 8 move the output 6.0 times a random fluctuation, the loudest modes 5.5 times, the planted G 5.2 times. So at natural size nearly all the lead comes from variance, and G adds little. Effective rank of this operator 11.5; top 10 hold 70%.
N5. What the driving directions make likelier (first eight, positive against negative): question and instruction openers (How, Start, Use, Why) against running narrative (the, seventeenth, excavated); people and address (you, we, people) against titles and stages; plural headings (Others, Ways, Examples) against the, this, his; institutions (networks, markets, organizations) against chat replies (You, Yeah, Thank); who and whoever against section titles; caption words (Photo, Story, Video) against connectives; sentence openers against line breaks; media (audio, screens, clips, photos) against word fragments.
N6. Meaning across modalities (page AUC as before): all 128 modes 0.603; the 32 driving directions 0.554, worse by 0.049, interval [-0.098, -0.001]; the 32 loudest 0.591; the 32 LEAST driving 0.580, not distinguishable from all 128.
N7. Along the first 8 driving directions the text has 1.1 to 2.3% of its variance each, the pictures 0.1 to 0.4%: pictures hardly use the directions that decide the next word after a sentence. G was measured on sentences only.

So three things we hoped were one look like three: what varies most, what drives the next word, and what a picture shares with its page's text.

## What to deliver (1,500 to 2,500 words, these headings)

**1. Corrections.** E1 to E6, one line each.
**2. Reading of N3 to N7.** What do the driving directions represent: discourse type, or the output layer's own geometry seen from layer 16? Give the cheapest test that tells these apart. Is N7 a fact about pictures or an artefact of measuring G on sentences only? Say what G measured after a picture should show under each answer.
**3. The object, second version.** One space of 128 coordinates with TWO metrics on it (S, what varies; G, what drives) and one map. State what each of these reads from it: position, size or emphasis of a sample, retrieval, overlap of two readouts, detail at the cursor. If a third ingredient is needed for meaning shared across modalities, name it and say how to estimate it from about 1,500 pictures that the same model can also describe in 24 tokens (465 ms a picture), without paired-page labels.
**4. G as a field.** G depends on the context. Propose how to estimate a local G(u) over the map from few passes (we can afford about 60 passes a second in the background), how to share strength between neighbours, and what a reader would SEE change across the map. What would make this pointless?
**5. The cursor's notebook.** Which quantities, already computed, decide its content, order and how much detail to show, so that it restructures as the cursor moves and stays honest about real against generated? Give pseudocode of 20 lines or fewer.
**6. Three next experiments** on this machine, each under 2 hours: procedure, planted arm, kill number. Not ones we have already run.
**7. What you would now retract** from your first answer, and your one strongest remaining objection.

Mark guesses GUESS. No praise, no summary.
