+++
id = "ring-all-reduce"
phase = 12
title = "Ring all-reduce"
pages = ["collectives"]
hints = [
  "Cut each GPU's list into N chunks. Every step, GPU g sends one chunk to GPU (g + 1) mod N only.",
  "Reduce-scatter, N − 1 steps: at step s, GPU g sends chunk (g − s) mod N; the receiver adds it to its copy.",
  "All-gather, N − 1 more steps: GPU g sends chunk (g + 1 − s) mod N; the receiver replaces its copy.",
]
+++

From memory, write `ring_all_reduce(data)`: `data[g]` is GPU g's list of numbers, all the same length, a multiple of N (the number of GPUs). Every GPU must end with the elementwise sum of all the lists, and each GPU may only send to its right-hand neighbour in a ring. Return `(result, sent)`: the lists each GPU ends with, and how many numbers each GPU sent.

```python
def ring_all_reduce(data):
    # data: N lists. Return (result: N lists, sent: N counts).
    pass
```
```python solution
def ring_all_reduce(data):
    N, size = len(data), len(data[0]) // len(data)
    bufs = [[list(d[c * size:(c + 1) * size]) for c in range(N)] for d in data]
    sent = [0] * N
    for phase in ("reduce-scatter", "all-gather"):
        for step in range(N - 1):
            outgoing = []
            for g in range(N):
                c = (g - step) % N if phase == "reduce-scatter" else (g + 1 - step) % N
                outgoing.append(((g + 1) % N, c, list(bufs[g][c])))
                sent[g] += size
            for to, c, piece in outgoing:
                if phase == "reduce-scatter":
                    bufs[to][c] = [a + b for a, b in zip(bufs[to][c], piece)]
                else:
                    bufs[to][c] = piece
    return [[x for c in b for x in c] for b in bufs], sent
```
```python test
data = [[1, 2, 3, 4], [10, 20, 30, 40], [100, 200, 300, 400], [0, 0, 0, 1]]
out = ring_all_reduce(data)
assert out is not None, "return (result, sent)"
result, sent = out
assert result == [[111, 222, 333, 445]] * 4, f"every GPU ends with the sum; got {result}"
assert list(sent) == [6] * 4, \
    f"each GPU sends 2 x (N - 1) chunks of 1 number: 6, the same for all (no GPU gathers everything); got {sent}"
assert data[0] == [1, 2, 3, 4], "don't change the input lists"
big = [[g * 100 + i for i in range(12)] for g in range(3)]
result, sent = ring_all_reduce(big)
assert result == [[sum(col) for col in zip(*big)]] * 3
assert list(sent) == [2 * (3 - 1) * 12 // 3] * 3, "N = 3, 12 numbers: 2 x 2 x 12 / 3 = 16 each"
result, sent = ring_all_reduce([[5, 6]])
assert result == [[5, 6]] and list(sent) == [0], "one GPU: nothing to send"
```
