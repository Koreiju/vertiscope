"""The rest of the line at the cursor, by a small code model that reads on (PLUGIN_GOAL 324 e, 5): Qwen2.5-Coder-1.5B.

Trial on the notebooks' own cells (`analytics/at_cursor.py`, 2026-12-27): a name after a dot right 40 of 63 where the first of the
plain list was right 4 of 38; the rest of a begun line 11 of 74."""
from __future__ import annotations

import re
import threading
import time

MOST = 2000   #: letters of the note it reads above the cell
IDLE_S = 300.0
_NEAR: list = [None]
_LOCK = threading.Lock()
_LAST = [0.0, 0]   # when it was last asked, and how often

class Near:
    """A small model that reads on from where it was: what it has read of the same note stays read."""

    def __init__(self, path, layers=0):
        from llama_cpp import Llama
        self.llm = Llama(str(path), n_ctx=4096, n_gpu_layers=layers, n_threads=4, verbose=False)
        self.pieces, self.masks = [], {}

    def ids(self, text):
        return self.llm.tokenize(text.encode("utf-8"), add_bos=False, special=False)

    def after(self, toks):
        """The scores of what comes after `toks`, as logs of chances."""
        import numpy as np
        llm, keep = self.llm, 0
        for a, b in zip(llm.input_ids[:llm.n_tokens], toks[:-1]):
            if a != b:
                break
            keep += 1
        llm._ctx.kv_cache_seq_rm(-1, keep, -1)
        llm.n_tokens = keep
        llm.eval(toks[keep:])
        row = np.ctypeslib.as_array(llm._ctx.get_logits(), shape=(llm.n_vocab(),)).astype("float64")
        row -= row.max()
        return row - np.log(np.exp(row).sum())

    def fits(self, begun):
        """Which pieces of its vocabulary can come next where `begun` still has to be written."""
        import numpy as np
        if not self.pieces:
            self.pieces = [self.llm._model.token_get_text(i) and self.llm.detokenize([i]) for i in range(self.llm.n_vocab())]
        if begun not in self.masks:
            self.masks[begun] = np.array([bool(p) and (p.startswith(begun) or begun.startswith(p)) for p in self.pieces])
        return self.masks[begun]

    def line(self, text, most=48, stop="\n"):
        """The rest of the line, and how sure each step was. The last piece of `text` is taken back and written again: a name is
        one piece with its dot, a word one with the space before it, and half a piece is nothing the model has ever read."""
        toks = self.ids(text)
        begun = b"" if text.endswith("\n") else self.llm.detokenize([toks[-1]], prev_tokens=toks[:-1])
        toks, owed, got, sure = toks[:-1] if begun else toks, begun, [], 0.0
        for _ in range(most):
            row = self.after(toks + got)
            if owed:
                row[~self.fits(owed)] = float("-inf")
            t = int(row.argmax())
            piece = self.llm.detokenize([t], prev_tokens=toks)
            owed = owed[len(piece):]
            said = self.llm.detokenize(got + [t], prev_tokens=toks)[len(begun):].decode("utf-8", "ignore")
            if t == self.llm.token_eos():
                break
            sure += float(row[t])
            got.append(t)
            if re.search(stop, said):
                return re.split(stop, said)[0], sure
        return self.llm.detokenize(got, prev_tokens=toks)[len(begun):].decode("utf-8", "ignore"), sure

    def choose(self, text, options):
        """The option it would most likely have written; `text` ends before the dot, so that `.name` is read whole."""
        toks = self.ids(text)
        best, first = (None, float("-inf")), self.after(toks)
        for o in options:
            ids, sure = self.ids("." + o), 0.0
            for i, t in enumerate(ids):
                row = first if i == 0 else self.after(toks + ids[:i])
                sure += float(row[t])
                if sure < best[1]:
                    break
            if sure > best[1]:
                best = (o, sure)
        return best[0]


def rest(above: str, before: str, only_newest: bool = False) -> str:
    """How the line begun at the end of `before` goes on. `above`: the note up to the cell. `only_newest`: an ask that a later
    one has overtaken by its turn says nothing."""
    from . import cell_writer, chat_cuda, models
    _LAST[1] += 1
    mine = _LAST[1]
    with _LOCK:
        _LAST[0] = time.time()
        if only_newest and mine != _LAST[1]:
            return ""
        if _NEAR[0] is None:
            path = models.find(models.ROLES["line"]["file"])
            if path is None:
                return ""
            # on the graphics card while there is room to spare; the writer has it back the moment it loads (`chat_cuda.model`)
            room = path.stat().st_size / 1048576 + 400 + chat_cuda.HEADROOM_MIB < chat_cuda.free_vram_mib() < float("inf")
            _NEAR[0] = Near(path, -1 if room else 0)
            chat_cuda._start_reaper()
        got = _NEAR[0].line((cell_writer.notebook(above, most=MOST) if above.strip() else "```python\n") + before)[0].rstrip()
    return "" if got.lstrip().startswith("```") else got


def release(idle_s: float = IDLE_S) -> bool:
    """Its memory given back after `idle_s` without a question."""
    with _LOCK:
        if _NEAR[0] is None or time.time() - _LAST[0] < idle_s:
            return False
        _NEAR[0].llm.close()
        _NEAR[0] = None
        return True
