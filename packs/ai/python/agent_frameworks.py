"""
agent_frameworks.py -- Software course, steps 203-205 (PLAN.md §21): the agent loop, MCP (Model
Context Protocol), LangChain, RAG (retrieval-augmented generation) with LangChain, LangGraph and
Pydantic AI, each rebuilt small, around one support bot that answers refund questions from a
shop's own documents as a typed Answer(text, sources).

NOTHING HERE CALLS A MODEL OR THE NETWORK, AND NO FRAMEWORK IS IMPORTED. Every "model" is a
scripted fake: a plain function that reads the message list and decides, by fixed rules, to call
a tool or to answer, which is enough to show the machinery around it. The "embedding model" is a
hand-made table of 3-number word vectors. Everything else is the real idea, small: the loop that
runs tools until the model answers; JSON-RPC 2.0 messages between an MCP client and server; a
Runnable that composes with `|`; recursive character splitting, a vector store and a retriever;
a state graph with a conditional edge, checkpoints and an interrupt; a typed agent that builds
tool schemas from function signatures and sends validation errors back for a retry. Class and
method names follow the real libraries (as of September 2026) where that helps, but these are
stand-ins, not the libraries. Plain Python only: it runs the same under real PyTorch and under
minitorch (the numpy torch used in the app). Regions fenced `# <concept:ID>` ... `# </concept:ID>`
are the slices a concept page shows.

  Part 0  The shop          DOCS (three small documents), ORDERS, two tools: search_docs, get_order
  Part 1  Agent loop        call the model; run the tools it asks for; append; repeat; stop
  Part 2  MCP               a tool server answering initialize, tools/list and tools/call
  Part 3  LangChain         Runnable with `|`, a chat prompt template, a fake chat model, a parser
  Part 4  LangChain RAG     recursive character splitter, embeddings, vector store, retriever
  Part 5  LangGraph         a state graph: nodes return updates, a conditional edge, checkpoints
  Part 6  Pydantic AI       a typed agent: deps, tools from signatures, validated output, retry

    python packs/ai/python/agent_frameworks.py               # real torch
    python packs/ai/python/agent_frameworks.py --minitorch   # the numpy torch used in the app
"""

import inspect
import json
import math
import os
import re
import sys
from dataclasses import dataclass, field, fields

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()


# =====================================================================================
# Part 0 -- The shop: three documents, two orders, two tools
# =====================================================================================

DOCS = {
    "refunds.md": ("Return any item within 30 days of delivery for a full refund.\n"
                   "Refunds reach your card within 5 days.\n\n"
                   "Sale items can be exchanged, not refunded."),
    "shipping.md": "Standard delivery takes 3 to 5 days.\nExpress delivery takes 1 day.",
    "account.md": "Reset your password from the sign-in page.",
}

ORDERS = {
    "A7": {"item": "kettle", "delivered_days_ago": 12},
    "B9": {"item": "lamp", "delivered_days_ago": 45},
}

STOPWORDS = {"the", "a", "an", "is", "on", "at", "for", "of", "to", "my", "i", "can", "what",
             "s", "your", "any", "from", "get", "still", "order", "within"}


def words(text):
    """Lower-case words and numbers: "What's the refund policy?" -> what, s, the, refund, policy."""
    return re.findall(r"[a-z0-9]+", text.lower())


def content_words(text):
    return [w for w in words(text) if w not in STOPWORDS]


def search_docs(query):
    """Tool 1: the document line sharing the most words with the query (the first one on a tie),
    with its source; "refunds" matches "refund". A stand-in for real search (the Models course's
    retrieval pages)."""
    q = {w.rstrip("s") for w in content_words(query)}
    best = max(((len(q & {w.rstrip("s") for w in content_words(line)}), name, line)
                for name, text in DOCS.items() for line in text.splitlines() if line.strip()),
               key=lambda t: t[0])
    return f"[{best[1]}] {best[2]}" if best[0] > 0 else "no match"


