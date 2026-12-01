"""A `domvec: chat` note, rewritten as a standard note with a ```chat fence.

2026-11-30: "chat panels also follow a standard fence way of existing, while
keeping the fence-based inner and outer rendering formats ... each of our
different types of cells still exist on the same unified space and panel
type, same as what was done for web chunks."

The old note held its turns as `## You` / `## <model>` sections under
`domvec: chat` frontmatter and was drawn by its own panel. The fence form is
the ```chat cell's own (241): each prompt a `> **You** ...` quote, the reply
below it, the ```chat fence after the last turn. A `model:` key is kept.

    python -m domvec.obsidian.chat_fence <folder> [--write]
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

FENCE = "`" * 3
_FRONT = re.compile(r"\A---\r?\n(.*?)\r?\n---\r?\n", re.S)


def is_chat_note(text: str) -> bool:
    m = _FRONT.match(text)
    return bool(m) and any(l.strip() == "domvec: chat" for l in m.group(1).splitlines())


def convert(text: str, title: str = "") -> str:
    """The fence form of a `domvec: chat` note; other text is returned as is."""
    if not is_chat_note(text):
        return text
    m = _FRONT.match(text)
    keep = [l for l in m.group(1).splitlines() if l.strip() and l.strip() != "domvec: chat"]
    body = text[m.end():]
    parts = re.split(r"^## (.+?)\s*$", body, flags=re.M)
    out = []
    pre = parts[0].strip()
    if pre and pre != "Ask here; snap cells to my edges for context.":
        out.append(pre)
    for i in range(1, len(parts), 2):
        who, said = parts[i].strip(), parts[i + 1].strip()
        if who == "You":
            out.append("> **You** " + "\n> ".join(said.splitlines()))
        elif said:
            out.append(said)
    # A note with no text of its own has no chunk, so no world node: in the ego
    # view it would vanish (B-242). Its title becomes its heading.
    if title and not out:
        out.append("# " + title)
    head = ("---\n" + "\n".join(keep) + "\n---\n\n") if keep else ""
    return head + "\n\n".join(out + [FENCE + "chat\n" + FENCE]) + "\n"


def main(argv) -> int:
    root = Path(argv[0]) if argv else Path("domvec")
    write = "--write" in argv
    hit = []
    for p in sorted(root.rglob("*.md")):
        t = p.read_text(encoding="utf-8")
        if is_chat_note(t):
            hit.append(str(p))
            if write:
                p.write_text(convert(t, p.stem), encoding="utf-8", newline="")
    print({"chat_notes": len(hit), "written": write, "paths": hit})
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
