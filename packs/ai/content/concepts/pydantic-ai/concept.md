+++
slug = "pydantic-ai"
tier = "core"
review = "checked"
code = ["pydantic-ai"]

# Checked 2026-09-26 against the Pydantic AI docs (ai.pydantic.dev now redirects to pydantic.dev/docs/ai/):
# Agents page: Agent('openai:gpt-5.2', deps_type=..., output_type=..., instructions=...), @agent.tool with
# ctx: RunContext[...] and ctx.deps, run_sync(..., deps=...), result.output; run / run_sync / run_stream /
# run_stream_events / iter. Tools page: "all parameters except RunContext are used to build the schema";
# @agent.tool_plain for tools without context. Output page: "validate the returned structured data and tell
# the model to try again if validation fails"; default Tool Output mode (the output type's schema is given
# to the model as a special output tool). Overview: "errors are passed back to the LLM so it can retry";
# providers "OpenAI, Anthropic, Google, Bedrock, ... Ollama, and dozens more". Logfire page:
# logfire.instrument_pydantic_ai(); Agent.instrument_all() for plain OpenTelemetry; follows the OpenTelemetry
# semantic conventions for generative AI. Testing page: TestModel, FunctionModel, agent.override(model=...).
# PyPI pydantic-ai 2.51.0 (25 Sep 2026); 1.0.0 on 5 Sep 2025; 2.0.0 on 23 Jun 2026; first release Oct 2024.
why = "Pydantic AI checks an agent's inputs, tools and answer against types, so a bad answer is caught and retried."
key_points = ["Agent declares deps_type, output_type and instructions", "Tool signatures become schemas; tools reach dependencies through ctx.deps", "A failing answer's validation errors go back to the model"]

[pretest]
question = "The model's final answer is missing a required field. What does Pydantic AI do?"
answer = "Sends the validation error back and asks the model again."

[mistake]
wrong = "output_type only formats the answer; a missing field just comes back empty."
right = "The answer is validated: a missing or mistyped field goes back to the model to retry, and fails the run when retries run out."

[source]
title = "Pydantic AI documentation: Agents"
by = "Pydantic"
url = "https://pydantic.dev/docs/ai/core-concepts/agent/"
year = 2026

[viz]
primitive = "graph"
[viz.params]
nodes = [{ id = "r", label = "run_sync(question, deps)" }, { id = "m1", label = "model call 1" }, { id = "t", label = "order_age(ctx, \"A7\")" }, { id = "m2", label = "model call 2" }, { id = "v", label = "validate: sources missing" }, { id = "m3", label = "model call 3" }, { id = "a", label = "Answer(text, sources)" }]
edges = [{ from = "r", to = "m1" }, { from = "m1", to = "t", op = "tool call" }, { from = "t", to = "m2", op = "12 days" }, { from = "m2", to = "v", op = "output" }, { from = "v", to = "m3", op = "error sent back" }, { from = "m3", to = "a", op = "valid" }]
stepper = "forward"

[[cards]]
id = "predict-tool-order-age-ctx"
type = "predict"
front = "A tool is `order_age(ctx: RunContext[Customer], order_id: str)`. Which parameters appear in the schema the model sees?"
back = "Only order_id; ctx is filled in by the framework."

[[cards]]
id = "name-pydantic-ai-run-s"
type = "name"
front = "In Pydantic AI, what are a run's deps?"
back = "What your app hands the run, like a customer or database, read via ctx.deps."

[[cards]]
id = "code-write-schema-fn-json"
type = "code"
front = "Write `schema(fn)`: the JSON Schema of a tool's parameters, skipping the first (ctx)."
exercise = "tool-schema"
back = "Map each annotation to a JSON type; required = parameters with no default."

[[explainers]]
title = "Pydantic AI"
by = "Pydantic docs"
url = "https://pydantic.dev/docs/ai/overview/"
kind = "docs"
note = "The overview: typed agents, dependency injection and validated output in one short example."

[[explainers]]
title = "Bank Support"
by = "Pydantic docs"
url = "https://pydantic.dev/docs/ai/examples/conversational-agents/bank-support/"
kind = "code"
note = "A complete support agent with dependencies, a tool and a typed, validated answer."
+++

## In one sentence
Pydantic AI is an agent framework where dependencies, tools and the final answer are typed, and the answer is validated before you get it.

## Picture it
A form with required fields that bounces back until it's complete. Breaks down where: the form checks shape, not truth; a well-formed answer can still be wrong.

## How it works
`Agent("openai:gpt-5.2", deps_type=Customer, output_type=Answer, instructions=...)` declares the model, what each run is handed, what it must return, and the standing instructions. Change the model string to switch provider.

`@agent.tool` registers a function whose first parameter is `ctx: RunContext[Customer]`; `ctx.deps` is this run's customer. The other parameters, with their types, become the tool's JSON Schema; the docstring, its description.

`agent.run_sync(question, deps=...)` runs the agent loop. The answer comes as a call to a special output tool whose schema is `Answer`'s. If it fails validation, the errors go back to the model to try again, up to a retry limit. `result.output` is a checked `Answer`.

