+++
slug = "mcp"
tier = "core"
review = "checked"
code = ["mcp"]

# Checked 2026-09-26 against modelcontextprotocol.io: current spec 2026-07-28 (/specification/latest
# redirects there); its changelog removes the initialize handshake (every request carries
# io.modelcontextprotocol/protocolVersion and clientCapabilities in _meta), requires resultType on results
# and ttlMs/cacheScope on tools/list; unknown tool = JSON-RPC error -32602, tool failure = isError: true;
# transports stdio and Streamable HTTP. Hosts/clients/servers and tools/resources/prompts from the spec
# overview and server pages. Python SDK: PyPI "mcp" 2.2.0 (7 Sep 2026); v2 renamed FastMCP to MCPServer
# (`from mcp.server import MCPServer`, README and py.sdk.modelcontextprotocol.io/run: mcp.run() = stdio,
# mcp.run(transport="streamable-http", port=...)). Anthropic released MCP 25 Nov 2024 and donated it to
# the Linux Foundation's Agentic AI Foundation on 9 Dec 2025.
why = "Write a tool once as an MCP server, and every MCP-aware agent or app can use it."
key_points = ["A host makes one client per server; servers offer tools", "JSON-RPC messages: tools/list discovers tools, tools/call runs one", "Transports: stdio for local subprocesses, Streamable HTTP for remote servers"]

[pretest]
question = "Your support bot uses three MCP servers: docs, orders and email. How many MCP clients does it run?"
answer = "Three: one client per server."

[mistake]
wrong = "MCP replaces the model's tool calls with a new way of calling tools."
right = "The model still makes ordinary tool calls. MCP sits between your app and tool servers: it lists and runs the tools the app offers."

[source]
title = "Model Context Protocol specification, version 2026-07-28"
by = "Model Context Protocol (Agentic AI Foundation, Linux Foundation)"
url = "https://modelcontextprotocol.io/specification/2026-07-28"
year = 2026

[viz]
primitive = "graph"
[viz.params]
nodes = [{ id = "host", label = "refund bot (host)" }, { id = "c1", label = "client 1" }, { id = "c2", label = "client 2" }, { id = "s1", label = "docs server" }, { id = "s2", label = "orders server" }, { id = "t1", label = "search_docs" }, { id = "t2", label = "get_order" }]
edges = [{ from = "host", to = "c1" }, { from = "host", to = "c2" }, { from = "c1", to = "s1", op = "stdio" }, { from = "c2", to = "s2", op = "Streamable HTTP" }, { from = "s1", to = "t1", op = "tools/call" }, { from = "s2", to = "t2", op = "tools/call" }]

[[cards]]
id = "predict-tools-call-runs-but"
type = "predict"
front = "A tools/call runs, but the order doesn't exist. Is the reply a JSON-RPC error or a result?"
back = "A result with \"isError\": true, so the model can read it and recover."

[[cards]]
id = "name-mcp-side-runs-tools"
type = "name"
front = "In MCP, which side runs the tools: the client or the server?"
back = "The server. The client, inside the host app, lists and calls them."

[[cards]]
id = "code-write-call-reply-msg"
type = "code"
front = "Write `call_reply(msg, tools)`: the JSON-RPC response to one tools/call request."
exercise = "call-reply"
back = "Unknown tool: error -32602. Otherwise a result with text content and isError."

[[explainers]]
title = "Introducing the Model Context Protocol"
by = "Anthropic"
url = "https://www.anthropic.com/news/model-context-protocol"
kind = "article"
note = "The launch post: why one open standard beats a custom connector per data source."

[[explainers]]
title = "Architecture overview"
by = "Model Context Protocol docs"
url = "https://modelcontextprotocol.io/docs/learn/architecture"
kind = "docs"
note = "Hosts, clients and servers, the data and transport layers, and example messages, clearly drawn."

[[explainers]]
title = "Model Context Protocol (MCP) Course"
by = "Hugging Face (Ben Burtenshaw) with Anthropic"
url = "https://huggingface.co/learn/mcp-course/unit0/introduction"
kind = "course"
note = "Free hands-on course: build MCP servers and clients step by step."
+++

## In one sentence
MCP (Model Context Protocol) is a standard plug between an AI app and tool servers, so any agent can list and call any server's tools.

## Picture it
USB for tools: any device, any laptop. Breaks down where: an MCP server also describes each tool in words and a schema, so the model knows when to call it.

## How it works
The **host** (the AI app) makes one **client** per **server**. A server offers **tools** (functions the model may call), **resources** (data the app attaches) and **prompts** (templates a user picks).

Messages are JSON-RPC (JavaScript Object Notation remote procedure call) 2.0: a request carries an `id` and a `method`; the reply repeats the `id`. `tools/list` returns each tool's name, description and JSON Schema; `tools/call` runs one. Your agent loop offers them to the model and forwards its calls.

Transports: **stdio** (the host starts the server program itself; one message per line) or **Streamable HTTP** (one HTTP request per message, for remote servers).

