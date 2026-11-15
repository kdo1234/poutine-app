+++
slug = "strands-agents"
tier = "core"
review = "checked"
code = ["strands-agents"]

why = "Strands runs the agent loop for you: give the support bot a model and tools; the model picks each step."
key_points = ["An agent is a model, tools and a system prompt", "@tool turns a typed, documented function into a tool", "The model decides which tools to call and when to stop"]

[pretest]
question = "The support bot searches the docs once, then answers. How many times is the model called?"
answer = "Twice: once to ask for the search, once to answer."

[mistake]
wrong = "In Strands you write the steps, like a flowchart, and the model fills in the text."
right = "You list tools; the model chooses which to call, in what order, and when it's done. Your code doesn't fix the path."

[source]
title = "Strands Agents documentation: Agent Loop"
by = "Strands Agents (AWS)"
url = "https://strandsagents.com/docs/user-guide/sdk/agents/agent-loop/"
year = 2025

# The support bot's run, unrolled: the loop goes round twice, and the model decides both times.
[viz]
primitive = "graph"
[[viz.params.nodes]]
id = "q"
label = "question"
[[viz.params.nodes]]
id = "m1"
label = "model, cycle 1"
[[viz.params.nodes]]
id = "t"
label = "search_docs"
[[viz.params.nodes]]
id = "m2"
label = "model, cycle 2"
[[viz.params.nodes]]
id = "a"
label = "answer"
[[viz.params.edges]]
from = "q"
to = "m1"
[[viz.params.edges]]
from = "m1"
to = "t"
op = "tool_use"
[[viz.params.edges]]
from = "t"
to = "m2"
op = "tool result"
[[viz.params.edges]]
from = "m2"
to = "a"
op = "end_turn"

[[cards]]
id = "name-strands-called-model-driven"
type = "name"
front = "Why is Strands called \"model-driven\"?"
back = "The model, not your code, decides which tools to call and when to stop."

[[cards]]
id = "predict-strands-agent-s-model"
type = "predict"
front = "A Strands agent's model answers straight away, without asking for a tool. How many loop cycles run?"
back = "One."

[[cards]]
id = "code-write-agent-loop-model"
type = "code"
front = "Write agent_loop(model, tools, prompt): call the model, run requested tools, repeat until it answers."
back = "Loop: append the reply; if stop is tool_use, append tool results; else return the text."
exercise = "agent-loop-by-hand"

[[explainers]]
title = "Introducing Strands Agents, an Open Source AI Agents SDK"
by = "AWS Open Source Blog (Clare Liguori)"
url = "https://aws.amazon.com/blogs/opensource/introducing-strands-agents-an-open-source-ai-agents-sdk/"
kind = "article"
note = "The launch post: why model-driven agents, the loop, and how AWS teams use it."

[[explainers]]
title = "Introducing Strands Agents, an Open Source AI Agents SDK — Suman Debnath, AWS"
by = "AI Engineer"
url = "https://www.youtube.com/watch?v=Q3NreEAdKMc"
kind = "video"
note = "A talk with live demos: tools, MCP servers and multi-agent patterns in a few lines."
+++

## In one sentence
Strands Agents, an SDK (software development kit) from AWS (Amazon Web Services), builds an agent from a model and tools; the model drives the loop.

## Picture it
A new hire given a goal and a phone list, not a script: they decide whom to call and when they're done. Breaks down where: the hire learns from mistakes; the model doesn't.

## How it works
Mark a Python function with `@tool`: its name, docstring and typed parameters become the tool's description for the model. `Agent(model=..., tools=[...], system_prompt=...)` then runs the agent loop: call the model, run any tools it asks for, send back the results, and repeat until it answers. Each pass is a cycle.

The default model runs on Amazon Bedrock; other providers plug in. MCP servers can supply tools. Agents can team up: as each other's tools, as a swarm passing work along, or in a graph.

