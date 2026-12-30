/**
 * The scenes of a drive-in case (domvec/analytics/drive_in.py), played by film.mjs in the clean vault that it set up: the world
 * on the left, the notebook on the right. What is said here ("<scene> cap|run|out <n> ...") is what the cut goes by.
 */
import { readFileSync } from "node:fs";

const V = `app.workspace.getLeavesOfType("domvec-graph-view")[0].view`;
const CM = `app.workspace.getLeavesOfType("markdown")[0].view.editor.cm`;
/** Every python cell: where its section and its code begin, its code, and the result under it. */
const CELLS = `(() => {
  const L = ${CM}.state.doc.toString().split("\\n"), out = [];
  let from = 0;
  for (let i = 0; i < L.length; i++) {
    if (!L[i].startsWith("\`\`\`python")) continue;
    let end = i + 1; while (end < L.length && !L[end].startsWith("\`\`\`")) end++;
    let at = end + 1; while (at < L.length && !L[at].trim()) at++;
    const head = /nb-output.*count=(\\d+) status=(\\w+)/.exec(L[at] || "");
    let close = at; if (head) while (close < L.length && !L[close].startsWith("<!-- /nb-output")) close++;
    out.push({ from, line: i, code: L.slice(i + 1, end).join("\\n"), count: head ? +head[1] : 0, status: head ? head[2] : "", result: head ? L.slice(at + 1, close).join("\\n") : "" });
    from = (head ? close : end) + 1;
    while (from < L.length && !L[from].trim()) from++;
    i = head ? close : end;
  }
  return out;
})()`;

/** The page of the notebook, moved as a hand moves it, until this line stands near the top. */
const glide = (line) => `(async () => {
  const cm = ${CM}, d = cm.scrollDOM, t0 = performance.now(), ms = 1500, ease = (k) => k * k * (3 - 2 * k);
  let at = d.scrollTop;                                                     // of the way left, each frame goes its share: a height put right on the way is no jump
  for (let k = 0, was = 0; k < 1; was = k) {
    await new Promise((r) => requestAnimationFrame(r));
    k = Math.min(1, (performance.now() - t0) / ms);
    const to = Math.max(0, cm.lineBlockAt(cm.state.doc.line(${line} + 1).from).top + cm.documentPadding.top + (cm.contentDOM.offsetTop || 0) - 26);
    d.scrollTop = at += (Math.min(to, d.scrollHeight - d.clientHeight) - at) * (ease(k) - ease(was)) / (1 - ease(was));
  }
})()`;
const button = (line) => `(() => { const cm = ${CM}, at = cm.domAtPos(cm.state.doc.line(${line} + 1).from).node, el = (at.closest ? at : at.parentElement).closest(".cm-line");
  const r = el?.querySelector("button.domvec-run-fence")?.getBoundingClientRect(); return r?.width ? [r.left + r.width / 2, r.top + r.height / 2] : null; })()`;
const box = (el) => `(() => { const r = ${el}.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; })()`;

/** How many are left, for a cell whose result counts down: it is played until none are. */
const again = (scene, cell) => (scene.again ? +(new RegExp("(\\d+) " + scene.again).exec(cell.result)?.[1] || 0) : 0);

/** The whole world in view, as a hand asks for it, and the pointer out of its way, to the count of nodes: resting on a piece opens its preview and flies to it. */
async function recentre(f) {
  const [l, t, r] = await f.run(box(V + `.contentEl.querySelector(".domvec-graph-status")`));
  await f.click(...await f.run(`(() => { const e = [...${V}.contentEl.querySelectorAll("button")].find((e) => /recentre/.test(e.textContent)), r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`), { ms: 800 });
  await f.move((l + r) / 2, t + 8, 700);
}

/** The last result opened to its full height and read down, as far as eight seconds go. */
async function whole(f, line) {
  const open = await f.run(`(() => { const cm = ${CM}, at = cm.coordsAtPos(cm.state.doc.line(${line} + 1).from).top, e = [...cm.dom.querySelectorAll(".domvec-out-bar button")].find((b) => b.textContent.startsWith("expand") && b.getBoundingClientRect().top > at);
    const r = e?.getBoundingClientRect(); return r ? [r.left + r.width / 2, r.top + r.height / 2] : null; })()`);
  if (!open) return;
  await f.click(...open, { ms: 700 });
  await f.wait(1400);
  await f.run(`(async () => { const d = ${CM}.scrollDOM, t0 = performance.now(); let was = t0; for (let now = t0; now - t0 < 8000 && d.scrollTop < d.scrollHeight - d.clientHeight - 2; was = now) { now = await new Promise((r) => requestAnimationFrame(r)); d.scrollTop += (now - was) * 0.13; } })()`);
  await f.wait(1200);
}

