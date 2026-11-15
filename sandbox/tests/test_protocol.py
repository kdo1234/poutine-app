import json

import pytest

from poutine_sandbox_agent.protocol import (
    BridgeError,
    bridge_request,
    encode_event,
    event_init,
    event_result,
    event_text_delta,
    event_tool_use,
    parse_bridge_response,
)


def test_event_shapes_match_claude_cli_stream_json():
    init = event_init("s1")
    assert init == {"type": "system", "subtype": "init", "session_id": "s1"}

    delta = event_text_delta("s1", "hello")
    assert delta["type"] == "stream_event"
    assert delta["event"]["delta"] == {"type": "text_delta", "text": "hello"}

    tool = event_tool_use("s1", "query_tasks", {"query": "overdue"})
    block = tool["message"]["content"][0]
    assert block == {"type": "tool_use", "name": "query_tasks", "input": {"query": "overdue"}}

    ok = event_result("s1", "done", 10, 20)
    assert ok["subtype"] == "success" and ok["is_error"] is False
    assert ok["usage"] == {"input_tokens": 10, "output_tokens": 20}

    err = event_result("s1", "boom", is_error=True)
    assert err["subtype"] == "error" and err["is_error"] is True and err["result"] == "boom"


def test_encode_event_is_single_jsonl_line():
    line = encode_event(event_text_delta("s", "a\nb"))
    assert line.endswith("\n") and line.count("\n") == 1
    assert json.loads(line)["event"]["delta"]["text"] == "a\nb"


def test_bridge_request_frame_carries_token_and_params():
    frame = json.loads(bridge_request(3, "secret", "query_day", {"date": "2026-07-06"}))
    assert frame == {"id": 3, "token": "secret", "method": "query_day", "params": {"date": "2026-07-06"}}


def test_parse_bridge_response_success_and_error():
    request_id, result = parse_bridge_response('{"id":7,"ok":true,"result":{"items":[]}}')
    assert request_id == 7 and result == {"items": []}

    with pytest.raises(BridgeError) as excinfo:
        parse_bridge_response('{"id":8,"ok":false,"reason":"quota","message":"denied"}')
    assert "denied" in str(excinfo.value)
    assert excinfo.value.code == "quota"

    with pytest.raises(BridgeError):
        parse_bridge_response('{"ok":true}')
