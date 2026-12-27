"""How often does a page not say what pressing something will do? (PLUGIN_GOAL 322)

Asked before a model that predicts a click is fetched: it can only help where neither the page nor the control's own
words tell. Links that lead to an address, or to a place in the same page, are not counted, since that is known. Every other thing that can be pressed is one of:

    stated    the markup says it: sends a form, opens or shows a named part, picks a tab, is off
    words     only its words say it: Close, Next, Copy, Sign in ... (`_KNOWN`, a judgement; `--show` lists what falls outside)
    mystery   neither

    python -m domvec.analytics.mystery_buttons [--show]    # the raw pages in tests/corpus, then the presses of the cell tasks
"""
from __future__ import annotations

import argparse
import re
import sys
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from urllib.parse import unquote

CORPUS = Path(__file__).resolve().parents[2] / "tests" / "corpus"
_KNOWN = re.compile(r"\b(close|dismiss|cancel|skip|next|previous|prev|back|forward|first|last|menu|navigation|toggle|show|hide|expand|collapse|open|see|view|more|less|all|"
                    r"copy|share|print|download|save|bookmark|favou?rites?|like|upvote|downvote|follow|subscribe|sign ?(in|up|out)|log ?(in|out)|register|account|"
                    r"search|find|filter|sort|clear|reset|apply|submit|send|go|add|remove|delete|edit|reply|comment|report|rate|cart|buy|shop|checkout|"
                    r"accept|agree|allow|reject|decline|deny|consent|cookies?|preferences|settings|options|manage|language|theme|dark|light|"
                    r"play|pause|stop|mute|unmute|volume|full ?screen|zoom|scroll|top|refresh|reload|load|run|try|install|help|feedback|ask|select|choose|change|switch|start|continue|get|learn|read|listen|watch|notifications?|star|fork|"
                    r"hidden|move|languages|jump|return|slide|page \d+|contents)\b|^[×✕✖x+−<>‹›«»←→↑↓☰⋮…]$", re.I)


def words_of(el) -> str:
    said = [el.get(a) for a in ("aria-label", "title", "value", "alt", "placeholder")]
    ids = [el.getroottree().getroot().xpath("//*[@id=$i]", i=i) for i in str(el.get("aria-labelledby") or "").split()]
    return " ".join(" ".join(filter(None, ["".join(el.itertext()), *(x[0].text_content() for x in ids if x), *said, *el.xpath(".//img/@alt|.//*[local-name()='title']/text()|.//@aria-label")])).split())


def stated(el, ids) -> bool:
    """Whether the markup itself says what pressing it does."""
    kind, tag = (el.get("type") or "").lower(), el.tag
    if el.get("disabled") is not None or el.get("aria-disabled") == "true" or tag == "summary" or kind == "reset":
        return True
    if any(el.get(a) for a in ("aria-expanded", "aria-haspopup", "popovertarget", "commandfor", "aria-pressed", "formaction", "for")) or el.get("role") in ("tab", "switch", "checkbox", "radio"):
        return True
    if any(i.lstrip("#") in ids for a in ("aria-controls", "data-target", "data-bs-target") for i in str(el.get(a) or "").split()):
        return True
    if tag == "a":
        return len(el.get("href") or "") > 1 and (unquote(el.get("href")[1:]) in ids or el.get("href")[1:] in ids)
    return (kind in ("submit", "image") or tag == "button" and not kind) and any(a.tag == "form" for a in el.iterancestors())


def pressed(doc):
    """What can be pressed and is no link to an address, each once by its words and its group."""
    ids = set(doc.xpath("//@id|//a/@name")) | {"top"}
    out = {}
    for el in doc.xpath("//button|//summary|//input[@type='submit' or @type='button' or @type='image' or @type='reset']|//*[@role='button' or @role='tab' or @role='menuitem' or @role='switch']|//a[not(@href) and @onclick]|//a[starts-with(@href,'#') or starts-with(@href,'javascript:')]"):
        href = str(el.get("href") or "#") if el.tag == "a" else "#"
        if not href.startswith(("#", "javascript:")) or href.startswith("#") and href != "#" and not el.get("role"):
            continue
        said = words_of(el)
        group = "stated" if stated(el, ids) else "words" if _KNOWN.search(said) else "mystery"
        out.setdefault((group, said[:80]), el)
    return Counter(g for g, _ in out), [w for g, w in out if g == "mystery"]


def _one(path):
    from lxml import html
    try:
        doc = html.fromstring(Path(path).read_bytes(), parser=html.HTMLParser(encoding="utf-8"))
        return Path(path).stem, *pressed(doc), len(set(doc.xpath("//a[@href and not(starts-with(@href,'#')) and not(starts-with(@href,'javascript:'))]/@href")))
    except Exception as e:  # noqa: BLE001 -- a page that cannot be read is counted as such
        return Path(path).stem, None, [str(e)[:80]], 0


def tasks():
    """What the right answers of the cell tasks press: [(comment, words, whether a link)]."""
    from . import soup_control as c
    world, out = c.World(), []
    call = world._call

    def seen(spec, url=""):
        got = call(spec, url)
        if got["asks"] and spec["browser"].get("value") is None:
            out.append((now, spec["browser"].get("click"), "go" in got["asks"][0]))
        return got
    world.f._TOOLS.call = staticmethod(seen)
    for i, (family, name, comment, gold) in enumerate(c.TASKS):
        if family == "act":
            now = comment
            world.run(name, gold)
    return out


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--show", action="store_true")
    a = ap.parse_args(argv)
    with ProcessPoolExecutor(4) as pool:
        rows = list(pool.map(_one, sorted(map(str, CORPUS.glob("*.html"))), chunksize=8))
    bad, rows = [r for r in rows if r[1] is None], [r for r in rows if r[1] is not None]
    total = sum((r[1] for r in rows), Counter())
    n = sum(total.values())
    print("%d raw pages (%d unreadable), %d links to an address, %d other things to press" % (len(rows), len(bad), sum(r[3] for r in rows), n))
    for g in ("stated", "words", "mystery"):
        print("  %-8s %5d  %4.1f%%; on %d pages; most on one page %d" % (g, total[g], 100 * total[g] / max(1, n), sum(bool(r[1][g]) for r in rows), max(r[1][g] for r in rows)))
    if a.show:
        for r in sorted(rows, key=lambda r: -r[1]["mystery"]):
            if r[2]:
                print("   ", r[0], r[1]["mystery"], "|", " ; ".join(w[:40] or "(no words)" for w in r[2][:8]))
    got = tasks()
    known = [w for _, w, go in got if not go and _KNOWN.search(w)]
    print("cell tasks: %d presses in the right answers; %d follow a link, %d say what they do, %d do not: %s" % (
        len(got), sum(go for *_, go in got), len(known), len(got) - sum(go for *_, go in got) - len(known), sorted({w for _, w, go in got if not go and not _KNOWN.search(w)})))
    return 0


if __name__ == "__main__":
    sys.exit(main())
