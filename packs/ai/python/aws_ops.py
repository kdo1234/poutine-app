"""
aws_ops.py -- Software course, steps 206-209 (PLAN.md §21): a model-driven agent (Strands),
seeing what an agent did (tracing, Langfuse), models on AWS (Bedrock, SageMaker AI) and
running agents in production (AgentCore). All six pages reuse one support bot that answers
"What's the refund policy?" from two tiny company docs.

NOTHING HERE CALLS AWS OR THE NETWORK. Each part is a small offline stand-in for the real
library or service, written in plain Python (no torch): the "model" is a script of canned
replies, the clock is a fake one you advance by hand, and every price is an EXAMPLE price in
US dollars, not a quote. Message, tool and usage shapes follow the official docs as read on
2026-09-26 (Strands Agents, OpenTelemetry's GenAI conventions, Langfuse, the Bedrock Converse
API, AgentCore); services change often, so treat these as the shared core, not the full API.
Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

  Part 0  The support bot's docs and its one tool, search_docs
  Part 1  Strands Agents   @tool turns a function into a tool spec; the model drives the loop
  Part 2  Tracing          a context-manager tracer that builds a span tree; self time; traceparent
  Part 3  Langfuse         cost per generation and per trace; prompt labels; a 5-item experiment
  Part 4  Bedrock          a Converse request and response mapped to the OpenAI shape
  Part 5  SageMaker AI     instance-hours versus per-token cost; the break-even point
  Part 6  AgentCore        a session-isolated runtime and a short- and long-term memory store

    python packs/ai/python/aws_ops.py               # real torch (not used here)
    python packs/ai/python/aws_ops.py --minitorch   # the numpy torch used in the app
"""

import inspect
import json
import os
import re
import sys
from contextlib import contextmanager

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)


# =====================================================================================
# Part 0 -- The support bot's docs and its one tool
# =====================================================================================

DOCS = {
    "refunds.md": "Refunds are accepted within 30 days of purchase.",
    "shipping.md": "Orders ship within 2 business days.",
}


def words(text):
    return set(re.findall(r"[a-z0-9]+", text.lower()))


def best_doc(query):
    """The doc sharing the most words with the query (a stand-in for a real retriever)."""
    return max(DOCS, key=lambda name: len(words(query) & words(name + " " + DOCS[name])))


# =====================================================================================
# Part 1 -- Strands Agents: the model drives the loop
# =====================================================================================

JSON_TYPES = {str: "string", int: "integer", float: "number", bool: "boolean"}
MAX_CYCLES = 10     # the toy's safety net; in Strands the model decides when to stop


def tool(fn):
    """Like Strands' @tool: name, docstring and typed parameters become the spec the model reads."""
    params = inspect.signature(fn).parameters
    fn.tool_spec = {
        "name": fn.__name__,
        "description": inspect.getdoc(fn).splitlines()[0],
        "inputSchema": {"json": {
            "type": "object",
            "properties": {p: {"type": JSON_TYPES[params[p].annotation]} for p in params},
            "required": [p for p in params if params[p].default is inspect.Parameter.empty],
        }},
    }
    return fn


@tool
def search_docs(query: str) -> str:
    """Search the company docs and return the best passage with its file name."""
    name = best_doc(query)
    return f"{DOCS[name]} [{name}]"


def say(text):
    """A scripted model reply that answers (stop reason end_turn)."""
    return "end_turn", {"role": "assistant", "content": [{"text": text}]}


def call(name, tool_use_id="t1", **tool_input):
    """A scripted model reply that asks for a tool (stop reason tool_use)."""
    use = {"toolUseId": tool_use_id, "name": name, "input": tool_input}
    return "tool_use", {"role": "assistant", "content": [{"toolUse": use}]}


class ScriptedModel:
    """Stands in for a real model: returns its canned replies in order and logs what it was sent."""

    def __init__(self, replies):
        self.replies, self.seen = list(replies), []

    def __call__(self, system_prompt, messages, tool_specs):
        self.seen.append({"system": system_prompt, "n_messages": len(messages),
                          "tools": [s["name"] for s in tool_specs]})
        if not self.replies:
            raise RuntimeError("the script ran out of replies")
        return self.replies.pop(0)


