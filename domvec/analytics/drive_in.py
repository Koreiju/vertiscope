"""The drive-in: a real-case, filmed from start to end (PLUGIN_GOAL 331, 333). For developing domvec, not one of a notebook's tools.

    from domvec.analytics.drive_in import film
    case = film("Journals and Publications", "research/Journals and Publications.md")
    case.slide("> the user's own words", "what it is about")
    case.play({"lists": "The web is asked for lists of journals."}, again="still to read")
    case.look("The world that grew meanwhile.")
    case.shoot()
    case                      # filming, N s; afterwards the film, and what jumped, flickered or came late in it

The notebook is copied without its results into an empty vault with an Obsidian and a server of its own, so no film shows the
reader's own notes. There every cell is run by its Run button, in order, once. What takes long is shown fast, and says how fast.

    python -m domvec.analytics.drive_in <slug>     shoots the case.json of that slug again
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

import psutil

from domvec.buildroot import REPO_ROOT, build_path

PLUGIN = REPO_ROOT / "obsidian-plugin"
PORT, CDP = 8787, 9333                      # beside the reader's own server and window
SIZE = [1280, 800]
OUTPUT = re.compile(r"\n*<!-- nb-output[^>]*-->\n.*?<!-- /nb-output -->\n*", re.S)
REST = 2.2                                  # seconds on screen for a wait, however long it was
FFMPEG = os.environ.get("FFMPEG") or str(next(iter(sorted((Path.home() / "Documents").glob("ffmpeg-*/bin/ffmpeg.exe"))), "ffmpeg"))


class Case:
    def __init__(self, title: str, note: str = ""):
        vault = getattr(sys.modules["__main__"], "Vault", None)
        self.title, self.scenes = title, []
        self.root = Path(vault.root) if vault else Path.cwd()
        self.note = str((self.root / note).resolve()) if note else ""
        self.home = build_path("drive-in", re.sub(r"\W+", "-", title.lower()).strip("-"))

    def slide(self, *lines: str, seconds: float = 6):
        """Words alone; a line that begins with > is the user's own."""
        self.scenes.append({"slide": list(lines), "seconds": seconds})

    def play(self, says: dict = {}, again: str = ""):
        """Every cell of the notebook by its Run button. says: {how a cell's code begins: its caption}. A cell whose result is
        "<number> <again>" is run until the number is 0."""
        self.scenes.append({"play": Path(self.note).name, "says": says, "again": again})

    def look(self, says: str, seconds: float = 9):
        """Closer into the world and back out."""
        self.scenes.append({"look": says, "seconds": seconds})

    def shoot(self):
        """Starts it. While it is being filmed, a second call starts nothing: a cell may run again by itself."""
        if _going(self.home):
            return
        self.home.mkdir(parents=True, exist_ok=True)
        _write(self.home / "case.json", {"title": self.title, "note": self.note, "scenes": self.scenes, "film": str(self.root / "drive-in" / (self.home.name + ".mp4"))})
        with open(self.home / "shoot.log", "w", encoding="utf-8") as log:
            film = subprocess.Popen([sys.executable, "-X", "utf8", "-m", "domvec.analytics.drive_in", self.home.name], cwd=REPO_ROOT, stdin=subprocess.DEVNULL,
                                    stdout=log, stderr=subprocess.STDOUT, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        _write(self.home / "state.json", {"doing": "setting the stage", "since": time.time(), "pid": film.pid})

    def _repr_markdown_(self) -> str:
        s = _read(self.home / "state.json") or {"doing": "not filmed yet"}
        if s["doing"] != "done":
            return "%s%s" % (s["doing"], ", %d s" % (time.time() - s["since"]) if "since" in s else "")
        rows = "\n".join("- %d:%04.1f %s" % (t // 60, t % 60, what) for t, what in s["jumps"]) or "- nothing jumped, flickered or came late"
        return "![[%s]]\n\n%d s, from %d s as it happened. The tracker:\n%s" % (Path(s["film"]).name, s["seconds"], s["took"], rows)


def film(title: str, note: str = "") -> Case:
    return Case(title, note)


def _going(home: Path) -> bool:
    return psutil.pid_exists((_read(home / "state.json") or {}).get("pid") or -1)


def _read(p: Path):
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None


def _write(p: Path, what) -> None:
    p.write_text(json.dumps(what, indent=1, ensure_ascii=False), encoding="utf-8")


def _stage(case: dict, stage: Path) -> None:
    """An empty vault with the notebook in it, its server, and an Obsidian of its own: the world left, the notebook right."""
    from domvec.obsidian import controls
    from domvec.obsidian.live import Live
    from domvec.obsidian.newuser import _health, _rmtree
    if _health(PORT):
        raise RuntimeError("port %d already answers: another film, or a reader's server" % PORT)
    _rmtree(stage)
    vault, own = stage / "vault", stage / "vault" / ".obsidian"
    controls.setup_vault(vault, sidecar_url="http://127.0.0.1:%d" % PORT, register_in_obsidian=False)
    _write(own / "app.json", {"propertiesInDocument": "hidden", "livePreview": True, "showInlineTitle": True})
    _write(own / "appearance.json", {"theme": "obsidian"})
    name = Path(case["note"]).name
    (vault / name).write_text(OUTPUT.sub("\n\n", Path(case["note"]).read_text(encoding="utf-8")), encoding="utf-8")
    up = controls.start_sidecar(vault / ".domvec" / "workspaces" / "default", PORT, supervise=False, wait_s=180)
    if not up["ok"]:
        raise RuntimeError("no server: %s" % up)
    up = controls.launch_obsidian(vault, CDP, profile=stage / "profile")
    if not up["ok"]:
        raise RuntimeError("no Obsidian: %s" % up)
    app = Live(sidecar="http://127.0.0.1:%d" % PORT, cdp="http://127.0.0.1:%d" % CDP)
    for _ in range(60):
        try:
            if app.evaluate("!!window.app?.workspace?.layoutReady"):
                break
        except Exception:                               # noqa: BLE001 -- the window is still opening
            pass
        time.sleep(1)
    print(app.evaluate("""(async () => {
        const s = (ms) => new Promise((r) => setTimeout(r, ms)), w = require("@electron/remote").getCurrentWindow();
        w.unmaximize(); w.setBounds({ x: -2600, y: 60, width: %d, height: %d });
        for (let i = 0; i < 10 && !document.querySelector(".modal-close-button"); i++) await s(500);      // "do you trust the author": the plugin is ours
        document.querySelectorAll(".modal-close-button").forEach((e) => e.click());
        await app.plugins.setEnable(true); await app.plugins.loadManifests(); await app.plugins.enablePluginAndSave("domvec-bridge");
        for (let i = 0; i < 60 && !window.__domvec; i++) await s(500);
        app.workspace.leftSplit.collapse(); app.workspace.rightSplit.collapse();
        app.commands.executeCommandById("domvec-bridge:domvec-open-graph"); await s(4000);
        app.workspace.getLeavesOfType("domvec-browser-view").forEach((l) => l.detach());
        const world = app.workspace.getLeavesOfType("domvec-graph-view")[0];
        world.view.searchField?.setPanel(false);
        const note = app.workspace.createLeafBySplit(world, "vertical");
        await note.openFile(app.vault.getAbstractFileByPath(%s)); await s(3000);
        app.workspace.getLeavesOfType("empty").forEach((l) => l.detach()); await s(1500);
        return JSON.stringify([w.getSize(), innerWidth, innerHeight, app.workspace.getLeavesOfType("markdown").length]);
    })()""" % (*SIZE, json.dumps(name))))
    app.close()


def _cut(case: dict, take: Path) -> dict:
    """The cut of what drivein.mjs marked: waits shortened, each cell with its caption."""
    said = [s["text"] for s in _read(take / "film.json")["says"]]
    clips = []
    for n, scene in enumerate(case["scenes"]):
        if "slide" in scene:
            clips.append(scene)
            continue
        mine = [s for s in said if s.startswith("%d " % n)]
        if len(mine) < 2:
            continue                                    # the take ended before it
        waits = [[s, s.replace(" run ", " out "), REST] for s in mine if " run " in s and s.replace(" run ", " out ") in mine]
        words = [[[s, 0], s.split(" ", 3)[3]] for s in mine if s.split(" ")[1] == "cap"]
        clips.append({"dir": str(take), "from": [mine[0], 0], "to": [mine[-1], 0], "waits": waits, "caption": words or ""})
    return {"size": SIZE, "fps": 30, "crf": 22, "clips": clips}


def shoot(slug: str) -> None:
    from domvec.obsidian.newuser import _kill_mine
    home = build_path("drive-in", slug)
    case, stage, take = _read(home / "case.json"), home / "stage", home / "take"
    state = lambda doing, **more: _write(home / "state.json", {"doing": doing, "since": time.time(), "pid": os.getpid(), **more})
    try:
        state("setting the stage")
        _stage(case, stage)
        state("filming")
        shutil.rmtree(take, ignore_errors=True)
        env = {**os.environ, "OBSIDIAN_CDP_PORT": str(CDP), "CASE": str(home / "case.json"), "FFMPEG": FFMPEG}
        ran = subprocess.run(["node", "film.mjs", "drivein.mjs", str(take)], cwd=PLUGIN, env=env).returncode
        state("cutting")
        _write(home / "cut.json", _cut(case, take))
        out = Path(case["film"])
        out.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run([sys.executable, "-X", "utf8", "film.py", str(home / "cut.json"), str(out)], cwd=PLUGIN, env=env, check=True)
        got = _read(out.with_suffix(".json"))           # what film.py says of the film: its length, and each jump at its second
        out.with_suffix(".json").unlink()
        state("done" if not ran else "the take stopped early: see shoot.log", film=str(out), **got)
    except Exception as e:                              # noqa: BLE001 -- the bare case shows it
        state("could not film: %s" % e)
        raise
    finally:
        _kill_mine(stage)


if __name__ == "__main__":
    shoot(sys.argv[1])
