# How the atlas progression is made

The product is `docs/ATLAS_PROGRESSION.md`: every big idea about the activation atlas that came up anywhere in our history, in the order
it came up, what led from each to the next, and what happened when it met practice. This file is the procedure. The code is
`specgraph/specgraph/ideas.py`; its data is `specgraph/store/ideas/`.

## The task, defined

- **An idea** is a claim about what an activation atlas is, shows, is made from, is organised by, or is for, which some source argued, tried, found
  in the field, or replaced. A bug, a setting, a check, a screen fix or a file is not an idea.
- **A step** joins two ideas and carries a cause: a result, a failure, a rejection, an outside finding, or a combination. "Came later" is not a cause.
- **What happened** is one of: held, failed, replaced, set aside, never tried, open (begun or raised, and not settled). Untried ideas count in full.
- **In scope:** every source that touches the atlas, whichever model wrote it, however old.
- **Out of scope:** code, technical settings, requirement numbers, restating the user's requests.

## The sources

Claude transcripts (user and model turns), Gemini sessions run through `agy` over ACP (their JSONL logs), DeepSeek chats (what was sent and what
came back), the first chat with gpt-oss with the draft package and prototype made from it, the atlas project's own notes, domvec's atlas research docs, commit messages. Older projects are searched for the idea's ancestors.

## The procedure

1. **corpus:** cut every source into dated passages; keep those about the atlas; drop repeats, keeping the earliest.
2. **groups:** embed the passages and group them by meaning, blind to any list of ideas. Each group has a first date and its sources.
3. **read:** go through the passages oldest first, in periods. After each period write the ideas of that period to the registry before reading the next.
4. **registry:** each idea: name, first date, who raised it, what it claims, what it came from and why, what happened, what it led to, passages as evidence.
5. **check:** fails when an idea has no evidence, a step has no cause, a parent is younger than its child, or a group of passages belongs to no idea and
   has not been set aside with a reason. The register is `specgraph/specgraph/ideas_atlas.py`. Ideas met in the field and not tried stand in a list of their own, without parents.
6. **far:** list the passages least like any registered idea and read them. Groups cannot show an idea that never formed one: this step found two.
7. **write:** the report follows the registry's order. The check runs on the report too: every idea in the registry is in its text, the closing table not counted.
   Then the claims least sure are read again in their sources; that corrected five.

## Objections to this plan, and what changed

- **"How would you know an idea is missing?"** A list drawn from memory cannot show its own gaps. So the groups are made first and blind, and each must be
  claimed or set aside by name. Planted arm: take one idea out of the registry; its groups must come back unclaimed.
- **"Hindsight will bend everything toward the newest design."** So the reading is oldest first with the registry written per period, and the recent note on the
  cursor's contact enters as one idea at its own date, not as the destination.
- **"Your own summaries will be the source."** `ATLAS_IDEAS.md`, compaction summaries and the ledger are not evidence. A user turn, a model's original
  answer, or a recorded result is.
- **"Clocks differ."** Commits carried local time and transcripts UTC, which put some answers before their questions. All are compared on the reader's own clock;
  a note that gives only a day counts as the end of that day.
- **"The word is shared."** One private project uses "atlas" for something else. It is excluded at the reader.
- **"File dates lie."** Several notes were written in one evening. The order comes from transcript timestamps; a note's date is only its latest possible one.
- **"Causes are easy to invent."** A step's cause has to be stated in a passage dated between the two ideas. Where no source states it, the report says
  the link is my reading.
- **"Similar words are not the same idea."** Groups only point. Merging and splitting is done by reading.