def get_order(order_id):
    """Tool 2: one order's record, or an error the model can read."""
    order = ORDERS.get(order_id)
    return json.dumps(order) if order else f"error: no order {order_id}"


TOOLS = {"search_docs": search_docs, "get_order": get_order}


# =====================================================================================
# Part 1 -- The agent loop: model, tools, repeat (ReAct, Yao et al. 2022)
# =====================================================================================
# A message is a dict: {"role": "user" | "assistant" | "tool", ...}. An assistant message
# either has "tool_calls" (a list of {"name", "args"}) or "content" (the final answer).
# ReAct interleaves a thought ("I need the policy"), an action (a tool call) and an
# observation (the tool's result); the fake models below write their thought in "thought".

def tool_result(call, tools):
    """Run one requested tool; an unknown tool or bad arguments become text the model can read."""
    try:
        out = tools[call["name"]](**call["args"])
    except Exception as e:  # noqa: BLE001 -- the model sees the error and can try again
        out = f"error: {type(e).__name__}: {e}"
    return {"role": "tool", "name": call["name"], "content": str(out)}


def run_agent(model, tools, question, max_turns=5):
    """(final answer or None, the whole message list). None means it ran out of turns."""
    # <concept:agent-loop>
    messages = [{"role": "user", "content": question}]        # the whole state
    for _ in range(max_turns):                                 # stop 2: out of turns
        reply = model(messages); messages.append(reply)        # one model call
        if not reply.get("tool_calls"):                        # stop 1: a final answer
            return reply["content"], messages
        messages += [tool_result(c, tools) for c in reply["tool_calls"]]
    # </concept:agent-loop>
    return None, messages                                      # gave up: no answer


def _tool_outputs(messages, name):
    return [m["content"] for m in messages if m["role"] == "tool" and m["name"] == name]


def refund_model(messages):
    """A scripted fake model for "Can I get a refund on order A7?". It reads the message list
    (its only memory) and follows fixed rules, as a real model would follow its training."""
    question = messages[0]["content"]
    policy, order = _tool_outputs(messages, "search_docs"), _tool_outputs(messages, "get_order")
    if not policy:
        return {"role": "assistant", "thought": "I need the refund policy.",
                "tool_calls": [{"name": "search_docs", "args": {"query": "refund policy"}}]}
    ids = re.findall(r"\b[A-Z]\d+\b", question)
    if ids and not order:
        return {"role": "assistant", "thought": f"When was {ids[0]} delivered?",
                "tool_calls": [{"name": "get_order", "args": {"order_id": ids[0]}}]}
    days_allowed = int(re.search(r"(\d+) days", policy[0]).group(1))
    source = re.match(r"\[(.*?)\]", policy[0]).group(1)
    if not ids:
        return {"role": "assistant", "content": f"{policy[0][len(source) + 3:]} [{source}]"}
    if order[0].startswith("error"):
        return {"role": "assistant", "content": f"I can't find order {ids[0]}."}
    days = json.loads(order[0])["delivered_days_ago"]
    verdict = "Yes" if days <= days_allowed else "No"
    return {"role": "assistant",
            "content": f"{verdict}: {ids[0]} arrived {days} days ago; the limit is {days_allowed}. [{source}]"}


def stubborn_model(messages):
    """A fake model that never stops asking for the same tool: only max_turns ends the loop."""
    return {"role": "assistant", "thought": "Let me search again.",
            "tool_calls": [{"name": "search_docs", "args": {"query": "refund"}}]}


def trace(messages):
    """One line per message, ReAct style: thought and action, observation, answer."""
    lines = []
    for m in messages:
        if m["role"] == "user":
            lines.append(f"user: {m['content']}")
        elif m["role"] == "tool":
            lines.append(f"  observation: {m['content']}")
        elif m.get("tool_calls"):
            calls = ", ".join(f"{c['name']}({', '.join(f'{k}={v!r}' for k, v in c['args'].items())})"
                              for c in m["tool_calls"])
            lines.append(f"model: {m.get('thought', '')} -> {calls}")
        else:
            lines.append(f"model: {m['content']}")
    return lines


