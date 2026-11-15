+++
slug = "langchain"
tier = "core"
review = "checked"
code = ["langchain"]

# Checked 2026-09-26: PyPI langchain 1.4.2 (18 Sep 2026), 1.0.0 released October 2025 (docs changelog);
# langchain-core 1.6.5. docs.langchain.com/oss/python/langchain/models: `from langchain.chat_models import
# init_chat_model`, "openai:gpt-5.5" provider:model strings, invoke / stream / batch,
# `with_structured_output(Movie)` with a Pydantic model. Quickstart and agents pages: `from langchain.agents
# import create_agent`, create_agent(model=..., tools=[...], system_prompt=..., response_format=Answer),
# result["structured_response"]; "LangChain's agents are built on top of LangGraph". ChatPromptTemplate
# (langchain_core.prompts) and `|` composition (RunnableSequence, "LangChain Expression Language (LCEL)"
# in langchain_core.runnables) exist in langchain-core 1.x and the API reference, but the v1 guides lead
# with create_agent. Both Real code blocks were built (no model called) with langchain 1.4.2 on 2026-09-26.
why = "LangChain gives every model, prompt and parser one interface, so swapping a provider or a step is one line."
key_points = ["init_chat_model gives any provider's chat model one interface", "Every component is a Runnable: invoke, batch, stream", "a | b feeds a's output into b; nothing runs until invoked"]

[pretest]
question = "A chain is prompt | model | parser. What does the parser receive?"
answer = "The model's reply: each step gets the step before's output."

[mistake]
wrong = "Writing prompt | model | parser runs the prompt, the model and the parser."
right = "The | only builds a new Runnable. Nothing runs, and nothing is billed, until you call invoke, batch or stream on it."

[source]
title = "LangChain documentation: Models"
by = "LangChain"
url = "https://docs.langchain.com/oss/python/langchain/models"
year = 2026

[viz]
primitive = "graph"
[viz.params]
nodes = [{ id = "in", label = "{context, question}" }, { id = "p", label = "prompt template" }, { id = "m", label = "chat model" }, { id = "o", label = "parser" }, { id = "a", label = "Answer" }]
edges = [{ from = "in", to = "p", op = "invoke" }, { from = "p", to = "m", op = "| messages" }, { from = "m", to = "o", op = "| reply" }, { from = "o", to = "a", op = "| validated" }]
stepper = "forward"

[[cards]]
id = "predict-after-chain-prompt-model"
type = "predict"
front = "After `chain = prompt | model`, how many model calls have been made?"
back = "None: `|` only builds the chain; invoke, batch or stream runs it."

[[cards]]
id = "name-makes-something-runnable-langchain"
type = "name"
front = "What makes something a Runnable in LangChain?"
back = "It has invoke, batch and stream, and composes with `|`."

[[cards]]
id = "code-write-class-step-fn"
type = "code"
front = "Write a class `Step(fn)` with `invoke`, `batch` and `__or__`, so `a | b` runs a then b."
exercise = "pipe"
back = "`__or__` returns `Step(lambda x: other.invoke(self.invoke(x)))`."

[[explainers]]
title = "Introduction to LangChain: Build AI Agents with Python"
by = "LangChain Academy"
url = "https://academy.langchain.com/courses/foundation-introduction-to-langchain-python"
kind = "course"
note = "Free official course for LangChain 1.x: models, tools, create_agent and middleware."

[[explainers]]
title = "Quickstart"
by = "LangChain docs"
url = "https://docs.langchain.com/oss/python/langchain/quickstart"
kind = "docs"
note = "Builds a working agent in minutes with init_chat_model, tools and create_agent."
+++

## In one sentence
LangChain is a Python library that gives chat models, prompt templates and output parsers one shared interface, so they snap together into chains.

## Picture it
Plumbing with standard fittings: any pipe screws into any other. Breaks down where: a fitting only checks the thread, not what flows through. A step that gets the wrong kind of input fails only when run.

## How it works
`init_chat_model("openai:gpt-5.5")` returns a chat model; change the string to switch provider.

Every component is a **Runnable**: `invoke` (one input), `batch` (a list) and `stream` (the output in pieces as it arrives). A prompt template fills `{placeholders}` into role-tagged messages. An output parser turns the reply into a string or, with `with_structured_output(Answer)`, a validated object.

`a | b` builds a new Runnable that feeds a's output into b; that's LCEL (LangChain Expression Language):

```python
def __or__(self, other):                  # a | b
    return Runnable(lambda x: other.invoke(self.invoke(x)))
```

As of September 2026 (LangChain 1.x), the docs lead with `create_agent`: a model, tools and a system prompt, running the agent loop.