async function play(f, n, scene) {
  const many = (await f.run(CELLS)).length, pieces = () => f.run(`${V}.graph?.graphData().nodes.length || 0`);
  let run = 0, seen = 0;
  for (let k = 0; k < many; k++) {
    const cell = (await f.run(CELLS))[k], said = Object.keys(scene.says).find((s) => cell.code.startsWith(s));
    await f.run(glide(cell.from));
    f.say(`${n} cap ${++run} ${scene.says[said] || ""}`);
    await f.wait(900 + 14 * cell.code.length);                             // to read it
    // a cell that reads what a cell above has just made ran by itself: it is shown, and not played again
    const own = await f.until(`(() => { const c = ${CELLS}[${k}]; return c.status !== "running" && c; })()`, 240000);
    if (own.status) { console.log(`cell ${k + 1}: ${own.status}, by itself`); f.say(`${n} cap ${++run} ${scene.says[said] || ""} It ran by itself, for what it reads was just made.`); await f.wait(1500); }
    let left = own.status ? again(scene, own) : 1;
    for (let tries = 0; left && tries < 12; tries++) {
      const at = await f.until(button(cell.line)), before = (await f.run(CELLS))[k].count, note = await f.run(box(CM + ".scrollDOM"));
      await f.click(...at, { ms: 700 });
      f.say(`${n} run ${++run}`);
      f.move(note[0] + 10, at[1] + 40, 700);       // to the note's margin: on a page it would open a preview of what passes under it
      f.few(true);
      const done = await f.until(`(() => { const c = ${CELLS}[${k}]; return c.count !== ${before} && /ok|error/.test(c.status) ? c : null; })()`, 240000);
      f.few(false);
      f.say(`${n} out ${run}`);
      console.log(`cell ${k + 1}: ${done.status} ${done.result.slice(0, 90).replace(/\n/g, " ")}`);
      left = again(scene, done);
      await f.wait(left ? 1200 : 1800 + Math.min(3200, 5 * done.result.length));
    }
    if (k === many - 1) await whole(f, cell.line);
    const now = await pieces();
    if (now > 1.2 * seen) { seen = now; await recentre(f); await f.wait(2600); }     // pages came in: what they became
  }
}

async function look(f, n, scene) {
  const [l, t, r, b] = await f.run(box(V + `.contentEl.querySelector("canvas")`));
  f.say(`${n} cap 1 ${scene.look}`);
  await recentre(f);
  await f.wait(1500);
  await f.move(l + 40, t + (b - t) * 0.72, 600);
  await f.drag(l + (r - l) * 0.7, t + (b - t) * 0.62, scene.seconds * 600);        // turned by hand, slowly
  await f.wait(700);
  // and one piece of it opened: the one nearest to the middle, by resting on it
  const at = await f.run(`(() => { const v = ${V}, box = v.contentEl.querySelector("canvas").getBoundingClientRect(), mid = [box.width / 2, box.height * 0.45];
    const on = v.graph.graphData().nodes.filter((n) => /^[0-9a-f]{16}/.test(String(n.id)) && n.level !== "page" && !n.force).map((n) => { const s = v.graph.graph2ScreenCoords(n.x, n.y, n.z); return [s.x, s.y, Math.hypot(s.x - mid[0], s.y - mid[1])]; })
      .filter((s) => s[0] > 60 && s[0] < box.width - 60 && s[1] > 80 && s[1] < box.height - 160).sort((a, b) => a[2] - b[2])[0];
    return on ? [box.left + on[0], box.top + on[1]] : null; })()`);
  if (at) await f.move(...at, 1200);
  await f.wait(scene.seconds * 400);
}

export default async (f) => {
  const { scenes } = JSON.parse(readFileSync(process.env.CASE, "utf8"));
  for (const [n, scene] of scenes.entries()) {
    if (scene.slide) continue;
    f.say(`${n} start`);
    await (scene.play ? play : look)(f, n, scene);
    f.say(`${n} end`);
  }
};
