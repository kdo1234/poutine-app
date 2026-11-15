+++
id = "span-self-times"
phase = 23
title = "Where the time went"
pages = ["tracing"]
hints = [
  "A span's duration is end − start.",
  "Its children are the spans whose `parent` is its `id`. Subtract only those, not their children too.",
  "A span with no children keeps its whole duration.",
]
+++

From memory, write `self_times(spans)`. Each span is a dict with `id`, `parent` (the enclosing span's id, or `None`), `start` and `end` in milliseconds. Return one number per span, in the same order: its self time, how long it ran minus the time spent in its direct children. The largest self time shows where a slow request really waited.

```python
def self_times(spans):
    # Return a list of milliseconds, one per span.
    pass
```
```python solution
def self_times(spans):
    out = []
    for s in spans:
        kids = [c for c in spans if c["parent"] == s["id"]]
        out.append((s["end"] - s["start"]) - sum(c["end"] - c["start"] for c in kids))
    return out
```
```python test
import aws_ops as ops
spans = ops.traced_support_bot()          # invoke_agent > chat, execute_tool, chat
got = self_times(spans)
assert got is not None, "return one self time per span"
assert list(got) == [0, 600, 250, 600], f"600 + 250 + 600 = 1,450 ms of children: the agent itself adds 0; got {got}"

def span(i, parent, start, end):
    return {"id": i, "name": f"s{i}", "parent": parent, "start": start, "end": end}
nested = [span(1, None, 0, 1000), span(2, 1, 100, 700), span(3, 2, 200, 500), span(4, 1, 800, 900)]
got = list(self_times(nested))
assert got == [300, 300, 300, 100], \
    f"subtract only DIRECT children: the root loses 600 + 100, not the grandchild's 300 too; got {got}"
assert list(self_times([span(7, None, 5, 45)])) == [40], "a span with no children keeps its whole duration"
```
