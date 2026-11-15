"""
apis.py -- Phase 8, "Calling models" (PLAN.md §19): what a request to a chat model's API
looks like, and what comes back, for the three shapes Poutine speaks: OpenAI Chat Completions
(also what a LiteLLM proxy accepts), Anthropic Messages, and Ollama's /api/chat.

NOTHING HERE CALLS THE NETWORK. Requests are built as plain dicts (what would be sent as JSON);
replies and streams are canned strings in the documented shapes, parsed offline. Model names
are placeholders ("example-model"). Field names follow the providers' API references as read
on 2026-09-26; providers add fields often, so treat this as the shared core, not the full API.
Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

  Part 1  Chat APIs      build one request in three shapes; parse a server-sent events (SSE)
                         stream into text, token usage and a stop reason; cost from usage;
                         why a stateless API re-sends (and re-bills) the whole conversation
  Part 2  API features   tool declarations, tool calls and tool results in three shapes; a
                         small JSON Schema checker for tool arguments; constrained decoding as
                         a mask over a tiny vocabulary; prompt-caching and batch prices

    python packs/ai/python/apis.py               # real torch
    python packs/ai/python/apis.py --minitorch   # the numpy torch used in the app

Only the constrained-decoding mask uses torch (logits, -inf, softmax); the rest is plain Python.
"""

import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()

import torch  # noqa: E402

PROVIDERS = ("openai", "anthropic", "ollama")


# =====================================================================================
# Part 1 -- Chat APIs: messages in, tokens out
# =====================================================================================

def example_turns():
    """One user turn about the running example. A turn is (role, text); roles are "user" and
    "assistant". The system prompt is passed separately, because providers place it differently."""
    return [("user", "Where did the cat sit?")]


def build_request(provider, model, system, turns, max_tokens, temperature=None, stop=None, stream=False):
    """The JSON body of one chat request, as a dict.

    OpenAI Chat Completions (POST /v1/chat/completions): the system prompt is the first message;
      the token limit is `max_completion_tokens` (`max_tokens` is deprecated); stop is `stop`.
    Anthropic Messages (POST /v1/messages): the system prompt is a top-level `system` field (there
      is no "system" role in `messages`); `max_tokens` is required; stop is `stop_sequences`.
    Ollama (POST /api/chat): the system prompt is the first message; sampling settings go in
      `options` (`num_predict` is the token limit); Ollama streams unless `"stream": false`.
    """
    messages = [{"role": role, "content": text} for role, text in turns]
    if provider == "openai":
        body = {"model": model, "messages": [{"role": "system", "content": system}] + messages,
                "max_completion_tokens": max_tokens}
        if temperature is not None: body["temperature"] = temperature
        if stop: body["stop"] = stop
        if stream: body.update(stream=True, stream_options={"include_usage": True})
        return body
    if provider == "anthropic":
        body = {"model": model, "system": system, "messages": messages, "max_tokens": max_tokens}
        if temperature is not None: body["temperature"] = temperature   # newer models may fix it
        if stop: body["stop_sequences"] = stop
        if stream: body["stream"] = True
        return body
    if provider == "ollama":
        options = {"num_predict": max_tokens}
        if temperature is not None: options["temperature"] = temperature
        if stop: options["stop"] = stop
        return {"model": model, "messages": [{"role": "system", "content": system}] + messages,
                "options": options, "stream": stream}
    raise ValueError(f"unknown provider {provider!r}")


def parse_sse(text):
    """Split a server-sent events stream (WHATWG HTML Living Standard) into (event name, data).

    The format is plain text lines: `field: value`. A `data:` line adds to the event's data (several
    are joined with a newline), `event:` names it (default "message"), a line starting with ":" is a
    comment (keep-alive), and a BLANK line ends the event. `id:` and `retry:` are ignored here."""
    events, name, data = [], "message", []
    for line in text.splitlines() + [""]:
        # <concept:chat-apis>
        field, _, value = line.partition(":")
        if line == "":                                   # a blank line: the event is complete
            if data: events.append((name, "\n".join(data)))
            name, data = "message", []
        elif field == "data": data.append(value.removeprefix(" "))
        elif field == "event": name = value.removeprefix(" ")
        # </concept:chat-apis>
    return events


