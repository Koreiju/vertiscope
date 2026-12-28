"""The goal is carried on by a few lines, not by its whole text (PLUGIN_GOAL 324 a). `.claude/hooks/goal.mjs`, run as Claude Code runs it."""
import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(NODE is None, reason="node not on PATH")

LONG = "Build the harness. " + "1. FENCES ARE THE TOOLS and more words. " * 80
PASTED = {"type": "user", "message": {"content": '<pasted_content id="a1">\n/goal %s\n</pasted_content id="a1">' % LONG}}
command = lambda args: {"type": "user", "message": {"content": "<command-name>/goal</command-name>\n<command-args>%s</command-args>" % args}}
status = lambda met: {"type": "attachment", "attachment": {"type": "goal_status", "met": met, "condition": LONG}}
TOOL = {"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "Bash", "input": {"command": "echo /goal clear"}}]}}
FEEDBACK = {"type": "user", "isMeta": True, "message": {"content": "Stop hook feedback:\nThe goal is still on."}}


@pytest.fixture
def run(tmp_path):
    def go(rows, how="stop", boxes="- [x] 1 fences\n- [ ] 2 writing\n", **more):
        (tmp_path / "docs").mkdir(exist_ok=True)
        (tmp_path / "docs" / "TASK_LEDGER.md").write_text("# Ledger\n\n## Goal\n\n%s\n## Open now\n\n- [ ] not a goal item\n" % boxes, encoding="utf-8")
        t = tmp_path / "t.jsonl"
        t.write_text("".join(json.dumps(r, separators=(",", ":")) + "\n" for r in rows), encoding="utf-8")
        r = subprocess.run([NODE, str(ROOT / ".claude/hooks/goal.mjs"), how], input=json.dumps({"transcript_path": str(t), "cwd": str(tmp_path), **more}),
                           capture_output=True, text=True, encoding="utf-8", timeout=30, check=True, env={**os.environ, "CLAUDE_PROJECT_DIR": str(tmp_path)})
        return r.stdout
    return go


def test_a_pasted_goal_prompts_again_in_a_few_lines(run):
    out = json.loads(run([PASTED, TOOL]))
    assert out["decision"] == "block" and "2 writing" in out["reason"]
    assert "1 fences" not in out["reason"] and "not a goal item" not in out["reason"] and len(out["reason"]) < 400


@pytest.mark.parametrize("rows, more", [
    ([TOOL], {}),                                                      # no goal: my own command naming /goal is not one
    ([PASTED, TOOL, command("clear")], {}),
    ([command(LONG), TOOL], {}), ([command(LONG), status(False)], {}),  # Claude Code's own goal prompts by itself
    ([PASTED, TOOL], {"boxes": "- [x] 1 fences\n"}),
    ([PASTED, TOOL, FEEDBACK], {"stop_hook_active": True}),             # prompted, and nothing could be done
    ([PASTED, TOOL], {"background_tasks": [{"status": "running", "command": "pytest -q"}]}),
])
def test_it_is_silent(run, rows, more):
    assert run(rows, **more) == ""


def test_it_goes_on_after_work_beside_a_server_and_when_the_own_goal_ended_too_early(run):
    assert run([PASTED, FEEDBACK, TOOL], stop_hook_active=True, background_tasks=[{"status": "running", "command": "x.py serve --port 1"}])
    assert run([command(LONG), status(False), status(True)])


def test_after_a_summary_the_goal_comes_back_whole_once(run):
    out = run([command(LONG), status(False)], "start")
    assert LONG.strip() in out and "2 writing" in out and len(out) < 10_000
    assert run([command(LONG), command("clear")], "start") == ""


def test_settings_ask_for_both():
    hooks = json.loads((ROOT / ".claude" / "settings.json").read_text(encoding="utf-8"))["hooks"]
    said = lambda k: [x["command"] for h in hooks[k] for x in h["hooks"]]
    assert any(c.endswith('goal.mjs" stop') for c in said("Stop")) and any(c.endswith('goal.mjs" start') for c in said("SessionStart"))
