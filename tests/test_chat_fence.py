"""A `domvec: chat` note becomes a standard note with a ```chat fence."""
from domvec.obsidian.chat_fence import convert, is_chat_note

OLD = """---
domvec: chat
model: m
---

## You

What are the humanities?
Two lines.

## Nous Hermes 2 Mistral DPO

They study culture.

## You

More?
"""


def test_turns_in_the_fence_form():
    new = convert(OLD)
    assert not is_chat_note(new)
    assert "model: m" in new
    assert "> **You** What are the humanities?\n> Two lines." in new
    assert "They study culture." in new
    assert "## " not in new
    assert new.rstrip().endswith("```chat\n```")
    # order kept: first prompt, reply, second prompt, fence
    assert new.index("humanities") < new.index("culture") < new.index("More?") < new.index("```chat")


def test_other_notes_untouched():
    t = "# a note\n\n## You\n\nnot a chat\n"
    assert convert(t) == t


def test_empty_chat_gets_its_title():
    new = convert("---\ndomvec: chat\n---\n\nAsk here; snap cells to my edges for context.\n", "notebook 8")
    assert new.startswith("# notebook 8")
    assert new.rstrip().endswith("```chat\n```")