def messages_sent(messages):
    """How many messages the model was sent in total. The API is stateless, so call n re-sends
    everything before it: here 1 + 3 + 5 = 9 for three calls."""
    return sum(i for i, m in enumerate(messages) if m["role"] == "assistant")


# =====================================================================================
# Part 2 -- MCP: one plug for tools. JSON-RPC 2.0 messages between a client and a server
# =====================================================================================
# MCP (Model Context Protocol) messages are JSON-RPC 2.0: a request has "jsonrpc", "id",
# "method" and "params"; the response has the same "id" and a "result" (or an "error");
# a notification has no "id" and gets no response. Field names follow the MCP specification,
# version 2026-07-28 (the current one as of September 2026), which made the protocol stateless:
# there is no opening handshake any more (versions up to 2025-11-25 began with "initialize");
# every request carries its protocol version and the client's capabilities in params["_meta"],
# and every result says "resultType": "complete". Here the server is a Python object and the
# messages are dicts; over the stdio transport each is one line of JSON on standard in/out.

PROTOCOL_VERSION = "2026-07-28"
META = "io.modelcontextprotocol/"                  # prefix of the reserved _meta keys
INVALID_PARAMS, METHOD_NOT_FOUND, UNSUPPORTED_VERSION = -32602, -32601, -32022


class ToyMCPServer:
    """A tool server: it knows its tools; it knows nothing about models or agents."""

    def __init__(self, name, tools):
        self.name, self.tools = name, tools            # tool name -> Python function

    def describe(self, fn):
        """A tool's name, description and JSON Schema for its arguments, from its signature."""
        params = list(inspect.signature(fn).parameters)
        return {"name": fn.__name__, "description": (fn.__doc__ or "").strip().split("\n")[0],
                "inputSchema": {"type": "object", "properties": {p: {"type": "string"} for p in params},
                                "required": params}}

    def error(self, msg, code, message):
        return {"jsonrpc": "2.0", "id": msg.get("id"), "error": {"code": code, "message": message}}

    def handle(self, msg):
        """One JSON-RPC message in; a response dict out (None for a notification)."""
        if "id" not in msg:
            return None                                                 # notifications get no reply
        method, params = msg["method"], msg.get("params", {})
        meta = params.get("_meta", {})
        if f"{META}protocolVersion" not in meta or f"{META}clientCapabilities" not in meta:
            return self.error(msg, INVALID_PARAMS, "missing protocol version or client capabilities")
        if meta[f"{META}protocolVersion"] != PROTOCOL_VERSION:
            return self.error(msg, UNSUPPORTED_VERSION, "unsupported protocol version")
        if method == "tools/call" and params.get("name") not in self.tools:   # a protocol error
            return self.error(msg, INVALID_PARAMS, f"Unknown tool: {params.get('name')}")
        # <concept:mcp>
        if method == "tools/list":
            result = {"tools": [self.describe(fn) for fn in self.tools.values()], "ttlMs": 300000, "cacheScope": "public"}
        elif method == "tools/call":
            text = tool_result({"name": params["name"], "args": params["arguments"]}, self.tools)["content"]
            result = {"content": [{"type": "text", "text": text}], "isError": text.startswith("error")}  # a tool error
        # </concept:mcp>
        elif method == "server/discover":
            result = {"supportedVersions": [PROTOCOL_VERSION], "capabilities": {"tools": {}},
                      "_meta": {f"{META}serverInfo": {"name": self.name, "version": "1.0.0"}},
                      "ttlMs": 3600000, "cacheScope": "public"}
        else:
            return self.error(msg, METHOD_NOT_FOUND, "Method not found")
        return {"jsonrpc": "2.0", "id": msg["id"], "result": {"resultType": "complete", **result}}