## Worked example
Cycle 1: the model sees the question and one tool; it asks for `search_docs("refund policy")`.
The tool returns "Refunds are accepted within 30 days of purchase. [refunds.md]".
Cycle 2: the model sees 3 messages (question, its request, the result) and answers.
In all: 2 model calls, 1 tool call, 4 messages.

```python check
import aws_ops as ops
model = ops.ScriptedModel(ops.support_bot_script())
bot = ops.Agent(model, tools=[ops.search_docs])
assert "30 days" in bot("What's the refund policy?") and bot.cycles == 2
assert [s["n_messages"] for s in model.seen] == [1, 3] and len(bot.messages) == 4
assert ops.search_docs("refund policy") == "Refunds are accepted within 30 days of purchase. [refunds.md]"
```

## The name
- **Strands**: like DNA's two strands, it joins the model and the tools, says AWS.
- **model-driven**: the model plans the steps; you don't draw a flowchart.
- **cycle**: one model call plus the tool calls it asked for.

## Real code
The open-source SDK (`pip install strands-agents`, version 1.x in September 2026). With no `model=`, it calls Claude Sonnet 4.6 on Amazon Bedrock, so it needs AWS credentials; the toy above stands in for it.

```python
from strands import Agent, tool

@tool
def search_docs(query: str) -> str:
    """Search the company docs and return the best passage."""
    return "Refunds are accepted within 30 days of purchase. [refunds.md]"

agent = Agent(tools=[search_docs], system_prompt="You are a support bot.")
result = agent("What's the refund policy?")
print(result)
```

## Try it
```python
import aws_ops as ops
model = ops.ScriptedModel(ops.support_bot_script())   # canned replies stand in for a real model
bot = ops.Agent(model, tools=[ops.search_docs], system_prompt="You are a support bot.")
print(bot("What's the refund policy?"), "| cycles:", bot.cycles)
print(ops.search_docs.tool_spec["inputSchema"])
for m in bot.messages:
    print(m["role"], list(m["content"][0]))
# Change: ScriptedModel([ops.say("30 days.")]). Predict the cycles and messages.
```

## Break it
- Script the model to ask for a tool the agent doesn't have, `ops.call("refund_now")`, then answer: predict the tool result the model sees.

## Exercises
### agent-loop-by-hand
Write `agent_loop(model, tools, prompt)`. `model(system, messages, specs)` returns `(stop, reply)`; while `stop == "tool_use"`, run each `toolUse` block with `ops.run_tool(tools, block["toolUse"])` and send the results back as one user message. Return the final text.

```python
import aws_ops as ops

def agent_loop(model, tools, prompt):
    ...
```
```python solution
import aws_ops as ops

def agent_loop(model, tools, prompt):
    messages = [{"role": "user", "content": [{"text": prompt}]}]
    while True:
        stop, reply = model("", messages, [t.tool_spec for t in tools.values()])
        messages.append(reply)
        if stop != "tool_use":
            return reply["content"][0]["text"]
        results = [ops.run_tool(tools, b["toolUse"]) for b in reply["content"] if "toolUse" in b]
        messages.append({"role": "user", "content": results})
```
```python test
tools = {"search_docs": ops.search_docs}
model = ops.ScriptedModel(ops.support_bot_script())
got = agent_loop(model, tools, "What's the refund policy?")
assert got is not None, "return the model's final text"
assert "30 days" in got, f"got {got!r}"
assert [s["n_messages"] for s in model.seen] == [1, 3], "send the tool result back before calling again"
direct = ops.ScriptedModel([ops.say("Hello!")])
assert agent_loop(direct, tools, "Hi") == "Hello!" and len(direct.seen) == 1, "no tool: one call"
bad = ops.ScriptedModel([ops.call("nope"), ops.say("Sorry.")])
assert agent_loop(bad, tools, "x") == "Sorry.", "an unknown tool is an error result, not a crash"
```
