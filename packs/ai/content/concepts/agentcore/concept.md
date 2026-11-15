+++
slug = "agentcore"
tier = "core"
review = "checked"
code = ["agentcore"]

why = "An agent that works on your laptop isn't a product; AgentCore runs the support bot safely for many users."
key_points = ["Runtime hosts any framework's agent, one isolated microVM per session", "Memory keeps a session's turns and long-term facts per user", "Gateway, Identity and Observability add tools, access and traces"]

[pretest]
question = "Two customers chat with the same deployed support bot at once. Can one session see the other's data?"
answer = "No: each session runs in its own microVM."

[mistake]
wrong = "AgentCore is another agent framework, like Strands or LangGraph."
right = "It's where agents run: bring an agent from any framework, with any model; AgentCore adds isolated sessions, memory, tools, identity and tracing."

[source]
title = "Amazon Bedrock AgentCore Developer Guide: Overview"
by = "Amazon Web Services"
url = "https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/what-is-bedrock-agentcore.html"
year = 2026

# The support bot deployed on AgentCore: Runtime hosts it; the other services plug in around it.
[viz]
primitive = "graph"
[[viz.params.nodes]]
id = "user"
label = "customer"
[[viz.params.nodes]]
id = "identity"
label = "Identity"
[[viz.params.nodes]]
id = "runtime"
label = "Runtime: your agent"
[[viz.params.nodes]]
id = "memory"
label = "Memory"
[[viz.params.nodes]]
id = "gateway"
label = "Gateway"
[[viz.params.nodes]]
id = "obs"
label = "Observability"
[[viz.params.nodes]]
id = "tools"
label = "APIs as MCP tools"
[[viz.params.edges]]
from = "user"
to = "identity"
op = "sign in"
[[viz.params.edges]]
from = "identity"
to = "runtime"
op = "session id"
[[viz.params.edges]]
from = "runtime"
to = "memory"
op = "turns, facts"
[[viz.params.edges]]
from = "runtime"
to = "gateway"
op = "tool calls"
[[viz.params.edges]]
from = "runtime"
to = "obs"
op = "traces"
[[viz.params.edges]]
from = "gateway"
to = "tools"
op = "MCP"

[[cards]]
id = "why-agentcore-runtime-give-each"
type = "why"
front = "Why does AgentCore Runtime give each session its own microVM?"
back = "So one user's data and code can't leak into another's session."

[[cards]]
id = "predict-support-bot-session-sits"
type = "predict"
front = "A support-bot session sits idle for 20 minutes, then the user writes again. What did the agent keep in memory?"
back = "Nothing: the session ended after 15 idle minutes, so it starts fresh."

[[cards]]
id = "code-write-get-state-sessions"
type = "code"
front = "Write get_state(sessions, session_id, now, idle_timeout): the session's state, or a fresh one if new or expired."
back = "Reuse it if now − last ≤ idle_timeout; else store a new {}; update last."
exercise = "session-state"

[[explainers]]
title = "Introducing Amazon Bedrock AgentCore: Securely deploy and operate AI agents at any scale (preview)"
by = "AWS News Blog (Danilo Poccia)"
url = "https://aws.amazon.com/blogs/aws/introducing-amazon-bedrock-agentcore-securely-deploy-and-operate-ai-agents-at-any-scale"
kind = "article"
note = "Builds a customer-support agent with Strands service by service, then deploys it (its CLI commands have since changed)."

[[explainers]]
title = "Amazon Bedrock AgentCore: Deploy & Operate AI Agents in Minutes | Amazon Web Services"
by = "Amazon Web Services"
url = "https://www.youtube.com/watch?v=usFIb9aEd1U"
kind = "video"
note = "AWS's short video tour of Runtime, Memory, Gateway and the other services."

[[explainers]]
title = "Amazon Bedrock AgentCore Samples"
by = "AWS Labs"
url = "https://github.com/awslabs/agentcore-samples"
kind = "code"
note = "Official runnable tutorials, one folder per service, with Strands, LangGraph and other frameworks."
+++

## In one sentence
Amazon Bedrock AgentCore is a set of AWS services that runs agents from any framework in production, with isolated sessions, memory, tools and tracing.

## Picture it
A hotel for agents: each guest gets a private room; a front desk checks who they are. Breaks down where: rooms are wiped at checkout; guests keep only what Memory saved.

## How it works
Runtime hosts your agent's code, from any framework, with any model. Each session runs in its own microVM, wiped when the session ends: after 15 idle minutes by default, 8 hours at most.

