+++
slug = "agent-loop"
tier = "core"
review = "checked"
code = ["agent-loop"]

# Checked 2026-09-26: ReAct on arXiv (2210.03629, v1 6 Oct 2022; v3 "the ICLR camera ready version").
# Real code: Anthropic "Handle tool calls" docs (stop_reason "tool_use"; tool_use blocks with id, name,
# input; tool_result blocks with tool_use_id and content), model id "claude-opus-5-5" as in those docs.
why = "Every agent framework runs this same loop; knowing it lets you read, limit and debug any of them."
key_points = ["Call the model, run the tools it asks for, append results", "Stop when a reply has no tool calls, or at max turns", "The message list is the whole state, re-sent on every call"]

[pretest]
question = "A support bot calls two tools, one after the other, then answers. How many times was the model called?"
answer = "Three: two calls that ask for tools, one that answers."

[mistake]
wrong = "The agent remembers what it has done between model calls."
right = "The model remembers nothing. Your loop keeps the message list and re-sends all of it on every call; that list is the agent's state."

[paper]
title = "ReAct: Synergizing Reasoning and Acting in Language Models"
authors = ["Shunyu Yao", "Jeffrey Zhao", "Dian Yu", "Nan Du", "Izhak Shafran", "Karthik Narasimhan", "Yuan Cao"]
venue = "ICLR 2023"
year = 2022
arxiv = "2210.03629"
doi = ""
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [{ id = "q", label = "question" }, { id = "m1", label = "model call 1" }, { id = "t1", label = "search_docs" }, { id = "m2", label = "model call 2" }, { id = "t2", label = "get_order" }, { id = "m3", label = "model call 3" }, { id = "a", label = "answer" }]
edges = [{ from = "q", to = "m1", op = "1 message" }, { from = "m1", to = "t1", op = "tool call" }, { from = "t1", to = "m2", op = "3 messages" }, { from = "m2", to = "t2", op = "tool call" }, { from = "t2", to = "m3", op = "5 messages" }, { from = "m3", to = "a", op = "no tool call: stop" }]
stepper = "forward"

[[cards]]
id = "predict-agent-needs-tools-after"
type = "predict"
front = "An agent needs two tools, one after the other, then answers. How many model calls does the loop make?"
back = "Three: two that ask for tools, one that answers."

[[cards]]
id = "why-every-agent-loop-need"
type = "why"
front = "Why does every agent loop need a limit on turns?"
back = "A model can keep asking for tools forever; the limit caps cost and time."

[[cards]]
id = "code-write-loop-model-tools"
type = "code"
front = "Write `loop(model, tools, question, max_turns)`: the agent loop, returning the answer or None."
exercise = "write-the-loop"
back = "Append each reply; stop when it has no `tool_calls`; else append one tool result per call."

[[explainers]]
title = "Building effective agents"
by = "Anthropic (Erik Schluntz, Barry Zhang)"
url = "https://www.anthropic.com/engineering/building-effective-agents"
kind = "article"
note = "Workflows versus agents, with diagrams of the model-tool loop and when to stop."

[[explainers]]
title = "ReAct: Synergizing Reasoning and Acting in Language Models"
by = "Google Research blog"
url = "https://research.google/blog/react-synergizing-reasoning-and-acting-in-language-models/"
kind = "article"
note = "The authors' own walk-through of thought, action and observation traces on real tasks."

[[explainers]]
title = "Understanding AI Agents through the Thought-Action-Observation Cycle"
by = "Hugging Face Agents Course"
url = "https://huggingface.co/learn/agents-course/unit1/agent-steps-and-structure"
kind = "course"
note = "A beginner-friendly lesson on the think, act, observe loop, with a worked weather example."
+++

## In one sentence
An agent is a loop: call the model, run any tools it asks for, append the results to the messages, and repeat until it answers.

## Picture it
A chef and a runner: the chef calls "fetch the flour", reads what came back, then decides the next step. Breaks down where: this chef forgets everything between steps, so you hand back the whole notebook each time.

## How it works
```python
messages = [{"role": "user", "content": question}]
for _ in range(max_turns):
    reply = model(messages); messages.append(reply)
    if not reply.get("tool_calls"): return reply["content"]      # final answer
    messages += [tool_result(call, tools) for call in reply["tool_calls"]]   # run each tool
return None                                                      # out of turns
```

The message list is the whole state. The chat API is stateless, so every call re-sends all of it.

Two stop conditions: a reply with no tool calls is the answer; `max_turns` stops a model that keeps asking. A failing tool becomes an error message the model reads, not a crash.

ReAct (reasoning and acting) names the pattern: a thought, an action, an observation, repeated. Agent frameworks all run this loop and add types, saved state or tracing.

