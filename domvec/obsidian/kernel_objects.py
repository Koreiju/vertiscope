"""The base API objects inside a note's kernel (G-279; the mothership's F.2).

`docs/RESERVOIR_DESIGN.md` §4: the three base objects are kernel objects,
typed and read-only. `Database` is the first: `search(query)` over this
workspace's retrieval, and `cypher(query)` READ-ONLY over its store. Both go
through the sidecar's own routes, so a cell sees exactly what the app sees
and cannot write the store behind the lifecycle's back.

`BOOT` runs in the kernel before each cell (idempotent: it defines the
objects once). WebBrowser waits on the browser cell; Agent on the local model.

`search(query, db=True, duckduckgo=False, k=8)` is the first computation-graph
artifact's Python (RESERVOIR_DESIGN §6b; PLUGIN_GOAL item 32: "the minimal most
python code representation for calling a "search" function either in the db or
also in duckduckgo or just duckduckgo"). `db` is `Database.search`. DuckDuckGo
is the BROWSER CELL's web search, never a scraper of the kernel's own: the
kernel cannot reach the plugin, so it records an ASK, the sidecar drains the
asks after the cell (`DRAIN`, `asks`) and returns them in the reply, and the
plugin hands the query to the browser cell -- whose captured results reach
the store, and so `db`, like any page.
"""

import ast
import json

import re

#: Cypher that would write, or call a procedure (a checkpoint, an install),
#: is refused: the kernel reads the store, it does not edit it.
WRITES = re.compile(r"\b(CREATE|MERGE|SET|DELETE|DETACH|REMOVE|DROP|ALTER|COPY|INSTALL|LOAD|CALL|IMPORT|EXPORT)\b", re.I)

#: Planted (`G-457`): disables the minimal gym Python API (`Browser.chunks` Soup + `Browser.chain()` + `Tools`).
PLANT_NO_GYM_API = [False]

BOOT = r'''
import domvec.fence_api as _domvec_fa
if "Database" not in globals():
    globals().update(_domvec_fa.connect(%(base)r))
if not %(plant_no_gym)r:
    if "Browser" not in globals():
        globals().update(_domvec_fa.gym())
else:
    for _nm in ("Browser", "Tools", "browser"):
        globals().pop(_nm, None)
'''

#: Run after each cell: the asks its calls recorded, as the repr of a JSON string.
DRAIN = "_domvec_drain_asks()"


def parse_asks(reply) -> list:
    """The asks out of `DRAIN`'s reply; [] for anything else."""
    try:
        v = (reply or {}).get("value")
        got = json.loads(ast.literal_eval(v)) if v else []
        return [a for a in got if isinstance(a, dict)]
    except Exception:                               # noqa: BLE001
        return []


def boot(base: str) -> str:
    """The bootstrap for a kernel talking to the sidecar at `base`."""
    return BOOT % {"base": base, "plant_no_gym": bool(PLANT_NO_GYM_API[0])}


