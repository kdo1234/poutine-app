+++
slug = "tracing"
tier = "core"
review = "checked"
code = ["tracing"]

why = "Without a trace, a slow or costly support-bot answer is a black box: you can't tell which step to fix."
key_points = ["A trace is a tree of timed spans for one request", "A span opened inside another becomes its child", "OpenTelemetry standardises spans, attributes and export (OTLP)"]

[pretest]
question = "An agent's answer took 1,450 ms: two model calls of 600 ms and one search. How long was the search?"
answer = "250 ms: 1,450 − 600 − 600."

[mistake]
wrong = "Logging each model call's reply is the same as tracing the app."
right = "Separate log lines lose the structure. Spans record which step ran inside which, when each started and ended, and share one trace id."

[paper]
title = "Dapper, a Large-Scale Distributed Systems Tracing Infrastructure"
authors = ["Benjamin H. Sigelman", "Luiz André Barroso", "Mike Burrows", "Pat Stephenson", "Manoj Plakal", "Donald Beaver", "Saul Jaspan", "Chandan Shanbhag"]
venue = "Google Technical Report dapper-2010-1"
year = 2010
arxiv = ""
doi = ""
url = "https://research.google/pubs/dapper-a-large-scale-distributed-systems-tracing-infrastructure/"

# The support bot's one request as a span tree: the agent span holds three child spans.
[viz]
primitive = "graph"
[[viz.params.nodes]]
id = "agent"
label = "invoke_agent 1450 ms"
[[viz.params.nodes]]
id = "chat1"
label = "chat 600 ms"
[[viz.params.nodes]]
id = "tool"
label = "search_docs 250 ms"
[[viz.params.nodes]]
id = "chat2"
label = "chat 600 ms"
[[viz.params.edges]]
from = "agent"
to = "chat1"
[[viz.params.edges]]
from = "agent"
to = "tool"
[[viz.params.edges]]
from = "agent"
to = "chat2"

[[cards]]
id = "name-tracing-span"
type = "name"
front = "In tracing, what is a span?"
back = "One timed step of a request: name, start, end, parent and attributes."

[[cards]]
id = "predict-span-opens-while-another"
type = "predict"
front = "A span opens while another span is still open. What becomes its parent?"
back = "The span that is open around it."

[[cards]]
id = "code-write-self-time-spans"
type = "code"
front = "Write self_time(spans, s): a span's duration minus its children's durations."
back = "duration(s) − sum of duration(c) for each child c."
exercise = "self-time"

[[explainers]]
title = "Traces"
by = "OpenTelemetry"
url = "https://opentelemetry.io/docs/concepts/signals/traces/"
kind = "docs"
note = "Three real spans as JSON sharing one trace id, with parent ids forming the tree."

[[explainers]]
title = "What Are Traces? A Developer's Guide to Distributed Tracing"
by = "Honeycomb (Rox Williams)"
url = "https://www.honeycomb.io/blog/what-are-traces"
kind = "article"
note = "Plain-words tour of root and child spans, propagation across services, and why traces beat logs."
+++

## In one sentence
A trace is a tree of timed spans, one per model call, tool call or search, showing what a request ran and for how long.

## Picture it
An itemised receipt: the total, then each line with its own time. Breaks down where: steps can run at the same time, and one trace can cross several machines, joined by a shared trace id.

## How it works
A span is one timed step: a name, a start and end time, its parent, and attributes (facts such as the model or the tokens used). A span opened while another is open becomes its child, so one request forms a tree. When a call crosses to another service, a `traceparent` header (a label on the request) carries the trace id.

```python
with tracer.span("execute_tool search_docs", **{"gen_ai.tool.name": "search_docs"}):
    result = search_docs("refund policy")    # the span ends when the block ends
```

OpenTelemetry is the open standard for this: a tracer makes spans; an exporter sends them, usually over OTLP (OpenTelemetry Protocol), to a tool that shows them. Its generative-AI conventions name attributes like `gen_ai.usage.input_tokens`.

## Worked example
The bot's trace: `invoke_agent` (1,450 ms) holds chat 600 ms, `execute_tool` 250 ms, chat 600 ms.
Children: 600 + 250 + 600 = 1,450 ms, so the agent span itself adds 0 ms.
The model calls take 1,200 of 1,450 ms, about 83%: speed up the model, not the search.
Tokens in: 1,200 + 1,300 = 2,500.

```python check
import aws_ops as ops
spans = ops.traced_support_bot()
assert [ops.duration(s) for s in spans] == [1450, 600, 250, 600]
assert 600 + 250 + 600 == 1450 and ops.self_time(spans, spans[0]) == 0
assert round(1200 / 1450 * 100) == 83 and ops.slowest(spans)["name"] == "chat example-model"
assert ops.total(spans, "gen_ai.usage.input_tokens") == 2500
```

## The name
- **trace**: one request's whole path, like footprints; not the stack trace an error prints.
- **span**: one step, spanning a stretch of time from start to end.

## Real code
OpenTelemetry's Python SDK, as documented in September 2026 (not run here). The `gen_ai.*` names come from its generative-AI conventions, still marked Development (may change).

```python
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter

provider = TracerProvider()
provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter(endpoint="http://localhost:4318/v1/traces")))
trace.set_tracer_provider(provider)
tracer = trace.get_tracer("support-bot")

with tracer.start_as_current_span("execute_tool search_docs"):
    span = trace.get_current_span()
    span.set_attribute("gen_ai.operation.name", "execute_tool")
    span.set_attribute("gen_ai.tool.name", "search_docs")
```

## Try it
```python
import aws_ops as ops
spans = ops.traced_support_bot(tool_ms=250)   # a toy tracer with a fake clock
print("\n".join(ops.render(spans)))
print("slowest step:", ops.slowest(spans)["name"])
print("input tokens:", ops.total(spans, "gen_ai.usage.input_tokens"))
print(ops.traceparent(trace_id=1, span_id=spans[2]["id"]))
# Change: tool_ms=2000 (a slow search). Predict the slowest step.
```

## Break it
- Make the search free, `ops.traced_support_bot(tool_ms=0)`: predict the agent span's duration and whether the tree still shows the tool call.

## Exercises
### self-time
Write `self_time(spans, s)`: how long span `s` ran minus the time spent in its direct children. Each span is a dict with `id`, `parent`, `start` and `end` (milliseconds).

```python
def self_time(spans, s):
    ...
```
```python solution
def self_time(spans, s):
    kids = [c for c in spans if c["parent"] == s["id"]]
    return (s["end"] - s["start"]) - sum(c["end"] - c["start"] for c in kids)
```
```python test
import aws_ops as ops
spans = ops.traced_support_bot()
got = self_time(spans, spans[0])
assert got is not None, "return a number of milliseconds"
assert got == 0, f"the agent span's children fill all 1450 ms, got {got}"
assert self_time(spans, spans[2]) == 250, "a leaf span's self time is its whole duration"
spans = ops.traced_support_bot(model_ms=(600, 600), tool_ms=100)
assert self_time(spans, spans[0]) == 0
gap = [{"id": 1, "parent": None, "start": 0, "end": 100}, {"id": 2, "parent": 1, "start": 10, "end": 40},
       {"id": 3, "parent": 2, "start": 15, "end": 35}]
assert self_time(gap, gap[0]) == 70, "subtract only direct children, not grandchildren"
```