## Worked example
"Can I get a refund on A7?", with deps = the customer Ana and her orders.
Call 1 asks for `order_age(ctx, "A7")`; the tool reads `ctx.deps.orders`: 12 days.
Call 2 answers `{"text": "Yes: A7 arrived 12 days ago, within 30 days."}`: validation fails, "sources: field required".
Call 3 sees that error and adds `"sources": ["refunds.md"]`: valid, so `result.output` is an `Answer`.
3 model calls, 1 tool call, 1 retry. With `retries=0` the run raises an error instead.

```python check
import agent_frameworks as af
result = af.refund_agent().run_sync("Can I get a refund on A7?", deps=af.Customer("Ana", af.ORDERS))
roles = [m["role"] for m in result.messages]
assert roles.count("assistant") == 3 and roles.count("tool") == 1 and roles.count("retry") == 1
assert '"delivered_days_ago": 12' in result.messages[3]["content"]
assert result.messages[4]["output"] == {"text": "Yes: A7 arrived 12 days ago, within 30 days."}
assert result.messages[5]["content"] == "sources: field required"
assert result.output == af.Answer("Yes: A7 arrived 12 days ago, within 30 days.", ["refunds.md"])
try:
    af.refund_agent(retries=0).run_sync("Can I get a refund on A7?", deps=af.Customer("Ana", af.ORDERS)); raise AssertionError
except ValueError:
    pass
```

## The name
- **deps** (dependencies): what a run needs from your app, passed in rather than global, so tests can swap it.
- **RunContext**: what a tool receives first; `ctx.deps` holds this run's dependencies.

## Real code
Pydantic AI, following its current docs (version 2.x, September 2026). `logfire.instrument_pydantic_ai()` traces each run and tool call as OpenTelemetry spans.

```python
from dataclasses import dataclass

from pydantic import BaseModel
from pydantic_ai import Agent, RunContext


@dataclass
class Customer:
    name: str
    orders: dict[str, int]          # order id -> days since delivery


class Answer(BaseModel):
    text: str
    sources: list[str]


agent = Agent(
    "openai:gpt-5.2",
    deps_type=Customer,
    output_type=Answer,
    instructions="Answer refund questions from the policy. Cite sources.",
)


@agent.tool
def order_age(ctx: RunContext[Customer], order_id: str) -> int:
    """Days since this customer's order was delivered."""
    return ctx.deps.orders[order_id]


result = agent.run_sync("Can I get a refund on A7?", deps=Customer("Ana", {"A7": 12}))
print(result.output)                # an Answer, already validated
```

## Try it
The model here is a scripted fake (like Pydantic AI's own `FunctionModel` for tests) and the agent a small re-implementation.

```python
import agent_frameworks as af
agent = af.refund_agent()              # output_type=Answer, deps_type=Customer
print(agent.tool_schema(agent.tools["order_age"])["parameters"])     # no ctx in it
result = agent.run_sync("Can I get a refund on A7?", deps=af.Customer("Ana", af.ORDERS))
print(result.output)
for m in result.messages[2:]:
    print(m["role"], m.get("tool_calls") or m.get("output") or m["content"])
print(agent.run_sync("Refund on A7?", deps=af.Customer("Bo", {})).output)   # other deps
# Change: retries=0 in refund_agent. Predict what happens.
```

## Break it
- Check `af.validate(af.Answer, {"text": "Yes", "sources": "refunds.md"})`: predict the error, and whether a retry would be sent.
- Give `order_age` a default, `order_id: str = "A7"`: predict whether order_id is still required in the schema.

## Exercises
### tool-schema
Write `schema(fn)`. Skip `fn`'s first parameter (the context). For each other parameter, map its annotation (`str`, `int`, `float`, `bool`) to `"string"`, `"integer"`, `"number"` or `"boolean"`. Return `{"type": "object", "required": [...], "properties": {...}}`; a parameter is required only if it has no default.

```python
import inspect

def schema(fn):
    ...  # your code
```
```python solution
import inspect

TYPES = {str: "string", int: "integer", float: "number", bool: "boolean"}

def schema(fn):
    params = list(inspect.signature(fn).parameters.values())[1:]
    return {"type": "object",
            "required": [p.name for p in params if p.default is inspect.Parameter.empty],
            "properties": {p.name: {"type": TYPES[p.annotation]} for p in params}}
```
```python test
def order_age(ctx, order_id: str) -> int:
    return 12

def refund(ctx, order_id: str, amount: float, express: bool = False):
    return "ok"

assert schema(order_age) == {"type": "object", "required": ["order_id"], "properties": {"order_id": {"type": "string"}}}
s = schema(refund)
assert s["required"] == ["order_id", "amount"]
assert s["properties"] == {"order_id": {"type": "string"}, "amount": {"type": "number"}, "express": {"type": "boolean"}}

# Edge case: a tool that takes only the context has an empty schema.
def ping(ctx):
    return "pong"
assert schema(ping) == {"type": "object", "required": [], "properties": {}}
```
