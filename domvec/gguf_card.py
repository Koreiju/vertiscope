"""A model's card, read from its GGUF header (PLUGIN_GOAL 254, 255; MODEL_LIBRARY_DESIGN §1).

No model card, no download of the weights: the header is a key/value block before the tensors,
and it says what the file is -- a chat model (`tokenizer.chat_template`), a projector that adds
image/audio in or audio out (`general.type == "mmproj"`, `clip.has_*_encoder`), a draft model
(`<arch>-assistant`), an embedder (`attention.causal == False` / `pooling_type`).

    card(path)   -> {"name", "kind", "io", "arch", "context", "quant", "size", "sampling", "path", ...}
    cards(dirs)  -> every *.gguf under dirs, projectors and drafts joined to their base by name
"""
from __future__ import annotations

import struct
from pathlib import Path
from typing import BinaryIO, Dict, Iterable, List

#: Planted (MODEL-CARD): `general.type` ignored, so a projector reads as whatever its keys suggest.
PLANT_IGNORE_TYPE = [False]

_SCALAR = {0: "B", 1: "b", 2: "H", 3: "h", 4: "I", 5: "i", 6: "f", 7: "?", 10: "Q", 11: "q", 12: "d"}
#: Arrays longer than this are skipped, not read: the tokenizer's vocabulary is 100k+ strings.
_ARRAY_KEEP = 64


def _num(f: BinaryIO, fmt: str):
    return struct.unpack("<" + fmt, f.read(struct.calcsize(fmt)))[0]


def _str(f: BinaryIO) -> str:
    return f.read(_num(f, "Q")).decode("utf-8", "replace")


def _skip_str(f: BinaryIO) -> None:
    f.seek(_num(f, "Q"), 1)


def _value(f: BinaryIO, t: int):
    if t == 8:
        return _str(f)
    if t == 9:
        it, n = _num(f, "I"), _num(f, "Q")
        if n > _ARRAY_KEEP:
            if it in _SCALAR:
                f.seek(struct.calcsize(_SCALAR[it]) * n, 1)
            else:
                for _ in range(n):
                    _skip_str(f) if it == 8 else _value(f, it)
            return {"array": n}
        return [_value(f, it) for _ in range(n)]
    if t not in _SCALAR:
        raise ValueError("unknown GGUF value type %d" % t)
    return _num(f, _SCALAR[t])


def header(path) -> Dict:
    """Every metadata key of a GGUF file; long arrays as {"array": length}."""
    with open(path, "rb") as f:
        if f.read(4) != b"GGUF":
            raise ValueError("not a GGUF file: %s" % path)
        version = _num(f, "I")
        if version < 2:
            raise ValueError("GGUF v%d is too old (64-bit counts start at v2)" % version)
        _num(f, "Q")                                  # tensor count
        return {_str(f): _value(f, _num(f, "I")) for _ in range(_num(f, "Q"))}


def kind_of(h: Dict) -> str:
    """projector | draft | embedder | chat | text."""
    arch = str(h.get("general.architecture", ""))
    if h.get("general.type") == "mmproj" and not PLANT_IGNORE_TYPE[0]:
        return "projector"
    chat = "tokenizer.chat_template" in h
    # A non-causal model WITH a chat template drafts for its base (dflash: block diffusion);
    # an embedder pools, or is non-causal with no template (nomic-bert, MiniLM).
    if arch.endswith("-assistant") or (h.get(arch + ".attention.causal") is False and chat and (arch + ".pooling_type") not in h):
        return "draft"
    if (arch + ".pooling_type") in h or h.get(arch + ".attention.causal") is False:
        return "embedder"
    return "chat" if chat else "text"


def card(path) -> Dict:
    h = header(path)
    arch = str(h.get("general.architecture", ""))
    k = kind_of(h)
    if k == "projector":
        io = {"in": [m for m in ("image", "audio") if h.get("clip.has_%s_encoder" % ("vision" if m == "image" else m))],
              "out": ["audio"] if h.get("clip.has_gen_audio_encoder") else []}
    else:
        io = {"in": ["text"], "out": ["vector"] if k == "embedder" else ["text"]}
    return {"name": h.get("general.name") or Path(path).stem, "kind": k, "io": io, "arch": arch,
            "context": h.get(arch + ".context_length"), "quant": h.get("general.file_type"),
            "size": h.get("general.size_label"),
            "sampling": {key.split(".")[-1]: v for key, v in h.items() if key.startswith("general.sampling.")},
            "templates": ["chat"] * ("tokenizer.chat_template" in h) + list(h.get("tokenizer.chat_templates") or []),
            "path": str(path)}


def cards(dirs: Iterable) -> List[Dict]:
    """Every model under `dirs`; a projector's io and a draft join the base of the same name."""
    out = []
    for d in dirs:
        for p in sorted(Path(d).rglob("*.gguf")) if Path(d).is_dir() else ():
            try:
                out.append(card(p))
            except (OSError, ValueError, struct.error):
                continue
    bases: Dict = {}
    for c in out:
        if c["kind"] in ("chat", "text"):
            bases.setdefault((c["name"], str(Path(c["path"]).parent)), []).append(c)
    for c in out:
        for base in bases.get((c["name"], str(Path(c["path"]).parent)), ()):
            if c["kind"] == "projector":
                base["io"] = {"in": base["io"]["in"] + [m for m in c["io"]["in"] if m not in base["io"]["in"]],
                              "out": base["io"]["out"] + [m for m in c["io"]["out"] if m not in base["io"]["out"]]}
                base["projector"] = c["path"]
            elif c["kind"] == "draft":
                base["draft"] = c["path"]
    return out
