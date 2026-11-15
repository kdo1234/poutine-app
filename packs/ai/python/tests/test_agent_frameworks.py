"""Tests for agent_frameworks.py (Software course, steps 203-205): each toy's key claim, imported
under real PyTorch and under minitorch (the `M` fixture below runs every test twice), plus the
marker regions the concept pages show.

Run:  python -m pytest packs/ai/python/tests/test_agent_frameworks.py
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

_LOADED = {}
PAGES = {"agent-loop", "mcp", "langchain", "langchain-rag", "langgraph", "pydantic-ai"}
MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")


def _load(backend):
    """Import agent_frameworks.py afresh with `torch` = real torch or minitorch installed."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("agent_frameworks", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            af = importlib.import_module("agent_frameworks")
    finally:
        sys.modules.pop("agent_frameworks", None)
        if saved is not None:
            sys.modules["agent_frameworks"] = saved
    ns = SimpleNamespace(torch=lib, af=af, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


QUESTION = "Can I get a refund on order A7?"


# ================================================================== the shop and its tools

def test_tools(M):
    af = M.af
    assert af.search_docs("refund policy") == "[refunds.md] Return any item within 30 days of delivery for a full refund."
    assert af.search_docs("express delivery").startswith("[shipping.md] Express")
    assert af.search_docs("zebra") == "no match"
    assert json.loads(af.get_order("A7"))["delivered_days_ago"] == 12
    assert af.get_order("Z1").startswith("error")


# ================================================================== agent loop

def test_agent_loop_answers_after_two_tool_calls(M):
    af = M.af
    answer, messages = af.run_agent(af.refund_model, af.TOOLS, QUESTION)
    assert answer == "Yes: A7 arrived 12 days ago; the limit is 30. [refunds.md]"
    assert [m["role"] for m in messages] == ["user", "assistant", "tool", "assistant", "tool", "assistant"]
    assert [m["name"] for m in messages if m["role"] == "tool"] == ["search_docs", "get_order"]
    # Stateless model calls: call n re-sends everything before it, 1 + 3 + 5 messages.
    assert af.messages_sent(messages) == 9


def test_agent_loop_other_answers(M):
    af = M.af
    assert af.run_agent(af.refund_model, af.TOOLS, "Refund on order B9?")[0].startswith("No: B9 arrived 45")
    assert af.run_agent(af.refund_model, af.TOOLS, "Refund on order Z1?")[0] == "I can't find order Z1."
    answer, msgs = af.run_agent(af.refund_model, af.TOOLS, "What's the refund policy?")
    assert answer.endswith("[refunds.md]") and len(msgs) == 4          # one tool call is enough


def test_agent_loop_stops_at_max_turns(M):
    af = M.af
    answer, messages = af.run_agent(af.stubborn_model, af.TOOLS, QUESTION, max_turns=3)
    assert answer is None and sum(m["role"] == "assistant" for m in messages) == 3
    # Too few turns for the refund question: the loop gives up before the answer.
    assert af.run_agent(af.refund_model, af.TOOLS, QUESTION, max_turns=2)[0] is None


def test_tool_errors_become_observations(M):
    af = M.af
    bad = af.tool_result({"name": "get_order", "args": {"id": "A7"}}, af.TOOLS)
    assert bad["role"] == "tool" and bad["content"].startswith("error: TypeError")
    assert af.tool_result({"name": "nope", "args": {}}, af.TOOLS)["content"].startswith("error: KeyError")


def test_trace_is_react_shaped(M):
    af = M.af
    lines = af.trace(af.run_agent(af.refund_model, af.TOOLS, QUESTION)[1])
    assert lines[1] == "model: I need the refund policy. -> search_docs(query='refund policy')"
    assert lines[2].startswith("  observation: [refunds.md]")
    assert lines[-1].startswith("model: Yes")


# ================================================================== MCP

def _meta(af):
    return {f"{af.META}protocolVersion": af.PROTOCOL_VERSION, f"{af.META}clientCapabilities": {}}


def test_mcp_tools_list_and_call(M):
    af = M.af
    server = af.ToyMCPServer("orders", {"get_order": af.get_order})
    listed = server.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {"_meta": _meta(af)}})
    assert listed["id"] == 1 and listed["result"]["resultType"] == "complete"
    tool = listed["result"]["tools"][0]
    assert tool["name"] == "get_order" and tool["inputSchema"]["required"] == ["order_id"]
    call = {"jsonrpc": "2.0", "id": 2, "method": "tools/call",
            "params": {"name": "get_order", "arguments": {"order_id": "A7"}, "_meta": _meta(af)}}
    res = server.handle(call)["result"]
    assert res["content"] == [{"type": "text", "text": af.get_order("A7")}] and res["isError"] is False
    call["params"]["arguments"] = {"order_id": "Z1"}
    assert server.handle(call)["result"]["isError"] is True           # a tool error is a result


