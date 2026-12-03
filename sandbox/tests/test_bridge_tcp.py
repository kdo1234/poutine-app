"""The Windows bridge is one loopback TCP connection. The fd path stays for Mac."""

import socket

import pytest

from poutine_sandbox_agent.bridge import BridgeClient
from poutine_sandbox_agent.protocol import BridgeError


def test_bridge_client_connects_to_loopback_when_a_port_is_set(monkeypatch):
    host = ".".join(("127", "0", "0", "1"))
    server = socket.socket()
    server.bind((host, 0))
    server.listen(1)
    port = server.getsockname()[1]
    monkeypatch.setenv("POUTINE_BRIDGE_PORT", str(port))
    monkeypatch.setenv("POUTINE_BRIDGE_HOST", host)
    client = BridgeClient(None, "token")
    conn, addr = server.accept()
    assert addr[0] == host
    client.close()
    conn.close()
    server.close()


def test_bridge_client_still_requires_the_fd_without_a_port(monkeypatch):
    monkeypatch.delenv("POUTINE_BRIDGE_PORT", raising=False)
    with pytest.raises(BridgeError, match="POUTINE_BRIDGE_FD"):
        BridgeClient(None, "token")
