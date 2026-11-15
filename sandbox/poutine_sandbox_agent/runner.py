"""Sidecar entry: JSON task spec on stdin -> agent run -> JSONL events on stdout.

Task spec (written by electron/sandboxBroker.ts):

  {
    "prompt": str,            required
    "system": str?,           optional system prompt override
    "model": {"provider": str?, "model": str?}?,  hint forwarded to run_model
    "sessionId": str?,        label for the event stream (session_id)
    "history": [{"role": "user"|"assistant", "content": str}]?,  earlier turns
    "tools": [manifest tool definitions],  shared/contracts/sandbox-agent-tools.json
    "maxSourceBytes": int,    required; the per-file source cap (shared/contracts/limits.json)
    "protocolVersion": int    must equal protocol.PROTOCOL_VERSION
  }

Bridge connection comes from the environment only:
  POUTINE_BRIDGE_FD      inherited socket fd (3 under the broker)
  POUTINE_BRIDGE_TOKEN   per-run secret

Exit codes: 0 success, 1 failure (a terminal error `result` event is always
emitted first, so the TS side never has to infer errors from exit codes).
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import uuid
from typing import Any, TextIO

from .protocol import PROTOCOL_VERSION, BridgeError, encode_event, event_init, event_result


def _make_emitter(stdout: TextIO):
    def emit(event: dict[str, Any]) -> None:
        stdout.write(encode_event(event))
        stdout.flush()
    return emit


def run(stdin: TextIO | None = None, stdout: TextIO | None = None, env: dict[str, str] | None = None) -> int:
    stdin = stdin if stdin is not None else sys.stdin
    stdout = stdout if stdout is not None else sys.stdout
    env = env if env is not None else dict(os.environ)
    emit = _make_emitter(stdout)

    try:
        spec = json.load(stdin)
    except (json.JSONDecodeError, ValueError) as error:
        emit(event_result("agentrun_invalid", f"Invalid task spec on stdin: {error}", is_error=True))
        return 1
    if not isinstance(spec, dict) or not str(spec.get("prompt") or "").strip():
        emit(event_result("agentrun_invalid", "Task spec must be a JSON object with a non-empty prompt.", is_error=True))
        return 1
    if spec.get("protocolVersion") != PROTOCOL_VERSION:
        emit(event_result(
            "agentrun_invalid",
            f"Sandbox protocol mismatch: the app speaks {spec.get('protocolVersion')!r}, this sidecar {PROTOCOL_VERSION}.",
            is_error=True,
        ))
        return 1

    max_source_bytes = spec.get("maxSourceBytes")
    if isinstance(max_source_bytes, bool) or not isinstance(max_source_bytes, int) or max_source_bytes <= 0:
        emit(event_result("agentrun_invalid", "Task spec must carry a positive integer maxSourceBytes.", is_error=True))
        return 1

    session_id = str(spec.get("sessionId") or f"agentrun_{uuid.uuid4().hex[:12]}")
    emit(event_init(session_id))

    bridge = None
    try:
        from .bridge import BridgeClient

        bridge = BridgeClient(env.get("POUTINE_BRIDGE_FD"), env.get("POUTINE_BRIDGE_TOKEN", ""))
        try:
            from .agent import run_agent
        except ImportError as error:
            raise BridgeError(
                f"pydantic-ai is not installed in the sandbox environment: {error}"
            ) from error
        output, input_tokens, output_tokens = asyncio.run(run_agent(bridge, emit, spec, session_id))
        emit(event_result(session_id, output, input_tokens, output_tokens))
        return 0
    except BaseException as error:  # noqa: BLE001 - every failure becomes a terminal event
        if isinstance(error, (KeyboardInterrupt, SystemExit)):
            message = "The sandbox agent run was interrupted."
        else:
            message = str(error) or error.__class__.__name__
        emit(event_result(session_id, message, is_error=True))
        return 1
    finally:
        if bridge is not None:
            bridge.close()
