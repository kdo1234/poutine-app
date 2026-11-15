"""Tests for aws_ops.py (Software course, steps 206-209): each function's key claim, with the
module imported under real PyTorch and under minitorch (the `M` fixture runs every test twice;
the module itself is plain Python, so both must behave the same).

Run:  python -m pytest packs/ai/python/tests/test_aws_ops.py
"""

import contextlib
import importlib
import json
import os
import re
import sys
from types import SimpleNamespace

import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

PAGES = {"strands-agents", "tracing", "langfuse", "bedrock", "sagemaker", "agentcore"}
MARKER = re.compile(r"#\s*<(/?)concept:([a-z0-9-]+)>")
_LOADED = {}


def _load(backend):
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("aws_ops", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            ops = importlib.import_module("aws_ops")
    finally:
        sys.modules.pop("aws_ops", None)
        if saved is not None:
            sys.modules["aws_ops"] = saved
    ns = SimpleNamespace(torch=lib, ops=ops, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== strands-agents

def test_tool_spec_from_signature_and_docstring(M):
    ops = M.ops

    @ops.tool
    def lookup(order_id: str, verbose: bool = False) -> str:
        """Look up an order.

        More detail the model doesn't need."""
        return order_id

    spec = lookup.tool_spec
    assert spec["name"] == "lookup" and spec["description"] == "Look up an order."
    schema = spec["inputSchema"]["json"]
    assert schema["properties"] == {"order_id": {"type": "string"}, "verbose": {"type": "boolean"}}
    assert schema["required"] == ["order_id"]          # a default makes it optional
    assert lookup("A1") == "A1"                          # still a plain function


def test_agent_loop_is_driven_by_the_model(M):
    ops = M.ops
    model = ops.ScriptedModel(ops.support_bot_script())
    bot = ops.Agent(model, tools=[ops.search_docs], system_prompt="You are a support bot.")
    answer = bot("What's the refund policy?")
    assert answer.startswith("Refunds are accepted within 30 days") and bot.cycles == 2
    roles = [m["role"] for m in bot.messages]
    assert roles == ["user", "assistant", "user", "assistant"]
    result = bot.messages[2]["content"][0]["toolResult"]
    assert result["status"] == "success" and "[refunds.md]" in result["content"][0]["text"]
    assert result["toolUseId"] == bot.messages[1]["content"][0]["toolUse"]["toolUseId"]
    assert model.seen[0] == {"system": "You are a support bot.", "n_messages": 1, "tools": ["search_docs"]}
    assert model.seen[1]["n_messages"] == 3             # the model saw the tool result


def test_answer_without_tools_is_one_cycle(M):
    ops = M.ops
    bot = ops.Agent(ops.ScriptedModel([ops.say("Hi!")]), tools=[ops.search_docs])
    assert bot("Hello") == "Hi!" and bot.cycles == 1


def test_bad_tool_becomes_error_result_not_crash(M):
    ops = M.ops
    script = [ops.call("delete_everything"), ops.call("search_docs", "t2", q="oops"), ops.say("Sorry.")]
    bot = ops.Agent(ops.ScriptedModel(script), tools=[ops.search_docs])
    assert bot("x") == "Sorry." and bot.cycles == 3
    r1 = bot.messages[2]["content"][0]["toolResult"]
    r2 = bot.messages[4]["content"][0]["toolResult"]
    assert r1["status"] == "error" and "unknown tool" in r1["content"][0]["text"]
    assert r2["status"] == "error" and r2["toolUseId"] == "t2"   # wrong argument name


def test_loop_guard_stops_a_model_that_never_answers(M):
    ops = M.ops
    script = [ops.call("search_docs", query="refund")] * (ops.MAX_CYCLES + 1)
    bot = ops.Agent(ops.ScriptedModel(script), tools=[ops.search_docs])
    with pytest.raises(RuntimeError):
        bot("loop forever")


def test_agent_as_tool(M):
    ops = M.ops
    helper = ops.Agent(ops.ScriptedModel(ops.support_bot_script()), tools=[ops.search_docs])
    ask = ops.as_tool(helper, "support_agent", "Answers questions about the company's policies.")
    boss = ops.Agent(ops.ScriptedModel([ops.call("support_agent", request="refunds?"), ops.say("Done.")]),
                     tools=[ask])
    assert boss("Handle this ticket") == "Done."
    assert "30 days" in boss.messages[2]["content"][0]["toolResult"]["content"][0]["text"]
    assert ask.tool_spec["inputSchema"]["json"]["required"] == ["request"]


# ================================================================== tracing

def test_span_tree_parents_and_times(M):
    ops = M.ops
    spans = ops.traced_support_bot()
    names = [s["name"] for s in spans]
    assert names == ["invoke_agent support-bot", "chat example-model", "execute_tool search_docs", "chat example-model"]
    root = spans[0]
    assert root["parent"] is None and all(s["parent"] == root["id"] for s in spans[1:])
    assert [ops.duration(s) for s in spans] == [1450, 600, 250, 600]
    assert ops.self_time(spans, root) == 0                   # all its time is in its children
    assert ops.slowest(spans)["name"] == "chat example-model"
    assert ops.total(spans, "gen_ai.usage.input_tokens") == 2500
    assert ops.render(spans)[0] == "invoke_agent support-bot  1450 ms"
    assert ops.render(spans)[2] == "  execute_tool search_docs  250 ms"


def test_span_closes_on_error_and_nesting(M):
    ops = M.ops
    clock = ops.FakeClock()
    t = ops.Tracer(clock)
    with pytest.raises(ValueError):
        with t.span("outer"):
            with t.span("inner"):
                clock.advance(5)
                raise ValueError
    outer, inner = t.spans
    assert inner["parent"] == outer["id"] and inner["end"] == 5 and outer["end"] == 5
    assert t.open == []
    with t.span("next"):
        pass
    assert t.spans[-1]["parent"] is None                     # a new root: nothing open around it


def test_traceparent_round_trip(M):
    ops = M.ops
    header = ops.traceparent(0x4BF92F3577B34DA6A3CE929D0E0E4736, 0x00F067AA0BA902B7)
    assert header == "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"   # the W3C spec's example
    assert ops.parse_traceparent(header) == (0x4BF92F3577B34DA6A3CE929D0E0E4736, 0x00F067AA0BA902B7, True)


# ================================================================== langfuse

def test_generation_and_trace_cost(M):
    ops = M.ops
    assert abs(ops.generation_cost("example-model", {"input": 1200, "output": 40}) - 0.0042) < 1e-12
    obs = ops.observations_from_spans(ops.traced_support_bot())
    assert [o["type"] for o in obs] == ["span", "generation", "span", "generation"]
    assert abs(ops.trace_cost(obs) - 0.009) < 1e-12        # 0.0042 + 0.0048; the tool span is free
    with pytest.raises(KeyError):
        ops.generation_cost("unknown-model", {"input": 1, "output": 1})


def test_prompt_labels_and_experiment(M):
    ops = M.ops
    assert ops.get_prompt("production")[0] == 1 and ops.get_prompt("latest")[0] == 2
    v1, v2 = ops.run_experiment(1), ops.run_experiment(2)
    assert v1 == [1.0, 0.0, 1.0, 0.0, 1.0] and v2 == [1.0, 1.0, 1.0, 0.0, 1.0]
    assert ops.mean(v1) == 0.6 and ops.mean(v2) == 0.8
    labels = dict(ops.LABELS, production=2)                 # promote v2: only the label moves
    assert ops.get_prompt("production", labels) == (2, ops.PROMPTS[2])
    assert len(ops.DATASET) == 5 and all(len(ops.RECORDED[v]) == 5 for v in ops.RECORDED)


# ================================================================== bedrock

def test_converse_response_to_openai(M):
    ops = M.ops
    out = ops.converse_response_to_openai(ops.example_converse_response(), "example-model")
    choice = out["choices"][0]
    assert choice["finish_reason"] == "tool_calls" and choice["message"]["content"] == "Let me check the docs."
    call = choice["message"]["tool_calls"][0]
    assert call["id"] == "tooluse_1" and call["function"]["name"] == "search_docs"
    assert json.loads(call["function"]["arguments"]) == {"query": "refund policy"}   # a JSON string
    assert out["usage"] == {"prompt_tokens": 412, "completion_tokens": 38, "total_tokens": 450}
    text_only = {"output": {"message": {"role": "assistant", "content": [{"text": "30 days."}]}},
                 "stopReason": "max_tokens", "usage": {"inputTokens": 1, "outputTokens": 2, "totalTokens": 3}}
    msg = ops.converse_response_to_openai(text_only, "m")["choices"][0]
    assert msg["finish_reason"] == "length" and "tool_calls" not in msg["message"]


def test_converse_request_to_openai(M):
    ops = M.ops
    req = {"modelId": "example-model",
           "system": [{"text": "You are a support bot."}],
           "messages": [{"role": "user", "content": [{"text": "What's the refund policy?"}]}],
           "inferenceConfig": {"maxTokens": 300, "temperature": 0.2},
           "toolConfig": {"tools": [{"toolSpec": ops.search_docs.tool_spec}]}}
    out = ops.converse_request_to_openai(req)
    assert out["messages"][0] == {"role": "system", "content": "You are a support bot."}
    assert out["messages"][1] == {"role": "user", "content": "What's the refund policy?"}
    assert out["max_tokens"] == 300 and out["temperature"] == 0.2
    fn = out["tools"][0]["function"]
    assert fn["name"] == "search_docs" and fn["parameters"]["required"] == ["query"]
    bare = ops.converse_request_to_openai({"modelId": "m", "messages": req["messages"]})
    assert bare == {"model": "m", "messages": [req["messages"][0] | {"content": "What's the refund policy?"}]}


# ================================================================== sagemaker

def test_cost_arithmetic_and_breakeven(M):
    ops = M.ops
    assert ops.instance_cost(1.50, 2, 3) == 9.0
    assert abs(ops.per_token_cost(1, 1000, 200) - 0.00144) < 1e-12     # 0.0008 + 0.00064
    be = ops.breakeven_requests_per_day(1.50, 1000, 200)
    assert abs(be - 25000) < 1e-6                                        # $36 a day / $0.00144
    curves = ops.cost_curves([0, 25000, 50000])
    assert curves[0][1] == 0 and curves[1][1] == curves[1][2] == 36.0 and curves[2][1] == 72.0


# ================================================================== agentcore

def test_runtime_isolates_sessions_and_expires_them(M):
    ops = M.ops
    clock = ops.FakeClock()
    rt = ops.Runtime(ops.support_handler(), clock)
    assert rt.invoke("A", {"prompt": "My order is 1234", "session": "A"}) == "Noted."
    assert rt.invoke("A", {"prompt": "What's my order?", "session": "A"}) == "Your order is 1234."
    assert rt.invoke("B", {"prompt": "What's my order?", "session": "B"}) == "I don't know your order yet."
    clock.advance(ops.IDLE_TIMEOUT_MIN)                        # exactly at the limit: still alive
    assert rt.invoke("A", {"prompt": "What's my order?", "session": "A"}) == "Your order is 1234."
    clock.advance(ops.IDLE_TIMEOUT_MIN + 1)                    # idle too long: a fresh sandbox
    assert rt.invoke("A", {"prompt": "What's my order?", "session": "A"}) == "I don't know your order yet."


def test_long_term_memory_crosses_sessions(M):
    ops = M.ops
    mem = ops.Memory()
    rt = ops.Runtime(ops.support_handler(mem, actor_id="ana"), ops.FakeClock())
    rt.invoke("A", {"prompt": "My order is 1234", "session": "A"})
    assert mem.list_events("ana", "A") == ["My order is 1234"]            # short-term: raw turns
    assert mem.list_events("ana", "B") == []
    reply = rt.invoke("B", {"prompt": "What's my order?", "session": "B"})
    assert reply == "From memory: user's order is 1234."                   # long-term: extracted fact
    assert mem.retrieve("bo", "order") == []                               # another user sees nothing


# ================================================================== markers

def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "aws_ops.py"), encoding="utf-8") as f:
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
    with open(os.path.join(LEARN, "aws_ops.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at = {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                assert n - open_at[m.group(2)] - 1 <= 8, f"{m.group(2)} region at line {n} too long"
            else:
                open_at[m.group(2)] = n


def test_no_network_or_aws_imports():
    with open(os.path.join(LEARN, "aws_ops.py"), encoding="utf-8") as f:
        src = f.read()
    for mod in ("boto3", "botocore", "requests", "urllib", "socket", "http.client", "strands", "langfuse"):
        assert not re.search(rf"^\s*(import|from)\s+{re.escape(mod)}\b", src, re.M), mod