## Worked example
In: `{"context": "[refunds.md] Return any item within 30 days.", "question": "Refunds?"}`.
The prompt makes 2 messages: system "Answer from this context only, as JSON: [refunds.md] Return…", user "Refunds?".
The model replies with the text `{"text": "Return any item within 30 days.", "sources": ["refunds.md"]}`.
The parser returns `Answer(text="Return any item within 30 days.", sources=["refunds.md"])`.
Order matters: with `double` and `add1`, `(double | add1).invoke(3)` is 7 but `(add1 | double).invoke(3)` is 8.

```python check
import agent_frameworks as af
q = {"context": "[refunds.md] Return any item within 30 days.", "question": "Refunds?"}
prompt = af.chat_prompt([("system", "Answer from this context only, as JSON: {context}"), ("user", "{question}")])
msgs = prompt.invoke(q)
assert len(msgs) == 2 and msgs[0]["content"].startswith("Answer from this context only, as JSON: [refunds.md] Return") and msgs[1]["content"] == "Refunds?"
reply = af.fake_chat_model(af.json_answer_reply).invoke(msgs)
assert reply["content"] == '{"text": "Return any item within 30 days.", "sources": ["refunds.md"]}'
assert af.refund_chain().invoke(q) == af.Answer("Return any item within 30 days.", ["refunds.md"])
double, add1 = af.Runnable(lambda x: 2 * x), af.Runnable(lambda x: x + 1)
assert (double | add1).invoke(3) == 7 and (add1 | double).invoke(3) == 8
```

## The name
- **chain**: Runnables joined with `|`; the output of each is the input of the next.
- **Runnable**: anything you can run with invoke, batch or stream.
- **LCEL**: the `|` notation itself, not a separate language.

## Real code
LangChain 1.x, following its current docs. `Answer` is a Pydantic model; `get_order` is a plain function used as a tool.

```python
from langchain.chat_models import init_chat_model
from langchain_core.prompts import ChatPromptTemplate
from pydantic import BaseModel


class Answer(BaseModel):
    text: str
    sources: list[str]


model = init_chat_model("openai:gpt-5.5")
prompt = ChatPromptTemplate.from_messages(
    [("system", "Answer from this context only: {context}"), ("user", "{question}")])
chain = prompt | model.with_structured_output(Answer)
answer = chain.invoke({"context": "[refunds.md] Return any item within 30 days.",
                       "question": "What's the refund policy?"})
```
```python
from langchain.agents import create_agent

agent = create_agent(model="openai:gpt-5.5", tools=[get_order],
                     system_prompt="Answer refund questions.", response_format=Answer)
result = agent.invoke({"messages": [{"role": "user", "content": "Refund on order A7?"}]})
print(result["structured_response"])        # an Answer
```

## Try it
The model here is a scripted fake and the Runnable a small re-implementation; they stand in for LangChain's.

```python
import agent_frameworks as af
chain = af.refund_chain()                          # prompt | model | parser
print(chain.name)
q = {"context": "[refunds.md] Return any item within 30 days.", "question": "Refunds?"}
print(chain.invoke(q))
print(chain.batch([q, {"context": "", "question": "Refunds?"}]))
talk = af.chat_prompt([("user", "{question}")]) | af.fake_chat_model(lambda m: "on the mat") | af.str_parser
print(list(talk.stream({"question": "Where?"})))
# Change: drop "context" from q. Predict which step fails.
```

## Break it
- Build `af.structured_parser(af.Answer) | af.fake_chat_model(af.json_answer_reply)`: predict when it fails, at `|` or at invoke.
- Make the fake model reply `{"text": "hi"}`: predict the parser's error message.

## Exercises
### pipe
Write a class `Step(fn)` with `invoke(x)` (run `fn`), `batch(xs)` (a list of results) and `__or__(other)`, so that `(a | b).invoke(x)` is `b.invoke(a.invoke(x))`. Building a chain must not run anything.

```python
class Step:
    ...  # your code
```
```python solution
class Step:
    def __init__(self, fn):
        self.fn = fn
    def invoke(self, x):
        return self.fn(x)
    def batch(self, xs):
        return [self.invoke(x) for x in xs]
    def __or__(self, other):
        return Step(lambda x: other.invoke(self.invoke(x)))
```
```python test
double, add1, neg = Step(lambda x: 2 * x), Step(lambda x: x + 1), Step(lambda x: -x)
assert (double | add1).invoke(3) == 7 and (add1 | double).invoke(3) == 8
assert (double | add1 | neg).batch([0, 1]) == [-1, -3]

# Edge cases: grouping doesn't matter, and `|` runs nothing.
assert ((double | add1) | neg).invoke(5) == (double | (add1 | neg)).invoke(5) == -11
calls = []
spy = Step(lambda x: calls.append(x) or x)
chain = spy | spy
assert calls == [], "building a chain must not run it"
chain.invoke(1)
assert calls == [1, 1]
```
