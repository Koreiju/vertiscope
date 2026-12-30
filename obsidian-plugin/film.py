"""Cuts what `film.mjs` recorded into one GIF: draws the pointer (a captured frame has none), eases the camera's zooms, writes
the captions, joins the scenes with a short fade.

    python film.py <cut.json> <out.gif>        and the same as <out>.mp4, to look at frame by frame
    python film.py <cut.json> <out.mp4>        the film alone, for a long one; <out>.json says how long it is and what jumped in it

A cut is {"size": [960, 600], "fps": 15, "clips": [{
    "dir": "...",                     a folder of film.mjs
    "from": ["enter", -0.5],          seconds, or a say of the scene and seconds after it
    "to": ["enter", 6],
    "speed": 1.5,                     or [[seconds of the clip, speed], ...]
    "zoom": [[0, 0.5, 0.5, 1], ...],  seconds of the clip, middle (share of the width and height), how close
    "caption": "Open a page.",        or [[seconds of the clip, "words"], ...]; a second may be [say, seconds after it] here too
    "waits": [[say, say, 2], ...]     what lies between the two is shown in so many seconds, with how fast it goes in a corner
}]}

Two more kinds of clip, for a real-case (331, "movie slides"):

    {"slide": ["> the user's words", "what it is about"], "seconds": 4}
    {"pair": [clip, clip], "names": ["as it was", "now"], "lines": ["distance", "glow"], "caption": ...}
                                      two takes of one scene beside each other; under each its `track.json`, drawn as it
                                      happens: {"at": when it began, "rows": [[ms, value, value], ...], "marks": [[ms, "words"], ...]}
"""
import bisect
import json
import os
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

FADE = 0.35
FFMPEG = os.environ.get("FFMPEG", "ffmpeg")          # one that knows palettegen (2015 on)


def ease(k: float) -> float:
    k = min(1.0, max(0.0, k))
    return k * k * (3 - 2 * k)


def between(keys: list, t: float) -> list:
    """The value of a list of [time, *values] at t, eased from one key to the next."""
    i = bisect.bisect_right([k[0] for k in keys], t)
    if i == 0 or i == len(keys):
        return list(keys[max(0, i - 1)][1:])
    a, b = keys[i - 1], keys[i]
    k = ease((t - a[0]) / (b[0] - a[0]))
    return [x + (y - x) * k for x, y in zip(a[1:], b[1:])]


