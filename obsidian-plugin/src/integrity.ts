/**
 * Do the store and every view hold the same trie, right now? (PLUGIN_GOAL 300)
 *
 * On 2026-12-23 three layers were each green alone and wrong together: the page diff named moved chunks as retired,
 * the store kept them, and the views drew both. No check asked all of them one question. This asks it, after any
 * gesture: content is stored once, no node, link, pin or card names something gone, and the views agree with the store.
 *
 * In trie terms: a projection may hold fewer leaves than the trie; it may never hold one the trie does not.
 */
import { anomalies } from "./anomalies";

export async function integrity(app: any, base: string): Promise<{ ok: boolean; problems: string[]; pages: number; chunks: number; drawn: number; mapped: number }> {
  const res = await fetch(base.trim().replace(/\/+$/, "") + "/integrity");
  if (!res.ok) return { ok: false, problems: [`the store did not answer (${res.status})`], pages: 0, chunks: 0, drawn: 0, mapped: 0 };
  const store: any = await res.json();
  const problems: string[] = [...(store.problems || [])];
  let drawn = 0, mapped = 0;   // what each view HELD: a view that held nothing agreed about nothing
  const g: any = app.workspace.getLeavesOfType("domvec-graph-view")[0]?.view;
  const b: any = app.workspace.getLeavesOfType("domvec-browser-view").map((l: any) => l.view).find((v: any) => v?.pinnedState);
  const a: any = g?.graph ? await anomalies(app, () => []) : null;
  if (a && !a.error) {
    drawn = a.census.stored + a.census.phantom;
    if (a.census.phantom) problems.push(`${a.census.phantom} node(s) drawn that the store does not hold, e.g. ${a.phantoms[0]?.id}`);
    if (a.census.force_orphan) problems.push(`${a.census.force_orphan} streamed node(s) with nothing pending`);
    if (a.dangling) problems.push(`${a.dangling} link(s) to a node that is gone`);
  }
  if (b) {
    const map = b.pipebox?.map;
    const held = map && store.pages?.[map.url];
    if (held) {
      mapped = map.cids().length;
      const cids = new Set<string>(held.cids);
      const gone = map.cids().filter((c: string) => !cids.has(c));
      if (gone.length) problems.push(`the page's map names ${gone.length} chunk(s) that are gone, e.g. ${gone[0]}`);
    }
    for (const p of b.pinnedState()) {
      const cids: string[] = await b.sidecar.pageCids(p.url).catch(() => []);
      if (!cids.includes(p.cid)) problems.push(`pin ${p.cid} points at a chunk that is gone`);
    }
  }
  const desk: any = app.plugins.getPlugin("domvec-bridge")?.desk;
  for (const p of desk?.panels || []) {
    const path = p?.file?.path || p?.path;
    if (path && !app.vault.getAbstractFileByPath(path)) problems.push(`card ${path} has no note`);
  }
  return { ok: !problems.length, problems, pages: Object.keys(store.pages || {}).length, chunks: store.chunks || 0, drawn, mapped };
}
