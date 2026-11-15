+++
slug = "structured-output-validation"
tier = "core"
review = "checked"
code = ["structured-output-validation"]

# Checked on 2026-09-26 against Instructor's docs (python.useinstructor.com: the quick start and
# "Validation and Reasking"): instructor.from_provider("provider/model"), client.create(response_model=...,
# messages=..., max_retries=...), and "behind the scenes" the reply plus a user message holding the
# ValidationError are appended before the retry, exactly as app_basics.ask_typed does.
why = "Models sometimes return JSON with a field missing; the support bot must catch it and get a fixed Answer."
key_points = ["Put the JSON Schema in the request", "Parse the reply with model_validate_json", "On ValidationError, send the errors back and retry, a few times"]

[pretest]
question = "The model's JSON reply is missing the `sources` field. What should the app do next?"
answer = "Send the errors back to the model and ask again, a few times at most."

[mistake]
wrong = "If the reply fails validation, just call the model again with the same messages."
right = "Send back its reply and the exact errors. Told what's wrong, it can fix it; a blind retry may repeat it."

[source]
title = "Validation and Reasking"
by = "Instructor (Jason Liu and contributors)"
url = "https://python.useinstructor.com/concepts/reask_validation/"
year = 2026

[viz]
primitive = "graph"
[viz.params]
nodes = [{ id = "q", label = "schema + question" }, { id = "a1", label = "attempt 1: {\"text\": …}" }, { id = "e", label = "1 error: sources missing" }, { id = "a2", label = "attempt 2: text + sources" }, { id = "ok", label = "Answer (valid)" }]
edges = [{ from = "q", to = "a1", op = "call" }, { from = "a1", to = "e", op = "validate" }, { from = "e", to = "a2", op = "errors sent back" }, { from = "a2", to = "ok", op = "validate" }]

[[cards]]
id = "predict-max-retries-2-many"
type = "predict"
front = "With max_retries=2, how many model calls can happen before the ValidationError is raised?"
back = "3: the first try plus 2 retries."

[[cards]]
id = "why-send-validation-errors-back"
type = "why"
front = "Why send the validation errors back instead of simply calling again?"
back = "The model sees exactly what to fix; a blind retry may repeat the mistake."

[[cards]]
id = "why-api-s-structured-output"
type = "why"
front = "The API's structured-output mode already enforces the schema. Why validate anyway?"
back = "Your own rules aren't in the schema, and not every provider offers the mode."

[[explainers]]
title = "Pydantic is all you need: Jason Liu"
by = "AI Engineer (Jason Liu)"
url = "https://www.youtube.com/watch?v=yj-wSRJwrrc"
kind = "video"
note = "The Instructor author's talk: schemas from Pydantic, validators as prompts, and re-asking on errors."

[[explainers]]
title = "Structured model outputs"
by = "OpenAI"
url = "https://developers.openai.com/api/docs/guides/structured-outputs"
kind = "docs"
note = "How a provider's structured-output mode takes a JSON Schema, including Pydantic models, and its limits."
+++

## In one sentence
Give the model your type's JSON Schema, parse its reply into that type, and on failure send the errors back and ask again.

## Picture it
A teacher hands homework back with the mistakes circled and asks for a corrected copy. Breaks down where: a model may repeat the same mistake, so you allow only a few tries, then fail loudly.

## How it works
1. Put `Answer.model_json_schema()` in the request: in the system message, or as the API's structured-output setting (the API features page).
2. Parse the reply: `Answer.model_validate_json(reply)`.
3. On `ValidationError`, append the model's reply and a user message holding the errors, then call again. Stop after `max_retries` retries and raise the last error.

A structured-output mode makes the JSON fit the schema token by token. Still validate: your own checks, like "every source is a real file", aren't in the schema, and not every model offers the mode.

Instructor is a library that runs this loop for you.

## Worked example
Attempt 1 replies `{"text": "Refunds within 30 days."}` → 1 validation error: `sources`, Field required.
Attempt 2 is sent 4 messages: the system message with the schema, the question, the bad reply, and "Your reply failed validation: … Fix it."
Attempt 2 replies `{"text": "Refunds within 30 days.", "sources": ["refunds.md"]}` → a valid Answer, after 2 calls.
With `max_retries=2`, at most 1 + 2 = 3 calls happen; then the last ValidationError is raised.

```python check
import app_basics as ab
bad, good = '{"text": "Refunds within 30 days."}', '{"text": "Refunds within 30 days.", "sources": ["refunds.md"]}'
model = ab.scripted_model([bad, good])
answer, attempts = ab.ask_typed(model, ab.QUESTION, ab.ANSWER)
assert attempts == 2 and answer == {"text": "Refunds within 30 days.", "sources": ["refunds.md"]}
assert [m["role"] for m in model.calls[1]] == ["system", "user", "assistant", "user"] and "Field required" in model.calls[1][3]["content"]
model = ab.scripted_model([bad] * 5)
try:
    ab.ask_typed(model, ab.QUESTION, ab.ANSWER, max_retries=2); assert False
except ab.ValidationError:
    assert len(model.calls) == 1 + 2 == 3
```

## The name
- **structured output**: a reply shaped as data (fields and values), not free text.
- **re-ask**: Instructor's word for sending the errors back for another try.

## Real code
Instructor, as of September 2026: `from_provider` takes "provider/model", and `create` returns a validated Answer, re-asking up to `max_retries` times. Not run here.

```python
import instructor
from pydantic import BaseModel

class Answer(BaseModel):
    text: str
    sources: list[str]

client = instructor.from_provider("openai/gpt-4.1-mini")
answer = client.create(
    response_model=Answer,
    messages=[{"role": "user", "content": "What's the refund policy? Docs: [refunds.md] ..."}],
    max_retries=2,
)
print(answer.sources)             # an Answer, already validated
```

## Try it
```python
import app_basics as ab                    # a scripted fake model stands in for a real one
replies = ['Sure! Here you go.', '{"text": "Refunds within 30 days."}',
           '{"text": "Refunds within 30 days.", "sources": ["refunds.md"]}']
model = ab.scripted_model(replies)
answer, attempts = ab.ask_typed(model, ab.QUESTION, ab.ANSWER, max_retries=2)
print(answer, "after", attempts, "calls")
print(model.calls[1][-1]["content"])       # what the second call was told
# Change: max_retries=1. Predict what happens, and which error you see.
```

## Break it
- Drop the `assistant` and error messages from the retry, so each call repeats the first two: predict how a model that failed once does next.
