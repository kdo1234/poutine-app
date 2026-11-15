"""Canonical sandbox agent wire protocol — THE single source of truth.

Two channels are defined here and mirrored (types only) in
`src/services/sandboxAgentProtocol.ts`:

1. stdout event stream (sidecar -> Electron main -> renderer)
   Newline-delimited JSON, intentionally the same stream-json shape the
   Claude Code CLI provider already parses (`applyCodingAgentLine` in
   `src/services/codingAgentClient.ts`), so the chat surface renders agent progress
   with existing code:

   {"type":"system","subtype":"init","session_id":s}
   {"type":"stream_event","session_id":s,
    "event":{"type":"content_block_delta","delta":{"type":"text_delta","text":t}}}
   {"type":"assistant","session_id":s,
    "message":{"content":[{"type":"tool_use","name":n,"input":{...}}]}}
   {"type":"result","subtype":"success"|"error","is_error":bool,"result":str,
    "usage":{"input_tokens":i,"output_tokens":o},"session_id":s}

2. bridge frames (sidecar <-> Electron main, over the socketpair end the
   broker hands the sandboxed process on fd 3 — POUTINE_BRIDGE_FD)
   Newline-delimited JSON, one request per line, one response per line.
   Every request carries the per-run token issued at spawn.

   request:  {"id":int,"token":str,"method":str,"params":{...}}
   response: {"id":int,"ok":true,"result":...}
             {"id":int,"ok":false,"reason":str,"message":str}

   Methods: the bridge tools of shared/contracts/sandbox-agent-tools.json
   plus the internal run_model / emit_progress (the broker allowlists
   exactly that set; see src/services/sandboxAgentTools.ts).

   run_model params:  {"messages":[{"role","content","toolCalls"?,"toolCallId"?,
                        "toolName"?}...], "tools":[{"name","description",
                        "inputSchema"}...]?, "model":{"provider"?,"model"?}?}
   run_model result:  {"text":str, "toolCalls":[{"id","name","input"}...],
                       "usage":{"inputTokens":int,"outputTokens":int}}
"""
from __future__ import annotations

import json
from typing import Any

# Sent by the broker in every task spec (SANDBOX_PROTOCOL_VERSION in
# src/services/sandboxAgentProtocol.ts); the runner refuses a mismatch.
PROTOCOL_VERSION = 3

# --- stdout event stream -----------------------------------------------------

def event_init(session_id: str) -> dict[str, Any]:
    return {"type": "system", "subtype": "init", "session_id": session_id}


def event_text_delta(session_id: str, text: str) -> dict[str, Any]:
    return {
        "type": "stream_event",
        "session_id": session_id,
        "event": {
            "type": "content_block_delta",
            "delta": {"type": "text_delta", "text": text},
        },
    }


def event_tool_use(session_id: str, name: str, tool_input: dict[str, Any] | None = None) -> dict[str, Any]:
    return {
        "type": "assistant",
        "session_id": session_id,
        "message": {"content": [{"type": "tool_use", "name": name, "input": tool_input or {}}]},
    }


def event_result(
    session_id: str,
    text: str,
    input_tokens: int = 0,
    output_tokens: int = 0,
    *,
    is_error: bool = False,
) -> dict[str, Any]:
    return {
        "type": "result",
        "subtype": "error" if is_error else "success",
        "is_error": is_error,
        "result": text,
        "usage": {"input_tokens": input_tokens, "output_tokens": output_tokens},
        "session_id": session_id,
    }


def encode_event(event: dict[str, Any]) -> str:
    """One JSONL line, newline-terminated."""
    return json.dumps(event, ensure_ascii=False, separators=(",", ":")) + "\n"


# --- bridge frames -----------------------------------------------------------

def bridge_request(request_id: int, token: str, method: str, params: dict[str, Any]) -> str:
    return json.dumps(
        {"id": request_id, "token": token, "method": method, "params": params},
        ensure_ascii=False,
        separators=(",", ":"),
    ) + "\n"


class BridgeError(RuntimeError):
    def __init__(self, message: str, code: str | None = None):
        super().__init__(message)
        self.code = code


def expand_tool_definitions(tool_defs: list[dict[str, Any]], defs: dict[str, Any] | None) -> list[dict[str, Any]]:
    """Copy tool definitions, inlining `$include` groups from the manifest `$defs`.

    The host does this before the task spec. Model-facing schemas then have
    ordinary properties, and the JSON file keeps the shared filter block once.
    """
    expanded: list[dict[str, Any]] = []
    for tool in tool_defs:
        schema = tool.get("inputSchema")
        if not isinstance(schema, dict):
            expanded.append(tool)
            continue
        properties = schema.get("properties")
        if not isinstance(properties, dict) or "$include" not in properties:
            expanded.append(tool)
            continue
        name = properties.get("$include")
        block = (defs or {}).get(name) if isinstance(name, str) else None
        if not isinstance(block, dict):
            raise BridgeError(f"Tool manifest $include {name!r} is missing.")
        merged = {key: value for key, value in properties.items() if key != "$include"}
        merged.update(block)
        expanded.append({**tool, "inputSchema": {**schema, "properties": merged}})
    return expanded


def parse_bridge_response(line: str) -> tuple[int, Any]:
    """Returns (id, result). Raises BridgeError for error responses."""
    frame = json.loads(line)
    request_id = frame.get("id")
    if not isinstance(request_id, int):
        raise BridgeError("Bridge response missing integer id.")
    if frame.get("ok") is True:
        return request_id, frame.get("result")
    reason = frame.get("reason")
    raise BridgeError(
        str(frame.get("message") or "Bridge request failed."),
        code=reason if isinstance(reason, str) else None,
    )
