"""The chat cell's model on CUDA, streamed and gated (G-385; PLUGIN_GOAL 171).

The plane's chat cell (`/chat_stream`, PLUGIN_GOAL 134) streams the same
Hermes GGUF it always has (`chat.MODEL_FILE`) -- but through llama.cpp
(`agent_model.LlamaCppModel`) rather than GPT4All, so it runs every layer on
CUDA and holds the GPU gate (`gpu_gate`) while it streams: the embedder
yields instead of cutting the stream to a third of its rate (measured,
`build_analytics/agent_stream.json`).

One copy resident. VRAM is 8 GB on this machine: before loading, the GPT4All
copy of the same model (the browser cell's chat, `chat._BACKEND`) is let go,
so two copies never contend for it.

And not resident for ever: after `IDLE_S` with no turn in flight the copy is
closed and its VRAM given back; the next turn loads it again (~2-3 s). Seen
2026-11-22: the reader started a game at 01:31 and the GPU ran at 7.8 of 8.2
GB, 100%, the sidecar's idle chat model holding ~4.5 GB of it -- "unblocked by
other GPU processes" (171 c) has a converse: ours must not block theirs.
Planted `PLANT_NEVER_RELEASE`: resident until the process ends, as before.
"""

from __future__ import annotations

import gc
import threading
from typing import Iterator, Optional

from . import chat as _chat
from . import models as _models

_MODEL: list = [None]
_LOCK = threading.Lock()
STATS = {"loads": 0, "freed_gpt4all": 0, "released": 0}
#: The chat model's context window. 8,192 put its KV cache plus weights over the renderer's
#: headroom, so the reaper released the model after EVERY turn and the next reloaded it
#: (2026-12-07: load, release, load, release within 33 s, 1.6-1.8 s per load). Env DOMVEC_CHAT_CTX.
import os as _os
SHORT_GRACE_S = 30.0
PLANT_NO_GRACE = [False]
CHAT_CTX = int(_os.environ.get("DOMVEC_CHAT_CTX") or 4096)
#: When the GPU memory moved (epoch ms, last 20 each): lined up against the app's frozen frames.
EVENTS: list = []
#: Seconds idle before the model's VRAM is given back.
IDLE_S = 300.0
PLANT_NEVER_RELEASE = [False]
_IN_USE = [0]
_LAST_USE = [0.0]
_REAPER: list = [None]


#: Free VRAM the sidecar leaves for everything else on the GPU (Obsidian's WebGL first).
HEADROOM_MIB = 1536
PLANT_NO_HEADROOM = [False]


def free_vram_mib() -> float:
    """Free VRAM on device 0, after torch hands back its cached blocks; inf if unknown."""
    if PLANT_NO_HEADROOM[0]:
        return float("inf")
    import sys
    torch = sys.modules.get("torch")
    try:
        if torch is None or not torch.cuda.is_available() or not torch.cuda.is_initialized():
            return float("inf")
        torch.cuda.empty_cache()
        return torch.cuda.mem_get_info()[0] / 1048576
    except Exception:                             # noqa: BLE001
        return float("inf")


def release_if_idle(now: Optional[float] = None) -> bool:
    """Close the resident model when no turn is in flight and it has sat
    idle `IDLE_S`; True if it was released."""
    import time
    now = time.time() if now is None else now
    if PLANT_NEVER_RELEASE[0]:
        return False
    with _LOCK:
        m = _MODEL[0]
        # Released at once, idle or not, when the GPU is short: the renderer shares it
        # (2026-12-06: the sidecar held 7,662 of 8,188 MiB and the app froze 0.6-4 s a frame).
        # ...but not mid-conversation: released while a reader was still chatting, every turn
        # reloaded it (2026-12-07: 6 load/release pairs in 4 min, 1.7-2.7 s each, the embedder
        # holding 1.3 GB). A model used in the last SHORT_GRACE_S stays. Planted `PLANT_NO_GRACE`.
        short = free_vram_mib() < HEADROOM_MIB and (PLANT_NO_GRACE[0] or now - _LAST_USE[0] >= SHORT_GRACE_S)
        if m is None or _IN_USE[0] > 0 or (now - _LAST_USE[0] < IDLE_S and not short):
            return False
        try:
            llm = getattr(m, "_llm", None)
            if llm is not None and hasattr(llm, "close"):
                llm.close()
        finally:
            m._llm = None
            _MODEL[0] = None
            STATS["released"] += 1
            EVENTS.append(["release", round(__import__("time").time() * 1000)]); del EVENTS[:-40]
    gc.collect()
    return True


