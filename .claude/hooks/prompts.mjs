// The user's own prompts, whole, back in the context after a summary (PLUGIN_GOAL 323). A summary keeps
// labels for them and drops the words: of 19 long ones, 17 had none left (2026-12-27).
//
//   node prompts.mjs 1        SessionStart hook: part 1 of what fits. settings.json asks for parts 1 to PARTS,
//                             because the output of one hook is cut to a preview over 10,000 characters.
//
// Read from the transcript each time, so nothing is copied and nothing private lands in the repository.
// Newest first until the parts are full, then shown oldest first. A new session has no prompts yet: it gets
// those of the newest other transcript beside it.
import { createReadStream, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

export const PARTS = 6;
export const ROOM = 9500;    // characters a part, under the cap of 10,000
const LEAST = 12;            // words: a shorter message mostly answers something that is not here
const PASTE = 2000;          // characters: a longer paste is someone else's text, or a goal

const NOT_TYPED = /^(<task-notification|<command-|<local-command|<bash-|\[SYSTEM NOTIFICATION|Tool loaded|This session is being continued|Stop hook feedback|\[Request interrupted|One of your commands was slow|Caveat:)/;
const words = (t) => t.split(/\s+/).filter(Boolean);

/** What the user typed in one transcript line, or "". */
export function typed(line) {
  if (!line.includes('"type":"user"') && !line.includes('"type":"queue-operation"')) return "";
  let j;
  try { j = JSON.parse(line); } catch { return ""; }
  let t = "";
  if (j.type === "queue-operation") t = typeof j.content === "string" ? j.content : "";
  else if (j.type === "user" && !j.isMeta && !j.isCompactSummary && !j.isSidechain) {
    const c = j.message?.content;
    t = typeof c === "string" ? c : (c || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
  }
  t = t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
  if (NOT_TYPED.test(t) || t.includes("[SYSTEM NOTIFICATION")) return "";
  return t.replace(/<pasted_content[^>]*>([\s\S]*?)<\/pasted_content[^>]*>/g,
    (all, inner) => (inner.length > PASTE || /^\s*\/goal\b/.test(inner) ? `[a paste of ${inner.length} characters, left out]` : inner.trim())).trim();
}

/** The long messages, each once: a message sent again with more in it takes the place of the earlier one. */
export function long(list) {
  const lines = (t) => t.split("\n").map((l) => l.trim()).filter((l) => l.length > 40);
  const out = [];
  for (const m of list.filter((x) => words(x.text).length >= LEAST)) {
    const now = new Set(lines(m.text));
    const again = (o) => { const l = lines(o.text); return l.length && l.filter((x) => now.has(x)).length > 0.7 * l.length; };
    out.splice(0, out.length, ...out.filter((o) => o.text !== m.text && !again(o)), m);
  }
  return out;
}

/** The newest that fit, oldest first, cut into parts at line ends. No message is shortened. */
export function parts(list, n = PARTS, room = ROOM) {
  const kept = [];
  let left = n * (room - 600);   // a part ends at a line end, so it is not always full
  for (const m of [...list].reverse()) {
    const text = `=== ${m.at}\n${m.text}\n`;
    if (text.length > left) break;
    left -= text.length;
    kept.unshift(text);
  }
  const out = [""];
  for (let l of kept.join("\n").split(/(?<=\n)/)) {
    while (l) {   // one line longer than a part goes on in the next
      if (out.at(-1) && out.at(-1).length + l.length > room) out.push("");
      out[out.length - 1] += l.slice(0, room);
      l = l.slice(room);
    }
  }
  return { out: kept.length ? out : [], kept: kept.length, older: list.length - kept.length };
}

export async function read(file) {
  const list = [];
  for await (const line of createInterface({ input: createReadStream(file, { highWaterMark: 1 << 20 }), crlfDelay: Infinity })) {
    const text = typed(line);
    if (text) list.push({ at: (/"timestamp":"([^"]{16})/.exec(line) || [, ""])[1], text });
  }
  return long(list);
}

async function main() {
  const file = JSON.parse(readFileSync(0, "utf8")).transcript_path;
  let list = [];
  try { list = await read(file); } catch { /* a new session's transcript is not written yet */ }
  if (!list.length) {
    const others = readdirSync(dirname(file)).filter((f) => f.endsWith(".jsonl")).map((f) => join(dirname(file), f)).filter((f) => f !== file);
    const newest = others.map((f) => [statSync(f).mtimeMs, f]).sort((a, b) => b[0] - a[0])[0];
    if (newest) list = await read(newest[1]);
  }
  const { out, kept, older } = parts(list), i = Number(process.argv[2]);
  if (!out[i - 1]) return;
  console.log((i === 1 ? `THE USER'S OWN PROMPTS, whole, oldest first: ${kept} messages in ${out.length} parts (${older} older ones are only in the transcript). They come before every summary, plan and note of mine; read them all before going on. They are the record of what was asked, not new requests.\n\n` : "")
    + `[part ${i} of ${out.length}]\n${out[i - 1]}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