def test_mcp_protocol_errors(M):
    af = M.af
    server = af.ToyMCPServer("docs", {"search_docs": af.search_docs})
    assert server.handle({"jsonrpc": "2.0", "method": "notifications/progress"}) is None
    no_meta = server.handle({"jsonrpc": "2.0", "id": 3, "method": "tools/list", "params": {}})
    assert no_meta["error"]["code"] == -32602                          # stateless: every request says its version
    old = {f"{af.META}protocolVersion": "2025-11-25", f"{af.META}clientCapabilities": {}}
    assert server.handle({"jsonrpc": "2.0", "id": 4, "method": "tools/list", "params": {"_meta": old}})["error"]["code"] == -32022
    unknown = {"jsonrpc": "2.0", "id": 6, "method": "tools/call", "params": {"name": "refund_all", "arguments": {}, "_meta": _meta(af)}}
    assert server.handle(unknown)["error"] == {"code": -32602, "message": "Unknown tool: refund_all"}
    assert server.handle({"jsonrpc": "2.0", "id": 5, "method": "initialize", "params": {"_meta": _meta(af)}})["error"]["code"] == -32601


def test_mcp_client_and_agent(M):
    af = M.af
    server = af.ToyMCPServer("docs", {"search_docs": af.search_docs})
    client = af.ToyMCPClient(server, af.over_stdio(server))
    assert client.discover()["supportedVersions"] == ["2026-07-28"]
    tools = client.tools()
    assert tools["search_docs"](query="refund policy") == af.search_docs("refund policy")
    assert [m["method"] for m in client.log[::2]] == ["server/discover", "tools/list", "tools/call"]
    assert all("\n" not in af.stdio_line(m)[:-1] for m in client.log)   # one line per message
    # The same agent loop, tools from two MCP servers, gives the same answer as local tools.
    assert af.mcp_agent(QUESTION)[0] == af.run_agent(af.refund_model, af.TOOLS, QUESTION)[0]


# ================================================================== LangChain

def test_runnable_pipe(M):
    af = M.af
    double, add1 = af.Runnable(lambda x: 2 * x, "double"), af.Runnable(lambda x: x + 1, "add1")
    chain = double | add1 | (lambda x: -x)                             # plain functions are coerced
    assert chain.invoke(3) == -7 and chain.batch([0, 1]) == [-1, -3]
    assert (add1 | double).invoke(3) == 8                              # order matters
    assert list(af.Runnable(lambda s: s.upper()).stream("on the mat")) == ["ON", "THE", "MAT"]


def test_prompt_template(M):
    af = M.af
    prompt = af.chat_prompt([("system", "Be brief."), ("user", "{question}")])
    assert prompt.invoke({"question": "Refunds?"}) == [{"role": "system", "content": "Be brief."},
                                                      {"role": "user", "content": "Refunds?"}]
    with pytest.raises(KeyError):
        prompt.invoke({})


