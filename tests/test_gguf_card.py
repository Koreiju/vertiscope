"""MODEL-CARD (PLUGIN_GOAL 254): a model's kind and io read from its GGUF header alone."""
import struct
from pathlib import Path

import pytest

from domvec import gguf_card


def _gguf(path: Path, kv: dict) -> Path:
    def s(x):
        b = x.encode()
        return struct.pack("<Q", len(b)) + b

    def v(x):
        if isinstance(x, bool):
            return struct.pack("<I", 7) + struct.pack("<?", x)
        if isinstance(x, int):
            return struct.pack("<I", 4) + struct.pack("<I", x)
        if isinstance(x, list):
            return struct.pack("<I", 9) + struct.pack("<IQ", 8, len(x)) + b"".join(s(i) for i in x)
        return struct.pack("<I", 8) + s(x)

    body = b"GGUF" + struct.pack("<IQQ", 3, 0, len(kv)) + b"".join(s(k) + v(x) for k, x in kv.items())
    path.write_bytes(body)
    return path


def _family(d: Path):
    _gguf(d / "m.gguf", {"general.architecture": "lfm3", "general.type": "model", "general.name": "M",
                         "lfm3.context_length": 128000, "tokenizer.chat_template": "{{x}}", "tokenizer.chat_templates": ["tts"]})
    _gguf(d / "mmproj-m.gguf", {"general.architecture": "clip", "general.type": "mmproj", "general.name": "M",
                                "clip.has_vision_encoder": True, "clip.has_audio_encoder": True, "clip.has_gen_audio_encoder": True})
    _gguf(d / "mtp-m.gguf", {"general.architecture": "m-assistant", "general.type": "model", "general.name": "M"})
    _gguf(d / "m-q8.gguf", {"general.architecture": "lfm3", "general.type": "model", "general.name": "M",
                            "tokenizer.chat_template": "{{x}}"})
    # A block-diffusion drafter: non-causal, but it carries its base's chat template (dflash-Qwen3.8).
    _gguf(d / "dflash-m.gguf", {"general.architecture": "dflash", "general.type": "model", "general.name": "M",
                                "dflash.attention.causal": False, "tokenizer.chat_template": "{{x}}"})
    _gguf(d / "e.gguf", {"general.architecture": "nomic-bert", "general.name": "E",
                         "nomic-bert.attention.causal": False, "nomic-bert.pooling_type": 1})


def test_kinds_and_joined_io(tmp_path):
    _family(tmp_path)
    by = {Path(c["path"]).name: c for c in gguf_card.cards([tmp_path])}
    assert by["m.gguf"]["kind"] == "chat" and by["m.gguf"]["context"] == 128000
    assert by["m.gguf"]["templates"] == ["chat", "tts"]
    assert by["mmproj-m.gguf"]["kind"] == "projector"
    assert by["mtp-m.gguf"]["kind"] == "draft"
    assert by["e.gguf"]["kind"] == "embedder" and by["e.gguf"]["io"]["out"] == ["vector"]
    # The projector's encoders join the base: image and audio in, audio out.
    assert by["m.gguf"]["io"] == {"in": ["text", "image", "audio"], "out": ["text", "audio"]}
    assert by["m.gguf"]["draft"].endswith(("mtp-m.gguf", "dflash-m.gguf"))
    assert by["dflash-m.gguf"]["kind"] == "draft"
    # Every quant of the base gets the projector, not just the last one read.
    assert by["m-q8.gguf"]["io"] == by["m.gguf"]["io"]


def test_planted_projector_read_as_its_keys_is_caught(tmp_path):
    _family(tmp_path)
    gguf_card.PLANT_IGNORE_TYPE[0] = True
    try:
        c = gguf_card.card(tmp_path / "mmproj-m.gguf")
    finally:
        gguf_card.PLANT_IGNORE_TYPE[0] = False
    assert c["kind"] != "projector"


def test_not_gguf_refused(tmp_path):
    p = tmp_path / "x.gguf"
    p.write_bytes(b"nope")
    with pytest.raises(ValueError):
        gguf_card.header(p)
    assert gguf_card.cards([tmp_path]) == []


REAL = Path.home() / ".cache" / "huggingface" / "hub" / "models--ggml-org--LFM3-Omni-2B-GGUF"


@pytest.mark.skipif(not REAL.exists(), reason="no LFM3-Omni download")
def test_real_lfm3_omni():
    by = {c["kind"]: c for c in gguf_card.cards([REAL])}
    assert by["chat"]["context"] == 128000
    assert set(by["chat"]["io"]["in"]) == {"text", "image", "audio"} and "audio" in by["chat"]["io"]["out"]