def _reap() -> None:
    import time
    while True:
        time.sleep(15)
        try:
            release_if_idle()
        except Exception:                         # noqa: BLE001
            pass


def _start_reaper() -> None:
    if _REAPER[0] is None:
        _REAPER[0] = threading.Thread(target=_reap, name="domvec-chat-reaper", daemon=True)
        _REAPER[0].start()


def _system() -> str:
    """`chat.SYSTEM` without its ChatML wrapping: the GGUF's own chat template adds it."""
    s = _chat.SYSTEM
    for tag in ("<|im_start|>system\n", "<|im_end|>\n", "<|im_end|>"):
        s = s.replace(tag, "")
    return s.strip()


def _free_gpt4all() -> None:
    with _chat._GLOBAL:
        be = _chat._BACKEND[0]
        if be is not None and getattr(be, "_model", None) is not None:
            be.close()
            be._model = None
            be.loaded_on = ""
            _chat._ACTIVE[0] = ""
            STATS["freed_gpt4all"] += 1
    gc.collect()


def model(path: Optional[str] = None):
    with _LOCK:
        if _MODEL[0] is None:
            from .agent_model import LlamaCppModel
            _free_gpt4all()
            _MODEL[0] = LlamaCppModel(path or str(_models.find(_chat.MODEL_FILE) or _models.MODEL_DIR / _chat.MODEL_FILE),
                                      grammar=None, temperature=0.3, n_ctx=CHAT_CTX)
            _t0 = __import__("time").time()
            _MODEL[0]._load()
            STATS["loads"] += 1
            EVENTS.append(["load", round(_t0 * 1000), round((__import__("time").time() - _t0) * 1000), round(free_vram_mib())]); del EVENTS[:-40]
            _start_reaper()
        import time
        _LAST_USE[0] = time.time()
        return _MODEL[0]


def stream(text_or_messages, max_tokens: int = 400) -> Iterator[str]:
    """The reply to `text_or_messages` (a single user string or a multi-turn
    `[{"role": ..., "content": ...}]` list, G-444), piece by piece on CUDA."""
    import time
    from smolagents.models import ChatMessage, MessageRole
    role_map = {
        "system": MessageRole.SYSTEM,
        "user": MessageRole.USER,
        "assistant": MessageRole.ASSISTANT,
    }
    with _LOCK:
        _IN_USE[0] += 1                      # held from before the load: the reaper waits
    try:
        m = model()
        m.max_tokens = int(max_tokens)
        if isinstance(text_or_messages, list):
            msgs = [
                ChatMessage(role=role_map.get(str(item.get("role") or "user"), MessageRole.USER),
                            content=str(item.get("content") or ""))
                for item in text_or_messages
            ]
        else:
            msgs = [ChatMessage(role=MessageRole.SYSTEM, content=_system()),
                    ChatMessage(role=MessageRole.USER, content=str(text_or_messages))]
        for d in m.generate_stream(msgs):
            if d.content:
                yield d.content
    finally:
        with _LOCK:
            _IN_USE[0] -= 1
            _LAST_USE[0] = time.time()


def loaded_on() -> str:
    m = _MODEL[0]
    return "" if m is None else ("cuda" if m.n_gpu_layers != 0 else "cpu")