Memory keeps a session's turns (short-term) and facts extracted from them, per user (long-term). Gateway turns APIs and AWS Lambda functions into MCP tools. Identity signs users in and holds the keys agents use. Code Interpreter and Browser are sandboxes. Observability sends OpenTelemetry traces to Amazon CloudWatch. Newer services add Policy (rules on tool calls) and Evaluations.

## Worked example
Session A: "My order is 1234" is stored in A's state; "What's my order?" → "Your order is 1234."
Session B asks the same → "I don't know your order yet": B can't see A's state.
A sits idle 16 minutes (limit 15): its next message starts fresh.
With Memory, B answers from the long-term fact "user's order is 1234".

```python check
import aws_ops as ops
clock = ops.FakeClock(); rt = ops.Runtime(ops.support_handler(), clock)
assert rt.invoke("A", {"prompt": "My order is 1234", "session": "A"}) == "Noted."
assert rt.invoke("A", {"prompt": "What's my order?", "session": "A"}) == "Your order is 1234."
assert rt.invoke("B", {"prompt": "What's my order?", "session": "B"}) == "I don't know your order yet."
clock.advance(16); assert rt.invoke("A", {"prompt": "What's my order?", "session": "A"}) == "I don't know your order yet."
mem = ops.Memory(); rt2 = ops.Runtime(ops.support_handler(mem), ops.FakeClock()); rt2.invoke("A", {"prompt": "My order is 1234", "session": "A"})
assert rt2.invoke("B", {"prompt": "What's my order?", "session": "B"}) == "From memory: user's order is 1234."
```

## The name
- **AgentCore**: the core services under a production agent, not an agent.
- **microVM**: a tiny, fully separate virtual machine that starts fast; one per session.
- **session**: one conversation, named by an id sent with every call.

## Real code
The `bedrock-agentcore` Python SDK wrapping a Strands agent, as documented in September 2026 (not run here). `app.run()` serves `POST /invocations` on port 8080; the `agentcore` command-line tool's `agentcore deploy` ships it to Runtime.

```python
from bedrock_agentcore.runtime import BedrockAgentCoreApp
from strands import Agent

app = BedrockAgentCoreApp()
agent = Agent()

@app.entrypoint
def invoke(payload):
    """Process user input and return a response"""
    user_message = payload.get("prompt", "Hello")
    result = agent(user_message)
    return {"result": result.message}

if __name__ == "__main__":
    app.run()
```

## Try it
```python
import aws_ops as ops
clock, mem = ops.FakeClock(), ops.Memory()           # the toy clock counts minutes
rt = ops.Runtime(ops.support_handler(mem, actor_id="ana"), clock)
print(rt.invoke("A", {"prompt": "My order is 1234", "session": "A"}))
print(rt.invoke("A", {"prompt": "What's my order?", "session": "A"}))
print(rt.invoke("B", {"prompt": "What's my order?", "session": "B"}))
print(mem.list_events("ana", "A"), mem.records)
# Change: ops.support_handler() with no Memory. Predict session B's answer.
```

## Break it
- Call `clock.advance(16)` before asking again in session A, with no Memory: predict the answer, and what Memory would have kept.

## Exercises
### session-state
Write `get_state(sessions, session_id, now, idle_timeout)`. `sessions` maps an id to `{"state": {...}, "last": minute}`. Return that session's state dict; if the id is new, or `now - last` is more than `idle_timeout`, store and return a fresh `{}`. Always set `last` to `now`.

```python
def get_state(sessions, session_id, now, idle_timeout):
    ...
```
```python solution
def get_state(sessions, session_id, now, idle_timeout):
    s = sessions.get(session_id)
    if s is None or now - s["last"] > idle_timeout:
        s = sessions[session_id] = {"state": {}, "last": now}
    s["last"] = now
    return s["state"]
```
```python test
sessions = {}
a = get_state(sessions, "A", 0, 15)
assert a is not None, "return the session's state dict"
a["order"] = "1234"
assert get_state(sessions, "A", 10, 15) == {"order": "1234"}, "same session, within the limit: same state"
assert get_state(sessions, "B", 10, 15) == {}, "another session starts empty"
assert get_state(sessions, "A", 25, 15) == {"order": "1234"}, "exactly 15 idle minutes is still alive"
assert get_state(sessions, "A", 41, 15) == {}, "16 idle minutes: a fresh state"
assert sessions["A"]["last"] == 41
```