class ToyMCPClient:
    """The host (the app) makes one client per server. The client lists the server's tools and
    turns each into a plain function any agent loop can call."""

    def __init__(self, server, send=None):
        self.server, self.next_id, self.log = server, 1, []
        self.send = send or server.handle

    def request(self, method, params=None):
        meta = {f"{META}protocolVersion": PROTOCOL_VERSION, f"{META}clientCapabilities": {},
                f"{META}clientInfo": {"name": "refund-bot", "version": "1.0.0"}}
        msg = {"jsonrpc": "2.0", "id": self.next_id, "method": method, "params": {**(params or {}), "_meta": meta}}
        self.next_id += 1
        reply = self.send(msg)
        self.log += [msg, reply]
        return reply

    def discover(self):
        """Optional: ask the server who it is and which versions it speaks."""
        return self.request("server/discover")["result"]

    def tools(self):
        """name -> function that sends tools/call and returns the result's text."""
        listed = self.request("tools/list")["result"]["tools"]

        def caller(name):
            def call(**arguments):
                res = self.request("tools/call", {"name": name, "arguments": arguments})["result"]
                return res["content"][0]["text"]
            return call
        return {t["name"]: caller(t["name"]) for t in listed}


def stdio_line(msg):
    """The stdio transport: each message is one line of JSON (no newlines inside)."""
    return json.dumps(msg) + "\n"


def over_stdio(server):
    """A `send` that round-trips every message through its stdio text form, as a subprocess would."""
    def send(msg):
        reply = server.handle(json.loads(stdio_line(msg)))
        return None if reply is None else json.loads(stdio_line(reply))
    return send


def mcp_agent(question):
    """The agent loop from Part 1, with its tools coming from two MCP servers."""
    tools = {}
    for server in (ToyMCPServer("docs", {"search_docs": search_docs}),
                   ToyMCPServer("orders", {"get_order": get_order})):
        tools.update(ToyMCPClient(server, over_stdio(server)).tools())
    return run_agent(refund_model, tools, question)


# =====================================================================================
# Part 3 -- LangChain: runnables composed with `|`
# =====================================================================================
# In LangChain every component (prompt template, chat model, output parser, retriever) is a
# Runnable: it has invoke (one input), batch (a list) and stream (pieces as they come).
# `a | b` makes a new Runnable that feeds a's output into b. That is the LangChain Expression
# Language (LCEL). This toy has the same three methods and the same `|`.

class Runnable:
    def __init__(self, fn, name="step"):
        self.fn, self.name = fn, name

    # <concept:langchain>
    def invoke(self, x):
        return self.fn(x)

    def __or__(self, other):                      # a | b: run a, feed its output to b
        other = other if isinstance(other, Runnable) else Runnable(other)
        return Runnable(lambda x: other.invoke(self.invoke(x)), f"{self.name} | {other.name}")
    # </concept:langchain>

    def batch(self, xs):
        return [self.invoke(x) for x in xs]

    def stream(self, x):
        """A toy stream: the output's words one by one (a real model streams tokens)."""
        out = self.invoke(x)
        yield from (out.split(" ") if isinstance(out, str) else [out])


def chat_prompt(messages):
    """Like ChatPromptTemplate.from_messages([("system", ...), ("user", "{question}")]):
    a Runnable that fills the {placeholders} from a dict and returns role-tagged messages."""
    def fill(values):
        missing = [k for _, t in messages for k in re.findall(r"{(\w+)}", t) if k not in values]
        if missing:
            raise KeyError(f"missing variables {missing}")
        return [{"role": role, "content": text.format(**values)} for role, text in messages]
    return Runnable(fill, "prompt")


def fake_chat_model(reply_fn):
    """A chat model Runnable: messages in, an assistant message out. `reply_fn` scripts it."""
    return Runnable(lambda msgs: {"role": "assistant", "content": reply_fn(msgs)}, "model")