#: The vault facade (P-N4): "a facade for [the vault interface] to expose local
#: jupyter terminals to the filestructure and space". Defined once per kernel;
#: each run sets `Vault.here` to the running note's folder and moves the
#: kernel's working directory there, so a cell's `open("data.csv")` reads the
#: file beside its note. Reads anywhere in the vault; writes only inside it and
#: never into `.obsidian` or `.git` -- Obsidian's own file watcher then shows
#: what a cell wrote, as it shows any file.
VAULT_BOOT = r'''
if "Vault" not in globals():
    import os as _os, fnmatch as _fn
    from pathlib import Path as _P

    class _Vault:
        """Vault: the notes' file structure. here, ls(path), read(path), write(path, text), glob(pattern)."""

        _GUARDED = (".obsidian", ".git")

        def __init__(self, root):
            self.root = _P(root).resolve()
            self.here = self.root

        def _at(self, path, writing=False):
            p = (self.here / str(path)).resolve() if not str(path).startswith("/") else (self.root / str(path).lstrip("/")).resolve()
            if p != self.root and self.root not in p.parents:
                raise PermissionError("outside the vault: %%s" %% path)
            rel = p.relative_to(self.root).parts
            if writing and rel and rel[0] in self._GUARDED:
                raise PermissionError("the vault's own settings are not written from a cell: %%s" %% path)
            return p

        def ls(self, path="."):
            """Files in a folder.

            The entries of a vault folder."""
            p = self._at(path)
            return sorted((c.name + ("/" if c.is_dir() else "")) for c in p.iterdir() if c.name not in self._GUARDED)

        def read(self, path):
            """Read a file.

            A vault file's text."""
            return self._at(path).read_text(encoding="utf-8")

        def write(self, path, text):
            """Write a file.

            Write a vault file (inside the vault, never .obsidian or .git)."""
            p = self._at(path, writing=True)
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(str(text), encoding="utf-8")
            return p.relative_to(self.root).as_posix()

        def glob(self, pattern):
            """Files matching a pattern.

            Vault paths matching a glob pattern."""
            out, root = [], str(self.root)
            for at, folders, files in _os.walk(root):   # names only: asking each file what it is took 5 s in 6,600
                rel = _os.path.relpath(at, root).replace(_os.sep, "/")
                pre = "" if rel == "." else rel + "/"
                if not pre:
                    folders[:], files = [f for f in folders if f not in self._GUARDED], [f for f in files if f not in self._GUARDED]
                out += [pre + f for f in files if _fn.fnmatch(pre + f, pattern)]
            return sorted(out)

        def __repr__(self):
            return "Vault(here=%%r)" %% self.here.relative_to(self.root).as_posix()

    Vault = _Vault(%(root)r)
    vault = Vault  # 255: lowercase
Vault.here = Vault._at("/" + %(folder)r) if %(folder)r else Vault.root
_os.chdir(Vault.here if Vault.here.is_dir() else Vault.root)

if "Chat" not in globals():
    class _Chat:
        """Chat: the chat note's turns as live state (G-412; spec 13h). `messages(note=None)` -- the
        turns of a note (default: this one) as [{role, content}], read from the note itself: the note
        is the record, this is its mirror. A cell that reads it re-runs when a turn is written."""
        def messages(self, note=None):
            """The note's turns, oldest first.

            The note's turns, oldest first: [{role: user|assistant, content}]."""
            path = note or globals().get("_domvec_note") or ""
            text = (Vault.root / path).read_text(encoding="utf-8") if path else ""
            out, cur = [], None
            for line in text.split(chr(10)):
                if line.startswith("> **You** "):
                    if cur: out.append(cur)
                    cur = {"role": "user", "content": line[len("> **You** "):]}
                elif cur and cur["role"] == "user" and line.startswith("> "):
                    cur["content"] += chr(10) + line[2:]
                elif line.strip().startswith(chr(96) * 3 + "chat"):
                    break
                elif cur and cur["role"] == "user" and line.strip():
                    out.append(cur); cur = {"role": "assistant", "content": line}
                elif cur and cur["role"] == "assistant":
                    cur["content"] += chr(10) + line
            if cur: out.append(cur)
            for m in out: m["content"] = m["content"].strip()
            return out
        def send(self, prompt, note=None, system=None):
            """Send a prompt to the chat.

            Stream `prompt` through the target markdown notebook's ` ```chat ` cell in-context (`G-452`)."""
            target = str(note or globals().get("_domvec_note") or "").strip()
            _domvec_asks.append({
                "chat_send": {
                    "prompt": str(prompt),
                    "note": target,
                    "system": None if system is None else str(system),
                }
            })
            return {"asked": "chat_send", "note": target, "prompt": str(prompt)[:120], "pending": True}
        def ask(self, prompt, context=None, system=None, session=None):
            """Ask the chat model.

            Synchronous multi-turn quantized chat call (`POST /chat_stream`, `G-444` + `G-457`)."""
            sid = str(session or globals().get("_domvec_note") or "kernel-chat")
            pins = []
            for i, c in enumerate(context or []):
                if isinstance(c, str):
                    pins.append({"cid": f"ctx:{i}", "text": c})
                elif isinstance(c, dict):
                    pins.append({"cid": str(c.get("cid") or f"ctx:{i}"), "url": str(c.get("url") or ""), "text": str(c.get("text") or c.get("markdown") or "")})
            # 253: the sidecar reads `session` / `pins` and streams PLAIN text (it never sent
            # SSE `data:` lines), so this returned "" for every prompt until 2026-12-07.
            body = {"session": sid, "prompt": str(prompt), "pins": pins}
            if system is not None:
                body["system"] = str(system)
            req = _ur.Request(Database._base + "/chat_stream", data=_json.dumps(body).encode(),
                              headers={"content-type": "application/json"})
            with _ur.urlopen(req, timeout=300) as r:
                return r.read().decode("utf-8", "replace").strip()
        def __repr__(self):
            return "Chat(messages, send, ask)"
    Chat = _Chat()
    Chat.ask = _Chat.ask.__get__(Chat, _Chat)

if "answer" not in globals():
    import re as _re_answer

    def _domvec_card_path(name):
        """A card's vault path: the path itself, else `domvec/graph/<name>.md` (where
        `create` puts every card), else a card there whose name matches as the plane
        keys names (`editorcalls.ts` pathOf). Never a walk of the whole vault: run 89's
        first `answer` walked `build/` (250k+ files) and timed out at 60 s."""
        n = str(name)
        for cand in (n if n.endswith(".md") else n + ".md", "domvec/graph/" + (n if n.endswith(".md") else n + ".md")):
            if (Vault.root / cand).is_file():
                return cand
        key = lambda s: _re_answer.sub(r"\s+", "_", s.strip().lower())
        k = key(n[:-3] if n.endswith(".md") else n)
        folder = Vault.root / "domvec" / "graph"
        if folder.is_dir():
            for f in sorted(folder.glob("*.md")):
                if key(f.stem) == k:
                    return "domvec/graph/" + f.name
        return None

    def answer(name):
        """The reader's answer on a card.

        The reader's answer to the LAST review asked on a card (`review(name, question)`):
        the text after its `**answer:**`, or None while the reader has not written one.
        With `create` and `review`, the propose-and-approve loop (PLUGIN_GOAL 179, 180)."""
        p = _domvec_card_path(name)
        if not p:
            raise ValueError("no card %%s" %% name)
        text = Vault.read("/" + p)
        blocks = _re_answer.findall(r"(?m)^> \[!question\] review\n((?:>.*\n?)*)", text)
        if not blocks:
            return None
        m = _re_answer.search(r"(?m)^> \*\*answer:\*\*[ \t]*(.*(?:\n> (?!\*\*answer).*)*)", blocks[-1])
        got = "\n".join(l[2:] if l.startswith("> ") else l for l in (m.group(1) if m else "").split("\n")).strip()
        return got or None
'''


def vault_boot(root: str, note: str) -> str:
    """The vault facade for a kernel running `note` (vault-relative) under `root`."""
    folder = note.rsplit("/", 1)[0] if "/" in note else ""
    return VAULT_BOOT % {"root": root, "folder": folder}

#: Run after each cell: back to the vault root, out of the note's folder.
VAULT_DONE = "_os.chdir(Vault.root)"
