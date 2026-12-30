"""Cuts what `film.mjs` recorded into one GIF: draws the pointer (a captured frame has none), eases the camera's zooms, writes
the captions, joins the scenes with a short fade.

    python film.py <cut.json> <out.gif>        and the same as <out>.mp4, to look at frame by frame

A cut is {"size": [960, 600], "fps": 15, "clips": [{
    "dir": "...",                     a folder of film.mjs
    "from": ["enter", -0.5],          seconds, or a say of the scene and seconds after it
    "to": ["enter", 6],
    "speed": 1.5,                     or [[seconds of the clip, speed], ...]
    "zoom": [[0, 0.5, 0.5, 1], ...],  seconds of the clip, middle (share of the width and height), how close
    "caption": "Open a page."         or [[seconds of the clip, "words"], ...]
}]}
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
        when = lambda w: t0 + w if isinstance(w, (int, float)) else says[w[0]] + w[1]
        self.a, self.b = when(spec["from"]), min(when(spec["to"]), self.frames[-1]["t"])
        self.at = [f["t"] for f in self.frames]
        self.moved = [e["t"] for e in self.events]
        speed = spec.get("speed", 1)
        self.speeds = [[0, speed]] if isinstance(speed, (int, float)) else speed
        self.seconds, s = 0.0, 0.0           # as shown
        while s < self.b - self.a:
            s += between(self.speeds, self.seconds)[0] / 100
            self.seconds += 0.01
        self._times = None

    def source(self, shown: float) -> float:
        """The moment of the recording shown at this second of the clip."""
        if self._times is None:
            self._times, s = [], 0.0
            for i in range(int(self.seconds * 100) + 2):
                self._times.append(s)
                s += between(self.speeds, i / 100)[0] / 100
        return self.a + self._times[min(len(self._times) - 1, max(0, int(shown * 100)))]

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
        w, h = W / near, H / near
        left, top = min(W - w, max(0, cx * W - w / 2)), min(H - h, max(0, cy * H - h / 2))
        out = im.resize(self.size, Image.LANCZOS, (left, top, left + w, top + h))
        p = self.pointer(t) if self.spec.get("pointer", True) else None
        if p:
            k = W / 1280                                  # the pointer is logged in the window's own pixels
            x, y = (p[0] * k - left) / w * self.size[0], (p[1] * k - top) / h * self.size[1]
            draw_pointer(out, x, y, p[2])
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
    font = ImageFont.truetype("seguisb.ttf", round(H / 21))
    box = font.getbbox(text)
    w, h = box[2] + 36, round(H / 21) + 22
    layer = Image.new("RGBA", (w, h))
    d = ImageDraw.Draw(layer)
    d.rounded_rectangle([0, 0, w - 1, h - 1], h // 2, fill=(14, 14, 20, int(215 * strength)))
    d.text((18, h / 2), text, font=font, fill=(255, 255, 255, int(255 * strength)), anchor="lm")
    im.paste(layer, ((W - w) // 2, H - h - 20), layer)


def main() -> None:
    cut, out = json.loads(Path(sys.argv[1]).read_text(encoding="utf8")), Path(sys.argv[2])
    size, fps = tuple(cut["size"]), cut["fps"]
    clips = [Clip(c, size) for c in cut["clips"]]
    starts, s = [], 0.0
    for c in clips:
        starts.append(s)
        s += c.seconds - FADE
    total = s + FADE
    mp4 = out.with_suffix(".mp4")
    ff = subprocess.Popen([FFMPEG, "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{size[0]}x{size[1]}", "-r", str(fps), "-i", "-",
                           "-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv420p", str(mp4)], stdin=subprocess.PIPE)
    for i in range(int(total * fps)):
        t, im = i / fps, None
        for c, a in zip(clips, starts):
            here = t - a
            if not 0 <= here < c.seconds:
                continue
            f = c.draw(here)
            words = c.spec.get("caption", "")
            words = [[0, words]] if isinstance(words, str) else words
            k = bisect.bisect_right([w[0] for w in words], here) - 1
            until = words[k + 1][0] if k + 1 < len(words) else c.seconds
            caption(f, words[k][1], min(1, max(0, min((here - words[k][0] - 0.25) / 0.3, (until - 0.1 - here) / 0.3))))
            im = f if im is None else Image.blend(im, f, ease(here / FADE))
        ff.stdin.write((im or Image.new("RGB", size)).tobytes())
    ff.stdin.close()
    if ff.wait():
        sys.exit("ffmpeg failed")
    subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-i", str(mp4), "-filter_complex",
                    f"split[a][b];[a]palettegen=max_colors={cut.get('colours', 160)}:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle", str(out)], check=True)
    print(f"{total:.1f} s, {int(total * fps)} frames, {out.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
