+++
slug = "chat-apis"
tier = "core"
review = "checked"
code = ["chat-apis"]

# Field names checked on 2026-09-26 against the OpenAI Chat Completions reference (developers.openai.com),
# Anthropic's Messages and streaming docs (platform.claude.com) and Ollama's docs/api.md.
why = "Every app that talks to a model, Poutine included, sends messages and reads tokens back in this shape."
key_points = ["A request: model, role-tagged messages, settings like a token limit", "A reply: assistant message, input and output tokens, stop reason", "Stateless: resend the whole chat; streams arrive as SSE events"]

[pretest]
question = "On turn 10 of a chat, what does the app send to the model's API?"
answer = "All ten turns: the API remembers nothing between calls."

[mistake]
wrong = "The API remembers our earlier messages, so each turn I only send the new one."
right = "OpenAI's, Anthropic's and Ollama's chat endpoints keep nothing between calls: the app re-sends the whole conversation every turn."

[paper]
title = "HTML Living Standard"
authors = ["WHATWG"]
venue = "WHATWG"
year = 2026
arxiv = ""       # a living web standard (the Server-Sent Events section), not a paper
doi = ""
url = "https://html.spec.whatwg.org/multipage/server-sent-events.html"

[viz]
primitive = "line"
[viz.params]
xRange = [1, 6]
[[viz.params.series]]
label = "input tokens sent that turn (the whole conversation)"
x = [1, 2, 3, 4, 5, 6]
y = [1000, 1600, 2200, 2800, 3400, 4000]
[[viz.params.series]]
label = "new tokens typed that turn"
x = [1, 2, 3, 4, 5, 6]
y = [1000, 100, 100, 100, 100, 100]

[[cards]]
id = "why-turn-10-chat-bill"
type = "why"
front = "Why does turn 10 of a chat bill more input tokens than turn 1?"
back = "The API is stateless: each turn re-sends the whole conversation."

[[cards]]
id = "predict-switch-streaming-reply-s"
type = "predict"
front = "You switch streaming on. Does the reply's token count or cost change?"
back = "No: same tokens, same cost; the first words just arrive sooner."

[[cards]]
id = "code-write-stream-text-events"
type = "code"
front = "Write `stream_text(events)`: join the text of OpenAI-style stream events, stopping at `[DONE]`."
exercise = "stream-text"
back = "For each event's JSON, add every `choices[i].delta.content` (skip missing ones); break on `data == \"[DONE]\"`."

[[explainers]]
title = "Using the Messages API"
by = "Anthropic"
url = "https://platform.claude.com/docs/en/build-with-claude/working-with-messages"
kind = "docs"
note = "Minimal request and response JSON with usage and stop_reason; states plainly the API is stateless."

[[explainers]]
title = "Streaming API responses"
by = "OpenAI"
url = "https://developers.openai.com/api/docs/guides/streaming-responses"
kind = "docs"
note = "How streamed server-sent events arrive and how to join them into the reply."

[[explainers]]
title = "Streaming"
by = "Ollama"
url = "https://docs.ollama.com/api/streaming"
kind = "docs"
note = "Ollama's newline-delimited JSON stream: the plain-JSON alternative to server-sent events."
+++

## In one sentence
A chat API (application programming interface) takes a model name, role-tagged messages and settings, and returns a reply, token counts and a stop reason.

## Picture it
A pen pal with no memory: every letter repeats the whole exchange so far. Breaks down where: a server may keep a long, unchanged start to reread faster, but you still send it.

## How it works
The app sends JSON (JavaScript Object Notation) over HTTP (Hypertext Transfer Protocol):

```
openai     {"model": m, "messages": [{"role": "system", …}, {"role": "user", …}], "max_completion_tokens": 50}
anthropic  {"model": m, "system": "…", "messages": [{"role": "user", …}], "max_tokens": 50}
ollama     {"model": m, "messages": [{"role": "system", …}, {"role": "user", …}], "options": {"num_predict": 50}}
```