def test_structured_chain(M):
    af = M.af
    chain = af.refund_chain()
    out = chain.invoke({"context": "[refunds.md] Return any item within 30 days.", "question": "Refunds?"})
    assert out == af.Answer("Return any item within 30 days.", ["refunds.md"])
    assert chain.invoke({"context": "", "question": "Refunds?"}) == af.Answer("I don't know.", [])
    bad = af.fake_chat_model(lambda m: json.dumps({"text": "hi"})) | af.structured_parser(af.Answer)
    with pytest.raises(ValueError, match="sources: field required"):
        bad.invoke([])
    assert (af.fake_chat_model(lambda m: "plain") | af.str_parser).invoke([]) == "plain"


# ================================================================== LangChain RAG

def test_recursive_splitter(M):
    af = M.af
    text = af.DOCS["refunds.md"]
    assert len(text) == 144 and [len(p) for p in text.split("\n\n")] == [100, 42]
    assert af.split_text(text, 120) == [text.split("\n\n")[0], "Sale items can be exchanged, not refunded."]
    assert af.split_text(text, 70) == ["Return any item within 30 days of delivery for a full refund.",
                                       "Refunds reach your card within 5 days.",
                                       "Sale items can be exchanged, not refunded."]
    small = af.split_text(text, 40, 15)
    assert all(len(c) <= 40 for c in small)
    assert small[:2] == ["Return any item within 30 days of", "30 days of delivery for a full refund."]
    # Words keep their leading space while measured (keep_separator), as in LangChain 1.x:
    # these outputs match langchain-text-splitters 1.1.2's RecursiveCharacterTextSplitter.
    s = "Return any item within 30 days for a full refund."
    assert af.split_text(s, 20) == ["Return any item", "within 30 days for", "a full refund."]
    assert af.split_text(s, 20, 8) == ["Return any item", "item within 30 days", "30 days for a full", "a full refund."]
    assert af.split_text(text, 25, 10)[2] == "days of delivery for a"
    # No separator at all: it falls back to single characters.
    assert af.split_text("abcdefg", 3) == ["abc", "def", "g"]


def test_split_documents_keep_source(M):
    af = M.af
    chunks = af.split_documents(af.load_docs(), 70)
    assert len(chunks) == 5 and chunks[3].metadata == {"source": "shipping.md"}


def test_embeddings_and_store(M):
    af = M.af
    assert af.embed_query("What's the refund policy?") == [1.0, 0.0, 0.0]
    assert af.embed_query("zebra") == [0.0, 0.0, 0.0]
    store = af.build_store()
    assert len(store.items) == 4
    top = store.similarity_search_with_score("What's the refund policy?", k=2)
    assert top[0][0].metadata["source"] == "refunds.md" and top[0][1] == round(4 / 17 ** 0.5, 4) == 0.9701
    assert store.similarity_search("How long does delivery take?", k=1)[0].metadata["source"] == "shipping.md"
    assert len(store.as_retriever(k=3).invoke("refund")) == 3


def test_rag_chain(M):
    af = M.af
    chain = af.rag_chain(af.build_store())
    assert chain.invoke("What's the refund policy?") == af.Answer(
        "Return any item within 30 days of delivery for a full refund.", ["refunds.md"])
    assert chain.invoke("How do I reset my password?").sources == ["account.md"]
    # The toy vectors know no "sale" or "refunded": every score is 0, and the answer is wrong.
    scores = [s for _, s in af.build_store().similarity_search_with_score("Can sale items be refunded?")]
    assert set(scores) == {0.0}


# ================================================================== LangGraph

