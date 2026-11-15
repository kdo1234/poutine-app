+++
slug = "langgraph"
tier = "core"
review = "checked"
code = ["langgraph"]

# Checked 2026-09-26 against docs.langchain.com/oss/python/langgraph: Graph API overview (State as a
# TypedDict, reducers via Annotated[list, add], nodes "receive state ... return updated state",
# `from langgraph.graph import START, END`, add_node / add_edge / add_conditional_edges / compile),
# Quickstart (add_conditional_edges("llm_call", should_continue, ["tool_node", END])), Checkpointers ("a
# snapshot of graph state at each super-step, organized into threads"; `from langgraph.checkpoint.memory
# import InMemorySaver`; config {"configurable": {"thread_id": ...}}; get_state(config).next), Interrupts
# (`from langgraph.types import interrupt, Command`; result["__interrupt__"]; resume with
# Command(resume=...); "The node restarts from the beginning"; "a checkpointer is required").
# PyPI langgraph 1.2.12 (21 Sep 2026); first release 8 Jan 2024; 1.0 October 2025. The Real code's graph
# shape was run offline with langgraph 1.2.12 (interrupt, get_state().next == ('approve',), resume).
why = "Agents that must pause for a person, survive a restart or branch need saved state; LangGraph provides it."
key_points = ["Nodes take the state and return only their updates", "Conditional edges choose the next node from the state", "A checkpointer saves state after each step, so runs pause and resume"]

[pretest]
question = "An agent waits a day for a manager's approval, and the server restarts. How can it continue?"
answer = "From its last saved checkpoint, found by its thread id."

[mistake]
wrong = "A LangGraph node returns the whole new state."
right = "A node returns only what changed. The graph merges it in: a key with a reducer, like messages, is appended to; others are replaced."

[source]
title = "LangGraph documentation: Graph API overview"
by = "LangChain"
url = "https://docs.langchain.com/oss/python/langgraph/graph-api"
year = 2026

[viz]
primitive = "graph"
[viz.params]
nodes = [{ id = "s", label = "START" }, { id = "m1", label = "model" }, { id = "t1", label = "tools" }, { id = "m2", label = "model" }, { id = "t2", label = "tools" }, { id = "m3", label = "model" }, { id = "a", label = "approve (paused)" }, { id = "e", label = "END" }]
edges = [{ from = "s", to = "m1" }, { from = "m1", to = "t1", op = "tool calls" }, { from = "t1", to = "m2" }, { from = "m2", to = "t2", op = "tool calls" }, { from = "t2", to = "m3" }, { from = "m3", to = "a", op = "no tool calls" }, { from = "a", to = "e", op = "resume: yes" }]
stepper = "forward"

[[cards]]
id = "predict-run-paused-interrupt-resumed"
type = "predict"
front = "A run paused at interrupt() is resumed. Where does it restart?"
back = "At the start of that node; interrupt() then returns the resume value."

[[cards]]
id = "name-conditional-edge-return"
type = "name"
front = "What does a conditional edge return?"
back = "The name of the next node, chosen from the current state."

[[cards]]
id = "code-write-merge-state-update"
type = "code"
front = "Write `merge(state, update, append_keys)`: apply a node's update, appending to reducer keys."
exercise = "merge-update"
back = "Copy the state; for each update key, `old + new` if it appends, else replace."

[[explainers]]
title = "Foundation: Introduction to LangGraph - Python"
by = "LangChain Academy"
url = "https://academy.langchain.com/courses/intro-to-langgraph"
kind = "course"
note = "The official free course: state, nodes, edges, memory and human-in-the-loop, with notebooks."

[[explainers]]
title = "AI Agents in LangGraph"
by = "DeepLearning.AI (Harrison Chase, Rotem Weiss)"
url = "https://www.deeplearning.ai/courses/ai-agents-in-langgraph"
kind = "course"
note = "Builds the agent loop from scratch, then as a graph with persistence and human approval."

[[explainers]]
title = "Interrupts"
by = "LangGraph docs"
url = "https://docs.langchain.com/oss/python/langgraph/interrupts"
kind = "docs"
note = "Exactly how interrupt pauses a node, what is saved, and how Command(resume=...) continues."
+++

## In one sentence
LangGraph runs an agent as a graph: nodes update a shared, typed state, edges choose the next node, and every step is saved.

## Picture it
A board game with a save button: squares are nodes, rules pick the next square, and you can stop and resume. Breaks down where: resuming replays the interrupted turn from its start.

## How it works
The **state** is a typed dict, such as `{"messages": [...], "approved": bool}`.

A **node** is a function: state in, a dict of updates out. A key with a reducer (a merge rule), like `Annotated[list, add]`, is appended to; others are replaced.

An **edge** names the next node. A **conditional edge** is a function of the state that returns it: "tools" if the model asked for any, else "approve". `compile()` makes the graph runnable.

