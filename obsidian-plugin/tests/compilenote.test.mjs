import { test } from "node:test";
import assert from "node:assert/strict";
import { compileNote, cellBody } from "../src/compilenote.ts";

const F = "```";
const cells = {
  "a/cell 1.md": `---\ndomvec: cell\nfrom: "n.md"\n---\n# cell 1\n\n${F}python\nx = 41 + 1\n${F}\n`,
  "a/cell 2.md": `---\ndomvec: cell\n---\n# cell 2\n\n[cell 3](a/cell%203.md)\n`,
  "a/cell 3.md": `---\ndomvec: cell\n---\n# cell 3\n\ny = x\n`,
  "a/loop.md": `---\ndomvec: cell\n---\n# loop\n\n[loop](a/loop.md)\n`,
};
const src = { cellText: (p) => cells[p] ?? null };

test("a pulled-out cell's link line compiles back to its body, in place", () => {
  const r = compileNote(`# n\n\nintro\n\n[cell 1](a/cell%201.md)\n\nafter`, src);
  assert.equal(r.inlined, 1);
  assert.match(r.text, /intro\n\n```python\nx = 41 \+ 1\n```\n\nafter/);
  assert.doesNotMatch(r.text, /domvec: cell|# cell 1/);
});

test("recursive, and a link to a non-cell stays a link", () => {
  const r = compileNote(`[cell 2](a/cell%202.md)\n[web](https://example.org)\n[note](other.md)`, src);
  assert.equal(r.inlined, 2);
  assert.match(r.text, /^y = x\n\[web\]\(https:\/\/example.org\)\n\[note\]\(other.md\)$/);
});

test("a cycle stops instead of looping", () => {
  const r = compileNote(`[loop](a/loop.md)`, src);
  assert.equal(r.text, "[loop](a/loop.md)");
});

test("cellBody drops frontmatter and the title", () => {
  assert.equal(cellBody(cells["a/cell 3.md"]), "y = x");
});