def json_answer_reply(msgs):
    """Scripted: answers in JSON with the first retrieved sentence and its source, if the prompt
    has one, and "I don't know." otherwise, as the system message tells it."""
    context = re.search(r"\[(.*?)\] ([^\n]*)", msgs[0]["content"])
    if not context:
        return json.dumps({"text": "I don't know.", "sources": []})
    return json.dumps({"text": context.group(2), "sources": [context.group(1)]})


@dataclass
class Answer:
    """The course's typed answer: what to say, and which documents say it."""
    text: str
    sources: list


str_parser = Runnable(lambda msg: msg["content"], "parser")      # like StrOutputParser


def structured_parser(cls):
    """Like with_structured_output(cls): the reply's JSON becomes a cls, or raises ValueError."""
    def parse(msg):
        data = json.loads(msg["content"])
        errors = validate(cls, data)
        if errors:
            raise ValueError("; ".join(errors))
        return cls(**data)
    return Runnable(parse, "parser")


def refund_chain():
    prompt = chat_prompt([("system", "Answer from this context only, as JSON: {context}"),
                          ("user", "{question}")])
    return prompt | fake_chat_model(json_answer_reply) | structured_parser(Answer)


# =====================================================================================
# Part 4 -- RAG with LangChain: load, split, embed, store, retrieve
# =====================================================================================

@dataclass
class Document:
    """Like langchain_core.documents.Document: text plus metadata (here, its source)."""
    page_content: str
    metadata: dict = field(default_factory=dict)


def load_docs():
    """The document loader: every file becomes one Document."""
    return [Document(text, {"source": name}) for name, text in DOCS.items()]


SEPARATORS = ["\n\n", "\n", " ", ""]       # paragraphs, then lines, then words, then characters


def _pieces(text, sep):
    """Cut at `sep`, keeping it on the front of the next piece (LangChain's keep_separator):
    "a b c" -> ["a", " b", " c"]. With no separator, single characters."""
    if not sep:
        return list(text)
    parts = text.split(sep)
    return [p for p in [parts[0]] + [sep + q for q in parts[1:]] if p]


def _merge(pieces, size, overlap):
    """Glue pieces back into chunks of at most `size` characters (kept separators count), each
    new chunk starting with the last pieces of the previous one, up to `overlap` characters."""
    chunks, current = [], []
    for p in pieces:
        if current and len("".join(current + [p])) > size:
            chunks.append("".join(current))
            while current and (len("".join(current)) > overlap or len("".join(current + [p])) > size):
                current.pop(0)
        current.append(p)
    if current:
        chunks.append("".join(current))
    return [c.strip() for c in chunks if c.strip()]


def split_text(text, chunk_size, chunk_overlap=0, separators=SEPARATORS):
    """Recursive character splitting: cut at the biggest separator the text contains; any piece
    still too long is cut again with the next separator; then merge small pieces up to size.
    Follows LangChain's RecursiveCharacterTextSplitter (keep_separator=True, strip_whitespace)."""
    chunks, small = [], []
    sep = next(s for s in separators if s == "" or s in text)       # biggest boundary present
    rest = separators[separators.index(sep) + 1:]                    # the smaller ones
    # <concept:langchain-rag>
    for piece in _pieces(text, sep):
        if len(piece) < chunk_size:
            small.append(piece)
        else:                                                        # too long: split finer
            chunks += _merge(small, chunk_size, chunk_overlap) + split_text(piece, chunk_size, chunk_overlap, rest)
            small = []
    # </concept:langchain-rag>
    return chunks + _merge(small, chunk_size, chunk_overlap)


def split_documents(docs, chunk_size, chunk_overlap=0):
    """Each chunk keeps its document's metadata, so the answer can cite the source."""
    return [Document(c, dict(d.metadata)) for d in docs for c in split_text(d.page_content, chunk_size, chunk_overlap)]