## Worked example
→ `{"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {"_meta": {…"2026-07-28"…}}}`
← `{"id": 1, "result": {"resultType": "complete", "tools": [{"name": "get_order", "inputSchema": {…"required": ["order_id"]}}], …}}`
→ `{"id": 2, "method": "tools/call", "params": {"name": "get_order", "arguments": {"order_id": "A7"}, …}}`
← `{"id": 2, "result": {"content": [{"type": "text", "text": "{\"item\": \"kettle\", \"delivered_days_ago\": 12}"}], "isError": false, …}}`
`_meta` carries the version. Order "Z1": a result with `"isError": true`. Tool "refund_all", or no version: error −32602.

```python check
import agent_frameworks as af
server = af.ToyMCPServer("orders", {"get_order": af.get_order})
meta = {"io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}}
r1 = server.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {"_meta": meta}})
assert r1["id"] == 1 and r1["result"]["resultType"] == "complete"
assert r1["result"]["tools"][0]["name"] == "get_order" and r1["result"]["tools"][0]["inputSchema"]["required"] == ["order_id"]
call = lambda i, name, args: server.handle({"jsonrpc": "2.0", "id": i, "method": "tools/call", "params": {"name": name, "arguments": args, "_meta": meta}})
r2 = call(2, "get_order", {"order_id": "A7"})
assert r2["id"] == 2 and r2["result"]["content"] == [{"type": "text", "text": '{"item": "kettle", "delivered_days_ago": 12}'}] and r2["result"]["isError"] is False
assert call(3, "get_order", {"order_id": "Z1"})["result"]["isError"] is True
assert call(4, "refund_all", {})["error"] == {"code": -32602, "message": "Unknown tool: refund_all"}
assert server.handle({"jsonrpc": "2.0", "id": 5, "method": "tools/list", "params": {}})["error"]["code"] == -32602
```

## The name
- **context**: what the model reads.
- **stdio**: standard input and output, a program's text in and out.
- **2026-07-28**: the current spec version (September 2026). Each request states it; no handshake.

## Real code
A server with the official Python SDK (software development kit), version 2. Version 1 called the class `FastMCP`. The type hints and docstring become the tool's schema and description.

```python
from mcp.server import MCPServer

mcp = MCPServer("Refund docs")


@mcp.tool()
def get_order(order_id: str) -> str:
    """Look up one order: item and days since delivery."""
    return '{"item": "kettle", "delivered_days_ago": 12}'


if __name__ == "__main__":
    mcp.run()          # stdio; or mcp.run(transport="streamable-http", port=3001)
```

## Try it
The server here is a Python object that answers the same JSON-RPC messages; it stands in for a real one.

```python
import agent_frameworks as af
server = af.ToyMCPServer("orders", {"get_order": af.get_order})
client = af.ToyMCPClient(server, af.over_stdio(server))
tools = client.tools()                                   # sends tools/list
print(tools["get_order"](order_id="A7"))                 # sends tools/call
for msg in client.log:
    print(af.stdio_line(msg), end="")                    # each message: one line on the wire
print(af.mcp_agent("Can I get a refund on order B9?")[0])    # the agent loop, tools over MCP
# Change: order_id="Z1". Predict "isError".
```

## Break it
- Send a request with `"params": {}`: predict the error code, and why a stateless server needs the version on every request.
- Give both servers a tool named `search`: predict which one the agent's merged tool list keeps.

## Exercises
### call-reply
Write `call_reply(msg, tools)`. For a `tools/call` request whose tool isn't in `tools`, return a JSON-RPC error with code −32602 and message `"Unknown tool: <name>"`. Otherwise run it with the arguments and return a result: `"resultType": "complete"`, the text in `content`, and `"isError"` true only if the tool raised.

```python
def call_reply(msg, tools):
    ...  # your code
```
```python solution
def call_reply(msg, tools):
    name, args = msg["params"]["name"], msg["params"]["arguments"]
    if name not in tools:
        return {"jsonrpc": "2.0", "id": msg["id"], "error": {"code": -32602, "message": f"Unknown tool: {name}"}}
    try:
        text, failed = str(tools[name](**args)), False
    except Exception as e:
        text, failed = f"error: {e}", True
    return {"jsonrpc": "2.0", "id": msg["id"],
            "result": {"resultType": "complete", "content": [{"type": "text", "text": text}], "isError": failed}}
```
```python test
import agent_frameworks as af
tools = {"get_order": af.get_order}
msg = {"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {"name": "get_order", "arguments": {"order_id": "A7"}}}
reply = call_reply(msg, tools)
assert reply["id"] == 7 and reply["result"]["resultType"] == "complete"
assert reply["result"]["content"] == [{"type": "text", "text": af.get_order("A7")}] and reply["result"]["isError"] is False

# Edge cases: an unknown tool is a protocol error; a tool that raises is a result with isError.
bad = dict(msg, params={"name": "refund_all", "arguments": {}})
assert call_reply(bad, tools) == {"jsonrpc": "2.0", "id": 7, "error": {"code": -32602, "message": "Unknown tool: refund_all"}}
wrong_args = dict(msg, params={"name": "get_order", "arguments": {"id": "A7"}})
assert call_reply(wrong_args, tools)["result"]["isError"] is True
```
