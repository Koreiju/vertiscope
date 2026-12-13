"""2026-12-12: a lost GPU must not hang the chat load; the model loads on the CPU."""
from domvec import chat_cuda as cc


def test_lost_gpu_loads_on_cpu(monkeypatch):
    made = {}

    class Fake:
        def __init__(self, path, **kw):
            made.update(kw)

        def _load(self):
            return self
    monkeypatch.setattr("domvec.agent_model.LlamaCppModel", Fake)
    monkeypatch.setattr(cc, "acquire_lease", lambda: {"mode": "granted"})
    monkeypatch.setattr(cc, "_start_reaper", lambda: None)
    monkeypatch.setattr(cc, "_free_gpt4all", lambda: None)
    monkeypatch.setattr(cc, "free_vram_mib", lambda: 0, raising=False)
    cc._MODEL[0] = None
    cc.PLANT_GPU_LOST[0] = True
    try:
        cc.model()
        assert made.get("n_gpu_layers") == 0
    finally:
        cc.PLANT_GPU_LOST[0] = False
        cc._MODEL[0] = None


def test_healthy_gpu_keeps_cuda(monkeypatch):
    made = {}

    class Fake:
        def __init__(self, path, **kw):
            made.update(kw)

        def _load(self):
            return self
    monkeypatch.setattr("domvec.agent_model.LlamaCppModel", Fake)
    monkeypatch.setattr(cc, "acquire_lease", lambda: {"mode": "granted"})
    monkeypatch.setattr(cc, "_start_reaper", lambda: None)
    monkeypatch.setattr(cc, "_free_gpt4all", lambda: None)
    monkeypatch.setattr(cc, "gpu_ok", lambda timeout=5.0: True)
    cc._MODEL[0] = None
    try:
        cc.model()
        assert "n_gpu_layers" not in made
    finally:
        cc._MODEL[0] = None