def run_tool(tools, use):
    """Run one requested tool; a missing tool or an exception becomes an error result, not a crash."""
    fn = tools.get(use["name"])
    try:
        out, status = (fn(**use["input"]), "success") if fn else (f"unknown tool {use['name']}", "error")
    except Exception as e:  # noqa: BLE001  (the model is told what went wrong)
        out, status = f"error: {e}", "error"
    return {"toolResult": {"toolUseId": use["toolUseId"], "status": status, "content": [{"text": str(out)}]}}


def run_tools(tools, reply):
    """Every tool the reply asks for, run in order: the results go back as one user message."""
    return [run_tool(tools, b["toolUse"]) for b in reply["content"] if "toolUse" in b]


class Agent:
    """A toy Strands Agent: a model, tools and a system prompt; calling it runs the loop."""

    def __init__(self, model, tools=(), system_prompt=""):
        self.model, self.system_prompt, self.messages = model, system_prompt, []
        self.tools = {t.tool_spec["name"]: t for t in tools}
        self.specs = [t.tool_spec for t in tools]
        self.cycles = 0

    def __call__(self, prompt):
        self.messages.append({"role": "user", "content": [{"text": prompt}]})
        # <concept:strands-agents>
        for self.cycles in range(1, MAX_CYCLES + 1):   # each pass is one "cycle"
            stop, reply = self.model(self.system_prompt, self.messages, self.specs)
            self.messages.append(reply)
            if stop != "tool_use":                     # the model chose to answer
                return reply["content"][0]["text"]
            self.messages.append({"role": "user", "content": run_tools(self.tools, reply)})
        # </concept:strands-agents>
        raise RuntimeError(f"no answer after {MAX_CYCLES} cycles")


def support_bot_script():
    """What a model typically does with the refund question: search once, then answer."""
    return [call("search_docs", query="refund policy"),
            say("Refunds are accepted within 30 days of purchase. Source: refunds.md")]


def as_tool(agent, name, description):
    """'Agents as tools': wrap a whole agent so another agent can call it like a function."""
    def run(request: str) -> str:
        return agent(request)
    run.__name__, run.__doc__ = name, description
    return tool(run)


# =====================================================================================
# Part 2 -- Tracing: a span tree built with a context manager
# =====================================================================================

class FakeClock:
    """Milliseconds you advance by hand, so every span's timing is exact."""

    def __init__(self):
        self.now = 0

    def advance(self, ms):
        self.now += ms

    def __call__(self):
        return self.now


class Tracer:
    """A toy tracer: `with tracer.span(name, **attrs):` opens a span whose parent is the span
    open around it, and closes it (end time) when the block ends, even on an error."""

    def __init__(self, clock):
        self.clock, self.spans, self.open = clock, [], []

    def start(self, name, parent, attributes):
        s = {"name": name, "id": len(self.spans) + 1, "parent": parent,
             "start": self.clock(), "end": None, "attributes": dict(attributes)}
        self.spans.append(s)
        self.open.append(s)
        return s

    @contextmanager
    def span(self, name, **attributes):
        # <concept:tracing>
        parent = self.open[-1]["id"] if self.open else None     # the enclosing span, if any
        s = self.start(name, parent, attributes)                 # start time = now; now open
        try:
            yield s
        finally:
            self.open.pop(); s["end"] = self.clock()
        # </concept:tracing>


def duration(s):
    return s["end"] - s["start"]


def children(spans, span_id):
    return [s for s in spans if s["parent"] == span_id]


def self_time(spans, s):
    """Time spent in this span itself, not in its children."""
    return duration(s) - sum(duration(c) for c in children(spans, s["id"]))


def slowest(spans):
    """The span with the most self time: where the wait really was."""
    return max(spans, key=lambda s: self_time(spans, s))


def render(spans, parent=None, depth=0):
    """The span tree as indented text lines: 'name  duration ms'."""
    lines = []
    for s in children(spans, parent):
        lines.append(f"{'  ' * depth}{s['name']}  {duration(s)} ms")
        lines += render(spans, s["id"], depth + 1)
    return lines


def total(spans, attribute):
    """Sum one numeric attribute over all spans, e.g. the tokens a whole request used."""
    return sum(s["attributes"].get(attribute, 0) for s in spans)


