"""`model`: models as classes read from their GGUF header (PLUGIN_GOAL 254-256,
MODEL_LIBRARY_DESIGN §2).

    model.find("vision")              # cards on this machine
    m = model.load("Nous-Hermes")     # card -> REGISTRY[card["kind"]](card)
    m("what is a trie?")              # chat: the role that runs this file
    j = model.load("OpenJev")         # JEV, system one
    j.decide("state", ["follow", "skip"])

A class fixes its input and output types; a run that does not return them is
an error, never coerced. Runs go through the sidecar's typed `/model_run`.
"""
import json
from pathlib import Path

from . import gguf_card, models


def _dirs():
    return list(models.MODEL_DIRS) + [Path.home() / ".cache" / "huggingface" / "hub"]


class _Model:
    """A loaded model. `card` is what its GGUF header says."""
    kind = "text"
    example = ""   # how it is called, written after its name

    @property
    def said(self):
        """The code that gives this model."""
        return 'model.load("%s")' % Path(self.card["path"]).stem

    def _repr_markdown_(self):
        c = self.card
        rows = [("What it does", (type(self).__doc__ or "").split("\n")[0].split(": ")[0]), ("Takes and gives", "%s, %s" % (" and ".join(c["io"]["in"]), " and ".join(c["io"]["out"]))),
                ("Reads at once", "%s tokens" % c.get("context")), ("File", Path(c["path"]).name), ("Runs here", "yes" if self.role else "not yet: nothing here runs this file")]
        return "| Model | %s |\n| --- | --- |\n" % Path(c["path"]).stem + "\n".join("| %s | %s |" % r for r in rows)

    def __init__(self, card, run):
        self.card, self._run = card, run
        self.role = next((r for r, spec in models.ROLES.items()
                          if Path(card["path"]).name in (spec.get("file"), spec.get("alt"))), None)

    def _call(self, **inputs):
        if not self.role:
            raise NotImplementedError("no runtime runs %s yet" % Path(self.card["path"]).name)
        got = self._run(self.role, **inputs)
        if not got.get("ok"):
            raise ValueError(got.get("error") or "the run returned no value")
        return got["value"]

    def __repr__(self):
        c = self.card
        return "%s(%r, %s in -> %s out, ctx %s)" % (type(self).__name__.lower(), Path(c["path"]).stem,
                                                 "+".join(c["io"]["in"]), "+".join(c["io"]["out"]), c.get("context"))


class chat(_Model):
    """chat model: m(prompt) -> reply text."""
    kind = "chat"
    example = '("Say in one sentence what a map is for.")'

    def __call__(self, prompt):
        v = self._call(prompt=str(prompt))
        if not isinstance(v, dict) or not isinstance(v.get("prose"), str):
            raise TypeError("chat returned %r, not {prose}" % type(v).__name__)
        return v["prose"]


class jev(_Model):
    """JEV, system one: decide(state, options) -> {option: probability}."""
    kind = "jev"
    example = '.decide("The page asks for a name and a password.", ["sign in", "read on"])'

    def decide(self, state, options, question="Which option fits best?"):
        """Pick one of your options.

        {"choice": the option that fits `state` best, "options": each one's share}."""
        crit = options if isinstance(options, dict) else {str(o): "" for o in options}
        # a page element reads as its markdown, in a table's row too
        state = json.loads(json.dumps(state, default=str)) if isinstance(state, (dict, list)) else str(state)
        v = self._call(state=state, questions={"q": {"type": "choice", "instructions": question, "criteria": crit}})
        ans = (v or {}).get("answers", {}).get("q")
        if not isinstance(ans, dict):
            raise TypeError("jev returned no {option: probability}")
        return ans


class embedder(_Model):
    """embedder: the store's vectors. Searching with it is `search(...)`."""
    kind = "embedder"


class kg(_Model):
    """knowledge graph: m(text, entity_types, predicates) -> {entities, triples}."""
    kind = "kg"

    def __call__(self, text, entity_types, predicates):
        v = self._call(text=str(text), entity_types=list(entity_types), predicates=list(predicates))
        if not isinstance(v, dict) or "triples" not in v:
            raise TypeError("kg returned no {entities, triples}")
        return v


class line(_Model):
    """code model at the cursor: m("rows = page.") -> how the line goes on."""
    kind = "line"
    example = '("square = lambda n:")'

    def __call__(self, text):
        return self._call(text=str(text))["rest"]


REGISTRY = {"chat": chat, "jev": jev, "line": line, "kg": kg, "embedder": embedder, "text": _Model}


class _Library:
    """model: find(q) -> cards; load(name) -> a model; register(kind, cls)."""

    def __init__(self, run):
        self._run, self._cards = run, None

    def cards(self):
        """Every model on this machine."""
        if self._cards is None:
            self._cards = [c for c in gguf_card.cards(_dirs()) if c["kind"] not in ("projector", "draft")]
            for c in self._cards:  # JEV and Triplex read as chat from the header; the file says what they are
                low = Path(c["path"]).name.lower()
                c["kind"] = "line" if low == models.ROLES["line"]["file"].lower() else "jev" if "jev" in low else "kg" if "triplex" in low else c["kind"]
        return self._cards

    def find(self, q=""):
        """Models that match a word.

        Cards whose name, kind or io mention `q`: [{name, kind, io, context, path}]."""
        q = str(q).lower()
        return [c for c in self.cards() if not q or q in (c["name"] + " " + c["kind"] + " "
                + " ".join(c["io"]["in"] + c["io"]["out"]) + " " + Path(c["path"]).name).lower()]

    def load(self, name):
        """A model, ready to use.

        A chat model is called with a prompt; `model.load("jev")` picks between options with `decide`."""
        hits = self.find(name)
        if not hits:
            raise KeyError("no model matching %r" % name)
        # a model a runtime can run comes first: load("chat") gave a 1B card nothing runs (2026-12-17)
        loaded = [REGISTRY.get(c["kind"], _Model)(c, self._run) for c in hits]
        runs = sorted((m for m in loaded if m.role), key=lambda m: m.role != str(name).lower())   # the role by its name; and of two files of one role, the small one is what runs (`models._jev_llm`)
        return next((m for m in runs if Path(m.card["path"]).name == models.ROLES[m.role].get("alt")), None) or next(iter(runs), loaded[0])

    def register(self, kind, cls):
        """Add a kind of model."""
        REGISTRY[str(kind)] = cls

    def __repr__(self):
        return "model: find(q), load(name), register(kind, cls); kinds " + ", ".join(REGISTRY)