A **checkpointer** saves the state after each step under a `thread_id`. A node can call `interrupt("Send this answer?")`: the run stops. `Command(resume="yes")` re-runs that node, and this time `interrupt` returns "yes".

## Worked example
"Can I get a refund on order A7?" starts at `model`.
model → tools → model → tools → model → approve: each finished node saves a checkpoint (5 here); the state holds 6 messages.
`approve` calls `interrupt`: the run pauses, and the last checkpoint says the next node is "approve".
Resume with "yes": `approve` runs again from its start, `interrupt` returns "yes", approved = True, next is END.
Thread "t2" (order B9) keeps its own checkpoints: resuming it with "no" leaves approved = False.

```python check
import agent_frameworks as af
saved = {}
graph = af.refund_graph(saved)
out = graph.invoke({"messages": [{"role": "user", "content": "Can I get a refund on order A7?"}]}, thread_id="t1")
assert af.path_taken(saved, "t1") == ["model", "tools", "model", "tools", "model", "approve"]
assert len(saved["t1"]) == 5 and len(out["messages"]) == 6
assert out["__interrupt__"] == "Send this answer?" and graph.get_state("t1")[0] == "approve"
done = graph.invoke({}, thread_id="t1", resume="yes")
assert done["approved"] is True and graph.get_state("t1")[0] == af.END
graph.invoke({"messages": [{"role": "user", "content": "Refund on order B9?"}]}, thread_id="t2")
assert graph.invoke({}, thread_id="t2", resume="no")["approved"] is False and graph.get_state("t1")[0] == af.END
```

## The name
- **graph**: steps (nodes) joined by arrows (edges); arrows may loop back, as the agent loop does.
- **checkpoint**: a saved copy of the state plus the next node.
- **thread**: one conversation's checkpoints, found by its `thread_id`.

## Real code
LangGraph 1.x, following its current docs. `call_model`, `run_tools` and `route` are your functions, like the toy's.

```python
from operator import add
from typing import Annotated
from typing_extensions import TypedDict
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt

class State(TypedDict):
    messages: Annotated[list, add]
    approved: bool

def approve(state: State):
    return {"approved": interrupt("Send this answer?") == "yes"}

builder = StateGraph(State)
builder.add_node("model", call_model)
builder.add_node("tools", run_tools)
builder.add_node("approve", approve)
builder.add_edge(START, "model")
builder.add_conditional_edges("model", route, ["tools", "approve"])
builder.add_edge("tools", "model")
builder.add_edge("approve", END)
graph = builder.compile(checkpointer=InMemorySaver())
config = {"configurable": {"thread_id": "t1"}}
graph.invoke({"messages": [{"role": "user", "content": "Refund on A7?"}]}, config)
graph.invoke(Command(resume="yes"), config)
```

## Try it
The graph here is a small re-implementation with a scripted fake model; it stands in for LangGraph.

```python
import agent_frameworks as af
saved = {}                                            # the checkpointer: thread id -> checkpoints
graph = af.refund_graph(saved)
out = graph.invoke({"messages": [{"role": "user", "content": "Can I get a refund on order A7?"}]}, thread_id="t1")
print("paused:", out["__interrupt__"], "| path:", af.path_taken(saved, "t1"))
print("next node:", graph.get_state("t1")[0], "| checkpoints:", len(saved["t1"]))
done = graph.invoke({}, thread_id="t1", resume="yes")
print("approved:", done["approved"], "|", done["messages"][-1]["content"])
# Change: resume="no". Predict "approved".
```

## Break it
- Run `graph.g.append.clear()` first, so `messages` is replaced instead of appended: predict what the model sees on its second call.
- Resume thread "t9", which never ran: predict the error, and what the checkpointer is for.

## Exercises
### merge-update
Write `merge(state, update, append_keys)`: return a new dict. For each key in `update`, add the new list to the old one if the key is in `append_keys` (a missing old value counts as `[]`), otherwise replace it. Keys not in `update` stay. Don't change `state`.

```python
def merge(state, update, append_keys):
    ...  # your code
```
```python solution
def merge(state, update, append_keys):
    new = dict(state)
    for key, value in update.items():
        new[key] = state.get(key, []) + value if key in append_keys else value
    return new
```
```python test
state = {"messages": ["question"], "approved": False, "turns": 1}
out = merge(state, {"messages": ["tool call"], "approved": True}, {"messages"})
assert out == {"messages": ["question", "tool call"], "approved": True, "turns": 1}

# Edge cases: the input is untouched, a new append key starts from [], an empty update changes nothing.
assert state == {"messages": ["question"], "approved": False, "turns": 1}
assert merge({}, {"messages": ["hi"]}, {"messages"}) == {"messages": ["hi"]}
assert merge(state, {}, {"messages"}) == state
assert merge(state, {"messages": ["x"]}, set())["messages"] == ["x"]
```