# A hand-made embedding model: 3 meanings (money back, delivery, account). A real one learns
# about 1,000 dimensions; the idea, one vector per text compared by cosine, is the same.
MEANINGS = ["refund", "delivery", "account"]
WORD_VECTORS = {
    **{w: [1.0, 0.0, 0.0] for w in ["refund", "refunds", "return", "returns", "money", "card"]},
    **{w: [0.0, 1.0, 0.0] for w in ["delivery", "shipping", "express", "standard", "arrive"]},
    **{w: [0.0, 0.0, 1.0] for w in ["password", "account", "sign", "reset", "login"]},
}


def embed_query(text):
    """Sum of the known words' vectors, scaled to length 1 (zero if no word is known)."""
    v = [sum(col) for col in zip(*([WORD_VECTORS.get(w, [0.0] * 3) for w in words(text)] or [[0.0] * 3]))]
    n = math.sqrt(sum(x * x for x in v))
    return [x / n for x in v] if n else v


def cosine(a, b):
    return sum(x * y for x, y in zip(a, b))       # both have length 1 (or are zero)


class InMemoryVectorStore:
    """Stores (vector, document) pairs; similarity_search scores every one (fine for a few
    thousand; big stores use an index such as HNSW, from the vector-indexes page)."""

    def __init__(self, embed):
        self.embed, self.items = embed, []

    def add_documents(self, docs):
        self.items += [(self.embed(d.page_content), d) for d in docs]

    def similarity_search_with_score(self, query, k=4):
        q = self.embed(query)
        scored = [(d, round(cosine(q, v), 4)) for v, d in self.items]
        return sorted(scored, key=lambda t: -t[1])[:k]

    def similarity_search(self, query, k=4):
        return [d for d, _ in self.similarity_search_with_score(query, k)]

    def as_retriever(self, k=4):
        """A retriever is a Runnable: a question in, a list of Documents out."""
        return Runnable(lambda q: self.similarity_search(q, k), "retriever")


def format_docs(docs):
    return "\n".join(f"[{d.metadata['source']}] {d.page_content}" for d in docs)


def build_store(chunk_size=120, chunk_overlap=0):
    store = InMemoryVectorStore(embed_query)
    store.add_documents(split_documents(load_docs(), chunk_size, chunk_overlap))
    return store


def rag_chain(store, k=1):
    """question -> {"context", "question"} -> prompt -> model -> Answer."""
    retriever = store.as_retriever(k)
    gather = Runnable(lambda q: {"context": format_docs(retriever.invoke(q)), "question": q}, "retrieve")
    return gather | refund_chain()


# =====================================================================================
# Part 5 -- LangGraph: nodes over a shared state, edges, checkpoints, interrupts
# =====================================================================================
# A node is a function: state in, a dict of updates out. Keys listed in `append` add to the
# old value (like Annotated[list, operator.add]); other keys are replaced. An edge names the
# next node; a conditional edge is a function of the state that returns it. After every node
# the graph saves a checkpoint (the state and the next node) under a thread id, so a run can
# pause, be inspected and resume. A node calls interrupt(question) to wait for a person: the
# run stops; resuming re-runs that node from its start, and interrupt returns the answer.

START, END = "__start__", "__end__"


class Interrupt(Exception):
    """Raised by interrupt() to pause the run; carries the question for the person."""


_RESUME = []                 # the value passed to the resuming invoke, until interrupt() takes it


def interrupt(question):
    """Pause here and ask a person; on resume, return their answer."""
    if _RESUME:
        return _RESUME.pop()
    raise Interrupt(question)


class StateGraph:
    def __init__(self, append=()):
        self.nodes, self.edges, self.append = {}, {}, set(append)

    def add_node(self, name, fn):
        self.nodes[name] = fn

    def add_edge(self, a, b):
        self.edges[a] = lambda state: b

    def add_conditional_edges(self, a, route):
        self.edges[a] = route

    def compile(self, checkpointer=None):
        return CompiledGraph(self, {} if checkpointer is None else checkpointer)