def traced_support_bot(model_ms=(600, 600), tool_ms=250, usage=((1200, 40), (1300, 60))):
    """The support bot's one request, traced: invoke_agent > chat, execute_tool, chat. Attribute
    names follow OpenTelemetry's generative-AI semantic conventions; timings are made up."""
    clock = FakeClock()
    tracer = Tracer(clock)
    with tracer.span("invoke_agent support-bot", **{"gen_ai.operation.name": "invoke_agent",
                                                     "gen_ai.agent.name": "support-bot"}):
        for i, ms in enumerate(model_ms):
            with tracer.span("chat example-model", **{
                    "gen_ai.operation.name": "chat", "gen_ai.provider.name": "aws.bedrock",
                    "gen_ai.request.model": "example-model",
                    "gen_ai.usage.input_tokens": usage[i][0], "gen_ai.usage.output_tokens": usage[i][1]}):
                clock.advance(ms)
            if i == 0:
                with tracer.span("execute_tool search_docs", **{"gen_ai.operation.name": "execute_tool",
                                                                "gen_ai.tool.name": "search_docs"}):
                    clock.advance(tool_ms)
    return tracer.spans


def traceparent(trace_id, span_id, sampled=True):
    """The W3C `traceparent` header that carries the trace across a network call."""
    return f"00-{trace_id:032x}-{span_id:016x}-{'01' if sampled else '00'}"


def parse_traceparent(header):
    version, trace_id, span_id, flags = header.split("-")
    return int(trace_id, 16), int(span_id, 16), flags == "01"


# =====================================================================================
# Part 3 -- Langfuse: cost per trace, prompt versions, a small experiment
# =====================================================================================

# EXAMPLE prices in US dollars per million tokens -- not a quote for any real model.
EXAMPLE_PRICES = {"example-model": {"input": 3.00, "output": 15.00}}


def generation_cost(model, usage, prices=EXAMPLE_PRICES):
    """Cost of one model call from its token usage (Langfuse's usage_details: input, output)."""
    # <concept:langfuse>
    p = prices[model]
    return (usage["input"] * p["input"] + usage["output"] * p["output"]) / 1_000_000


def trace_cost(observations, prices=EXAMPLE_PRICES):
    """A trace costs the sum of its generations; spans (tools, retrieval) cost nothing here."""
    return sum(generation_cost(o["model"], o["usage"], prices) for o in observations if o["type"] == "generation")
    # </concept:langfuse>


def observations_from_spans(spans):
    """Turn the traced support bot's spans into Langfuse-style observations."""
    out = []
    for s in spans:
        a = s["attributes"]
        if a.get("gen_ai.operation.name") == "chat":
            out.append({"type": "generation", "name": s["name"], "model": a["gen_ai.request.model"],
                        "usage": {"input": a["gen_ai.usage.input_tokens"], "output": a["gen_ai.usage.output_tokens"]}})
        else:
            out.append({"type": "span", "name": s["name"]})
    return out


# Prompt management: every save is a new version; a label points at one version.
PROMPTS = {
    1: "Answer the customer's question.",
    2: "Answer the customer's question from the docs, and name the doc you used.",
}
LABELS = {"production": 1, "latest": 2}


def get_prompt(label, labels=LABELS, prompts=PROMPTS):
    version = labels[label]
    return version, prompts[version]


# A 5-item dataset: an input and the doc a good answer must cite.
DATASET = [
    {"input": "What's the refund policy?", "expected": "refunds.md"},
    {"input": "How long do refunds take to be accepted?", "expected": "refunds.md"},
    {"input": "When will my order ship?", "expected": "shipping.md"},
    {"input": "Can I return an item after 40 days?", "expected": "refunds.md"},
    {"input": "Do you ship on weekends?", "expected": "shipping.md"},
]

# What the bot answered with each prompt version: recorded outputs standing in for real model calls.
RECORDED = {
    1: ["Refunds are accepted within 30 days (refunds.md).",
        "Within 30 days of purchase.",
        "Orders ship within 2 business days (shipping.md).",
        "No, only within 30 days.",
        "We ship within 2 business days (shipping.md)."],
    2: ["Refunds are accepted within 30 days of purchase. Source: refunds.md",
        "Within 30 days of purchase. Source: refunds.md",
        "Within 2 business days. Source: shipping.md",
        "No: refunds are accepted within 30 days. Source: shipping.md",
        "Orders ship within 2 business days. Source: shipping.md"],
}


