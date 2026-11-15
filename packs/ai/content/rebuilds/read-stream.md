+++
id = "read-stream"
phase = 8
title = "Read a streamed reply"
pages = ["chat-apis"]
hints = [
  "Split the raw text into events at blank lines. Inside an event, keep the lines that start with `data:` and join them with a newline.",
  "Parse each event's data as JSON. Text arrives in `content_block_delta` events, as `delta.text`.",
  "Input tokens come in `message_start`; the stop reason and output tokens in `message_delta`. Output tokens are a running total: keep the last one.",
]
+++

From memory, write `read_stream(raw)`: read a streamed reply in Anthropic's server-sent events format and return `(text, input_tokens, output_tokens, stop_reason)`. `raw` is the whole stream as one string. Ignore comment lines (starting with `:`) and events you don't need, like `ping`.

```python
import json

def read_stream(raw):
    # Return (text, input_tokens, output_tokens, stop_reason).
    pass
```
```python solution
import json

def read_stream(raw):
    text, input_tokens, output_tokens, stop = "", 0, 0, None
    for block in raw.split("\n\n"):
        data = "\n".join(line[5:].lstrip(" ") for line in block.split("\n") if line.startswith("data:"))
        if not data:
            continue
        event = json.loads(data)
        if event["type"] == "message_start":
            input_tokens = event["message"]["usage"]["input_tokens"]
        elif event["type"] == "content_block_delta":
            text += event["delta"].get("text", "")
        elif event["type"] == "message_delta":
            stop = event["delta"]["stop_reason"]
            output_tokens = event["usage"]["output_tokens"]
    return text, input_tokens, output_tokens, stop
```
```python test
import json
import apis
got = read_stream(apis.canned_stream("anthropic"))
assert got == ("On the mat.", 20, 4, "end_turn"), f"got {got}"

def event(name, obj):
    return f"event: {name}\ndata: {json.dumps(obj)}\n\n"
raw = (": keep-alive comment\n\n"
       + event("message_start", {"type": "message_start", "message": {"usage": {"input_tokens": 7, "output_tokens": 1}}})
       + event("content_block_delta", {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "Hi"}})
       + event("message_delta", {"type": "message_delta", "delta": {"stop_reason": "max_tokens"}, "usage": {"output_tokens": 2}})
       + event("message_delta", {"type": "message_delta", "delta": {"stop_reason": "max_tokens"}, "usage": {"output_tokens": 5}}))
assert read_stream(raw) == ("Hi", 7, 5, "max_tokens"), "output tokens are a running total: keep the last value, don't add them up"
# One event's data can be split over two lines: join them with a newline before parsing.
split = 'event: content_block_delta\ndata: {"type": "content_block_delta",\ndata: "delta": {"type": "text_delta", "text": "ok"}}\n\n'
assert read_stream(split)[0] == "ok", "join an event's data lines before parsing the JSON"
```