class Clip:
    def __init__(self, spec: dict, size: tuple):
        self.dir, self.spec, self.size = Path(spec["dir"]), spec, size
        film = json.loads((self.dir / "film.json").read_text())
        self.frames, self.events = sorted(film["frames"], key=lambda f: f["t"]), film["events"]
        says = {s["text"]: s["t"] for s in film["says"]}
        t0 = self.frames[0]["t"]
        when = self.when = lambda w: t0 + w if isinstance(w, (int, float)) else says[w[0]] + w[1]
        self.a, self.b = when(spec["from"]), min(when(spec["to"]), self.frames[-1]["t"])
        self.at = [f["t"] for f in self.frames]
        self.moved = [e["t"] for e in self.events]
        speed = spec.get("speed", 1)
        speeds = [[0, speed]] if isinstance(speed, (int, float)) else speed
        self.waits = [(says[a], says[b], (says[b] - says[a]) / secs) for a, b, secs in spec.get("waits", []) if says[b] - says[a] > secs]
        self._times, t = [], self.a          # the moment of the recording at every hundredth of a second shown
        while t < self.b:
            self._times.append(t)
            to = t + (self.fast(t) or between(speeds, len(self._times) / 100)[0]) / 100
            t = next((b for a, b, _ in self.waits if a <= t < b < to), to)      # a wait ends where it ends
        self.seconds = len(self._times) / 100
        for key in ("caption", "zoom"):
            if isinstance(spec.get(key), list):
                self.spec = {**self.spec, key: [[self.shown(when(k[0])) if isinstance(k[0], list) else k[0], *k[1:]] for k in spec[key]]}

    def fast(self, t: float) -> float:
        """How many times faster a wait goes, 0 outside of one."""
        return next((k for a, b, k in self.waits if a <= t < b), 0)

    def source(self, shown: float) -> float:
        """The moment of the recording shown at this second of the clip."""
        return self._times[min(len(self._times) - 1, max(0, int(shown * 100)))]

    def shown(self, t: float) -> float:
        return bisect.bisect_left(self._times, t) / 100

    def jumps(self) -> list:
        """What the tracker caught, at the second of the clip where it shows."""
        t = json.loads((self.dir / "track.json").read_text())
        marks = [[t["at"] + ms / 1000, said] for ms, said in t["marks"]] + flashes(self.dir, [f for f in self.frames if self.a <= f["t"] < self.b])
        return [[self.shown(at), said] for at, said in marks if self.a <= at < self.b]

    def pointer(self, t: float) -> tuple | None:
        i = bisect.bisect_right(self.moved, t)
        if not i:
            return None
        a, b = self.events[i - 1], self.events[min(i, len(self.events) - 1)]
        k = (t - a["t"]) / (b["t"] - a["t"]) if 0 < b["t"] - a["t"] < 0.1 else 0
        press = max((e["t"] for e in self.events[:i] if e["type"] == "mousePressed"), default=-9)
        return a["x"] + (b["x"] - a["x"]) * k, a["y"] + (b["y"] - a["y"]) * k, t - press

    def draw(self, shown: float) -> Image.Image:
        t = self.source(shown)
        im = Image.open(self.dir / self.frames[max(0, bisect.bisect_right(self.at, t) - 1)]["name"]).convert("RGB")
        W, H = im.size
        cx, cy, near = between(self.spec.get("zoom", [[0, 0.5, 0.5, 1]]), shown)
        w = W / near
        h = w * self.size[1] / self.size[0]
        left, top = min(W - w, max(0, cx * W - w / 2)), min(H - h, max(0, cy * H - h / 2))
        out = im.resize(self.size, Image.LANCZOS, (left, top, left + w, top + h))
        p = self.pointer(t) if self.spec.get("pointer", True) else None
        if p:
            k = W / 1280                                  # the pointer is logged in the window's own pixels
            x, y = (p[0] * k - left) / w * self.size[0], (p[1] * k - top) / h * self.size[1]
            draw_pointer(out, x, y, p[2])
        if self.fast(t) >= 1.5:
            chip(out, "%d× faster" % round(self.fast(t)))
        return out


def flashes(folder: Path, frames: list) -> list:
    """When something in the world's part of the picture changed and was as before within five frames, whatever made it: a thing
    that moves does not come back (334, "link flickering": every frame that drew the links anew flashed). One line for those less
    than a second apart."""
    import numpy as np
    world = json.loads((folder / "film.json").read_text()).get("world")
    if not world:
        return []
    found, last = [], []
    for f in frames:
        im = Image.open(folder / f["name"]).convert("RGB")
        W, H = im.size
        now = np.asarray(im.crop((round(world[0] * W), round(world[1] * H), round(world[2] * W), round(world[3] * H))).reduce(2)).max(axis=2).astype(np.int16)
        last = [*last[-5:], (f["t"], now)]
        for k in range(2, len(last)):
            before, then = last[-1 - k], last[-k]
            if f["t"] - before[0] > 0.25:
                break
            back = (np.abs(now - before[1]) < 14) & (np.abs(then[1] - before[1]) > 28)
            if back.sum() > 40:
                if found and then[0] - found[-1][-1] < 1:
                    if then[0] - found[-1][-1] > 0.05:
                        found[-1].append(then[0])
                else:
                    found.append([then[0]])
                break
    return [[at[0], "the world flashed%s" % (" %d times in %.0f s" % (len(at), max(1, at[-1] - at[0])) if len(at) > 1 else "")] for at in found]


