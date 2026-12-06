"""Content detection across the taxonomy (S-3), measured, 2026-12-06.

The taxonomy is the 18 labels the tagger's result declares
(`TaggedContent`'s five groups). A page holding every kind of content must
get every label the tagger can emit -- and no label outside the 18, because
an undeclared one has no bucket and crashed tagging with a KeyError (the
dead `data-wfh-*` marks did, on any page carrying the attribute).

`json_data.inline` is declared and never emitted by any detector; it is
named here so the gap stays visible rather than silently uncounted.
Planted PLANT_WFH_MARKS: the marks are honoured again and the page crashes.
"""
import dataclasses

import pytest

from domvec.core import content_tagger
from domvec.core.content_tagger import TaggedContent
from domvec.pipeline import run_pipeline

NEVER_EMITTED = {"json_data.inline"}

HTML = """<html><head><meta name="description" content="A page holding every kind of content.">
<link rel="stylesheet" href="/site.css"><style>body{background:url(/bg.png)}</style>
<script type="application/ld+json">{"@type":"Thing","url":"https://ld.test/thing"}</script></head>
<body><h1>Every kind</h1><p>Visible prose about the page and its contents for readers.</p>
<a href="/inside">Inside link</a> <a href="https://elsewhere.test/out">Outside link</a>
<a href="/files/pack.zip">Download pack</a>
<img src="/pic.jpg" alt="A picture"> <video src="/clip.mp4"></video> <audio src="/song.mp3"></audio>
<span aria-label="Accessible name">i</span>
<form action="/go"><input type="text" name="q"><button>Search</button></form>
<div onclick="go()">Clickable</div><div data-props='{"title":"Configured panel","items":[1,2,3],"link":"/more"}'>Configured</div>
<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==" alt="dot">
<div data-wfh-interactive="true">Marked interactive</div><div data-wfh-media="true">Marked media</div>
</body></html>"""


def _declared():
    tc = TaggedContent()
    out = set()
    for f in dataclasses.fields(tc):
        v = getattr(tc, f.name)
        if isinstance(v, dict) and v and all(isinstance(x, list) for x in v.values()):
            out |= {f.name + "." + k for k in v}
    return out


def _labels():
    r = run_pipeline(HTML, "https://every.test/page", render=False)
    return {t.category + "." + t.subcategory for t in r.tagged.all_tags}


def test_the_taxonomy_is_eighteen_labels():
    assert len(_declared()) == 18, sorted(_declared())


def test_every_emittable_label_is_detected_and_none_outside_the_taxonomy():
    got, declared = _labels(), _declared()
    assert got <= declared, sorted(got - declared)
    assert declared - got == NEVER_EMITTED, sorted(declared - got)


def test_planted_dead_marks_crash_tagging(monkeypatch):
    monkeypatch.setattr(content_tagger, "PLANT_WFH_MARKS", [True])
    with pytest.raises(KeyError):
        _labels()
