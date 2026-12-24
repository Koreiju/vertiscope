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

/** Card -> the kernel panels it shows. The first names were replaced by lowercase ones (255), and `model`
 *  took over from Agent and Chat; `ego` has `world`'s calls, so the two share a card. */
const CARDS: Record<string, string[]> = {
  browser: ["Browser"], search: ["search", "Search"], world: ["world"], vault: ["Vault"], notes: ["notes"],
  editor: ["editor"], database: ["Database"], terminal: ["Terminal"],
};
const REPLACED = new Set(["WebBrowser", "Agent", "Chat", "ego"]);
/** Old spellings a card shows in the current one. */
const LOWER: Record<string, string> = { Browser: "browser", Vault: "vault" };

/** Tool name -> its note's text. A panel the kernel gains and CARDS does not know gets a card of its own. */
export function toolCardTexts(panels: Record<string, string>): Map<string, string> {
  const cards: Record<string, string[]> = { ...CARDS };
  const known = new Set(Object.values(CARDS).flat());
  for (const p of Object.keys(panels)) if (!known.has(p) && !REPLACED.has(p)) cards[p.toLowerCase()] = [p];
  const out = new Map<string, string>();
  for (const [name, from] of Object.entries(cards)) {
    const calls: string[] = [];
    for (const p of from) {
      const body = /```python\n([\s\S]*?)\n```/.exec(panels[p] || "")?.[1];
      for (const l of body ? body.split(NL) : []) {
        const call = l.replace(/#\s*exists:\s*/, "# ");
        calls.push(LOWER[p] && call.startsWith(p + ".") ? LOWER[p] + call.slice(p.length) : call);
      }
    }
    if (!calls.length) continue;
    if (name === "world") calls.push("ego.search(query, k=8)  # the same calls, over your own notes");
    out.set(name, ["---", "domvec: tool", "---", `# ${name} tool`, "", F + "pyi", ...calls, F, ""].join(NL));
  }
  return out;
}

export const toolCardStats = { written: 0, linked: 0, kept: 0, last: "" };

const pathOf = (name: string) => `${TOOLS_FOLDER}/${name} tool.md`;

/** Write the cards. With `all`, every tool gets one; otherwise only cards still in the vault are brought up to
 *  date, so a card the reader deleted stays deleted. A note there that is not a tool card is never written over. */
export async function syncToolCards(app: App, desk: PlaneDesk, panels: Record<string, string>, all: boolean): Promise<string[]> {
  const paths: string[] = [];
  for (const [name, text] of toolCardTexts(panels)) {
    const path = pathOf(name), f = app.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) {
      const cur = await app.vault.read(f);
      if (!/^---\r?\ndomvec: tool\r?\n/.test(cur)) continue;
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