## Worked example
"Can I get a refund on order A7?"
Call 1 sees 1 message and asks for `search_docs("refund policy")`: "within 30 days of delivery".
Call 2 sees 3 messages and asks for `get_order("A7")`: delivered 12 days ago.
Call 3 sees 5 messages and answers: "Yes: A7 arrived 12 days ago; the limit is 30."
3 model calls, 2 tool calls, 1 + 3 + 5 = 9 messages sent. With `max_turns=2` it gives up: None.

```python check
import agent_frameworks as af
answer, msgs = af.run_agent(af.refund_model, af.TOOLS, "Can I get a refund on order A7?")
assert answer == "Yes: A7 arrived 12 days ago; the limit is 30. [refunds.md]"
assert sum(m["role"] == "assistant" for m in msgs) == 3 and sum(m["role"] == "tool" for m in msgs) == 2
assert "30 days of delivery" in msgs[2]["content"] and '"delivered_days_ago": 12' in msgs[4]["content"]
assert af.messages_sent(msgs) == 1 + 3 + 5 == 9
assert af.run_agent(af.refund_model, af.TOOLS, "Can I get a refund on order A7?", max_turns=2)[0] is None
```

## The name
- **agent**: a program where the model chooses the next step: which tool to call, or to stop.
- **turn**: one model call.
- **ReAct**: reason + act, not the web framework React.

## Real code
The same loop with Anthropic's Python SDK (software development kit). `TOOLS` (name, description, `input_schema`) and `run_tool` are yours.

```python
import anthropic

client = anthropic.Anthropic()
messages = [{"role": "user", "content": "Can I get a refund on order A7?"}]
for _ in range(10):                                        # max turns
    response = client.messages.create(
        model="claude-opus-5-5", max_tokens=1024, tools=TOOLS, messages=messages)
    messages.append({"role": "assistant", "content": response.content})
    if response.stop_reason != "tool_use":
        break                                              # the final answer
    results = [{"type": "tool_result", "tool_use_id": b.id, "content": run_tool(b.name, b.input)}
               for b in response.content if b.type == "tool_use"]
    messages.append({"role": "user", "content": results})
```

## Try it
The model here is a scripted fake that follows fixed rules; it stands in for a real one.

```python
import agent_frameworks as af
answer, messages = af.run_agent(af.refund_model, af.TOOLS, "Can I get a refund on order A7?")
print("\n".join(af.trace(messages)))                 # thought -> action, observation, answer
print("messages sent in total:", af.messages_sent(messages))
print(af.run_agent(af.refund_model, af.TOOLS, "Refund on order B9?")[0])
print(af.run_agent(af.stubborn_model, af.TOOLS, "Refund?", max_turns=3)[0])
# Change: max_turns=2 for order A7. Predict the answer.
```

## Break it
- Delete the `max_turns` limit and use `stubborn_model`: predict what happens, and what it costs with a real model.
- Ask about order "Z1", which doesn't exist: predict whether the loop crashes or the model sees the error.

## Exercises
### write-the-loop
Write `loop(model, tools, question, max_turns)`. Start the messages with the user's question. Each turn: call `model(messages)`, append its reply; if the reply has no `"tool_calls"`, return its `"content"`; otherwise append `af.tool_result(call, tools)` for each call. Out of turns: return `None`.

```python
import agent_frameworks as af

def loop(model, tools, question, max_turns=5):
    ...  # your code
```
```python solution
import agent_frameworks as af

def loop(model, tools, question, max_turns=5):
    messages = [{"role": "user", "content": question}]
    for _ in range(max_turns):
        reply = model(messages)
        messages.append(reply)
        if not reply.get("tool_calls"):
            return reply["content"]
        messages += [af.tool_result(c, tools) for c in reply["tool_calls"]]
    return None
```
```python test
import agent_frameworks as af
assert loop(af.refund_model, af.TOOLS, "Can I get a refund on order A7?") == "Yes: A7 arrived 12 days ago; the limit is 30. [refunds.md]"
assert loop(af.refund_model, af.TOOLS, "Refund on order B9?").startswith("No: B9")

# Edge cases: too few turns, and a model that never stops.
assert loop(af.refund_model, af.TOOLS, "Can I get a refund on order A7?", max_turns=2) is None
assert loop(af.stubborn_model, af.TOOLS, "Refund?", max_turns=4) is None

# The model must see the tool results: count what it was sent.
seen = []
def spy(messages):
    seen.append(len(messages))
    return af.refund_model(messages)
loop(spy, af.TOOLS, "Can I get a refund on order A7?")
assert seen == [1, 3, 5], f"the model saw {seen} messages; expected [1, 3, 5]"
```