def test_graph_runs_pauses_and_resumes(M):
    af = M.af
    saved = {}
    graph = af.refund_graph(saved)
    out = graph.invoke({"messages": [{"role": "user", "content": QUESTION}]}, thread_id="t1")
    assert out["__interrupt__"] == "Send this answer?" and "approved" not in out
    assert af.path_taken(saved, "t1") == ["model", "tools", "model", "tools", "model", "approve"]
    assert len(saved["t1"]) == 5 and graph.get_state("t1")[0] == "approve"
    assert len(graph.get_state("t1")[1]["messages"]) == 6               # appended, never replaced
    done = graph.invoke({}, thread_id="t1", resume="yes")
    assert done["approved"] is True and done["messages"][-1]["content"].startswith("Yes: A7")
    assert graph.get_state("t1")[0] == af.END
    # Another thread is independent; "no" is recorded as not approved.
    graph.invoke({"messages": [{"role": "user", "content": "Refund on order B9?"}]}, thread_id="t2")
    assert graph.invoke({}, thread_id="t2", resume="no")["approved"] is False


def test_reducer_and_conditional_edge(M):
    af = M.af
    g = af.StateGraph(append=["log"]).compile()
    assert g.apply({"log": ["a"], "n": 1}, {"log": ["b"], "n": 2}) == {"log": ["a", "b"], "n": 2}
    assert af.route_after_model({"messages": [{"tool_calls": [{}]}]}) == "tools"
    assert af.route_after_model({"messages": [{"content": "done"}]}) == "approve"


# ================================================================== Pydantic AI

def test_tool_schema_from_signature(M):
    af = M.af
    agent = af.refund_agent()
    schema = agent.tool_schema(agent.tools["order_age"])
    assert schema["parameters"] == {"type": "object", "required": ["order_id"],
                                    "properties": {"order_id": {"type": "string"}}}   # ctx left out
    assert schema["description"].startswith("Days since")


def test_validate(M):
    af = M.af
    assert af.validate(af.Answer, {"text": "hi", "sources": []}) == []
    assert af.validate(af.Answer, {"text": "hi"}) == ["sources: field required"]
    assert af.validate(af.Answer, {"text": 3, "sources": "x"}) == ["text: expected string", "sources: expected array"]
    assert af.validate(af.Answer, "hi") == ["expected an object, got str"]


def test_typed_agent_retries_once(M):
    af = M.af
    result = af.refund_agent().run_sync(QUESTION, deps=af.Customer("Ana", af.ORDERS))
    assert result.output == af.Answer("Yes: A7 arrived 12 days ago, within 30 days.", ["refunds.md"])
    roles = [m["role"] for m in result.messages]
    assert roles == ["system", "user", "assistant", "tool", "assistant", "retry", "assistant"]
    assert result.messages[5]["content"] == "sources: field required"


def test_typed_agent_gives_up_and_uses_deps(M):
    af = M.af
    with pytest.raises(ValueError, match="after 0 retries"):
        af.refund_agent(retries=0).run_sync(QUESTION, deps=af.Customer("Ana", af.ORDERS))

    def never_cites(messages, tools):
        if not any(m["role"] == "tool" for m in messages):
            return {"role": "assistant", "tool_calls": [{"name": "order_age", "args": {"order_id": "A7"}}]}
        return {"role": "assistant", "output": {"text": messages[-1]["content"]}}
    with pytest.raises(ValueError):
        af.refund_agent(never_cites, retries=2).run_sync(QUESTION, deps=af.Customer("Bo", {}))
    agent = af.refund_agent(never_cites)
    ctx = af.RunContext(af.Customer("Bo", {}))
    assert agent.tools["order_age"](ctx, "A7") == "error: Bo has no order A7"


# ================================================================== markers

def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "agent_frameworks.py"), encoding="utf-8") as f:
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
    """A page shows each region; keep them readable (<= 8 lines each)."""
    with open(os.path.join(LEARN, "agent_frameworks.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at = {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                assert n - open_at[m.group(2)] - 1 <= 8, f"{m.group(2)} region at line {n} too long"
            else:
                open_at[m.group(2)] = n
