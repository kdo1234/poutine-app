"""Tests for apis.py (Phase 8, calling models): each function's key claim, under real PyTorch
and under minitorch (the `M` fixture below runs every test twice). Nothing touches the network.

Run:  python -m pytest packs/ai/python/tests/test_apis.py
"""

import contextlib
import importlib
import json
import math
import os
import re
import sys
from types import SimpleNamespace

import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

_LOADED = {}


def _load(backend):
    """Import apis.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("apis", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            api = importlib.import_module("apis")
    finally:
        sys.modules.pop("apis", None)
        if saved is not None:
            sys.modules["apis"] = saved
    ns = SimpleNamespace(torch=lib, api=api, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== chat APIs: requests

def test_requests_place_the_system_prompt_per_provider(M):
    api = M.api
    turns = api.example_turns()
    o = api.build_request("openai", "example-model", "Be brief.", turns, 50, temperature=0.2, stop=["\n"])
    a = api.build_request("anthropic", "example-model", "Be brief.", turns, 50, temperature=0.2, stop=["\n"])
    l = api.build_request("ollama", "example-model", "Be brief.", turns, 50, temperature=0.2, stop=["\n"])
    # OpenAI and Ollama: the system prompt is the first message; Anthropic: a top-level field.
    assert o["messages"][0] == {"role": "system", "content": "Be brief."} == l["messages"][0]
    assert a["system"] == "Be brief." and all(m["role"] != "system" for m in a["messages"])
    # the token limit and the stop list have a different name in each
    assert o["max_completion_tokens"] == a["max_tokens"] == l["options"]["num_predict"] == 50
    assert o["stop"] == a["stop_sequences"] == l["options"]["stop"] == ["\n"]
    assert o["temperature"] == a["temperature"] == l["options"]["temperature"] == 0.2
    # every body is plain JSON
    for body in (o, a, l):
        assert json.loads(json.dumps(body)) == body


def test_streaming_flags(M):
    api = M.api
    turns = api.example_turns()
    o = api.build_request("openai", "m", "s", turns, 10, stream=True)
    assert o["stream"] is True and o["stream_options"] == {"include_usage": True}
    assert api.build_request("anthropic", "m", "s", turns, 10, stream=True)["stream"] is True
    assert "stream" not in api.build_request("anthropic", "m", "s", turns, 10)
    assert api.build_request("ollama", "m", "s", turns, 10)["stream"] is False     # Ollama streams by default
    with pytest.raises(ValueError):
        api.build_request("nope", "m", "s", turns, 10)


def test_the_whole_conversation_is_resent(M):
    api = M.api
    turns = [("user", "Where did the cat sit?"), ("assistant", "On the mat."), ("user", "Why?")]
    body = api.build_request("anthropic", "m", "s", turns, 10)
    assert [m["role"] for m in body["messages"]] == ["user", "assistant", "user"]
    # the page's numbers: 1,000 first, then +500 reply +100 question each turn
    assert api.input_tokens_per_turn(1000, 100, 500, 4) == [1000, 1600, 2200, 2800]


# ================================================================== chat APIs: SSE and streams

def test_parse_sse_follows_the_spec(M):
    api = M.api
    raw = ": keep-alive comment\n" \
          "event: greet\ndata: hello\ndata:  two spaces\n\n" \
          "data:no space\nid: 7\nretry: 1000\n\n" \
          "\n\n" \
          "data: last, no final blank line"
    assert api.parse_sse(raw) == [("greet", "hello\n two spaces"),     # one leading space removed only
                                  ("message", "no space"),               # default name; id/retry ignored
                                  ("message", "last, no final blank line")]
    assert api.parse_sse("") == [] and api.parse_sse(":only a comment\n\n") == []
    assert api.parse_sse("data: a\r\n\r\ndata: b\r\n\r\n") == [("message", "a"), ("message", "b")]


def test_all_three_streams_give_the_same_reply(M):
    api = M.api
    stops = {"openai": "stop", "anthropic": "end_turn", "ollama": "stop"}
    for p in api.PROVIDERS:
        r = api.read_stream(p, api.canned_stream(p))
        assert r == {"text": "On the mat.", "input_tokens": 20, "output_tokens": 4, "stop_reason": stops[p]}, p


def test_stream_wire_formats(M):
    api = M.api
    o = api.canned_stream("openai")
    assert o.endswith("data: [DONE]\n\n") and all(l.startswith("data: ") for l in o.splitlines() if l)
    a = api.parse_sse(api.canned_stream("anthropic"))
    assert a[0][0] == "message_start" and a[-1][0] == "message_stop"
    assert all(json.loads(d)["type"] == n for n, d in a)          # event name matches the data's type
    ol = api.canned_stream("ollama").splitlines()
    assert all(json.loads(l) for l in ol) and not any(l.startswith("data:") for l in ol)   # JSON lines, not SSE
    # nothing after [DONE] is read
    assert api.read_stream("openai", o + "data: {not json}\n\n")["text"] == "On the mat."


def test_anthropic_stream_error_event_raises(M):
    api = M.api
    bad = 'event: error\ndata: {"type": "error", "error": {"type": "overloaded_error", "message": "Overloaded"}}\n\n'
    with pytest.raises(RuntimeError):
        api.read_stream("anthropic", bad)


def test_cost_from_usage(M):
    api = M.api
    # the page: turn 2 sends 1,600 tokens and gets 500 back, at $2 / $10 per million
    assert math.isclose(api.cost(1600, 500, 2.0, 10.0), 0.0082)
    assert math.isclose(api.cost(1600, 0, 2.0, 10.0), 0.0032) and math.isclose(api.cost(0, 500, 2.0, 10.0), 0.005)
    assert api.cost(0, 0, 2.0, 10.0) == 0


# ================================================================== API features: tools

def test_tool_declarations_and_calls_in_three_shapes(M):
    api = M.api
    tool = api.weather_tool()
    assert api.tool_for("openai", tool)["function"]["parameters"] is tool["parameters"]
    assert api.tool_for("ollama", tool)["type"] == "function"
    assert api.tool_for("anthropic", tool)["input_schema"] is tool["parameters"]
    calls = {p: api.tool_call(p, api.canned_tool_reply(p)) for p in api.PROVIDERS}
    assert calls == {"openai": ("call_1", "get_weather", {"city": "Paris"}),
                     "anthropic": ("toolu_1", "get_weather", {"city": "Paris"}),
                     "ollama": (None, "get_weather", {"city": "Paris"})}
    # OpenAI sends the arguments as a JSON string, the others as an object
    raw = api.canned_tool_reply("openai")["choices"][0]["message"]["tool_calls"][0]["function"]["arguments"]
    assert isinstance(raw, str)


def test_tool_results_go_back_as_messages(M):
    api = M.api
    assert api.tool_result_message("openai", "call_1", "get_weather", "11 C") == \
        {"role": "tool", "tool_call_id": "call_1", "content": "11 C"}
    a = api.tool_result_message("anthropic", "toolu_1", "get_weather", "11 C")
    assert a["role"] == "user" and a["content"][0] == {"type": "tool_result", "tool_use_id": "toolu_1", "content": "11 C"}
    assert api.tool_result_message("ollama", None, "get_weather", "11 C")["tool_name"] == "get_weather"


def test_validate_tool_arguments(M):
    api = M.api
    schema = api.weather_tool()["parameters"]
    assert api.validate({"city": "Paris"}, schema) == []
    assert api.validate({"city": "Paris", "unit": "celsius"}, schema) == []
    errs = api.validate({"town": "Paris"}, schema)
    assert len(errs) == 2 and any("missing required 'city'" in e for e in errs) and any("unexpected 'town'" in e for e in errs)
    assert api.validate({"city": 3}, schema) == ["$.city: expected string, got int"]
    assert len(api.validate({"city": "Paris", "unit": "kelvin"}, schema)) == 1
    assert api.validate("Paris", schema) == ["$: expected object, got str"]
    # integers vs booleans vs numbers, and arrays
    assert api.validate(True, {"type": "integer"}) and api.validate(2.5, {"type": "integer"})
    assert api.validate(2, {"type": "number"}) == [] and api.validate([1, "x"], {"type": "array", "items": {"type": "integer"}}) == ["$[1]: expected integer, got str"]


def test_structured_output_fields(M):
    api = M.api
    s = {"type": "object", "properties": {"place": {"type": "string", "enum": ["mat", "rug"]}}, "required": ["place"]}
    assert api.structured_output("openai", "place", s)["response_format"]["json_schema"]["schema"] is s
    assert api.structured_output("anthropic", "place", s)["output_config"]["format"] == {"type": "json_schema", "schema": s}
    assert api.structured_output("ollama", "place", s) == {"format": s}


# ================================================================== API features: constrained decoding

def test_constrained_probs_gives_the_pages_numbers(M):
    torch, api = M.torch, M.api
    valid = api.enum_outputs("place", ["mat", "rug"])
    assert valid == ['{"place": "mat"}', '{"place": "rug"}']
    logits = torch.tensor([2.0, 1.0, 0.1])
    free = [round(p, 2) for p in torch.softmax(logits, dim=-1).tolist()]
    assert free == [0.66, 0.24, 0.1]
    probs = api.constrained_probs(logits, '{"place": "', ["mat", "rug", "moon"], valid).tolist()
    assert [round(p, 2) for p in probs] == [0.73, 0.27, 0.0] and probs[2] == 0.0


def test_constrained_generation_always_matches_the_schema(M):
    torch, api = M.torch, M.api
    vocab, logits = api.toy_vocab()
    valid = api.enum_outputs("place", ["mat", "rug"])
    assert api.generate(logits, vocab, valid, constrained=False).startswith("Sure! ")
    out = api.generate(logits, vocab, valid)
    assert out == '{"place": "mat"}' and json.loads(out) == {"place": "mat"}
    assert api.generate(logits, vocab, api.enum_outputs("place", ["moon"])) == '{"place": "moon"}'
    torch.manual_seed(0)
    for _ in range(10):                                       # any logits: still valid
        assert api.generate(torch.randn(len(vocab)) * 5, vocab, valid) in valid


def test_mask_only_allows_prefix_extensions(M):
    torch, api = M.torch, M.api
    vocab, logits = api.toy_vocab()
    valid = api.enum_outputs("place", ["mat", "rug"])
    first = api.constrained_probs(logits, "", vocab, valid).tolist()
    assert first[0] == 1.0 and sum(first[1:]) == 0.0         # only the opening is allowed
    end = api.constrained_probs(logits, '{"place": "rug', vocab, valid).tolist()
    assert end[4] == 1.0                                      # only the closing '"}'


# ================================================================== API features: caching, batches

def test_prompt_cache_and_batch_prices(M):
    api = M.api
    none = api.prompt_cost(10_000, 200, 2.0)
    write = api.prompt_cost(10_000, 200, 2.0, "write")
    hit = api.prompt_cost(10_000, 200, 2.0, "hit")
    assert math.isclose(none, 0.0204) and math.isclose(hit, 0.0024) and math.isclose(write, 0.0254)
    assert math.isclose(none / hit, 8.5)
    assert math.isclose(api.batch_cost(none), 0.0102)
    # a cache only pays off when it is read again: one write + one hit beats two uncached calls
    assert write + hit < 2 * none and write > none


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
PAGES = {"chat-apis", "api-features"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "apis.py"), encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            if not re.match(r"\s*#\s*</?concept:", line):
                continue
            m = MARKER.search(line)
            assert m and line.strip() == m.group(0), f"line {n}: {line!r}"
            closing, cid = m.group(1) == "/", m.group(2)
            assert cid in ids, f"line {n}: unknown concept id {cid!r}"
            if closing:
                assert stack and stack[-1][0] == cid, f"line {n}: unbalanced close {cid}"
                assert n - stack[-1][1] > 1, f"line {n}: empty region {cid}"
                stack.pop()
            else:
                assert cid not in [s[0] for s in stack], f"line {n}: {cid} nested in itself"
                stack.append((cid, n))
                seen.add(cid)
    assert not stack, f"unclosed: {stack}"
    assert seen == PAGES


def test_marker_regions_are_short():
    """A page shows each region; keep them readable (<= 6 code lines each, the pack's limit)."""
    with open(os.path.join(LEARN, "apis.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at = {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                body = [ln for ln in lines[open_at[m.group(2)] + 1:n] if ln.strip() and not ln.strip().startswith("#")]
                assert len(body) <= 6, f"{m.group(2)} region at line {n} too long"
            else:
                open_at[m.group(2)] = n


def test_no_network_imports():
    src = open(os.path.join(LEARN, "apis.py"), encoding="utf-8").read()
    for mod in ("urllib", "http.client", "requests", "socket", "httpx", "aiohttp"):
        assert not re.search(rf"^\s*(import|from)\s+{re.escape(mod)}\b", src, re.M), mod
