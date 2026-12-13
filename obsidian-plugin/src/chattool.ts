/** A tool call written in a chat reply: the first balanced `{...}` whose single key is a
 *  toolspace ("browser", "code", "search", "vault"); null when there is none. */
export function toolCallIn(text: string): Record<string, any> | null {
  for (let i = text.indexOf("{"); i >= 0; i = text.indexOf("{", i + 1)) {
    let depth = 0, inStr = false;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (inStr) { if (ch === "\\") j++; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) {
        try {
          const v = JSON.parse(text.slice(i, j + 1));
          const keys = v && typeof v === "object" ? Object.keys(v) : [];
          if (keys.length === 1 && ["browser", "code", "search", "vault"].includes(keys[0])) return v;
        } catch { /* not JSON */ }
        break;
      }
    }
  }
  return null;
}
