+++
id = "windows-to-examples"
phase = 1
title = "One window, many examples"
pages = ["next-token-prediction", "training-batches"]
hints = [
  "`y` is `x` shifted one token later, so `y[t]` is the token that comes right after `x[t]`.",
  "Example t sees the tokens up to and including position t: `x[:t + 1]`. Its answer is `y[t]`.",
  "A window of T tokens holds T examples, from 1 token of context up to all T.",
]
+++

From memory, write `windows_to_examples(x, y)`. `x` is one training window of token ids and `y` is its target row: the same window shifted one token later. Return every (context, next token) example the window holds, as a list of `(list of ids, id)` pairs, shortest context first.

```python
def windows_to_examples(x, y):
    # x, y: lists of token ids, the same length. Return [(context, next_id), ...].
    pass
```
```python solution
def windows_to_examples(x, y):
    return [(x[:t + 1], y[t]) for t in range(len(x))]
```
```python test
def pairs(x, y):
    got = windows_to_examples(x, y)
    assert got is not None, "return a list of (context, next id) pairs"
    return [(list(c), int(n)) for c, n in got]

got = pairs([1, 2, 3, 0], [2, 3, 0, 4])        # "cat sat on the" -> "sat on the mat"
assert len(got) == 4, f"a window of 4 tokens holds 4 examples; got {len(got)}"
assert got[0] == ([1], 2), f"the first example is cat -> sat: ([1], 2); got {got[0]}"
assert got == [([1], 2), ([1, 2], 3), ([1, 2, 3], 0), ([1, 2, 3, 0], 4)], f"got {got}"
# "the cat sat on the mat" = [0, 1, 2, 3, 0, 4]: after "the cat sat on the" comes "mat".
ids = [0, 1, 2, 3, 0, 4]
got = pairs(ids[:-1], ids[1:])
assert got[-1] == ([0, 1, 2, 3, 0], 4), f"the last example is 'the cat sat on the' -> mat; got {got[-1]}"
assert [n for _, n in got] == [1, 2, 3, 0, 4], "each answer is y[t], the next token"
assert pairs([5], [9]) == [([5], 9)], "a 1-token window holds exactly one example"
assert [n for _, n in pairs([3, 3, 3], [5, 6, 7])] == [5, 6, 7], "take each answer from y, not from x"
```
