+++
id = "agent-loop"
phase = 22
title = "The agent loop"
pages = ["agent-loop"]
hints = [
  "The message list is the agent's whole state. Start it with the user's question.",
  "Each turn: call the model and append its reply. No `tool_calls`? Return its content.",
  "Run each call as `tools[name](**args)`; turn an exception into text starting \"error:\" so the model can read it.",
]
+++

From memory, write `run_agent(model, tools, question, max_turns=5)`. `model(messages)` returns an assistant message: a dict with either `"tool_calls"` (a list of `{"name", "args"}`) or `"content"`, the answer. Run each requested tool and append `{"role": "tool", "name": ..., "content": str(result)}`, until the model answers. Return `(answer, messages)`; out of turns, `(None, messages)`. A failing tool must not crash the loop.

```python
def run_agent(model, tools, question, max_turns=5):
    # Return (answer or None, the whole message list).
    pass
```
```python solution
def run_agent(model, tools, question, max_turns=5):
    messages = [{"role": "user", "content": question}]
    for _ in range(max_turns):
        reply = model(messages)
        messages.append(reply)
        if not reply.get("tool_calls"):
            return reply["content"], messages
        for call in reply["tool_calls"]:
            try:
                out = tools[call["name"]](**call["args"])
            except Exception as e:
                out = f"error: {type(e).__name__}: {e}"
            messages.append({"role": "tool", "name": call["name"], "content": str(out)})
    return None, messages
```
```python test
import agent_frameworks as af
out = run_agent(af.refund_model, af.TOOLS, "Can I get a refund on order A7?")
assert out is not None, "return (answer, messages)"
answer, msgs = out
assert answer == "Yes: A7 arrived 12 days ago; the limit is 30. [refunds.md]", f"got {answer!r}"
assert [m["role"] for m in msgs] == ["user", "assistant", "tool", "assistant", "tool", "assistant"], \
    "question, then each reply followed by its tool results"
assert msgs[2]["name"] == "search_docs" and "30 days of delivery" in msgs[2]["content"]
assert af.messages_sent(msgs) == 9, "calls see 1, 3 and 5 messages"
assert run_agent(af.refund_model, af.TOOLS, "Can I get a refund on order A7?", max_turns=2)[0] is None, "out of turns: None"
answer, msgs = run_agent(af.stubborn_model, af.TOOLS, "refund?", max_turns=3)
assert answer is None and sum(m["role"] == "assistant" for m in msgs) == 3, "max_turns=3: exactly 3 model calls"

def clumsy(messages):
    if messages[-1]["role"] == "user":
        return {"role": "assistant", "tool_calls": [{"name": "get_order", "args": {"id": "A7"}},
                                                    {"name": "refund_now", "args": {}}]}
    return {"role": "assistant", "content": "Sorry: " + " | ".join(m["content"][:6] for m in messages if m["role"] == "tool")}
answer, msgs = run_agent(clumsy, af.TOOLS, "A7?")
assert answer == "Sorry: error: | error:", f"bad arguments and unknown tools become 'error: ...' text; got {answer!r}"
```