# The same short reply, "On the mat.", as each provider streams it (shapes from the API references;
# ids and timestamps trimmed). 20 input tokens, 4 output tokens.
_REPLY_PIECES = ["On", " the", " mat", "."]


def canned_stream(provider):
    """A canned streamed reply in the provider's wire format (a str, exactly as it arrives)."""
    if provider == "openai":
        chunk = lambda delta, finish=None: json.dumps({"object": "chat.completion.chunk", "model": "example-model",
                                                        "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]})
        lines = [chunk({"role": "assistant", "content": ""})]
        lines += [chunk({"content": piece}) for piece in _REPLY_PIECES]
        lines.append(chunk({}, "stop"))
        lines.append(json.dumps({"object": "chat.completion.chunk", "model": "example-model", "choices": [],
                                 "usage": {"prompt_tokens": 20, "completion_tokens": 4, "total_tokens": 24}}))
        return "".join(f"data: {line}\n\n" for line in lines) + "data: [DONE]\n\n"
    if provider == "anthropic":
        events = [("message_start", {"type": "message_start", "message": {
                      "type": "message", "role": "assistant", "content": [], "model": "example-model",
                      "stop_reason": None, "usage": {"input_tokens": 20, "output_tokens": 1}}}),
                  ("content_block_start", {"type": "content_block_start", "index": 0,
                                           "content_block": {"type": "text", "text": ""}}),
                  ("ping", {"type": "ping"})]
        events += [("content_block_delta", {"type": "content_block_delta", "index": 0,
                                            "delta": {"type": "text_delta", "text": piece}}) for piece in _REPLY_PIECES]
        events += [("content_block_stop", {"type": "content_block_stop", "index": 0}),
                   ("message_delta", {"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": None},
                                      "usage": {"output_tokens": 4}}),
                   ("message_stop", {"type": "message_stop"})]
        return "".join(f"event: {name}\ndata: {json.dumps(data)}\n\n" for name, data in events)
    if provider == "ollama":
        # Ollama streams newline-delimited JSON objects, not SSE.
        lines = [{"model": "example-model", "message": {"role": "assistant", "content": piece}, "done": False}
                 for piece in _REPLY_PIECES]
        lines.append({"model": "example-model", "message": {"role": "assistant", "content": ""},
                      "done_reason": "stop", "done": True, "prompt_eval_count": 20, "eval_count": 4})
        return "".join(json.dumps(line) + "\n" for line in lines)
    raise ValueError(f"unknown provider {provider!r}")


def read_stream(provider, raw):
    """Parse a streamed reply into {"text", "input_tokens", "output_tokens", "stop_reason"}."""
    text, inp, out, stop = [], None, None, None
    if provider == "openai":
        for _, data in parse_sse(raw):
            if data == "[DONE]":                          # the end marker is not JSON
                break
            chunk = json.loads(data)
            for choice in chunk.get("choices", []):
                text.append(choice["delta"].get("content") or "")
                stop = choice.get("finish_reason") or stop
            if chunk.get("usage"):                       # the extra last chunk (include_usage)
                inp, out = chunk["usage"]["prompt_tokens"], chunk["usage"]["completion_tokens"]
    elif provider == "anthropic":
        for name, data in parse_sse(raw):
            ev = json.loads(data)
            if ev["type"] == "error":
                raise RuntimeError(ev["error"]["message"])
            if ev["type"] == "message_start":
                inp = ev["message"]["usage"]["input_tokens"]
            elif ev["type"] == "content_block_delta" and ev["delta"]["type"] == "text_delta":
                text.append(ev["delta"]["text"])
            elif ev["type"] == "message_delta":           # usage here is a running total
                out, stop = ev["usage"]["output_tokens"], ev["delta"]["stop_reason"]
    elif provider == "ollama":
        for line in raw.splitlines():
            if not line.strip():
                continue
            obj = json.loads(line)
            text.append(obj.get("message", {}).get("content", ""))
            if obj.get("done"):
                inp, out, stop = obj.get("prompt_eval_count"), obj.get("eval_count"), obj.get("done_reason")
    else:
        raise ValueError(f"unknown provider {provider!r}")
    return {"text": "".join(text), "input_tokens": inp, "output_tokens": out, "stop_reason": stop}


def cost(input_tokens, output_tokens, price_in, price_out):
    """Dollars for one call; prices are dollars per million tokens (how providers quote them)."""
    return input_tokens * price_in / 1_000_000 + output_tokens * price_out / 1_000_000


def input_tokens_per_turn(first, question, reply, turns):
    """A stateless API re-reads everything each turn. Turn 1 sends `first` tokens (instructions +
    question); every later turn re-sends all earlier messages, the last reply and a new question."""
    sent, total = [], first
    for t in range(turns):
        sent.append(total)
        total += reply + question
    return sent


# =====================================================================================
# Part 2 -- API features: tools, structured output, caching, batches
# =====================================================================================

def weather_tool():
    """One tool, declared once: a name, a description, and a JSON Schema for its arguments."""
    return {"name": "get_weather", "description": "Current weather in a city.",
            "parameters": {"type": "object",
                           "properties": {"city": {"type": "string"},
                                          "unit": {"type": "string", "enum": ["celsius", "fahrenheit"]}},
                           "required": ["city"], "additionalProperties": False}}


def tool_for(provider, tool):
    """The tool declaration as each API wants it in the request's `tools` list."""
    if provider in ("openai", "ollama"):
        return {"type": "function", "function": {"name": tool["name"], "description": tool["description"],
                                                 "parameters": tool["parameters"]}}
    if provider == "anthropic":
        return {"name": tool["name"], "description": tool["description"], "input_schema": tool["parameters"]}
    raise ValueError(f"unknown provider {provider!r}")


def canned_tool_reply(provider):
    """The model's reply when it decides to call get_weather(city="Paris"), per provider."""
    if provider == "openai":        # arguments arrive as a JSON *string*; finish_reason "tool_calls"
        return {"choices": [{"index": 0, "finish_reason": "tool_calls", "message": {
            "role": "assistant", "content": None, "tool_calls": [{
                "id": "call_1", "type": "function",
                "function": {"name": "get_weather", "arguments": "{\"city\": \"Paris\"}"}}]}}]}
    if provider == "anthropic":     # a tool_use content block; input is an object; stop_reason "tool_use"
        return {"type": "message", "role": "assistant", "stop_reason": "tool_use", "content": [
            {"type": "tool_use", "id": "toolu_1", "name": "get_weather", "input": {"city": "Paris"}}]}
    if provider == "ollama":        # arguments are an object; no call id
        return {"message": {"role": "assistant", "content": "", "tool_calls": [
            {"function": {"name": "get_weather", "arguments": {"city": "Paris"}}}]}, "done": True}
    raise ValueError(f"unknown provider {provider!r}")


def tool_call(provider, reply):
    """(call id or None, tool name, arguments dict) from a reply that calls a tool."""
    if provider == "openai":
        call = reply["choices"][0]["message"]["tool_calls"][0]
        return call["id"], call["function"]["name"], json.loads(call["function"]["arguments"])
    if provider == "anthropic":
        block = next(b for b in reply["content"] if b["type"] == "tool_use")
        return block["id"], block["name"], block["input"]
    if provider == "ollama":
        fn = reply["message"]["tool_calls"][0]["function"]
        return None, fn["name"], fn["arguments"]
    raise ValueError(f"unknown provider {provider!r}")


def tool_result_message(provider, call_id, name, result):
    """The message your app appends after running the tool, before calling the model again."""
    if provider == "openai":
        return {"role": "tool", "tool_call_id": call_id, "content": result}
    if provider == "anthropic":     # a user turn holding a tool_result block
        return {"role": "user", "content": [{"type": "tool_result", "tool_use_id": call_id, "content": result}]}
    if provider == "ollama":
        return {"role": "tool", "tool_name": name, "content": result}
    raise ValueError(f"unknown provider {provider!r}")


_TYPES = {"string": str, "boolean": bool, "object": dict, "array": list}


def validate(value, schema, path="$"):
    """A small JSON Schema checker (type, enum, properties, required, additionalProperties, items).
    Returns a list of problems; [] means valid. Real validators cover much more of the standard."""
    errors, kind = [], schema.get("type")
    if kind == "integer":
        ok = isinstance(value, int) and not isinstance(value, bool)
    elif kind == "number":
        ok = isinstance(value, (int, float)) and not isinstance(value, bool)
    else:
        ok = kind is None or isinstance(value, _TYPES[kind])
    if not ok:
        return [f"{path}: expected {kind}, got {type(value).__name__}"]
    if "enum" in schema and value not in schema["enum"]:
        errors.append(f"{path}: {value!r} is not one of {schema['enum']}")
    if kind == "object":
        props = schema.get("properties", {})
        errors += [f"{path}: missing required {key!r}" for key in schema.get("required", []) if key not in value]
        for key, item in value.items():
            if key in props:
                errors += validate(item, props[key], f"{path}.{key}")
            elif schema.get("additionalProperties") is False:
                errors.append(f"{path}: unexpected {key!r}")
    if kind == "array" and "items" in schema:
        for i, item in enumerate(value):
            errors += validate(item, schema["items"], f"{path}[{i}]")
    return errors


def structured_output(provider, name, schema):
    """The request field that asks for a reply matching `schema` (merge it into the body)."""
    if provider == "openai":        # Chat Completions; the Responses API uses text.format instead
        return {"response_format": {"type": "json_schema", "json_schema": {"name": name, "schema": schema, "strict": True}}}
    if provider == "anthropic":
        return {"output_config": {"format": {"type": "json_schema", "schema": schema}}}
    if provider == "ollama":
        return {"format": schema}
    raise ValueError(f"unknown provider {provider!r}")


def enum_outputs(key, options):
    """Every valid reply for the schema {key: one of options}, as the exact text it must be."""
    return [json.dumps({key: option}) for option in options]


def constrained_probs(logits, prefix, vocab, valid):
    """Constrained decoding, one step: a token may be sampled only if the text so far plus that
    token can still grow into a valid output. Every other token's logit becomes -inf, so softmax
    gives it exactly 0. (Real libraries compile the schema into a state machine that answers
    "which tokens are allowed here?" fast; this toy lists the valid outputs instead.)"""
    # <concept:api-features>
    ok = [any(v.startswith(prefix + tok) for v in valid) for tok in vocab]
    mask = torch.tensor([0.0 if allowed else float("-inf") for allowed in ok])
    return torch.softmax(logits + mask, dim=-1)       # like a classification head's fixed menu
    # </concept:api-features>


def toy_vocab():
    """A 6-token vocabulary and a toy model's logits (the same at every step). Left alone, it
    chats ("Sure! "); the words keep the running example's logits: mat 2, rug 1, moon 0.1."""
    vocab = ['{"place": "', "mat", "rug", "moon", '"}', "Sure! "]
    return vocab, torch.tensor([0.5, 2.0, 1.0, 0.1, 0.2, 3.0])


def generate(logits, vocab, valid, constrained=True, max_steps=6):
    """Greedy generation with the toy model, with or without the schema's mask."""
    text = ""
    for _ in range(max_steps):
        if text in valid:
            break
        probs = constrained_probs(logits, text, vocab, valid) if constrained else torch.softmax(logits, dim=-1)
        text += vocab[int(probs.argmax().item())]
    return text


def prompt_cost(prefix_tokens, new_tokens, price_in, cache=None, read=0.1, write=1.25):
    """Input cost in dollars (price per million tokens) with prompt caching.
    cache=None: no caching; "write": first request, the prefix is stored (Anthropic bills a 5-minute
    write at 1.25x); "hit": the prefix is read from the cache (Anthropic: 0.1x). New tokens always
    pay the full price. Multipliers differ by provider; these are Anthropic's published ones."""
    factor = {None: 1.0, "write": write, "hit": read}[cache]
    return (prefix_tokens * factor + new_tokens) * price_in / 1_000_000


def batch_cost(single_cost, discount=0.5):
    """OpenAI's and Anthropic's batch APIs both charge 50% of the normal price; results come
    back asynchronously, within 24 hours."""
    return single_cost * (1 - discount)


if __name__ == "__main__":
    for p in PROVIDERS:
        print(p, json.dumps(build_request(p, "example-model", "Answer briefly.", example_turns(), 50)))
        print("  ", read_stream(p, canned_stream(p)))
        print("  ", tool_call(p, canned_tool_reply(p)))
    vocab, logits = toy_vocab()
    valid = enum_outputs("place", ["mat", "rug"])
    print(generate(logits, vocab, valid, constrained=False), "|", generate(logits, vocab, valid))
    print(prompt_cost(10_000, 200, 2.0), prompt_cost(10_000, 200, 2.0, "hit"))
