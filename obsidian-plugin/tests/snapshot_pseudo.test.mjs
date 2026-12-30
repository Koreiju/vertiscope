// 330: a page's decoration is drawn as the page draws it: "[" / "" is a bracket, and what is read aloud for it is not shown.
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { parseHTML } from "linkedom";
import { snapshotScript } from "../src/snapshotscript.ts";

const drawn = (before, after) => {
  const { document } = parseHTML("<!doctype html><html><body><div><span>edit</span></div></body></html>");
  document.evaluate = () => ({ singleNodeValue: document.querySelector("span") });
  const style = (content) => ({ display: "block", visibility: "visible", backgroundColor: "rgb(255, 255, 255)", color: "rgb(0, 0, 0)", fontSize: "16px", fontFamily: "serif", getPropertyValue: (p) => (p === "content" ? content : "") });
  const ctx = { document, location: { href: "http://x.test/page" }, Date, Math, Array, Set, Map, JSON, String, SVGElement: class {}, XMLSerializer: class { serializeToString() { return ""; } },
    getComputedStyle: (el, which) => style(el.tagName === "SPAN" ? (which === "::before" ? before : which === "::after" ? after : "") : "") };
  vm.createContext(ctx);
  return JSON.stringify(vm.runInContext(snapshotScript(["/html/body/div/span"], false), ctx)).replace(/<[^>]*>/g, "");
};

test("a bracket with a silent reading is the bracket alone (planted: the whole of the property)", () => {
  assert.match(drawn('"[" / ""', '"]" / ""'), /\[edit\]/);
  assert.match(drawn('"a" "b"', "none"), /abedit/);
  assert.match(drawn('"/ "', "none"), /\/ edit/);
});
