"""After a summary the user's own prompts come back whole (PLUGIN_GOAL 323).

`.claude/hooks/prompts.mjs` is run as Claude Code runs it: JSON on stdin, one process for each part.
"""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
HOOK = ROOT / ".claude" / "hooks" / "prompts.mjs"
NODE = shutil.which("node")
CAP = 10_000  # characters: over it Claude Code shows a preview of 2,000 and nobody is told

pytestmark = pytest.mark.skipif(NODE is None, reason="node not on PATH")


def user(text, at, **more):
    return {"type": "user", "timestamp": "2026-12-27T%s:00.000Z" % at, "message": {"content": text}, **more}


def asked():
    """The parts settings.json asks for, in order."""
    hooks = json.loads((ROOT / ".claude" / "settings.json").read_text(encoding="utf-8"))["hooks"]["SessionStart"]
    assert all("compact" in h["matcher"].split("|") for h in hooks)
    return [int(x["command"].split()[-1]) for h in hooks for x in h["hooks"] if "prompts.mjs" in x["command"]]


def shown(path):
    run = lambda i: subprocess.run([NODE, str(HOOK), str(i)], input=json.dumps({"transcript_path": str(path), "source": "compact"}),
                                   capture_output=True, text=True, encoding="utf-8", timeout=60, check=True).stdout
    return [run(i) for i in asked()]


def write(path, rows):
    path.write_text("\n".join(json.dumps(r, separators=(",", ":"), ensure_ascii=False) for r in rows), encoding="utf-8")
    return path


def test_every_part_is_asked_for_and_nothing_is_shortened(tmp_path):
    say = lambda k, n: "\n".join("message %d line %d says what the notebook should do for a person and a model" % (k, i) for i in range(n))
    rows = [user(say(k, 90), "1%d:00" % k) for k in range(8)]  # about 7,000 characters each: they do not fit one part, nor all fit
    out = shown(write(tmp_path / "t.jsonl", rows))
    assert all(len(p) <= CAP for p in out) and sum(map(len, out)) > 3 * CAP  # planted: one hook alone would be cut
    text = "".join(p.split("]\n", 1)[1] for p in out if p).replace("\n\n", "\n")
    held = [k for k in range(8) if "message %d line" % k in text]
    assert held == list(range(held[0], 8)) and held[0] > 0  # the newest ones, in order
    assert all(say(k, 90) in text for k in held)  # whole, across the parts
    assert "%d messages" % len(held) in out[0] and "(%d older ones" % held[0] in out[0]


def test_only_what_the_user_typed_and_each_thing_once(tmp_path):
    first = "please keep the cells to five lines at most and show the same help to people and models alike, as they type in the notebook"
    more = first + "\nand one more line that says the choice goes to the small model at that point of the writing"
    noise = " word" * 40
    rows = [user(first, "10:00"), user(more, "10:05"), user("yes, go on", "10:06"),
            user("<task-notification>" + noise, "10:07"), user("a summary" + noise, "10:08", isCompactSummary=True), user("a skill" + noise, "10:09", isMeta=True),
            {"type": "user", "timestamp": "2026-12-27T10:10:00.000Z", "message": {"content": [{"type": "tool_result", "content": "a tool" + noise}]}},
            {"type": "assistant", "message": {"content": [{"type": "text", "text": 'mine, about "type":"user"' + noise}]}},
            user("here is what another assistant told me about models that could do each job in turn, for our notebook and its helpers\n<pasted_content id=\"1\">" + "x" * 3000 + "</pasted_content>", "10:11"),
            user('<pasted_content id="2">\n/goal done when every one of these points has a number, a test and a table shown in the transcript</pasted_content>', "10:13"),
            {"type": "queue-operation", "timestamp": "2026-12-27T10:12:00.000Z", "content": "sent while you worked" + noise}]
    out = "".join(shown(write(tmp_path / "t.jsonl", rows)))
    assert "3 messages" in out and out.count(first) == 1 and "that point of the writing" in out and "sent while you worked" in out
    assert not any(x in out for x in ("yes, go on", "task-notification", "a summary word", "a skill", "a tool", "mine, about", "xxx", "/goal"))


def test_a_new_session_gets_the_newest_other_one(tmp_path):
    write(tmp_path / "old.jsonl", [user("what the notebook is for, said in enough words that it counts as a long message and is brought back whole again", "09:00")])
    assert "what the notebook is for" in shown(tmp_path / "new.jsonl")[0]
