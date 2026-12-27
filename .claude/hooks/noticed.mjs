// What went wrong in the running plugin while the reader used it (PLUGIN_GOAL 314: "add that as a
// hook to have you observe when im using the plugin").
//
//   node noticed.mjs          UserPromptSubmit hook: what was noted since the last message, once.
//   node noticed.mjs watch    for a Monitor: one line per new kind of fault, as it happens.
//
// Reads only: GET /lag_state, where the plugin's own recorder (src/lagprobe.ts) reports. Faults my
// own checks cause are left out: the reader must have touched the app in the 10 s before.
// shortcut: the plugin hands over its last 25 faults, so a long session's early ones are lost to the
// hook (the watch sees them); write them to a file if that turns out to matter.
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const URL_ = "http://127.0.0.1:8797/lag_state";
const SEEN = join(tmpdir(), "domvec-noticed.json");

/** The reader's own faults after `since` (epoch ms), oldest first. */
export function fresh(state, since) {
  return (state?.plugin?.episodes || [])
    .filter((e) => e.at > since && (e.context?.reader_idle_ms ?? 1e9) < 10000)
    .sort((a, b) => a.at - b.at);
}

/** One line per kind of fault: numbers and ids dropped to tell kinds apart, the worst one shown. */
export function digest(list) {
  const kinds = new Map();
  for (const e of list) {
    const key = e.summary.replace(/[0-9a-f]{16,}/g, "#").replace(/\d+(\.\d+)?/g, "#").slice(0, 90);
    const k = kinds.get(key) || { n: 0, worst: e };
    k.n++;
    if (e.severity_ms >= k.worst.severity_ms) k.worst = e;
    kinds.set(key, k);
  }
  return [...kinds].map(([key, k]) => ({ key, line: `${k.n > 1 ? `${k.n}x, worst: ` : ""}${k.worst.summary} (${new Date(k.worst.at).toTimeString().slice(0, 8)})` }));
}

async function state() {
  try {
    return await (await fetch(URL_, { signal: AbortSignal.timeout(2500) })).json();
  } catch {
    return null;   // the plugin is closed: nothing to say
  }
}

async function watch() {
  let since = Date.now();
  const told = new Map();   // kind -> when: a fault that repeats is told at most once a minute
  for (;;) {
    const got = fresh(await state(), since);
    if (got.length) since = got[got.length - 1].at;
    for (const { key, line } of digest(got)) {
      if (Date.now() - (told.get(key) || 0) < 60000) continue;
      told.set(key, Date.now());
      console.log(line);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

async function once() {
  let since = 0;
  try { since = JSON.parse(readFileSync(SEEN, "utf8")).at; } catch { /* the first time */ }
  const got = fresh(await state(), since);
  if (!got.length) return;
  writeFileSync(SEEN, JSON.stringify({ at: got[got.length - 1].at }));
  console.log("Noted by the domvec plugin while the user was using it, since their last message (measurements, not a request):");
  for (const { line } of digest(got).slice(0, 12)) console.log("- " + line);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await (process.argv[2] === "watch" ? watch() : once());
