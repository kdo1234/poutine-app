+++
id = "ask-typed"
phase = 21
title = "Validate and retry"
pages = ["pydantic", "structured-output-validation"]
hints = [
  "Start with a system message holding the JSON Schema, then the user's question.",
  "On a ValidationError, add the bad reply as an assistant message and the error text as a user message, then call again.",
  "The last allowed call gets no try/except: its ValidationError reaches the caller.",
]
+++

From memory, write `ask_typed(model, question, spec, title="Answer", max_retries=2)` for the support bot. `model(messages)` returns text. Ask for JSON matching `ab.json_schema(spec, title)`, check each reply with `ab.validate_json(reply, spec, title)`, and on failure show the model its errors and ask again, at most `max_retries` more times. Return `(answer, calls used)`; if every call fails, raise the last `ab.ValidationError`.

```python
import json
import app_basics as ab

def ask_typed(model, question, spec, title="Answer", max_retries=2):
    # Return (validated dict, number of model calls).
    pass
```
```python solution
import json
import app_basics as ab

def ask_typed(model, question, spec, title="Answer", max_retries=2):
    schema = json.dumps(ab.json_schema(spec, title))
    messages = [{"role": "system", "content": "Reply only with JSON matching this JSON Schema: " + schema},
                {"role": "user", "content": question}]
    for attempt in range(1, max_retries + 1):
        reply = model(messages)
        try:
            return ab.validate_json(reply, spec, title), attempt
        except ab.ValidationError as e:
            messages = messages + [{"role": "assistant", "content": reply},
                                   {"role": "user", "content": f"Your reply failed validation:\n{e}\nFix it."}]
    return ab.validate_json(model(messages), spec, title), max_retries + 1
```
```python test
import app_basics as ab
bad, good = '{"text": "Refunds within 30 days."}', '{"text": "Refunds within 30 days.", "sources": ["refunds.md"]}'
model = ab.scripted_model([bad, good])
out = ask_typed(model, ab.QUESTION, ab.ANSWER)
assert out is not None, "return (answer, calls used)"
answer, used = out
assert answer == {"text": "Refunds within 30 days.", "sources": ["refunds.md"]} and used == 2, f"got {out}"
first = model.calls[0]
assert first[0]["role"] == "system" and '"sources"' in first[0]["content"], "put the JSON Schema in a system message"
assert first[-1] == {"role": "user", "content": ab.QUESTION}, "then the question"
second = model.calls[1]
assert second[-2] == {"role": "assistant", "content": bad}, "send the bad reply back as the assistant's turn"
assert second[-1]["role"] == "user" and "Field required" in second[-1]["content"], "then the validation errors, as a user message"
assert ask_typed(ab.scripted_model([good]), ab.QUESTION, ab.ANSWER)[1] == 1
for retries in (2, 0):
    model = ab.scripted_model([bad] * 5)
    try:
        ask_typed(model, ab.QUESTION, ab.ANSWER, max_retries=retries)
        raise AssertionError("every reply was bad: raise the last ValidationError")
    except ab.ValidationError:
        assert len(model.calls) == 1 + retries, f"max_retries={retries}: 1 + {retries} calls, got {len(model.calls)}"
```
