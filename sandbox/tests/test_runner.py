"""Runner end-to-end against a fake in-process bridge server.

Requires pydantic-ai (the agent-loop tests are skipped when it is missing so
the protocol tests still run on bare Python).
"""
import importlib.util
import io
import json
import os
import socket
from pathlib import Path
import threading

import pytest

TOKEN = "test-token"
MANIFEST = json.loads(
    (Path(__file__).resolve().parents[2] / "shared" / "contracts" / "sandbox-agent-tools.json").read_text(encoding="utf-8")
)


LIMITS = json.loads((Path(__file__).resolve().parents[2] / "shared" / "contracts" / "limits.json").read_text(encoding="utf-8"))


def spec_with(**fields):
    """A task spec as the broker sends it: protocol version + expanded manifest tools."""
    from poutine_sandbox_agent.protocol import expand_tool_definitions

    tools = expand_tool_definitions(MANIFEST["tools"], MANIFEST.get("$defs"))
    return {"protocolVersion": 3, "maxSourceBytes": LIMITS["maxSourceBytes"], "tools": tools, **fields}

HAS_PYDANTIC_AI = importlib.util.find_spec("pydantic_ai") is not None
needs_pydantic_ai = pytest.mark.skipif(not HAS_PYDANTIC_AI, reason="pydantic-ai not installed")


class FakeBridgeServer:
    """Line-framed JSON-RPC peer on one end of a socketpair, scripted per method.

    The sidecar gets the other end as POUTINE_BRIDGE_FD, exactly like the
    broker's inherited fd 3.
    """

    def __init__(self, run_model_responses):
        self.requests = []
        self._run_model_responses = list(run_model_responses)
        self._server_end, client_end = socket.socketpair()
        self.client_fd = client_end.detach()
        self._thread = threading.Thread(target=self._serve, daemon=True)
        self._thread.start()

    @property
    def env(self):
        return {"POUTINE_BRIDGE_FD": str(self.client_fd), "POUTINE_BRIDGE_TOKEN": TOKEN}

    def _serve(self):
        with self._server_end.makefile("rwb") as stream:
            for raw in stream:
                frame = json.loads(raw.decode("utf-8"))
                self.requests.append(frame)
                stream.write((json.dumps(self._respond(frame)) + "\n").encode("utf-8"))
                stream.flush()

    def _respond(self, frame):
        request_id = frame.get("id")
        if frame.get("token") != TOKEN:
            return {"id": request_id, "ok": False, "reason": "auth", "message": "bad token"}
        method = frame.get("method")
        if method == "run_model":
            result = self._run_model_responses.pop(0)
            return {"id": request_id, "ok": True, "result": result}
        if method == "query_tasks":
            return {"id": request_id, "ok": True, "result": {"totalCount": 2, "items": [{"id": "task_a"}, {"id": "task_b"}]}}
        if method == "create_object":
            return {"id": request_id, "ok": False, "reason": "invalid", "message": "schema validation failed"}
        return {"id": request_id, "ok": True, "result": {}}

    def close(self):
        try:
            self._server_end.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self._server_end.close()
        self._thread.join(timeout=5)


def run_runner(spec, env_overrides):
    from poutine_sandbox_agent.runner import run

    stdout = io.StringIO()
    code = run(stdin=io.StringIO(json.dumps(spec)), stdout=stdout, env=env_overrides)
    events = [json.loads(line) for line in stdout.getvalue().splitlines() if line.strip()]
    return code, events


def test_invalid_task_spec_emits_error_result():
    code, events = run_runner("not-an-object", {})
    assert code == 1
    assert events[-1]["type"] == "result" and events[-1]["is_error"] is True


def test_task_spec_without_the_source_cap_is_refused():
    for bad in (None, 0, -1, "50", True):
        spec = {"prompt": "hi", "protocolVersion": 3}
        if bad is not None:
            spec["maxSourceBytes"] = bad
        code, events = run_runner(spec, {})
        assert code == 1, bad
        assert "maxSourceBytes" in events[-1]["result"], bad


def test_protocol_version_mismatch_is_refused():
    code, events = run_runner({"prompt": "hi", "protocolVersion": 1}, {})
    assert code == 1
    assert "protocol" in events[-1]["result"].lower()


def test_missing_bridge_fd_emits_error_result():
    code, events = run_runner(spec_with(prompt="hi"), {"POUTINE_BRIDGE_TOKEN": "t"})
    assert code == 1
    assert events[0] == {"type": "system", "subtype": "init", "session_id": events[0]["session_id"]}
    assert events[-1]["is_error"] is True
    assert "POUTINE_BRIDGE_FD" in events[-1]["result"]


