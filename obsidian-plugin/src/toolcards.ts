/**
 * The code tools as cards of the ego's computation graph (G-516; PLUGIN_GOAL 301 a:
 * "expose the set of code interface tools in notebooks etc in the ego's computation graph").
 *
 * One note per tool under `domvec/tools/`, its calls read from the kernel (`GET /tool_panel`), linked
 * from `domvec/ego.md` under `## Code tools`. The calls stand in a `pyi` fence: Python's own name for
 * signatures with no code, which no run button, auto-run or `invoke` takes for a cell. A notebook that
 * uses a tool is linked to its card by the names it reads (`extractNotePyDefsRefs(text, true)`).
 *
 * In trie terms: each card is a `vault://` page, and its links are the edges the plane and the craft draw.
 */
import { TFile, type App } from "obsidian";
import type { PlaneDesk } from "./planepanels";

export const TOOLS_FOLDER = "domvec/tools";
const NL = "\n", F = "`".repeat(3);

/** Tool name -> its note's text: one card for each name a cell is shown (316, 328: search, world, ego, web, soup, model). */
export function toolCardTexts(panels: Record<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, text] of Object.entries(panels)) {
    const body = /```python\n([\s\S]*?)\n```/.exec(text)?.[1];
    if (!body) continue;
    const calls = body.split(NL).map((l) => l.replace(/#\s*exists:\s*/, "# "));
    out.set(name, ["---", "domvec: tool", "---", `# ${name} tool`, "", F + "pyi", ...calls, F, ""].join(NL));
  }
  return out;
}

export const toolCardStats = { written: 0, linked: 0, kept: 0, last: "" };

const IS_CARD = /^---\r?\ndomvec: tool\r?\n/;
const pathOf = (name: string) => `${TOOLS_FOLDER}/${name} tool.md`;

/** Write the cards. With `all`, every tool gets one and a card of a name no longer shown goes to the trash; otherwise
 *  only cards still in the vault are brought up to date, so a card the reader deleted stays deleted. A note there that
 *  is not a tool card is never touched. */
export async function syncToolCards(app: App, desk: PlaneDesk, panels: Record<string, string>, all: boolean): Promise<string[]> {
  const paths: string[] = [];
  const cards = toolCardTexts(panels), shown = new Set([...cards.keys()].map(pathOf));
  for (const f of all && cards.size ? app.vault.getMarkdownFiles() : []) {
    if (!f.path.startsWith(TOOLS_FOLDER + "/") || shown.has(f.path) || !IS_CARD.test(await app.vault.read(f))) continue;
    await desk.detachFromEgo(f.path);
    await app.fileManager.trashFile(f);
  }
  for (const [name, text] of cards) {
    const path = pathOf(name), f = app.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) {
      const cur = await app.vault.read(f);
      if (!IS_CARD.test(cur)) continue;
      if (cur === text) toolCardStats.kept++;
      else { await app.vault.modify(f, text); toolCardStats.written++; }
    } else {
      if (!all) continue;
      for (const dir of ["domvec", TOOLS_FOLDER]) {
        if (!app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir).catch(() => undefined);
      }
      await app.vault.create(path, text);
      toolCardStats.written++;
    }
    if (all && await desk.attachToEgo(path, text)) toolCardStats.linked++;
    paths.push(path);
  }
  toolCardStats.last = `${paths.length} cards`;
  return paths;
}