def chip(im: Image.Image, text: str) -> None:
    d, font = ImageDraw.Draw(im), ImageFont.truetype("seguisb.ttf", round(im.size[1] / 36))
    w, h = d.textlength(text, font=font) + 24, round(im.size[1] / 36) + 14
    d.rounded_rectangle([im.size[0] - w - 14, im.size[1] - h - 34, im.size[0] - 14, im.size[1] - 34], h // 2, fill=(255, 200, 87))
    d.text((im.size[0] - w - 2, im.size[1] - 34 - h / 2), text, font=font, fill=(20, 20, 26), anchor="lm")


def words(d: ImageDraw.ImageDraw, text: str, font, width: int) -> list:
    """The text in lines no wider than this."""
    lines = [""]
    for w in text.split():
        longer = (lines[-1] + " " + w).strip()
        lines = lines + [w] if lines[-1] and d.textlength(longer, font=font) > width else lines[:-1] + [longer]
    return lines


class Slide:
    """Words alone. A line that begins with > is the user's own, and stands larger, with a bar beside it."""

    def __init__(self, spec: dict, size: tuple):
        self.seconds, self.spec, (W, H) = spec.get("seconds", 4), spec, size
        self.im = Image.new("RGB", size, (12, 12, 18))
        d, rows = ImageDraw.Draw(self.im), []
        for text in spec["slide"]:
            own = text.startswith("> ")
            font = ImageFont.truetype("seguisbi.ttf" if own else "segoeui.ttf", round(H / (17 if own else 24)))
            rows += [(line, font, own) for line in words(d, text[2:] if own else text, font, round(W * 0.8))] + [("", font, False)]
        y = (H - sum(f.size * 1.4 for _, f, _ in rows[:-1])) / 2
        for line, font, own in rows[:-1]:
            if own:
                d.rectangle([W * 0.075, y + 2, W * 0.075 + 3, y + font.size * 1.4], fill=(255, 200, 87))
            d.text((W * 0.1, y), line, font=font, fill=(255, 255, 255) if own else (176, 178, 192))
            y += font.size * 1.4

    def draw(self, shown: float) -> Image.Image:
        return self.im


class Pair:
    """Two takes of one scene beside each other, each over what was measured in it."""
    COLOURS = [(150, 156, 176), (255, 200, 87)]

    def __init__(self, spec: dict, size: tuple):
        W, H = size
        self.spec, self.size, self.w, self.h, self.top = spec, size, (W - 30) // 2, round(H * 0.66), 44
        self.clips = [Clip({"pointer": False, **c}, (self.w, self.h)) for c in spec["pair"]]
        self.seconds = min(c.seconds for c in self.clips)
        self.tracks = []
        for c in self.clips:
            t = json.loads((c.dir / "track.json").read_text())
            skip = (c.a - t["at"]) * 1000               # the strip begins where the clip does
            self.tracks.append((c.a, [[r[0] - skip, *r[1:]] for r in t["rows"] if r[0] >= skip], [[ms - skip, said] for ms, said in t["marks"] if ms >= skip]))
        self.most = [max(r[i + 1] for _, rows, _ in self.tracks for r in rows) or 1 for i in range(len(spec["lines"]))]

    def draw(self, shown: float) -> Image.Image:
        W, H = self.size
        out, small = Image.new("RGB", self.size, (12, 12, 18)), ImageFont.truetype("segoeui.ttf", round(H / 34))
        d = ImageDraw.Draw(out)
        for n, (c, (at, rows, marks)) in enumerate(zip(self.clips, self.tracks)):
            x, y0, y1 = 10 + n * (self.w + 10), self.top + self.h + 30, H - 12
            d.text((x + 4, 10), self.spec["names"][n], font=ImageFont.truetype("seguisb.ttf", round(H / 26)), fill=(255, 255, 255))
            out.paste(c.draw(shown), (x, self.top))
            ends, now = (c.b - at) * 1000, (c.source(shown) - at) * 1000
            to = lambda ms, v, i: (x + ms / ends * self.w, y1 - v / self.most[i] * (y1 - y0))
            for i, name in enumerate(self.spec["lines"]):
                line = [to(r[0], r[i + 1], i) for r in rows if r[0] <= min(now, ends)]
                if len(line) > 1:
                    d.line(line, fill=self.COLOURS[i], width=2)
                d.text((x + 4 + 90 * i, y0 - 25), name, font=small, fill=self.COLOURS[i])
            for ms, said in marks:
                if ms <= min(now, ends):
                    a = to(ms, 0, 0)[0]
                    d.line([(a, y0), (a, y1)], fill=(255, 92, 92), width=1)
                    if now - ms < 420:
                        d.rectangle([x, self.top, x + self.w - 1, self.top + self.h - 1], outline=(255, 92, 92), width=3)
            count = sum(ms <= now for ms, _ in marks)
            d.text((x + self.w - 4, y0 - 25), "%d jump%s" % (count, "" if count == 1 else "s"), font=small, fill=(255, 92, 92) if count else (120, 200, 140), anchor="ra")
        return out


def draw_pointer(im: Image.Image, x: float, y: float, since: float) -> None:
    """An arrow, drawn four times as large and shrunk, with a ring that opens on a press."""
    s, n = 4, 44
    pad = Image.new("RGBA", (n * s, n * s))
    d = ImageDraw.Draw(pad)
    if since < 0.4:
        r = (5 + 34 * since) * s
        d.ellipse([12 * s - r, 12 * s - r, 12 * s + r, 12 * s + r], outline=(255, 255, 255, int(230 * (1 - since / 0.4))), width=2 * s)
    arrow = [(0, 0), (0, 16.5), (3.9, 12.9), (6.4, 18.8), (9.1, 17.6), (6.6, 11.9), (11.8, 11.6)]
    pts = [((12 + a) * s, (12 + b) * s) for a, b in arrow]
    d.polygon(pts, fill=(255, 255, 255, 255))
    d.line([*pts, pts[0]], fill=(20, 20, 20, 255), width=int(1.4 * s), joint="curve")
    pad = pad.resize((n, n), Image.LANCZOS)
    im.paste(pad, (round(x) - 12, round(y) - 12), pad)


def caption(im: Image.Image, text: str, strength: float) -> None:
    if not text or strength <= 0:
        return
    W, H = im.size
    font, line = ImageFont.truetype("seguisb.ttf", round(H / 21)), round(H / 21)
    lines = words(ImageDraw.Draw(im), text, font, W - 120)
    w, h = max(font.getbbox(t)[2] for t in lines) + 36, round(line * (1.3 * len(lines) - 0.3)) + 22
    layer = Image.new("RGBA", (w, h))
    d = ImageDraw.Draw(layer)
    d.rounded_rectangle([0, 0, w - 1, h - 1], (line + 22) // 2, fill=(14, 14, 20, int(215 * strength)))
    for i, t in enumerate(lines):
        d.text((w / 2, 11 + line * (0.5 + 1.3 * i)), t, font=font, fill=(255, 255, 255, int(255 * strength)), anchor="mm")
    im.paste(layer, ((W - w) // 2, H - h - 20), layer)


def main() -> None:
    cut, out = json.loads(Path(sys.argv[1]).read_text(encoding="utf8")), Path(sys.argv[2])
    size, fps = tuple(cut["size"]), cut["fps"]
    clips = [(Slide if "slide" in c else Pair if "pair" in c else Clip)(c, size) for c in cut["clips"]]
    starts, s = [], 0.0
    for c in clips:
        starts.append(s)
        s += c.seconds - FADE
    total = s + FADE
    mp4 = out.with_suffix(".mp4")
    if out == mp4:
        jumps = [[round(a + t, 1), said] for c, a in zip(clips, starts) if isinstance(c, Clip) for t, said in c.jumps()]
        out.with_suffix(".json").write_text(json.dumps({"seconds": round(total), "took": round(sum(c.b - c.a if isinstance(c, Clip) else c.seconds for c in clips)), "jumps": jumps}))
    ff = subprocess.Popen([FFMPEG, "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{size[0]}x{size[1]}", "-r", str(fps), "-i", "-",
                           "-c:v", "libx264", "-crf", str(cut.get("crf", 12)), "-pix_fmt", "yuv420p", str(mp4)], stdin=subprocess.PIPE)
    for i in range(int(total * fps)):
        t, im = i / fps, None
        for c, a in zip(clips, starts):
            here = t - a
            if not 0 <= here < c.seconds:
                continue
            f = c.draw(here)
            said = c.spec.get("caption", "")
            said = [[0, said]] if isinstance(said, str) else said
            k = bisect.bisect_right([w[0] for w in said], here) - 1
            until = said[k + 1][0] if k + 1 < len(said) else c.seconds
            caption(f, said[k][1], min(1, max(0, min((here - said[k][0] - 0.25) / 0.3, (until - 0.1 - here) / 0.3))))
            im = f if im is None else Image.blend(im, f, ease(here / FADE))
        ff.stdin.write((im or Image.new("RGB", size)).tobytes())
    ff.stdin.close()
    if ff.wait():
        sys.exit("ffmpeg failed")
    if out == mp4:
        return print(f"{total:.1f} s, {out.stat().st_size / 1e6:.1f} MB")
    subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-i", str(mp4), "-filter_complex",
                    f"split[a][b];[a]palettegen=max_colors={cut.get('colours', 160)}:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle", str(out)], check=True)
    print(f"{total:.1f} s, {int(total * fps)} frames, {out.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
