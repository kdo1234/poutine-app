+++
slug = "pydantic"
tier = "core"
review = "checked"
code = ["pydantic"]

# Checked on 2026-09-26 against the Pydantic docs (Models, Fields, Validation errors, now at
# pydantic.dev/docs/validation/latest/) and by running Pydantic 2.13.4: the error types and messages,
# lax conversions ("30", "30.0", 30.0 -> 30; 30.5 and "30.5" fail; int is not turned into str) and the
# model_json_schema() output below. The toy validator in app_basics.py matches it on every case it covers.
why = "The support bot's Answer must really have text and a list of sources before any code uses it."
key_points = ["Declare fields with type hints on a BaseModel class", "Safe conversions happen; every other problem is reported at once", "Dump to dict or JSON; export a JSON Schema for models"]

[pretest]
question = "A field is declared `days: int` and receives the text \"30\". Does Pydantic accept it?"
answer = "Yes: it converts \"30\" to the number 30."

[mistake]
wrong = "If Pydantic accepts the model's reply, the answer is correct."
right = "It checks shape and type only: an Answer saying refunds last 90 days, not 30, validates fine."

[source]
title = "Pydantic documentation: Models"
by = "Pydantic"
url = "https://pydantic.dev/docs/validation/latest/concepts/models/"
year = 2026

[viz]
primitive = "graph"
[viz.params]
nodes = [{ id = "d", label = "raw dict or JSON" }, { id = "p", label = "field present?" }, { id = "t", label = "right type, or safely convertible?" }, { id = "r", label = "rules like min_length" }, { id = "ok", label = "Answer(text, sources)" }, { id = "err", label = "one ValidationError, every problem" }]
edges = [{ from = "d", to = "p", op = "each field" }, { from = "p", to = "t", op = "yes" }, { from = "t", to = "r", op = "ok or converted" }, { from = "r", to = "ok", op = "all pass" }, { from = "p", to = "err", op = "missing" }, { from = "t", to = "err", op = "can't convert" }, { from = "r", to = "err", op = "too short" }]

[[cards]]
id = "predict-pydantic-field-days-int"
type = "predict"
front = "A Pydantic field `days: int` receives the string \"30\". Result: 30, \"30\", or an error?"
back = "30: Pydantic converts a whole-number string to an int."

[[cards]]
id = "predict-field-text-str-receives"
type = "predict"
front = "A field `text: str` receives the number 3. Converted to \"3\", or an error?"
back = "An error (string_type): Pydantic v2 doesn't turn numbers into strings."

[[cards]]
id = "why-pydantic-raise-validationerror-listing"
type = "why"
front = "Why does Pydantic raise one ValidationError listing every problem, not stop at the first?"
back = "You fix, or send back to a model, all problems in one go."

[[explainers]]
title = "Pydantic Tutorial • Solving Python's Biggest Problem"
by = "pixegami"
url = "https://www.youtube.com/watch?v=XIdQ6gO3Anc"
kind = "video"
note = "Eleven-minute tour: a model class, validation errors, and custom validators, typed live."

[[explainers]]
title = "Conversion Table"
by = "Pydantic"
url = "https://pydantic.dev/docs/validation/latest/concepts/conversion_table/"
kind = "docs"
note = "Every input type each field type accepts, in lax and strict mode, in one table."
+++

## In one sentence
Pydantic checks data against a class of type hints: it converts what it safely can ("30" → 30) and reports every other problem in one error.

## Picture it
A form clerk: an age written "30" goes in the number box, but a blank required box sends the form back with every problem circled. Breaks down where: the clerk checks each box's kind of answer, never whether it's true.

## How it works
A type hint says what a field holds: `text: str` is text, `sources: list[str]` a list of text. Write them on a class built on Pydantic's `BaseModel`:

```python
class Answer(BaseModel):
    text: str
    sources: list[str]
```

`Answer.model_validate(data)` checks each field. Missing: error. Wrong type: converted if safe ("30" or 30.0 become the whole number 30; 30.5 and "thirty" fail; a number never becomes text). List items are checked one by one, and an error names its place, like `sources.1`. All errors arrive in one `ValidationError`. `Field(min_length=1)` adds rules.

Going out: `model_dump()` gives a dict, `model_dump_json()` JSON text, `model_json_schema()` a JSON Schema describing the allowed shape.

## Worked example
`{"text": "Refunds within 30 days.", "sources": ["refunds.md"]}` → a valid Answer.
`{"days": "30"}` against `days: int` → 30: the text is converted to a number.
`{"text": 3, "sources": ["refunds.md", 5]}` → 2 validation errors: `text` and `sources.1`, both string_type: not text.
`{"text": "Refunds"}` → 1 validation error: `sources`, Field required [type=missing].

```python check
import app_basics as ab
assert ab.validate({"text": "Refunds within 30 days.", "sources": ["refunds.md"]}, ab.ANSWER) == {"text": "Refunds within 30 days.", "sources": ["refunds.md"]}
assert ab.validate({"days": "30"}, {"days": int}) == {"days": 30}
try:
    ab.validate({"text": 3, "sources": ["refunds.md", 5]}, ab.ANSWER, "Answer"); assert False
except ab.ValidationError as e:
    assert [(x["loc"], x["type"]) for x in e.errors()] == [(("text",), "string_type"), (("sources", 1), "string_type")]
    assert str(e).startswith("2 validation errors for Answer")
try:
    ab.validate({"text": "Refunds"}, ab.ANSWER, "Answer"); assert False
except ab.ValidationError as e:
    assert str(e) == "1 validation error for Answer\nsources\n  Field required [type=missing]"
```

## The name
- **type hint**: Python's `name: type` note; plain Python ignores it at run time, Pydantic enforces it.
- **validate**: here, check *and* convert; Pydantic's docs call the word "a deliberate misnomer".

## Real code
The real library (Pydantic v2, as of September 2026). Not run here: the app's Python can't install it.

```python
from pydantic import BaseModel, Field, ValidationError

class Answer(BaseModel):
    text: str = Field(min_length=1)
    sources: list[str]

a = Answer.model_validate_json('{"text": "Refunds within 30 days.", "sources": ["refunds.md"]}')
print(a.sources)                    # ['refunds.md']
print(a.model_dump())               # a plain dict
print(Answer.model_json_schema())   # the JSON Schema, to hand to a model
try:
    Answer(text="Refunds", sources="refunds.md")
except ValidationError as e:
    print(e.errors()[0]["type"])    # 'list_type'
```

## Try it
```python
import app_basics as ab                       # a tiny stand-in for Pydantic, same errors
print(ab.validate({"days": "30"}, {"days": int}))
for data in [{"text": "Refunds within 30 days.", "sources": ["refunds.md"]},
             {"text": 3, "sources": ["refunds.md", 5]}, {"text": "Refunds"}]:
    try:
        print("ok:", ab.validate(data, ab.ANSWER, "Answer"))
    except ab.ValidationError as e:
        print(e)
print(ab.json_schema(ab.ANSWER, "Answer"))
# Change: {"days": "30.5"}. Predict: converted, or an error?
```

## Break it
- Validate `{"text": "Refunds", "sources": "refunds.md"}`: predict the error type, and why a lone string isn't quietly wrapped in a list.