@needs_pydantic_ai
def test_agent_run_streams_tool_use_and_result():
    server = FakeBridgeServer(run_model_responses=[
        {
            "text": "",
            "toolCalls": [{"id": "c1", "name": "query_tasks", "input": {"query": "overdue"}}],
            "usage": {"inputTokens": 11, "outputTokens": 3},
        },
        {
            "text": "You have 2 overdue tasks.",
            "toolCalls": [],
            "usage": {"inputTokens": 25, "outputTokens": 9},
        },
    ])
    try:
        code, events = run_runner(
            spec_with(prompt="What is overdue?", sessionId="agentrun_fixed"),
            server.env,
        )
    finally:
        server.close()

    assert code == 0, events
    kinds = [event["type"] for event in events]
    assert kinds[0] == "system"
    assert "assistant" in kinds  # tool_use status line
    assert "stream_event" in kinds  # text delta
    result = events[-1]
    assert result["type"] == "result" and result["subtype"] == "success"
    assert result["result"] == "You have 2 overdue tasks."
    assert result["usage"] == {"input_tokens": 36, "output_tokens": 12}
    assert result["session_id"] == "agentrun_fixed"

    tool_event = next(event for event in events if event["type"] == "assistant")
    block = tool_event["message"]["content"][0]
    assert block["name"] == "query_tasks" and block["input"] == {"query": "overdue"}

    # The bridge saw the tool round-trip with the run token on every frame.
    methods = [frame["method"] for frame in server.requests]
    assert methods.count("run_model") == 2 and "query_tasks" in methods
    assert all(frame["token"] == TOKEN for frame in server.requests)


@needs_pydantic_ai
def test_rejected_bridge_write_surfaces_to_the_model_not_as_a_crash():
    server = FakeBridgeServer(run_model_responses=[
        {
            "text": "",
            "toolCalls": [{"id": "c1", "name": "create_object", "input": {"kind": "task", "fields": {}}}],
            "usage": {"inputTokens": 5, "outputTokens": 2},
        },
        {
            "text": "The write was rejected by schema validation.",
            "toolCalls": [],
            "usage": {"inputTokens": 9, "outputTokens": 4},
        },
    ])
    try:
        code, events = run_runner(
            spec_with(prompt="Create a task"),
            server.env,
        )
    finally:
        server.close()

    assert code == 0, events
    result = events[-1]
    assert result["subtype"] == "success"
    assert "rejected" in result["result"]


@needs_pydantic_ai
def test_bad_tool_arguments_go_back_to_the_model_instead_of_ending_the_run(tmp_path, monkeypatch):
    # run_python works in ./work: keep it in a temp dir, not the repo.
    monkeypatch.chdir(tmp_path)
    # Wave 7 (nemotron-mini): a small model sent run_python {"function": ..., "arguments": {...}}
    # and another sent an unknown field; the TypeError ended the whole run with an error.
    server = FakeBridgeServer(run_model_responses=[
        {
            "text": "",
            "toolCalls": [{"id": "c1", "name": "run_python", "input": {"source": "print(1)"}}],
            "usage": {"inputTokens": 5, "outputTokens": 2},
        },
        {
            "text": "",
            "toolCalls": [{"id": "c2", "name": "run_python", "input": {"function": "run_python", "arguments": {"code": "print(6 * 7)"}}}],
            "usage": {"inputTokens": 7, "outputTokens": 3},
        },
        {
            "text": "It printed 42.",
            "toolCalls": [],
            "usage": {"inputTokens": 9, "outputTokens": 4},
        },
    ])
    try:
        code, events = run_runner(spec_with(prompt="Compute 6*7 in Python"), server.env)
    finally:
        server.close()

    assert code == 0, events
    assert events[-1]["subtype"] == "success"
    assert events[-1]["result"] == "It printed 42."
    tool_messages = [message for frame in server.requests if frame.get("method") == "run_model"
                     for message in frame["params"]["messages"] if message.get("role") == "tool"]
    # The bad call came back to the model as a retry naming the problem; the enveloped call ran.
    assert any("source" in message["content"] for message in tool_messages), tool_messages
    assert any("42" in message["content"] for message in tool_messages), tool_messages


@needs_pydantic_ai
def test_history_reaches_the_model_before_the_new_prompt():
    server = FakeBridgeServer(run_model_responses=[
        {"text": "It was 42.", "toolCalls": [], "usage": {"inputTokens": 4, "outputTokens": 3}},
    ])
    try:
        code, events = run_runner(
            spec_with(
                prompt="And what was it again?",
                history=[
                    {"role": "user", "content": "Remember the number 42."},
                    {"role": "assistant", "content": "Noted: 42."},
                ],
            ),
            server.env,
        )
    finally:
        server.close()

    assert code == 0, events
    messages = server.requests[0]["params"]["messages"]
    conversation = [(message["role"], message["content"]) for message in messages if message["role"] != "system"]
    assert conversation == [
        ("user", "Remember the number 42."),
        ("assistant", "Noted: 42."),
        ("user", "And what was it again?"),
    ]