The server lays the messages out with the chat template and generates, using your settings (temperature, a token limit, stop sequences: text that ends the reply). Back come the assistant message, usage (input and output tokens) and a stop reason.

These APIs are stateless: every turn re-sends the whole conversation. With `"stream": true`, tokens arrive as SSE (server-sent events): text lines like `data: {…}`, a blank line ending each event. Ollama streams plain JSON lines instead.

Cost: tokens × price, input and output priced apart.

## Worked example
Turn 1 sends 1,000 tokens (instructions + question); the reply is 500 tokens.
Turn 2 re-sends those 1,500 plus a 100-token question: 1,600 input tokens.
The stream: `data: {…"On"…}`, `data: {…" the"…}`, `data: {…" mat"…}`, `data: {…"."…}`, `data: [DONE]` → "On the mat."
At $2 per million input tokens and $10 per million output, a 500-token reply on turn 2 costs 1,600 × 2 / 1,000,000 + 500 × 10 / 1,000,000 = $0.0032 + $0.005 = $0.0082.

```python check
import apis
assert apis.input_tokens_per_turn(1000, 100, 500, 2) == [1000, 1600]
assert 1000 + 500 == 1500 and 1500 + 100 == 1600
assert apis.read_stream("openai", apis.canned_stream("openai"))["text"] == "On the mat."
assert round(1600 * 2 / 1_000_000, 4) == 0.0032 and round(500 * 10 / 1_000_000, 4) == 0.005
assert round(apis.cost(1600, 500, 2.0, 10.0), 4) == 0.0082
```

## The name
- **stateless**: nothing is kept between calls; the app stores the history (OpenAI's newer Responses API can keep it).
- **system prompt**: instructions placed first; OpenAI's newer models call it the developer message.

## Try it
```python
import apis
turns = [("user", "Where did the cat sit?")]
for provider in apis.PROVIDERS:                          # one question, three shapes ("openai" is also a LiteLLM proxy's)
    print(provider, apis.build_request(provider, "example-model", "Answer briefly.", turns, max_tokens=50))
raw = apis.canned_stream("anthropic")                    # try "openai" or "ollama"
print(raw[:160], "...")
print(apis.read_stream("anthropic", raw))
print("input tokens per turn:", apis.input_tokens_per_turn(1000, 100, 500, turns=6))
# Change: turns=20. Predict the input tokens on turn 20, then its cost at $2 per million.
```

## Break it
- Send turn 2 without turn 1's messages: predict what the model knows about the cat.
- Delete the blank lines from an SSE stream: predict what `apis.parse_sse` returns, and why `json.loads` then fails.

## Exercises
### stream-text
Write `stream_text(events)`. `events` is a list of `(event name, data)` pairs from an OpenAI-style stream. Each `data` is JSON with a `choices` list; each choice has a `delta` that may hold `content`. Join all the content, and stop at the data `[DONE]`, which is not JSON.

```python
import json

def stream_text(events):
    ...  # your code
```
```python solution
import json

def stream_text(events):
    out = []
    for _, data in events:
        if data == "[DONE]":
            break
        for choice in json.loads(data)["choices"]:
            out.append(choice["delta"].get("content") or "")
    return "".join(out)
```
```python test
import apis
# The canned stream: a role-only first chunk, four text chunks, a finish chunk, a usage chunk, [DONE].
events = apis.parse_sse(apis.canned_stream("openai"))
assert stream_text(events) == "On the mat."

# Edge cases: content None, no content key, empty choices (the usage chunk), and nothing read after [DONE].
chunk = lambda delta: json.dumps({"choices": [{"index": 0, "delta": delta}]})
extra = [("message", chunk({"content": None})), ("message", chunk({})),
         ("message", json.dumps({"choices": [], "usage": {"prompt_tokens": 1}})),
         ("message", chunk({"content": "ok"})), ("message", "[DONE]"), ("message", "not json")]
assert stream_text(extra) == "ok"
assert stream_text([]) == ""
```
