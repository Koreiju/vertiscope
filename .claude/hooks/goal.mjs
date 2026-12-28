// The goal, carried on without its whole text each time (PLUGIN_GOAL 324 a).
//
//   node goal.mjs stop     Stop hook: a few lines naming the boxes still open under "## Goal" in docs/TASK_LEDGER.md.
//   node goal.mjs start    SessionStart hook: after a summary, the goal once in the user's words, and the open boxes.
//
// It says nothing when no goal was set in this session, when it was cleared, or when every box is ticked. At a stop it
// also says nothing while Claude Code's own /goal is on (that one prompts by itself), while a job runs that will wake
// me, or when its last prompt led to no work: then only the user can move things.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** The lines of a transcript holding any of `marks`, newest first. */
function* back(buf, ...marks) {
  let end = buf.length;
  while (end > 0) {
    const at = Math.max(...marks.map((m) => buf.lastIndexOf(m, end - 1)));
    if (at < 0) return;
    const from = buf.lastIndexOf(10, at) + 1, to = buf.indexOf(10, at);
    end = from - 1;
    try { yield JSON.parse(buf.toString("utf8", from, to < 0 ? buf.length : to)); } catch { /* a line half written */ }
  }
}

const said = (j) => {
  const c = j.type === "queue-operation" ? j.content : j.type === "user" && !j.isMeta && !j.isCompactSummary ? j.message?.content : "";
  return typeof c === "string" ? c : (c || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
};

/** The goal in force: {text, own}, `own` when Claude Code's /goal carries it; null when none is set or it was cleared. */
export function goal(buf) {
  let own;   // what the newest status says; an earlier one is history
  for (const j of back(buf, "/goal", '"goal_status"')) {
    if (j.attachment?.type === "goal_status") { own ??= !j.attachment.met; continue; }
    const t = said(j);
    const cmd = /<command-name>\/goal<\/command-name>[\s\S]*?<command-args>([\s\S]*?)<\/command-args>/.exec(t);
    const text = (cmd || /^\s*(?:<pasted_content[^>]*>\s*)?\/goal\s+([\s\S]+?)\s*(?:<\/pasted_content[^>]*>\s*)?$/.exec(t))?.[1].trim();
    if (!text) continue;
    if (/^(clear|stop|off|reset|none|cancel)$/i.test(text)) return null;
    return { text, own: own ?? !!cmd };
  }
  return null;
}

export function open(ledger) {
  const part = /^## Goal[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(ledger.replace(/\r/g, ""))?.[1] || "";
  return part.split("\n").filter((l) => l.startsWith("- [ ] ")).map((l) => l.slice(6));
}

/** Whether a tool was used since the last prompt from a Stop hook. */
function worked(buf) {
  for (const j of back(buf, '"tool_use"', "Stop hook feedback")) {
    if (j.type === "assistant" && j.message?.content?.some?.((b) => b.type === "tool_use")) return true;
    if (j.type === "user" && said({ ...j, isMeta: false }).startsWith("Stop hook feedback")) return false;
  }
  return false;
}

const waits = (t) => t.status === "running" && !/\bserve\b/.test(t.command || "");   // a server never ends by itself

function main() {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const ledger = join(process.env.CLAUDE_PROJECT_DIR || input.cwd, "docs", "TASK_LEDGER.md");
  if (!existsSync(ledger) || !existsSync(input.transcript_path)) return;
  const left = open(readFileSync(ledger, "utf8"));
  if (!left.length) return;
  const buf = readFileSync(input.transcript_path), g = goal(buf);
  if (!g) return;
  const list = left.map((l) => "- " + l).join("\n");
  if (process.argv[2] === "start") {
    console.log(`THE GOAL IS STILL ON, as the user set it:\n\n${g.text}\n\nStill open (boxes in docs/TASK_LEDGER.md, ticked when seen working in the plugin):\n${list}`);
  } else if (!g.own && !(input.background_tasks || []).some(waits) && !(input.stop_hook_active && !worked(buf))) {
    console.log(JSON.stringify({ decision: "block", reason: `The goal (PLUGIN_GOAL 324) is still on. Open:\n${list}\nGo on with the next one. If only the user can move it, say so in a line and stop.` }));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