def cites_expected(output, item):
    """A custom score: 1 if the answer names the doc it should, else 0."""
    return 1.0 if item["expected"] in output else 0.0


def run_experiment(version, dataset=DATASET, recorded=RECORDED, scorer=cites_expected):
    """Score one prompt version on every dataset item; returns the list of scores."""
    return [scorer(out, item) for out, item in zip(recorded[version], dataset)]


def mean(xs):
    return sum(xs) / len(xs)


# =====================================================================================
# Part 4 -- Bedrock: the Converse shape and the OpenAI shape LiteLLM uses
# =====================================================================================

FINISH_REASONS = {"end_turn": "stop", "stop_sequence": "stop", "max_tokens": "length", "tool_use": "tool_calls"}


def converse_request_to_openai(req):
    """A Converse request (modelId, system, messages of content blocks, inferenceConfig,
    toolConfig) rewritten as an OpenAI-style chat request."""
    msgs = [{"role": "system", "content": " ".join(b["text"] for b in req.get("system", []))}] if req.get("system") else []
    msgs += [{"role": m["role"], "content": "".join(b.get("text", "") for b in m["content"])} for m in req["messages"]]
    out = {"model": req["modelId"], "messages": msgs}
    cfg = req.get("inferenceConfig", {})
    if "maxTokens" in cfg:
        out["max_tokens"] = cfg["maxTokens"]
    if "temperature" in cfg:
        out["temperature"] = cfg["temperature"]
    tools = req.get("toolConfig", {}).get("tools", [])
    if tools:
        out["tools"] = [{"type": "function", "function": {"name": t["toolSpec"]["name"],
                         "description": t["toolSpec"].get("description", ""),
                         "parameters": t["toolSpec"]["inputSchema"]["json"]}} for t in tools]
    return out


def to_openai_call(use):
    """A Converse toolUse block's inside as an OpenAI tool call: the input dict becomes a JSON string."""
    return {"id": use["toolUseId"], "type": "function",
            "function": {"name": use["name"], "arguments": json.dumps(use["input"])}}


def converse_response_to_openai(resp, model):
    """A Converse response rewritten as an OpenAI-style chat completion."""
    # <concept:bedrock>
    blocks = resp["output"]["message"]["content"]
    text = "".join(b["text"] for b in blocks if "text" in b) or None
    calls = [to_openai_call(b["toolUse"]) for b in blocks if "toolUse" in b]
    u = resp["usage"]
    usage = {"prompt_tokens": u["inputTokens"], "completion_tokens": u["outputTokens"], "total_tokens": u["totalTokens"]}
    finish = FINISH_REASONS.get(resp["stopReason"], resp["stopReason"])
    # </concept:bedrock>
    message = {"role": "assistant", "content": text}
    if calls:
        message["tool_calls"] = calls
    return {"model": model, "choices": [{"index": 0, "message": message, "finish_reason": finish}], "usage": usage}


def example_converse_response():
    """A Converse response in the documented shape: the model asks for search_docs."""
    return {
        "output": {"message": {"role": "assistant", "content": [
            {"text": "Let me check the docs."},
            {"toolUse": {"toolUseId": "tooluse_1", "name": "search_docs", "input": {"query": "refund policy"}}}]}},
        "stopReason": "tool_use",
        "usage": {"inputTokens": 412, "outputTokens": 38, "totalTokens": 450},
    }


# =====================================================================================
# Part 5 -- SageMaker AI: paying for instance-hours versus paying per token
# =====================================================================================

# EXAMPLE prices in US dollars, rounded from us-east-1 list prices read on 2026-09-26: an
# ml.g5.2xlarge (one 24 GB GPU) was about $1.52 an hour; Amazon Nova Pro on Bedrock was
# $0.80 per million input tokens and $3.20 per million output tokens. Not quotes.
EXAMPLE_GPU_HOUR = 1.50                   # one GPU instance for one hour
EXAMPLE_TOKEN_PRICES = (0.80, 3.20)      # per million input tokens, per million output tokens


# <concept:sagemaker>
def instance_cost(price_per_hour, instances, hours):
    return price_per_hour * instances * hours       # SageMaker AI bills instance time, used or not

