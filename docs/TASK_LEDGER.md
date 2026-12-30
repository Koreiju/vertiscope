# Task ledger

## Goal (324, set 2026-12-27; a box is ticked when it was seen working in the running plugin, with its test)

- [ ] 1 fences are the tools: code, browser, chat, search and decision cells, one way, 5 lines at most
- [ ] 2 writing: the small model writes in a cell, JEV picks at every choice, the writing goes on
- [ ] 3 helpers: one list for person and model, grey text, siblings, first choice narrows the second, help() and bare names
- [ ] 4 snapping after writing, each change listed and undone by itself
- [ ] 5 web tools: pages as Python objects, traced to the shadow DOM, named browsers, world and ego search
- [ ] 6 models as tools, in a cell and in code; a model writes a tool that another cell uses
- [ ] 7 linked notebooks, retriggers; Journals and Publications, and a model notebook, start to end
- [ ] 8 what the person sees: output window, live browser cell, play, pause, stop; no clutter
- [ ] 9 tests: units both sides with planted faults, chains, fused against each part, live on a 2D card and in a tab
- [ ] end: summary in chat, touched tests pass, GPU memory freed

## Open now (2026-12-25)

| # | asked | state |
|---|---|---|
| 1 | "rerun the older failing live checks" | PARKED by the user's "focusing almost exclusively on researching with specgraph ... rather than running heavy tests in the domvec". 57 rechecked: 9 now pass, 48 fail, 113 not reached |
| 2 | 304: atlas findings, surprises, next steps, headway on the note | measured: `docs/ATLAS_EXPERIMENTS.md` 2026-12-25; three claims overturned by 305. All of its next steps are measured; what remains is wiring, on the user's word |
| 3 | battery use of specgraph, as rules, memories and docs; improve its harness | done; standing rule |
| 4 | "from specgraph in the plugin itself, so i can see you work" (refines 3) | done: specgraph 8d4c3bc; standing rule |
| 5 | DeepSeek: deeper templates that use its long answers | dossier v3; C10 closed after 2 rounds |
| 6 | "tracking all of my prompts at the same time" | this table; standing rule |
| 7 | research with specgraph first, no heavy domvec tests | in force |
| 8 | detail under the cursor: "yes, same samples read finer" (305) | BUILT, live check `ATLAS-CONTACT` passes with two planted arms; waits for the user to see it. Open: may a contact also draw the words that belong but are not drawn at that distance? |
| 9 | "build the stronger picture-to-text test" (305) | done: `atlas/yardstick.py`, 997 pictures, 104 sites; page 0.833, passage 0.657, caption 0.729 (chance 0.5) |
| 10 | "please continue" (305 next steps 1 and 2) | done: `atlas/yardstick_live.py`. The bridge costs match (-0.035 to -0.059) but the map needs it; a sentence matched with its passage gains 0.05 to 0.06. `word_imagery` now matches without the bridge and only among real pictures (0.603 to 0.675). Steps 3 and 4 done too: `influence_pictures.py`, `contact.py` |
| 11 | "making the most of the tools we've built for specgraph ... organizing the progression of ideas" (305 a) | `docs/ATLAS_IDEAS.md`: 17 ideas, one node each; standing: update it with every finding |
| 12 | "mark the stand-ins" (306) | BUILT: a hatch, in the field and on the node previews; waits for the user to see it |
| 13 | "show unlike samples side by side" (306) | BUILT, live check `ATLAS-MIXED` passes with its planted arm; waits for the user to see it |
| 14 | the pit-stop (307): the full progression of every atlas idea, from all transcripts, Gemini work and DeepSeek chats; intent evaluated at the very end; no atlas work | done: `docs/ATLAS_PROGRESSION.md`, 138 ideas (95 in the line, 43 from the field), checked against 140 blind groups. Waits for the user's reading and three rulings at its end |
| 15 | "fully elucidate the intended design of our _real_ activation atlas idea" (308) | written: `docs/ATLAS_REAL_DESIGN.md`; design only, no build. All four decided (309) |
| 16 | the founding document of the activation volume, standing alone, from the user's words (309); then the course of the inaugural research, discussed in chat; algorithms later | document written: `docs/ACTIVATION_VOLUME.md`. Research course and algorithms: in chat, no further documents |
| 17 | a novel algorithm architecture, from how small-model activations influence outputs (310) | in chat; first measurement proposed, waits for the user's word |
| 18 | our predecessors' work first, researched through domvec's own notebooks, browser and small-model agents, seen in the 3D projector; start with a few basic notebooks (311) | continues as 19 to 25 |
| 19 | "Journals and Publications": open one new notebook, title and blurb only; then plan in chat how to find and collect the sources (312) | first two cells in and run: 8 results in page order (DOAJ first), JEV keeps 6 and drops an article and a publisher's own list. Next: open the kept pages, gather the journals; waits for the user's word |
| 20 | the chat model "needs an oil change ... stopped providing outputs ... promptly" (312) | fixed: a cell's `model.load("chat")` now uses the chat cell's copy; 15-19 s before, 5.1 s cold and 1.1 s after. `world.links` reads every link on a line and takes `offsite=True`. Not committed |
| 21 | install a quantized JEV model end to end from a notebook, as a new user; its card opens as a notebook; a standard form for downloads (312) | planned in chat; not started |
| 22 | JEV chooses web navigation actions; how suggestions help it (312) | after 21 |
| 23 | suggestions purely as infilling and correcting while typing, "snapping", the same for people and models (312) | design in chat, after 21 |
| 24 | a decision fence in the notebook, with a code-tool parallel (312) | design in chat, after 21 |
| 25 | one set of calls, 5 lines at most, over web, chunks, database and notebooks; linked notebooks proved with these two (312) | begun (312 c): search results, links, pages and notebooks are read with the same soup, seen live. Writing to a notebook and saved-page searches: done (rows 27, 28). Not committed |
| 26 | 312 d: outputs in a scrollable window (expand, minimize, hide) | built, checked live in the tab, reading view and on a 2D card; waits for the user to look |
| 27 | 312 d: soup writes to a notebook (append, replace_with, decompose) | built, tested and used from a cell live |
| 28 | 312 d: `world.search` / `ego.search` return page elements | built, tested and used from a cell live; `search()` and `Database.search` keep the plain rows |
| 29 | 312 d: the browser under a cell follows its code live | built, checked live; a note that is not on screen uses the browser last used, as before |
| 30 | 312 d: graph starts with sound off, umap, chunks, panels: fly-to | built, checked after a reload |
| 31 | 312 e: printing or ending a cell in soup shows its markdown; rows of soup show as a table | built, tested, seen live; `append`/`replace_with`/`decompose` removed (315) |
| 32 | 312 e: named browsers (`doaj = web.browser(url)`), found from any cell, with suggestions | built, seen live in a tab, on a 2D card and out of sight; waits for the user to look |
| 33 | 312 e: the journal index in `research/Journals and Publications.md` | done: 31 venues named by both Google Scholar's 100 most cited and Wikipedia's lists; waits for the user to look |
| 34 | 312 e, 313: `world.search` ranking | built, tested on menu-heavy and other sites, live check G-294 passes (PLUGIN_GOAL 313) |
| 35 | The store crashed after a forced sidecar restart (2026-12-26) | rebuilt from a verified copy, no crash since; `graph.kuzu.orig-20261226` deleted (315) |
| 36 | 314: lag, interruptions and misplaced previews in the 3D graph and from the browser | six causes fixed, live check PREVIEW-BY-NODE passes; the half-second stalls are not explained yet; waits for the user to use it |
| 37 | 314: observe while the user uses the plugin, as a hook | built: the plugin notes the faults, the hook and a watch hand them over; waits for real use |
| 38 | 316 (1): the index read from another notebook | done, proved from a second notebook |
| 39 | 316 (2): five names shown (Vault is ego's notes), old ones kept working | done, live |
| 40 | 316 (3): the journals cells and the system prompt in plain short lines | done, run live from the top |
| 41 | 316 (4): the small chat model writes the cells; count what works the first time | open |
| 43 | 317: different designs of the soup library, tested on the same tasks with the small models and JEV (takes in row 41) | the control is scored; "yes, build those four and run the same 123 tasks" (2026-12-27): built and scored: no overall gain (Mistral 34 = 34, 38 = 38; LFM 9 to 5; JEV 121 to 117), better at acting and tables, worse at reading. "yes, fix the notes and accept Mistral's natural guesses" (2026-12-27): done, with 66 later tasks: guesses win 19 cells and lose none, 7 on the later tasks; the notes tie; one of four tries is right on 112 of 189, the best single way on 64. "yes, build the JEV step and score it on the same tasks" (2026-12-27): done: JEV's pick is right on 102 of 189 (first that runs 87, best single way 64, ceiling 112). "yes, build the second try and test it on new tasks" (2026-12-27): done on 62 new tasks: the second try adds 1; JEV's pick 30, the first that runs 30, what most do 33, ceiling 40. Next, on the user's word: better first cells (tables first), or a simple rule in place of JEV; not yet seen in Obsidian |
| 44 | 317: propose syntaxes for page, chunk, chained navigation and precise interaction FIRST; then at least 100 tasks on Mistral 2B, LFM 2B and JEV | soup alone first, as the control ("we will first fix a control point"); done 2026-12-26: Mistral 29 and 36 of 123, LFM 2 and 4, JEV picks 121 of 123. Next: propose the syntaxes, each answering a failure |
| 45 | found 2026-12-26: on ICLR's Wikipedia page our soup mixes the sidebar's cells into the conference table's rows; on the museum page (caring-textiles) headings and paragraphs come out of page order | page order: done (328). A step's number counts per tag, so all boxes came before all headings. Order is now taken from the numbers, from what follows what inside one stored piece, and, where both leave it open, from the order the scan stored them (`address.page_order`, planted in `tests/test_soup_tree.py`). Against seven pages' own HTML: 42 of 3,470 neighbours wrong before, 10 now. Same order for the chat's page text and merged pieces. The graph's placement code still sorts by address as text: left, it would move nodes. ICLR's sidebar cells in the conference table: open |
| 42 | 316 (5): the JEV install notebook (rows 21 to 24) | after 41 |
| 46 | 318: single pass, no retries, no JEV for code; context, library designs and "snapping" as the harness | answered in chat 2026-12-27; takes over the "next" of row 43; the design goes on in 47 |
| 47 | 319: the full space of code snaps and IDE helpers; the shapes of a web code tool | listed in chat 2026-12-27 (26 helpers, 16 styles), ruled on in 320 |
| 48 | 320: one fused harness: the model writes, a hook fires where suggestions exist, JEV chooses, snaps fix, the changed text goes back into the model's cache; styles 11 to 13 out, 5 to 10, 14 to 16 in | open |
| 49 | 321: strong agy models (ACP) and DeepSeek asked about the web code tool, then five-line tasks and chained notebooks, then unit and integration tests; Hydrogen and Neon agents do deep research on each | 6 reviews of the web tool and 4 of notebooks read; 6 deep reports running; the one step all agree on (a comment's words shown where they stand) is built, its score is queued |
| 50 | 321: commit and push; the README tells how the web tools serve as a backend | done: pushed 2026-12-27 |
| 51 | 322: a specialized model for each job, chained with the code tools; world models listed as candidates | answered in chat; nothing downloaded. (1) code models against Mistral: queued behind the running scores. (2) mystery buttons counted: about 55 of 1,611 (322 in PLUGIN_GOAL), so WebWorld is skipped (user, 2026-12-27: "skip WebWorld, compare the code models against Mistral when they finish") |
| 52 | 321: "a much larger perspective on our plans for our own harness coding and tasks for our research agents" | corrected by the user: focus on auto-suggest, IDE helpers and snaps, specialized (coding) models, their unit and integration tests, and how models, helpers and people share one notebook; research agents are ACP and DeepSeek, used by the assistant; the small models in cells are separate. Second round (helpers, coding models, tests) sent to Hydrogen, Neon and DeepSeek; compared in `docs/CONSULT_PROTOCOL.md` C14 to C16 |
| 53 | 321: the code models graded, then the corrected hint test, then five harmless wordings; the no-match hook meanwhile | code models graded again (Mistral 116, Qwen 125, DeepSeek-Coder 135 of 251 with the outline and closest word); hint test done (Mistral, outline, right of 251, no chooser / closest word): no facts 108 / 116, the comment's words with where they stand, shown in the output over the cell 123 / 127, true facts about something else 99 / 105 (own facts against others' p .002 / .006; against no facts p .044 / .17; one wording, one run); hook not built yet: first a fault of ours, a table's value cell is called a heading (`th`), so a right search finds nothing |
| 54 | 321: the agents are research agents, not reviewers | role corrected in CONSULT_PROTOCOL (brief version 5); they can search but not open a page, which is still to be given to them; new research waits for the user's word |
| 55 | 323: "add the startup hook and put the notebook first in CLAUDE.md" | done: the long prompts come back whole after a summary; still to be seen at the next real one. Next, with the user: the harness message (320), line by line |
| 56 | 324: the fused harness in the running plugin, items 1 to 9 (replaces the goal of 320) | open: a small working version of every item first |
| 57 | "ensure ... all these 'running' things are present, reflective, and complete in their designs end-to-end with our domvec plugin" | standing rule for 324: nothing counts while it runs only in the test bench; each piece goes sidecar, plugin, cell, and an MCP call that drives and shows it ("... with your mcp"). Proven in the *actual* notebook, and only in the journals and the model-sourcing notebooks: no pointless notebooks or helper features; "write more notebooks" that prove features on practical tasks for the atlas research |
| 58 | "ensure the goal hook re-prompts you, or otherwise set a smaller re-try hook ... after compaction as well" | built: `.claude/hooks/goal.mjs`; first real run after a summary still to be seen |
| 59 | "see the chat agent be able to autonomously generate some of the code-as-tool examples" | open: a chat cell writes cells with `cell_writer`, runs them, reads the output, in the journals and atlas notebooks |
| 60 | "loose on the 5-line only constraint, but update the system prompt heavily, as well as ego.md" | prompt rewritten (`domvec/ego_prompt.md`), ego.md no longer filled with the app's own notebooks; to be seen live |
| 61 | "design philosophy iterations of my own base prompts, feedback from your own responses and examples ... domain-exper focused" | the three Hydrogen research agents start on it on the side; findings told in chat |
| 62 | 324 b, layer 1: the harness (autoregression, hooks, snaps, what is shown) holds for any library, tool, task and topic | in work: helpers answered for web objects only |
| 63 | 324 b, layer 2: each notebook cell as a question to the chat, which writes its cells through the same harness; app use traced | in work: starts with the atlas notebook |
| 64 | 324 b: DeepSeek and ACP at full throttle on extensions, design readings, joining design to system; between the user and me, not in the plugin | next, beside 62 and 63 |
| 65 | 324 c: agents' suggestions are judged by the user and me first, in 5 to 20 questions posed with the question tool, before anything is built from them | standing rule; first pit-stop: the three design readings of 2026-12-27 |
| 66 | 324 c, d: evaluations on small samples: the notebooks' own cells, each a question to the chat, one pass | built: `analytics/notebook_cells.py`, 25 cells of 5 notebooks, each test accepts its real cell; a judged cell writes no note. One pass each on the same code, alone / with snaps and JEV: Mistral 7B 7 / 9, Granite-4.2-3B 9 / 9, Qwen3.5-4B 12 / 12 (shaped on these cells, so upper bounds; with the question taken away 4 to 5 of Mistral's came out right). Grows with our own notebooks |
| 67 | 324 d: snapping as one feature at three sizes (name, line, cell): Tab with up and down, a quick hook on the writing model by where the cursor stands, both fused; for person and model | built: Tab takes the name, Tab again the rest of the line, a third Tab has the cell written; up and down go through the list; live check NEAR on a card and a tab |
| 68 | 324 d: no cell button in sight, all still there; a cell plays when its fence closes; hooks pause, tracebacks stop | built: a typed cell plays once when it is left (G-419 counts it; it ran twice before 2026-12-28), a traceback stops the notebook and play goes on there |
| 69 | 324 d: a browser cell holds its trace as code; acts always, everything else with a record button; erase, undo | built: each press, field and submit is a line of code in that browser's fence, so the note's undo covers it; a cross erases a line; the record button adds pages opened and words marked; a run keeps the trace: live check TRACE on a tab and a 2D card with real pointer and key input |
| 70 | 324 d: a stopped cell: plain words, then a pick from what exists | the words are built for a name that is not there yet (which cell makes it, and that it has not run); the pick stands under the stopped line, one press or Tab, and the cell plays again: live check STOPPED on a tab and a 2D card |
| 71 | 324 d, e: one name twice: a linter standard, no silent overrides, duplicates named in tracebacks | decided in 324 e: rows 72 to 75 |
| 72 | 324 e: the chat's names are private to its question: they override locally and inherit what the notebook has | built: `tests/test_names.py`; seen in the atlas notebook, the chat's `papers` held only its own finds |
| 73 | 324 e: a changed name runs again only the cells below that read it, never one above; each notebook its own names, another is called by title | built and seen: live checks G-380, G-451, G-463, G-428 |
| 74 | 324 e: the live linter: a standard engine joined with established permissive Python and editor tools, as assists and hooks for person and model | built for the person: Pyflakes (MIT, in the sidecar, 1 to 8 ms a notebook) joined with "a name means what a cell above made": live check LINT on a tab and a 2D card; the eight real notebooks come out clean; for the model the same faults are met by its hooks and snaps |
| 75 | 324 e: a small code model at the cursor: download approved (0.99 GB), grey text always and as fast as it can, tested against the plain lists | kept: names after a dot right 40 of 63 (the plain list's first: 4 of 38), the rest of a begun line 11 of 74, a whole line from nothing 10 of 94; 0.12 s; `analytics/at_cursor.py` |
| 76 | 324 e: a trace played again stops and picks; JEV's pick, the person's pick and every helper stay in the code as ghost text; no secrets or autofill kept | built: the trace says which one was pressed (`site.click("Keep", 2)`), a cell with that line presses it again, a number that is gone stops with a pick, JEV's first; check TRACE. Open: JEV going on by itself in a cell a model wrote |
| 77 | 324 f: one browser per name in a notebook, placed directly below the active cell (running, else cursor), no sliding; one line with its page stays behind | built and seen on a tab and a 2D card: live check PLACE, planted copies caught |
| 78 | 324 f: the same move for every interface a cell calls (chat, model, a called notebook or tool), code cells never move | built for a called notebook (scrolled to what is read from it) and a model (what it is asked, what it says, live), on a tab and a 2D card: live check CALLED; a chat fence is still to come |
| 79 | goal 6: a model writes a tool in a cell and another cell uses it | seen in `research/papers to read`: a wish gives a function, the next cell calls it; one pass right 12 of 20 (`analytics/tool_wishes.py`; null arm 3); a wrong one is mended by hand and the cells below follow in 0.7 s |
| 80 | goal 7: the model notebook | seen: `research/a small code model` finds it on the web, reads its page, writes `research/models/Qwen2.5 Coder` with its card and runs its example, 22 s |
| 81 | page map: parts of one parent split over two chunks come in the order of their tag names, so `section(...)` can take a line of the next section (huggingface, `KeyError` under Introduction) | open; the store keeps no order between chunks |
| 82 | 324 g: DeepSeek and the six agy agents on the allotted research tasks | done: three subjects (web: how a small model comes to use a library it never saw; flows: from a question to a chain of cells; tests: measuring on the notebooks' own cells), each to Hydrogen, Neon and DeepSeek; eight questions put to the user and answered. On tests all three say: no public set has live pages judged by equal answers; benchmark comments are written by someone who saw the answer, which helps the model; most stops are names lost from the cells above |
| 83 | 324 g: the five names as grey text in an empty cell | built: six lines, gone at the first key; seen on a card and in a tab (check NEAR) |
| 84 | 324 g: known-library calls changed to ours, listed, undone one by one; `jev` or `chat` loaded when used | built: `ours` in `cell_snaps.py`, one listed change, undone by itself; `jev` and `chat` loaded when used; lists for `model.load("` and `ego.open("` |
| 85 | 324 g: a chain waits after each cell (Tab next, Escape answer) and at a miss with a pick; a changed cell rewrites what follows; a line typed below is read next | built: `goOn` in `chatcell.ts`; seen on a card and in a tab (check CHAIN): Tab, Escape, a changed cell, a changed comment, a line typed in the chat cell and one typed in the note |
| 86 | 324 g: a chat's cell that ran clean becomes an example later cells are written from | built: kept by itself in `ego.md` under `## Cells that worked`, 40 at most; the two nearest by their comments stand before the notebook the writer reads; seen kept (check CHAIN). Whether it helps: arm `--worked` |
| 87 | the user's pasted report, 2026-12-28: small models up to 7B, their harnesses and limits | read and put to the user; answers in 324 h, rows 88 to 90 |
| 88 | 324 h: a name renamed in one cell is offered in grey at its later uses, Tab for each; no model | built: `renamed.ts`, uses from `dataflow.uses`; seen on a card and in a tab (check RENAMED). Not covered: `a, b = ...`, `for x in`, and other notebooks that read the name |
| 89 | 324 h: a Q8 file of Qwen2.5-Coder 1.5B for the grey text at the cursor | downloaded and tried on 211 places of our notebooks: 48 right against 44 with the file in use, and slower. Too close to call: the file in use stays |
| 90 | 324 h: Qwen3.5-4B and Granite-4.2-3B as writers on the 25 cells, one pass each | Qwen 12 of 25, Mistral 7 to 9, Granite 9. "Qwen writes, Mistral talks" was tried: every change of model filled the graphics memory (0 MB free) and froze the app 3 to 7 s. The user, shown that: "Qwen does both". Built: the chat check takes 65 s (was 150 to 200) and loads once. Granite and the Q8 cursor file stay on disk, unused |
| 91 | found in the runs of 324 h: another notebook's names were never offered after `ego.open("Title").`; a wrong key in `[row["..."] for row in rows]` was not picked from; `jev.decide` could not read a table's row; `ego.pages()` took 2 to 5 s | built, each with its test: names and keys are offered to person and model and picked from, a row is read, the list takes 0.2 s |
| 92 | the strip of counts under a browser | gone: a scan's figures live in the corner box only; a word to the person floats over the page for 8 s. Check PLACE |
| 93 | 325: "we need our ego projector and nodes to be identically advanced" | built: the ego's notes are fitted as the world's chunks are (place, colour, material, spectrum), stand where the fit says, and are drawn by the world's own shaders. The sidecar forgot the ego's notes at every restart: kept now. Check EGOLOOK |
| 94 | 325: "did we make any headway on that?" (PBR, textures) | answered: roughness, metalness and iridescence are fitted for every chunk, but showed only while a search lit the scene; they show always now. The colours read white because a value was drawn as a lightness: fixed. The spectrum is still only heard, never drawn as a texture: waits for the user |
| 95 | 325: "drifting effects broke" | the drift turned about the world's vertical, so a view from above stood still; it turns about the camera's own up now. Check DRIFT-ABOVE |
| 96 | 325: "significant lag happening on a simple search scan" | the scan of "witchfire" went past 1,700 results; at that size each 16 added cost a 10 s drawing of the whole list (71% of it two scans that grew with the square of the page), and the store's process crashed once in the middle. The drawing now costs what was added (`tests/test_long_list_capture.py`, text unchanged). To be measured live. The crash (Kuzu, 34 so far) is open |
| 97 | 325: "the cursor returns repeatedly to the search bar" | fixed and seen live (G-256): after leaving the field it is given back 0 times; the old way, planted, 3 times. Waits for the user |
| 98 | 326: "light up the glow effect back to its original luminosity" | done: glows add their light as before (EGOLOOK, live). Waits for the user |
| 99 | 326: hover latency; a hovered chunk shown as before, "without needing a browser in the fence" | done: drawn from what is stored, no note written, no browser: 80 ms at the median, 104 ms at worst, over six chunks (HOVER-FAST, live). The graph is set to "panels: right-click" since the user's own use that afternoon: hovering opens nothing in that mode |
| 100 | 326: "replace the 'pin' option" with a new cell that duplicates a browser's current state, "like 'branch' or something" | done: right-click menu "Branch", or a double right-click; a new cell below, the page at the same scroll with the same words typed, secrets left out (BRANCH, live, tab and card) |
| 101 | 326: "switching between ```chunk and ```browser with a `cid` attached" | done: change the fence's first word, the `cid:` line stays (BRANCH, live, tab and card) |
| 102 | 326, 327: the pipeline tuned with scanning, 3D navigation, hovering, notebooks and models at once; graphics memory given as needed; speed against robustness; one end-to-end integration test | open: each part is measured alone (96, 99, 106); all at once is next |
| 103 | 326: the "notebook reservoir harness": prompts to the chat agent that carry out complex tasks in the plugin | open: "our own more immediate priority" |
| 104 | 326: "extensive research on completeness" of the IDE helpers for small models, fewest lines and tokens for each basic task | running: three questions with the Hydrogen agents and, 327 "also ask the same to deepseek", with DeepSeek: all answered (`docs/CONSULT_PROTOCOL.md`, C17 to C19); then 5 to 20 questions to the user before building |
| 105 | 326: "stale dotted line panel sticks out with bad borders like a sore thumb" | cause: the picture of the "More results" chunk, a strip of icons squeezed into a square, with its neighbours' edges. Strips are not drawn as a node's picture any more, and each picture has a clear edge (`tests/orblook.test.mjs`). Waits for the user |
| 106 | 326: "major lag still in drift effects" | two causes. The scanned page was trained again on the graphics card every 2 s: now when the scan is quiet or has doubled. The window held 2.9 GB of dead memory after 19 hours, 96 MB once collected. Measured after, 40 s, 7,639 nodes: 6 ms a frame at the median, 16.6 ms p99, 75 ms at worst, no stall (was 150 to 390 ms). To be watched over hours |
| 107 | found on the way: the store's own idle rebuild restarts the worker, and the 3D graph goes black until it is back | the redraw when the server is back uses the same 3D view now (row 117); not yet watched through a restart |
| 108 | 327: the picture of two chunk panels, light words on white | cause: the readability rule asked the chunk's outermost colour, not its words'; fixed: judged by how many of its letters can be read (B-240c, live). The two panels were left by a check: it clears them now |
| 109 | 327: "make sure the lag tests include chunk views and continuously track everything (i.e. 3D positions, previews, each state-diagram element ...) determinism and persistence between UI elements" | built: `chains.mjs --lag`, `--lag --busy`, `--twice`, `--lag-plants` over a copy of the store, each gesture followed frame by frame (`src/track.ts`). Faults found and fixed: `docs/INTERACTION_HARNESS.md`, 6. The busy, twice and planted runs are still to be made on this version |
| 110 | 327: "missing 3D world graph when you ran the throwaway gesture test", "(was lag)" | cause: the test shows a copy of the store in the user's own window, ran a second server beside theirs, and left the atlas view on. It puts view, level and panels back now, and closes its previews. While it runs the world is still away: say so first |
| 111 | 327: "we must test on an assortment of *real* webpages, not test shims" | `chains.mjs` browses twelve real pages; its own page is left only for planted faults. Found within minutes what the test page never showed: chunks stored with other text than the page has, fixed. 15 visits after it: no lasting fault |
| 112 | 328: one search over world, web and ego by default, each a true/false on the call; browser and store navigated as one, same objects, same layouts | built: `search("...")` over the pages read, the web and the notes, `world`, `web`, `ego` true or false; held passages ranked together, by turns with the web's; seen live (G-288). `world.search`, `ego.search`, `world.web` go on. The search bar's list has the same order (three questions compared). A saved page, a note and a page open in the browser are one kind of object with the same calls, and `result.open()` reads what is saved or opens and scans a new page. Seen together in one live notebook in a tab (2026-12-28): six results from saved pages and the web by turns, `f.open().find("p")` on each, `search(..., web=False, world=False)` gives two passages of the reader's notes. On a 2D card: not seen |
| 113 | 328: the hundred or so tasks tailored to the full harness, small models driving (helpers, decisions, snapping, writing, calling other models) | measured, one try each, with the app's own writer (Qwen3.5-4B). 144 wishes in plain words by an outside agent, right answers written before any model saw them, each set first run on code that had not seen it: the model alone 44, with snapping 49, with helpers and snapping 66, with JEV at missing names 66. After general fixes read off the wrong cells: 86. My own 29 tasks of the whole harness: 10, now 20. 84 older tasks nobody had tuned for: 55, now 59. Mistral on the third set: 10 alone, 18 with the harness. JEV at missing names was asked 0 to 3 times a set and changed nothing. Found on the way: headings said in a box of their own had empty sections; a page read under two addresses said its lines twice; "columns: none" hid a box of names and values; asked to look in the notes, the model wrote an empty note (now a search is put in its place). The real notebooks' 25 questions: 11 right, now 15; two more (`.papers` for `.index`, `row["Name"]` for `row["Journal"]`) are mended since by a rule, the one name on offer that the comment says; proved by test, not yet in the app (closed 2026-12-28 23:49). Open: in the running notebook, with 103 |
| 114 | 328: what notebooks read out streams to the ego's projector; web scans to the world | done, live (READOUT): a cell that prints four paragraphs of a page moves its notebook's orb 4.1 s later, no other orb moves, the printed words are found among the notes and not among the pages, the world gains and loses nothing. Notes were in both places before: they stand in the ego only now (76, 227). Five tool cards had no place in the ego: fixed, to be seen. The lines between notebooks are drawn again (they vanished within a second since `667e824`, my fault) |
| 115 | 328: values beside lines, quick fixes, endings after a dot, "all others ever ... applicable" | values beside lines, quick fixes (a pick under a stopped line) and endings after a dot are built and seen live on card and tab (BESIDE, STOPPED, NEAR). Values do not help the writing model (25 notebook cells: 11 right without, 10 with), endings are needed in 6 of 3,980 of its cells: both are for the person only. The rest of the list waits for the user's pick |
| 116 | 328: JEV silent when unsure, the certainty measured once on our tasks | measured. 84 tasks nobody had tuned for: writer alone 54 right, JEV asked only where a name is missing 55, JEV over everything from 0.85 certainty 51; the app's old setting 38. Over 386 choices where the writer's word existed JEV spoiled 90 and put right 3. The app asks JEV only where a name is missing. This differs from "mistake or not, JEV picks": for the user to rule on |
| 117 | 328: one 3D view kept, only its nodes change (also 107) | done, live (ONE-VIEW): pages and chunks swap in 318 and 125 ms (was 967 and 411), worst frame 125 ms, the camera does not move (was 194 units), same canvas |
| 118 | 328: SQLite trial on a copy of the store, nothing switched | done, nothing switched; the user decides. Copy of the store (219 pages, 9,698 chunks), median ms, in use then SQLite: a page's chunks 4.25, 0.09; a chunk's lines 1.96, 0.05; an address's chunk 2.13, 0.01; what is at an xpath 30.6, 0.02; a page's chunks beside captures 10.1, 0.11; a capture written 121, 6 (worst 803, 205). File 224, 266 MB. Both open whole after 12 of 12 sudden stops; no answer differs (planted: 1 of 201). About 270 store statements would be rewritten. See row 123 |
| 119 | 328: a longer scan of a search page is kept when the page is opened again, until a new scan replaces it | built, unit tests with a planted fault (`tests/test_revisit_drops_copies.py`): a longer earlier scan is kept until a visit draws as much. Not seen live yet |
| 120 | 328: "Delete the 11 chunks" of old test pages | done: 11 chunks on 4 pages, nothing else on them. Six more test pages of the same kind are there, not in that yes: ports 16340, 16576, 1818, 22866, 37773, 62241; and coinmarketcap.com and w3schools, stored while my runs stood in the browser |
| 121 | 329: "default settings adherence has broken in the toggles. toggling these buttons sometimes re-switches them unintentionally" | causes: my lag test pressed these buttons in the reader's window and, stopped, left "pages"; every check run went to pages and then to chunks whatever the reader had; an answer for the view just left was drawn; a longer word moved the buttons under the pointer; a clicked button kept the keyboard. Fixed in one place (`src/switches.ts`): the four defaults of 312 d at a start, the reader's click kept through reloads, no test's click counted; the lag runner waits while the reader's hand is on the mouse. SWITCHES, live: every point holds, four planted faults caught; all green since row 117 |
| 122 | found on the way (327: "major lag"): the picture stood still for 0.4 to 0.9 s every 15 s with nobody touching anything | two causes, both fixed. Each reload of the plugin by my checks left 23 to 45 MB of the old one behind, 1.9 GB in all, 1.3 s a clean-up: now 1 MB (`cdp.mjs --leak`). The ego's lines made two graphics buffers a frame and never gave one back; thousands were freed at once: one pair is kept (STILL-BUFFERS, planted: 1,274 left in 3 s). Measured after, 90 s at rest: no frame over 150 ms (was 6) |
| 123 | found on the way (328): the store in use dies by itself, 17 times on 2026-12-28 (`crashes.log`, exit 3221225477), and takes the notebooks' variables with it | cause found and cured (2026-12-29): deleting a link written since the last checkpoint corrupts kuzu's memory, and the next checkpoint ends the process. Brought about at will on a copy in 6 to 8 s (`analytics/store_crash.py`, arms `pages_purge*`). Such a link is now folded into the file first (`GraphStore._execute`, `tests/test_store_delete_fold.py`, planted arm dies): no crash in any arm. Folding before every deletion was tried first and grew the store 1 GB in seven minutes; the exact rule folds 3 times in 54 deletions. One crash at 18:19 came 100 s after the change, from a store last written by the old code; not brought about again in two hours of checks and notebooks with every statement recorded. Watched |
| 124 | found on the way (2026-12-28 23:16): a page opened from a search (geeksforgeeks.org) sent the notebook's browser to a scam page (a false "Windows Security" warning) by itself; the page was scanned and stored | the browser was taken away from it, nothing clicked, nothing downloaded. Waits for the user: delete the stored page; stop a page from sending the browser to another site when neither the reader nor a cell asked |
| 125 | found on the way (goal 8): Stop did not reach a cell that waits (sleep, a slow page); a tab had no play and stop of its own; a hover preview stayed over a note in another tab | done, live: NB-PLAY-STOP-FENCE, PLAY-PAUSE (tab and card), PREVIEW-AWAY; `tests/test_kernel_stop.py` |
| 126 | found on the way (goal 5, 7): a page read by a cell held pieces of other pages (a search result with two others in it): 188 pieces on 48 of 60 stored pages, each a repeated piece given as the copy stored from another page | done, live: OWN-PIECES, 0 on 60 pages, planted 188 |
| 127 | found on the way (goal 7): a notebook open in a hidden tab as well as on its card, or left for another tab while it plays, stopped with "no browser named ... is open" | done, live: SHOWN-EDITOR, both cases, planted both stop |
| 128 | found on the way (goal 2): JEV picked at 37% certainty where the writer's word was not there, a quiet wrong answer ("h5-index" for the names of the venues) | done: there too it is silent when unsure (328), below 50%; the cell then stops and offers what there is. None of the 6 such moments in 173 recorded tasks changes |
| 129 | 330: "pulling the updates to our readme and organizing + demonstrating a really engaging gif of using the plugin" | film made (`docs/media/mortegon.gif`, 25 s, 9.8 MB; `obsidian-plugin/film.mjs`, `film.py`), README organized around the user's opening, its tests pass; waits for the user's look and their yes to push |
| 130 | 330: "align your coding with the full set of documentation and verbatim to ensure we are aligned in our interpretations" | standing for 129: the film's script is the README's own opening, the fixes are read against 320 and the page map goal; the reading is in PLUGIN_GOAL 330 for the user to correct |
| 132 | 330: "pull recent updates to the readme from remote before pushing anything" | standing: fetch and merge just before every push; merged up to be80133 (Mortegon) |
| 133 | 330: "seeing a lot of jagged snapping in the window you're making the gif in" | five causes found and fixed, 0 jumps and 0 flickers in the demo window (NO-JITTER, planted caught); 0 jumps, 0 flickers in the user's own vault too, nine neighbouring checks pass, the page, search and notebook scenes filmed again on this build; waits for the user to see it |
| 134 | 330: "time profiling that detects unexpected jitters in state persistence, since that's already the goal for our tests" | built into the lag tests' tracker (`src/track.ts`), unit tests with planted faults; named by `chains.mjs --lag` after every gesture |
| 135 | seen on the way, not fixed: a page's new pieces show as a cloud, are gone for about 4 s and come back placed (Nebula, 2026-12-29); after some reads a few land far off and `recentre` frames the world off-centre until `refit`; the first answer after a start holds the picture 250 ms once; a table row's preview still prints footnote links raw | open |
| 131 | found on the way (goal 5): a table whose head is stored by itself gave rows of one cell, so no column could be asked for by name | done: `tests/test_soup_tree.py`, planted fault caught; live in the demo notebook |

## Rows

**The tasks now live in `docs/PLUGIN_PRD.md` as numbered rows** (2026-10-07:
the user: "I think our PRD might be where the new set of tasks are supposed
to go"), and their progress is the generated `build_analytics/design_state.md`.
This file is the working index from tonight's items to those rows:

| ledger | PRD row |
|---|---|
| A1, A3, C1-C3 | D-46, G-114, G-117 |
| A2 | G-114 (one image per element), M.5.1 at the source still open |
| A4 | G-118 (`app_anomalies`); store churn found: D-47 |
| A5 | G-54 (page click), re-check after D-47 |
| A6 | D-44 |
| A7, A8, A9, A12 | D-45 |
| A10 | D-43, G-113 (latency) |
| A11 | G-117 |
| B1 | G-116 |
| B2, B5 | G-115 |
| B3 | G-112 |
| B4 | G-113 |
| C4 | G-111 |
| D1, D2 | G-106 / the global UMAP scope; chunking speed open |
| D3 | G-109 |
| D7, D8 | G-117, G-119 |

The detail below is kept as the evening's record.


Every open item from the user's messages, in one place, worked in order.
The user's words are in `docs/PLUGIN_GOAL.md` (2026-10-04 and 2026-10-06
addenda; the numbers below are that file's "Read as" items). A row is DONE
only when it was seen working in the running app, with the evidence named;
BUILT means code and tests exist but it has not been seen live; OPEN means
not started.

Status words: **DONE** (seen live) · **BUILT** (tested, not seen live) ·
**PARTLY** · **OPEN** · **DROPPED** (by the user).

Last updated: 2026-10-06 (evening session).

## A. Regressions and defects the user saw

| # | item | status | evidence / next step |
|---|---|---|---|
| A1 | Clicked panel renders empty (10, 17, 18) | PARTLY | Cause 1: thumbor/Wikipedia urls cut at the first `)` -- fixed in every parser (`tests/test_paren_urls.py`, 6 incl. planted). Cause 2: the page form served a held snapshot forever -- now re-read on open and on every diff. Seen live: page form shows an allrecipes card's image (loaded). NEXT: the user to confirm on image-billboard nodes; `app_anomalies` reports empty panels. |
| A2 | Duplicate images in nodes/panels (3) | PARTLY | Markdown form keeps one image per element (src + alt detections drew the same jpg twice). NEXT: the same at the source (`markdown.py` live path, PRD §M.5.1) so the 3D picture and every view agree. |
| A3 | Images missing from nodes (1) | PARTLY | Found: relative urls (johnwick `assets/img/...`) absolutised for the markdown form; video/audio now players; CSS background images are NOT detected (3 on johnwick, incl. the hero). One picture per chunk node is the G-81 design. NEXT: a read-only background-image peripheral; per-node picture choice reviewed. |
| A4 | Phantom / stale nodes and links, render lag (6) | PARTLY | Census tool (`__domvec.anomalies`, MCP `app_anomalies`): 0 phantoms, 0 dangling links, 0 stale link endpoints in samples taken; render frame p50 8 ms. Fans of long lines = real containment edges across UMAP positions (see B3). NEXT: the anomaly recorder's hour of samples summarised; frame-stall recorder summarised. |
| A5 | Page-node click does nothing (20) | PARTLY | The handler works (ar.wikipedia 0 -> 770 chunks); a real click on archive.org navigated but drew 0. NEXT: reproduce with the recorder on; suspect a revisit diff retiring the unfolded nodes. |
| A6 | archive.org not picked up (21) | BUILT | Late-attached shadow roots were never observed. Fixed (held hosts re-checked; `:defined`). Fixture A/B (`tests/fixtures/late_shadow.html`): 3/3 leaves vs 0/3 planted. Live cell on archive.org: 157 sensor chunks / 407 observers vs 17 / 33 before. NEXT: the user to see overlays and 3D nodes on archive.org. |
| A7 | Overlay slides off the page (11) | BUILT | `boxFrame` subtracted the parent's offset from `position: fixed` boxes (64 px up). Fixed: offset only for a real containing block. NEXT: see it live. |
| A8 | Overlays stay put while scrolling (johnwick) | BUILT, loaded | Scrolls mutate nothing, so nothing re-measured. Sensor now pushes `scroll` (scroll + wheel listeners, passive) and a style/class observer catches transform-based smooth scrolling (johnwick: scrollY stays 0); host re-measures pins and diff boxes per frame. Live: 8 real wheel events -> 248 re-measure signals (the page's own animation also sends ~450 a session; cheap while nothing is outlined). NEXT: the user to see boxes follow. |
| A9 | Hovering the johnwick header logos shows no chunk | BUILT | The chunk's root had an empty box (`box: null`); `runBox` now unions its descendants' boxes (peripheral, not the fold; c2 tests pass). NEXT: see it live. |
| A10 | Overlay latency single-digit ms (5) | PARTLY | Push restored on console-wrapping pages (isolated world): mutation->host 2-17 ms on johnwick, 3-4 ms on the latency fixture (was ~1.1 s). drain->overlay measured 690-890 ms on the fixture in both arms -- the next stage. NEXT: profile drain->overlay. |

| A11 | Audio detected (johnwick) | PARTLY | The page has no `<audio>` and no audio url in any attribute; its sound is the trailer `<video>` (muted, 0 audio bytes decoded), captured as a `media` line. Audio played from script (`new Audio(url)`) is invisible to DOM observers; resource timing (`performance.getEntriesByType('resource')`, read-only, readable from the isolated world: 144 entries) lists what the page fetched. NEXT: a page-level media peripheral from resource timing. |

## B. Layout and the 3D view

| # | item | status | evidence / next step |
|---|---|---|---|
| B1 | Streamed chunks start on a sphere, not the trie (8) | OPEN | Measured: 33/33 streamed nodes hang on the page node; 0/33 trie parents drawn; radius CV 0.24. NEXT: draw the parent chain (or reparent to the nearest drawn ancestor) so the stream grows as a tree. |
| B2 | UMAP clusters small and packed; telescope radially (7, 23) | BUILT | `telescope()`: direction and distance ratios kept, inner minimum, 90th percentile at 0.85 of the bound, clamp beyond; bound = max(0.45 x nearest page, 0.35 x scene radius); chunks grow into their room up to 2.5x. A/B so far inconclusive (the bound was the cramp); NEXT: re-measure and look. |
| B3 | Full patricia tree rendered clearly (22, 11 of 10-04) | PARTLY | `treeVerdict` over every edge (`tests/tree_guard.test.mjs`, 4 planted). Found one defect live: `ddg/` and `ddg/#chat` as two page nodes. NEXT: fragment-normalise page nodes; a tree view of an open page. |
| B4 | Hover an overlay -> camera focuses the chunk and follows it | BUILT | `focusOn`: 200 ms dwell, 400 ms flight, follows the node's displacement each frame, released by the reader's own camera gesture. NEXT: see it live. |
| B5 | Voronoi | DROPPED | The user: "Removing voronoi might be the move"; the telescope's inner minimum and outer bound replace it. |
| B6 | Right-click page toggle | DONE | G-110 PASS in the Verifier with its planted arm. |

## C. Panels

| # | item | status | evidence / next step |
|---|---|---|---|
| C1 | Two forms: page rendering + Obsidian markdown; no shadow-DOM switch (13) | DONE | Seen live: an allrecipes chunk opened in the page form with its image loaded, switched to markdown. |
| C2 | Header = the chunk's full trie address (14) | DONE | Seen live: `https://www.allrecipes.com/recipes/ : /html/body/main/section/div[2]/section`. |
| C3 | Markdown form larger; resize about the centre (15) | BUILT | Sizes per form (340 / 500 px); `switchForm` keeps the centre. NEXT: see it. |
| C4 | Interactive panels act on the live page (G-111) | PARTLY | Verifier: click and refusal and navigation pass; the text field had no address in the card. NEXT: fix the input's address in the snapshot, rerun G-111. |

## D. Pipeline, speed, tests

| # | item | status | evidence / next step |
|---|---|---|---|
| D1 | Chunking speed profiled and improved (12) | OPEN | NEXT: per-stage profile from the recorder (fold, render, store) on the user's pages; cut the largest. |
| D2 | UMAP fit speed from the in-app latency (9) | PARTLY | Global per-page subset refit (behind `DOMVEC_UMAP_SCOPE=global`): ~0.5 s p95 at 2k-15k rows vs 22-34 s for the full update. NEXT: measure the online update in the app, then decide the default. |
| D3 | Central diff check G-109 non-vacuous | PARTLY | Clean arm passes; planted arm reads stale 0 (the fixture's renames cycle). NEXT: redesign the measure. |
| D4 | Tests that would have caught tonight's regressions | PARTLY | Added: paren urls, late shadow roots (fixture A/B), tree verdict, billboard log, anomalies. NEXT: a Verifier check that opens a panel and asserts it rendered (images loaded, non-empty). |
| D5 | MCP as observant as the reader (`app_anomalies`) | BUILT | Phantoms, orphans, dangling links, tree, stream star, panels (empty/broken/duplicate), overlay bounds, latency. NEXT: call it through the MCP once loaded. |
| D6 | Git-history adapter (minimal) | DONE | `domvec-git` MCP: queries run on git, vector cache only; 17 tests; measured 205-500 ms warm. |

| A12 | Overlays too large for a chunk (29) | OPEN | NEXT: measure the in-page unit the overlay outlines vs the stored chunk (256-token window) on johnwick; make them the same unit. |
| D7 | Visual media coverage: screenshot + account for every visible picture/video/background against the chunks (27) | PARTLY | `python -m domvec.analytics.media_coverage` (store addresses resolved in the page, every media element enumerated incl. shadow roots, screenshot outlined green/red). johnwick: images 154/156, video 2/2, inline svg 0/37, CSS backgrounds 0/3. NEXT: svg graphics and CSS backgrounds detected; archive.org run. |
| D8 | johnwick.movie and archive.org as the test pages for every feature (28) | OPEN | NEXT: run each ledger item's check on both pages, panel page-form on dynamic renders included. |

## E. Housekeeping

| # | item | status | next step |
|---|---|---|---|
| E1 | Commit with measurements; `confirm.mjs`; `design_state.md` | PARTLY | Commit after each load-and-see; regenerate design_state at the end of the session. |
| E2 | Test pages in the reader's store (purge?) | WAITING | The user's call. |
| E3 | Q.002 (does the store keep page history) | WAITING | The user's call. |