class CompiledGraph:
    def __init__(self, graph, checkpointer):
        self.g, self.saved = graph, checkpointer        # thread id -> list of (next node, state)

    def apply(self, state, update):
        """Merge a node's update: append to the `append` keys, replace the rest."""
        return {**state, **{k: state.get(k, []) + v if k in self.g.append else v for k, v in update.items()}}

    def invoke(self, state, thread_id="1", resume=None):
        """Run from START; or, with `resume`, from the thread's last checkpoint."""
        if resume is None:
            node = self.g.edges[START](state)
        else:
            node, state = self.saved[thread_id][-1]
            _RESUME[:] = [resume]
        # <concept:langgraph>
        while node != END:
            update, question = self.run_node(node, state)     # a node returns only what changed
            if question is not None: return {**state, "__interrupt__": question}   # paused
            state = self.apply(state, update)
            node = self.g.edges[node](state)                  # a plain or conditional edge
            self.saved.setdefault(thread_id, []).append((node, state))   # checkpoint
        # </concept:langgraph>
        _RESUME.clear()
        return state

    def run_node(self, node, state):
        """(update, None), or (None, the question) if the node called interrupt()."""
        try:
            return self.g.nodes[node](state), None
        except Interrupt as ask:
            return None, str(ask)

    def get_state(self, thread_id="1"):
        """(next node, state) at the thread's last checkpoint."""
        return self.saved[thread_id][-1]


def model_node(state):
    """Calls the fake model on the messages so far; returns the new message only."""
    return {"messages": [refund_model(state["messages"])]}


def tools_node(state):
    """Runs every tool the last message asked for."""
    return {"messages": [tool_result(c, TOOLS) for c in state["messages"][-1]["tool_calls"]]}


def approve_node(state):
    """Human in the loop: the answer waits for a person's yes before it goes out."""
    return {"approved": interrupt("Send this answer?") == "yes"}


def route_after_model(state):
    """The conditional edge: tools if the model asked for any, otherwise approval."""
    return "tools" if state["messages"][-1].get("tool_calls") else "approve"


def refund_graph(checkpointer=None):
    g = StateGraph(append=["messages"])
    g.add_node("model", model_node)
    g.add_node("tools", tools_node)
    g.add_node("approve", approve_node)
    g.add_edge(START, "model")
    g.add_conditional_edges("model", route_after_model)
    g.add_edge("tools", "model")
    g.add_edge("approve", END)
    return g.compile(checkpointer)


def path_taken(saved, thread_id="1"):
    """The nodes run, in order: the first one, then the next node named at each checkpoint."""
    return ["model"] + [node for node, _ in saved[thread_id] if node != END]


# =====================================================================================
# Part 6 -- Pydantic AI: a typed agent
# =====================================================================================
# Agent(model, deps_type=..., output_type=..., instructions=...). Tools are functions whose
# first parameter is the run context (ctx.deps holds the dependencies, e.g. the customer's
# orders); every other parameter becomes the tool's JSON schema. The final answer must
# validate as output_type; if it doesn't, the errors go back to the model for another try.

JSON_TYPES = {str: "string", int: "integer", float: "number", bool: "boolean", list: "array", dict: "object"}


def validate(cls, data):
    """A tiny stand-in for Pydantic: missing fields and wrong types, as messages."""
    if not isinstance(data, dict):
        return [f"expected an object, got {type(data).__name__}"]
    errors = []
    for f in fields(cls):
        if f.name not in data:
            errors.append(f"{f.name}: field required")
        elif not isinstance(data[f.name], f.type if isinstance(f.type, type) else object):
            errors.append(f"{f.name}: expected {JSON_TYPES.get(f.type, f.type)}")
    return errors


@dataclass
class RunContext:
    deps: object
    retry: int = 0


@dataclass
class RunResult:
    output: object
    messages: list