def per_token_cost(requests, tokens_in, tokens_out, prices=EXAMPLE_TOKEN_PRICES):
    return requests * (tokens_in * prices[0] + tokens_out * prices[1]) / 1_000_000   # Bedrock bills tokens

def breakeven_requests_per_day(price_per_hour, tokens_in, tokens_out, prices=EXAMPLE_TOKEN_PRICES):
    return instance_cost(price_per_hour, 1, 24) / per_token_cost(1, tokens_in, tokens_out, prices)
# </concept:sagemaker>


def cost_curves(requests_per_day, price_per_hour=EXAMPLE_GPU_HOUR, tokens_in=1000, tokens_out=200):
    """(requests, per-token cost, endpoint cost) per day, for plotting the two lines."""
    return [(r, round(per_token_cost(r, tokens_in, tokens_out), 2), instance_cost(price_per_hour, 1, 24))
            for r in requests_per_day]


# =====================================================================================
# Part 6 -- AgentCore: session-isolated runtime and memory
# =====================================================================================

IDLE_TIMEOUT_MIN = 15      # AgentCore Runtime ends a session after 15 idle minutes (a setting)


class Runtime:
    """Toy stand-in for AgentCore Runtime. Each session id gets its own private state; the real
    service gives each session its own microVM (a small, fully separate virtual machine), and
    wipes it when the session ends. The clock counts minutes."""

    def __init__(self, handler, clock, idle_timeout=IDLE_TIMEOUT_MIN):
        self.handler, self.clock, self.idle_timeout = handler, clock, idle_timeout
        self.sessions = {}

    def invoke(self, session_id, payload):
        # <concept:agentcore>
        now = self.clock()
        s = self.sessions.get(session_id)
        if s is None or now - s["last"] > self.idle_timeout:    # new or expired: fresh sandbox
            s = self.sessions[session_id] = {"state": {}, "last": now}
        s["last"] = now
        return self.handler(payload, s["state"])                 # sees only this session's state
        # </concept:agentcore>


class Memory:
    """Toy stand-in for AgentCore Memory. Short-term: the raw turns of one session. Long-term:
    facts a strategy extracts from them, kept per user (actor) across sessions."""

    def __init__(self):
        self.events, self.records = {}, {}

    def create_event(self, actor_id, session_id, text):
        self.events.setdefault((actor_id, session_id), []).append(text)
        for fact in re.findall(r"my (\w+ is \w+)", text.lower()):       # the toy extraction strategy
            self.records.setdefault(actor_id, []).append("user's " + fact)

    def list_events(self, actor_id, session_id):
        return list(self.events.get((actor_id, session_id), []))

    def retrieve(self, actor_id, query):
        return [r for r in self.records.get(actor_id, []) if words(query) & words(r) - {"is", "user", "s"}]


def support_handler(memory=None, actor_id="ana"):
    """An agent entrypoint: remembers an order number within a session, and, if given a
    Memory, stores every turn and recalls long-term facts in later sessions."""
    def handle(payload, state):
        text = payload["prompt"]
        if memory is not None:
            memory.create_event(actor_id, payload["session"], text)
        found = re.search(r"my order is (\w+)", text.lower())
        if found:
            state["order"] = found.group(1)
            return "Noted."
        if "order" in state:
            return f"Your order is {state['order']}."
        recalled = memory.retrieve(actor_id, text) if memory is not None else []
        return f"From memory: {recalled[0]}." if recalled else "I don't know your order yet."
    return handle


if __name__ == "__main__":
    bot = Agent(ScriptedModel(support_bot_script()), tools=[search_docs], system_prompt="You are a support bot.")
    print("agent:", bot("What's the refund policy?"), f"({bot.cycles} cycles)")
    spans = traced_support_bot()
    print("\n".join(render(spans)))
    print("slowest:", slowest(spans)["name"], "| trace cost $", round(trace_cost(observations_from_spans(spans)), 5))
    print("experiment:", mean(run_experiment(1)), "->", mean(run_experiment(2)))
    print("openai shape:", converse_response_to_openai(example_converse_response(), "example-model")["choices"][0]["finish_reason"])
    print("break-even requests/day:", round(breakeven_requests_per_day(EXAMPLE_GPU_HOUR, 1000, 200)))
