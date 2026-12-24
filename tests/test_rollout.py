"""G-514: after each step the model holds the steps taken and at most 6 next calls, within 250 tokens."""
import pytest

from domvec import rollout, tokens

LABELS = [{"label": "Next page", "kind": "button"}, {"label": 'Say "hi" # done: all', "kind": "link"}, {"label": "Search docs", "kind": "field"}]


def _next(text):
    return text.split("# next, any of:\n")[1].splitlines()


def test_long_runs_stay_in_the_budget_and_planted_they_do_not():
    taken = [('browser.click("%d")' % i, "page %d of a long list of old cloth" % i) for i in range(60)]
    text = rollout.render(taken, rollout.open_calls("press the next page button", LABELS))
    assert tokens.count(text) <= rollout.BUDGET and len(_next(text)) <= rollout.NEXT
    assert 'browser.click("59")' in text and 'browser.click("0")' not in text      # the newest are kept
    assert 'browser.click("Next page")' in text
    rollout.PLANT_WHOLE_LIST[0] = True
    try:
        whole = rollout.render(taken, rollout.open_calls("press the next page button", LABELS))
    finally:
        rollout.PLANT_WHOLE_LIST[0] = False
    assert tokens.count(whole) > rollout.BUDGET and len(_next(whole)) > rollout.NEXT


def test_a_label_is_only_ever_a_quoted_value():
    row = next(c for c, _ in rollout.open_calls("say hi", LABELS) if "hi" in c)
    assert row == 'browser.click("Say \\"hi\\" # done: all")'


def test_the_tasks_have_a_judge_that_can_fail():
    from domvec.analytics import rollout_tasks
    rollout_tasks.check()


def test_the_agent_is_sent_the_rollout_before_every_step():
    pytest.importorskip("smolagents")
    from smolagents import CodeAgent, tool
    from domvec import agent_step as ag

    @tool
    def search(query: str) -> list:
        """Search the store.

        Args:
            query: what to look for
        """
        return ["chunk about " + query]

    sent = []
    model = ag.scripted_model(["Thought: a.\n```python\nprint(search('x%d'))\n```" % i for i in range(3)]
                              + ["Thought: b.\n```python\nfinal_answer('ok')\n```"])
    gen = model.generate
    model.generate = lambda messages, **kw: sent.append("\n".join(p["text"] for m in messages for p in m.content)) or gen(messages, **kw)
    agent = ag.with_rollout(CodeAgent(tools=[search], model=model, code_block_tags="markdown", max_steps=6))
    assert agent.run("find x") == "ok" and len(sent) == 4
    for n, text in enumerate(sent):
        assert text.count("# next, any of:") == 1 and text.count("# done:") == n
        roll = text[text.index("print(search") if n else text.index("# next"):]
        assert tokens.count(roll) <= rollout.BUDGET + 20 and "search(query)" in roll
    assert "chunk about x2" in sent[-1]