class Agent:
    def __init__(self, model, output_type=str, deps_type=type(None), instructions="", retries=1):
        self.model, self.output_type, self.deps_type = model, output_type, deps_type
        self.instructions, self.retries, self.tools = instructions, retries, {}

    def tool(self, fn):
        """Decorator: register fn(ctx, ...) as a tool; its signature gives the schema."""
        self.tools[fn.__name__] = fn
        return fn

    def tool_schema(self, fn):
        params = list(inspect.signature(fn).parameters.values())[1:]      # skip ctx
        return {"name": fn.__name__, "description": (fn.__doc__ or "").strip(),
                "parameters": {"type": "object", "required": [p.name for p in params if p.default is p.empty],
                               "properties": {p.name: {"type": JSON_TYPES.get(p.annotation, "string")} for p in params}}}

    def call_tool(self, ctx, call):
        return {"role": "tool", "name": call["name"], "content": str(self.tools[call["name"]](ctx, **call["args"]))}

    def run_sync(self, prompt, deps=None, max_turns=8):
        ctx = RunContext(deps)
        messages = [{"role": "system", "content": self.instructions}, {"role": "user", "content": prompt}]
        schemas = [self.tool_schema(f) for f in self.tools.values()]
        for _ in range(max_turns):
            reply = self.model(messages, schemas); messages.append(reply)
            # <concept:pydantic-ai>
            if reply.get("tool_calls"):
                messages += [self.call_tool(ctx, c) for c in reply["tool_calls"]]   # tools get ctx
                continue
            errors = validate(self.output_type, reply["output"])        # a typed answer?
            if not errors: return RunResult(self.output_type(**reply["output"]), messages)
            messages.append({"role": "retry", "content": "; ".join(errors)})   # send errors back
            # </concept:pydantic-ai>
            ctx.retry += 1
            if ctx.retry > self.retries:
                raise ValueError(f"output failed validation after {self.retries} retries: {errors}")
        raise RuntimeError("out of turns")


@dataclass
class Customer:
    """The dependencies: who is asking, and their orders (a real app passes a database handle)."""
    name: str
    orders: dict


def typed_refund_model(messages, tools):
    """Scripted fake model, like Pydantic AI's FunctionModel: it gets the messages and the tool
    schemas. It forgets `sources` the first time it answers, then fixes it after the error."""
    seen = [m for m in messages if m["role"] == "tool"]
    if not seen:
        return {"role": "assistant", "tool_calls": [{"name": tools[0]["name"], "args": {"order_id": "A7"}}]}
    if seen[0]["content"].startswith("error"):
        return {"role": "assistant", "output": {"text": "I can't find that order.", "sources": []}}
    days = json.loads(seen[0]["content"])["delivered_days_ago"]
    text = f"Yes: A7 arrived {days} days ago, within 30 days."
    if messages[-1]["role"] != "retry":
        return {"role": "assistant", "output": {"text": text}}                  # missing sources
    return {"role": "assistant", "output": {"text": text, "sources": ["refunds.md"]}}


def refund_agent(model=typed_refund_model, retries=1):
    agent = Agent(model, output_type=Answer, deps_type=Customer,
                  instructions="Answer refund questions from the policy. Cite sources.", retries=retries)

    @agent.tool
    def order_age(ctx: RunContext, order_id: str) -> str:
        """Days since this customer's order was delivered."""
        order = ctx.deps.orders.get(order_id)
        return json.dumps(order) if order else f"error: {ctx.deps.name} has no order {order_id}"

    return agent


if __name__ == "__main__":
    answer, msgs = run_agent(refund_model, TOOLS, "Can I get a refund on order A7?")
    print("\n".join(trace(msgs)))
    print("MCP:", mcp_agent("Can I get a refund on order B9?")[0])
    print("chain:", rag_chain(build_store()).invoke("What's the refund policy?"))
    graph = refund_graph()
    print("graph paused at:", graph.invoke({"messages": [{"role": "user", "content": "Refund on A7?"}]})["__interrupt__"])
    print("typed:", refund_agent().run_sync("Can I get a refund on A7?", deps=Customer("Ana", ORDERS)).output)
