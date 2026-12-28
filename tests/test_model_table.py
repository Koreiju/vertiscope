"""ONE model table (THROUGH_STACK_SYNTHESIS 1b, PLUGIN_GOAL 181)."""

import pytest

from domvec import models
from domvec.obsidian import kernel_objects as ko


def test_every_reader_of_a_model_file_reads_the_one_table():
    agent_model = pytest.importorskip("domvec.agent_model")
    from domvec import chat
    assert chat.MODEL_FILE == models.ROLES["mistral"]["file"]
    for task, f in agent_model.TASK_MODELS.items():
        assert models.ROLES[task]["file"] == f
    # The disagreement it replaced: chat was DeepSeek-Coder here and Hermes there.
    assert models.ROLES["chat"]["file"].startswith("Qwen3.5")
    assert models.ROLES["coder"]["file"].startswith("deepseek-coder")


def test_a_role_that_is_not_prompt_to_code_is_refused_without_loading_anything():
    res = models.run_chat("hello", role="triplex")
    assert not res.ok and "not a prompt" in res.error and res.role == "triplex"


def test_find_looks_in_both_places(tmp_path, monkeypatch):
    a, b = tmp_path / "a", tmp_path / "b"
    a.mkdir(); b.mkdir()
    (b / "m.gguf").write_bytes(b"x")
    monkeypatch.setattr(models, "MODEL_DIRS", [a, b])
    assert models.find("m.gguf") == b / "m.gguf"
    assert models.find("absent.gguf") is None


def test_the_kernel_bootstrap_carries_run_role():
    ns = {}
    exec(compile(ko.boot("http://127.0.0.1:9"), "<boot>", "exec"), ns)
    assert callable(ns["run_role"])


def test_a_cells_chat_uses_the_chat_cells_copy_and_never_loads_a_second(monkeypatch):
    """312: `model.load("chat")` loaded the same file again and answered from the CPU in 15-19 s."""
    from domvec import chat_cuda
    loaded, asked = [], []

    class Old:
        def generate(self, text, **kw):
            return "old"
    monkeypatch.setattr(models, "_model", lambda role, device=None: loaded.append((role, device)) or Old())
    monkeypatch.setattr(chat_cuda, "stream", lambda msgs, n, temperature: asked.append((msgs, temperature)) or iter(["he", "llo"]))
    res = models.run_chat("hi")
    assert res.value["prose"] == "hello" and loaded == [] and asked == [([{"role": "user", "content": "hi"}], 0.0)]
    # Another file keeps its own route: the check above can tell the two apart.
    assert models.run_chat("hi", role="coder").value["prose"] == "old" and loaded == [("coder", None)]


def test_a_cells_chat_still_answers_when_the_gpu_is_refused(monkeypatch):
    from domvec import chat_cuda

    def refused(*a, **k):
        raise RuntimeError("the GPU arbiter did not grant the chat model memory")
        yield
    devices = []

    class Old:
        def generate(self, text, **kw):
            return "slow"
    monkeypatch.setattr(chat_cuda, "stream", refused)
    monkeypatch.setattr(models, "_model", lambda role, device=None: devices.append((role, device)) or Old())
    # GPT4All cannot read the chat's own file, so Mistral answers.
    assert models.run_chat("hi").value["prose"] == "slow" and devices == [("mistral", "cpu")]
