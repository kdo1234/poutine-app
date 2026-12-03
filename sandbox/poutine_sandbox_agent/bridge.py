"""Unix-socket bridge client. All reads, writes, and model calls go here.

The sidecar has no vault path, no API keys and no network; this socket (a
socketpair end the broker hands in on fd 3) is its only window into the
workspace and the models. The Electron broker enforces the token, method allowlist,
schema validation, and write quotas on the other side.
"""
from __future__ import annotations

import os
import socket
import threading
from typing import Any

from .protocol import BridgeError, bridge_request, parse_bridge_response


class BridgeClient:
    """Request/response client over the bridge socket inherited on an fd.

    No socket timeout: long model calls are legitimate, and the run's wall
    time limit (enforced outside the sandbox) bounds everything. A lock keeps
    frames whole if pydantic-ai ever runs tools concurrently.
    """

    def __init__(self, fd: str | int | None, token: str):
        if not token:
            raise BridgeError("POUTINE_BRIDGE_TOKEN is not set; the sandbox bridge is required.")
        self._token = token
        self._next_id = 0
        self._lock = threading.Lock()
        port = os.environ.get("POUTINE_BRIDGE_PORT", "").strip()
        if port:
            host = os.environ.get("POUTINE_BRIDGE_HOST", "").strip()
            if not host:
                raise BridgeError("POUTINE_BRIDGE_HOST is not set; the sandbox bridge is required.")
            try:
                self._socket = socket.create_connection((host, int(port)))
            except (OSError, ValueError) as error:
                raise BridgeError(f"Unable to open the sandbox bridge at {host}:{port}: {error}") from error
        else:
            if fd is None or str(fd).strip() == "":
                raise BridgeError("POUTINE_BRIDGE_FD is not set; the sandbox bridge is required.")
            try:
                self._socket = socket.socket(fileno=int(fd))
            except (OSError, ValueError) as error:
                raise BridgeError(f"Unable to open the sandbox bridge (fd {fd}): {error}") from error
        self._socket.settimeout(None)
        self._reader = self._socket.makefile("r", encoding="utf-8", newline="\n")
        self._writer = self._socket.makefile("w", encoding="utf-8", newline="\n")

    def request(self, method: str, params: dict[str, Any] | None = None) -> Any:
        with self._lock:
            self._next_id += 1
            request_id = self._next_id
            self._writer.write(bridge_request(request_id, self._token, method, params or {}))
            self._writer.flush()
            line = self._reader.readline()
            if not line:
                raise BridgeError("The sandbox bridge closed the connection.")
            response_id, result = parse_bridge_response(line)
            if response_id != request_id:
                # Responses are serialized per connection; a mismatched id is a
                # protocol violation, not something to silently skip.
                raise BridgeError(f"Bridge response id mismatch (expected {request_id}, got {response_id}).")
            return result

    def close(self) -> None:
        for closer in (self._reader.close, self._writer.close, self._socket.close):
            try:
                closer()
            except OSError:  # best-effort: closing an end that is already gone
                pass
