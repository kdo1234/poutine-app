+++
slug = "langfuse"
tier = "core"
review = "checked"
code = ["langfuse"]

why = "Langfuse shows what each support-bot answer cost, and tests a new prompt on saved questions before users see it."
key_points = ["A trace holds observations: spans, and generations with tokens and cost", "Prompts are versioned; a label like production points at one", "Scores on a dataset compare prompt versions before release"]

[pretest]
question = "A model call reads 1,200 tokens and writes 40, at $3 and $15 per million. What does it cost?"
answer = "$0.0042: $0.0036 for input plus $0.0006 for output."

[mistake]
wrong = "The new prompt scored 0.8 against 0.6 on five questions, so it's clearly better."
right = "Five items is tiny: that's one changed answer. Check which items changed and why, then grow the dataset before trusting the gap."

[source]
title = "Langfuse documentation: Tracing data model"
by = "Langfuse"
url = "https://langfuse.com/docs/observability/data-model"
year = 2026

# An experiment: two prompt versions scored on the same 5 dataset items (1 = names the right doc).
[viz]
primitive = "matrix"
[viz.params]
data = [[1, 0, 1, 0, 1], [1, 1, 1, 0, 1]]
rowLabels = ["prompt v1", "prompt v2"]
colLabels = ["refund policy", "refund time", "ship when", "return at 40 days", "weekend ship"]
caption = "Score per dataset item: v1 averages 0.6, v2 0.8; item 4 fails both."

[[cards]]
id = "name-langfuse-generation"
type = "name"
front = "In Langfuse, what is a generation?"
back = "An observation for one model call, with its model, token usage and cost."

[[cards]]
id = "predict-move-production-label-prompt"
type = "predict"
front = "You move the production label from prompt version 1 to version 2. What must you redeploy?"
back = "Nothing: the app fetches the production label and gets version 2."

[[cards]]
id = "code-write-trace-cost-observations"
type = "code"
front = "Write trace_cost(observations, prices): add up the cost of every generation in a trace."
back = "Sum (input × input price + output × output price) / 1,000,000 over generations only."
exercise = "trace-cost"

[[explainers]]
title = "Langfuse Walkthrough - Full Demo of Agent Tracing, Evals, Experiments and Prompt Management"
by = "Langfuse"
url = "https://www.youtube.com/watch?v=THfB4p2xCFY"
kind = "video"
note = "The official demo: one agent's traces, costs, prompt versions, scores and an experiment, end to end."

[[explainers]]
title = "Observability & Application Tracing"
by = "Langfuse"
url = "https://langfuse.com/docs/observability/overview"
kind = "docs"
note = "Why AI apps need tracing, with a screenshot of one agent's nested observations, tokens and latency."
+++

## In one sentence
Langfuse is an open-source tool that stores an AI app's traces with their costs, and adds prompt versions, scores and datasets for testing changes.

## Picture it
An order book plus a recipe book: every order with its cost, and each recipe in numbered versions, tasted by a panel. Breaks down where: many Langfuse "tasters" are code or another model.

## How it works
Langfuse receives OpenTelemetry traces. Each step is an observation: a span, or a generation (one model call) with its model, tokens and cost (tokens times price). User and session ids group traces.

Every saved prompt is a new version; a label such as `production` points at one. The app fetches by label, so moving the label ships a new prompt.

A score grades a trace: by a person, by code, or by another model acting as judge. An experiment runs your app on every item of a dataset (saved test inputs) and scores each output.

## Worked example
Generation 1: (1,200 × $3 + 40 × $15) / 1,000,000 = $0.0042 (example prices per million tokens).
Generation 2: (1,300 × $3 + 60 × $15) / 1,000,000 = $0.0048.
The trace costs $0.0042 + $0.0048 = $0.009; the search span costs nothing.
Experiment: prompt v1 names the right doc on 3 of 5 items (0.6), v2 on 4 of 5 (0.8).

```python check
import aws_ops as ops
assert abs(ops.generation_cost("example-model", {"input": 1200, "output": 40}) - 0.0042) < 1e-12
assert abs(ops.generation_cost("example-model", {"input": 1300, "output": 60}) - 0.0048) < 1e-12
assert abs(ops.trace_cost(ops.observations_from_spans(ops.traced_support_bot())) - 0.009) < 1e-12
assert ops.mean(ops.run_experiment(1)) == 0.6 and ops.mean(ops.run_experiment(2)) == 0.8
```

## The name
- **generation**: an observation for a model call, the step that generates text and costs tokens.
- **label**: a movable name tag on one prompt version, like a bookmark.

## Real code
Langfuse's Python SDK, version 4 in September 2026, built on OpenTelemetry (not run here; it needs keys). `call_model` stands for your own model call.

```python
from langfuse import observe, get_client, propagate_attributes

langfuse = get_client()  # reads LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY, LANGFUSE_BASE_URL

@observe(as_type="generation")
def ask_model(question):
    prompt = langfuse.get_prompt("support-bot", label="production")
    answer, usage = call_model(prompt.compile(question=question))
    langfuse.update_current_generation(model="example-model", usage_details=usage, prompt=prompt)
    return answer

@observe()
def handle(question, user_id):
    with propagate_attributes(user_id=user_id):
        return ask_model(question)
```

## Try it
```python
import aws_ops as ops
obs = ops.observations_from_spans(ops.traced_support_bot(usage=((1200, 40), (1300, 60))))
for o in obs:
    print(o["type"], o["name"], ops.generation_cost(o["model"], o["usage"]) if o["type"] == "generation" else "")
print("trace cost $", round(ops.trace_cost(obs), 4))
print("production is prompt v%d" % ops.get_prompt("production")[0])
for v in (1, 2):
    print("prompt v%d scores" % v, ops.run_experiment(v), "mean", ops.mean(ops.run_experiment(v)))
# Change: the first call writes 400 tokens, not 40. Predict the trace cost.
```

## Break it
- Score with a weaker check, `scorer=lambda out, item: float("30 days" in out)`: predict both prompts' means, and why this score hides the difference.

## Exercises
### trace-cost
Write `trace_cost(observations, prices)`. Each observation has a `type`; generations also have `model` and `usage` (`input`, `output` tokens). `prices[model]` gives dollars per million `input` and `output` tokens. Spans cost nothing.

```python
def trace_cost(observations, prices):
    ...
```
```python solution
def trace_cost(observations, prices):
    total = 0.0
    for o in observations:
        if o["type"] == "generation":
            p, u = prices[o["model"]], o["usage"]
            total += (u["input"] * p["input"] + u["output"] * p["output"]) / 1_000_000
    return total
```
```python test
import aws_ops as ops
obs = ops.observations_from_spans(ops.traced_support_bot())
got = trace_cost(obs, ops.EXAMPLE_PRICES)
assert got is not None, "return the cost in dollars"
assert abs(got - 0.009) < 1e-12, f"expected $0.009, got {got}"
assert trace_cost([{"type": "span", "name": "search"}], ops.EXAMPLE_PRICES) == 0, "spans cost nothing"
cheap = {"example-model": {"input": 0.30, "output": 2.50}}
assert abs(trace_cost(obs, cheap) - (2500 * 0.30 + 100 * 2.50) / 1e6) < 1e-12
```
