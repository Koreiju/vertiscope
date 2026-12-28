"""`model` (254-256): cards -> classes, typed runs, help under 250 tokens."""
import pydoc

import pytest

from domvec import fence_model


def _lib(value, tmp_path, monkeypatch, kind="chat", file="Nous-Hermes-2-Mistral-7B-DPO.Q4_0.gguf"):
    card = {"name": "Hermes", "kind": kind, "io": {"in": ["text"], "out": ["text"]}, "context": 4096,
            "path": str(tmp_path / file)}
    monkeypatch.setattr(fence_model.gguf_card, "cards", lambda dirs: [card])
    calls = []
    return fence_model._Library(lambda role, **kw: calls.append((role, kw)) or value), calls


def test_chat_card_loads_the_chat_class_and_runs_its_role(tmp_path, monkeypatch):
    lib, calls = _lib({"ok": True, "value": {"prose": "a trie", "code": []}}, tmp_path, monkeypatch)
    m = lib.load("hermes")
    assert type(m) is fence_model.chat and m.role == "mistral"
    assert m("what?") == "a trie" and calls == [("mistral", {"prompt": "what?"})]


def test_a_role_is_loaded_by_its_name_whichever_card_comes_first(tmp_path, monkeypatch):
    """324 h: Qwen is the chat; Mistral, a chat model too and first on the disk, answers by its own name."""
    lib, _ = _lib(None, tmp_path, monkeypatch)
    one = fence_model.gguf_card.cards(None)[0]
    qwen = {**one, "name": "Qwen", "path": str(tmp_path / fence_model.models.ROLES["chat"]["file"])}
    monkeypatch.setattr(fence_model.gguf_card, "cards", lambda dirs: [one, qwen])
    assert lib.load("chat").role == "chat" and lib.load("mistral").role == "mistral"


def test_planted_untyped_reply_is_an_error_not_coerced(tmp_path, monkeypatch):
    lib, _ = _lib({"ok": True, "value": "bare string"}, tmp_path, monkeypatch)
    with pytest.raises(TypeError):
        lib.load("hermes")("what?")


def test_jev_decides_over_options(tmp_path, monkeypatch):
    lib, calls = _lib({"ok": True, "value": {"answers": {"q": {"follow": 0.8, "skip": 0.2}}}},
                      tmp_path, monkeypatch, file="OpenJev-Flash-9B-Q4_K_M.gguf")
    j = lib.load("hermes")
    assert type(j) is fence_model.jev
    assert j.decide("s", ["follow", "skip"]) == {"follow": 0.8, "skip": 0.2}
    assert calls[0][1]["questions"]["q"]["criteria"] == {"follow": "", "skip": ""}


def test_jev_reads_a_row_whose_cells_are_page_elements(tmp_path, monkeypatch):
    lib, calls = _lib({"ok": True, "value": {"answers": {"q": {"a": 1.0}}}}, tmp_path, monkeypatch, file="OpenJev-Flash-9B-Q4_K_M.gguf")
    cell = type("Tag", (), {"__str__": lambda self: "[DOAJ](https://doaj.org)"})()
    lib.load("hermes").decide({"Journal": cell, "Seats": 3}, ["a"])
    assert calls[0][1]["state"] == {"Journal": "[DOAJ](https://doaj.org)", "Seats": 3}


def test_a_file_no_runtime_runs_says_so(tmp_path, monkeypatch):
    lib, _ = _lib({}, tmp_path, monkeypatch, file="unknown.gguf")
    with pytest.raises(NotImplementedError):
        lib.load("hermes")("x")


@pytest.mark.parametrize("obj", [fence_model._Library, fence_model.chat, fence_model.jev, fence_model.embedder, __import__("domvec.fence_api", fromlist=["x"])._Settings])
def test_help_under_250_tokens(obj):
    text = pydoc.render_doc(obj, renderer=pydoc.plaintext)
    assert len(text.split()) * 1.3 < 250, len(text.split())


def test_what_a_model_said_keeps_its_signs():
    from domvec.obsidian.sidecar import _plain
    assert _plain("n * n") == "n * n" and _plain("see [a_b](https://x.org) now") == "see a_b now"   # planted: "n n", "a b"
