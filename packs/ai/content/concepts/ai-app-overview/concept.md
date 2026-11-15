+++
slug = "ai-app-overview"
tier = "core"
review = "checked"
code = ["ai-app-overview"]

# The course map: each box names the later page that covers it. The source's "augmented LLM"
# (retrieval, tools, memory around one model call) was read on 2026-09-26.
why = "Every page in this course builds one box of this picture of the refund-policy support bot."
key_points = ["The model call is wrapped in typed input and typed output", "Retrieval brings in facts; tools let the model act", "A gateway routes every call; a trace records every step"]

[pretest]
question = "A support bot answers \"What's the refund policy?\" from company docs. Besides the model, what else does it need?"
answer = "A search of the docs, checks on input and output, a gateway, traces."

[mistake]
wrong = "An AI app is mostly the model; the code around it is a thin wrapper."
right = "The model call is one step. Checking data, finding the docs, routing calls and tracing them is most of the code."

[source]
title = "Building effective agents"
by = "Anthropic (Erik S. and Barry Zhang)"
url = "https://www.anthropic.com/engineering/building-effective-agents"
year = 2024

[viz]
primitive = "graph"
[viz.params]
nodes = [{ id = "q", label = "question: str" }, { id = "r", label = "retrieve refunds.md" }, { id = "m", label = "gateway → model" }, { id = "t", label = "tool (agent loop)" }, { id = "m2", label = "model again" }, { id = "a", label = "Answer(text, sources)" }, { id = "tr", label = "trace of every step" }]
edges = [{ from = "q", to = "r", op = "search" }, { from = "r", to = "m", op = "prompt + docs" }, { from = "m", to = "a", op = "valid JSON" }, { from = "m", to = "t", op = "tool call" }, { from = "t", to = "m2", op = "result" }, { from = "m2", to = "a", op = "valid JSON" }, { from = "a", to = "tr", op = "spans" }]

[[cards]]
id = "order-put-support-bot-s"
type = "order"
front = "Put the support bot's steps in order: model call · retrieve docs · validate output · validate input?"
items = ["validate input", "retrieve docs", "model call", "validate output"]
back = "validate input → retrieve docs → model call → validate output."

[[cards]]
id = "why-parse-model-s-reply"
type = "why"
front = "Why parse the model's reply into a typed Answer instead of passing its text on?"
back = "Code needs fields it can trust; a malformed reply is caught before users see it."

[[cards]]
id = "predict-question-matches-no-document"
type = "predict"
front = "The question matches no document. What should a well-built support bot answer?"
back = "\"I don't know\", with no sources, rather than an invented policy."

[[explainers]]
title = "Building A Generative AI Platform"
by = "Chip Huyen"
url = "https://huyenchip.com/2024/07/25/genai-platform.html"
kind = "article"
note = "Grows one diagram step by step: context, guardrails, router and gateway, caches, agents, observability."

[[explainers]]
title = "Emerging Architectures for LLM Applications"
by = "Andreessen Horowitz (Matt Bornstein and Rajko Radovanovic)"
url = "https://a16z.com/emerging-architectures-for-llm-applications/"
kind = "article"
note = "A widely shared reference diagram of the LLM app stack, with the tools used at each layer."
+++

## In one sentence
An AI app wraps one model call with typed input and output, retrieved facts, tools, a gateway, and a trace of every step.

## Picture it
A restaurant: the chef (the model) cooks, while others check orders, fetch ingredients, inspect plates and log every ticket. Breaks down where: this chef sometimes serves a dish nobody ordered, so inspection matters more.

## How it works
Our support bot answers "What's the refund policy?" from company docs. Each box is a later page:

- **Typed data**: the reply must parse into `Answer(text, sources)` or go back (Pydantic, validating output).
- **Gateway**: one OpenAI-style API (application programming interface) call reaches any model provider, with budgets and fallbacks (LiteLLM, gateways).
- **Retrieval**: find refunds.md, paste it in (the RAG pages).
- **Tools**: the model asks your code to act, in a loop (agent loop, MCP (Model Context Protocol), frameworks).
- **Traces**: each step timed and priced (tracing, Langfuse).
- **Where models run**: AWS (Amazon Web Services), or your own GPUs (graphics processing units).

## Worked example
Input check: "What's the refund policy?" is a non-empty string, so it passes.
Retrieval: "refund" is the only word it shares with any doc, so refunds.md is picked.
The prompt carries `[refunds.md] Refunds are accepted within 30 days of purchase with a receipt.`
The model's JSON (JavaScript Object Notation) reply parses into `Answer(text="Refunds are accepted within 30 days…", sources=["refunds.md"])` on the first try.
The trace holds 3 steps: validate input, retrieve, model call + validate output.

```python check
import app_basics as ab
q = ab.words(ab.QUESTION)
assert [n for n in ab.DOCS if q & ab.words(ab.DOCS[n])] == ["refunds.md"] and q & ab.words(ab.DOCS["refunds.md"]) == {"refund"}
answer, trace = ab.support_bot(ab.QUESTION)
assert answer == {"text": "Refunds are accepted within 30 days of purchase with a receipt.", "sources": ["refunds.md"]}
assert [s for s, _ in trace] == ["validate input", "retrieve", "model call + validate output"] and trace[2][1] == "1 attempt(s)"
```

## The name
- **app vs model**: the model is one call; the app is the rest.
- **typed**: data with a declared shape (fields and their types) that code checks.

## Try it
```python
import app_basics as ab                          # offline toys: no real model, no network
answer, trace = ab.support_bot("What's the refund policy?")
print(answer)
for step, detail in trace:
    print(" ", step, "->", detail)
print(ab.support_bot("When will my order ship?")[0])
# Change: ask about "zebra". Predict the sources, and what the bot answers.
```

## Break it
- Ask an empty question `""`: predict which step stops it, and why that beats paying for a model call.
