+++
id = "greedy-walk"
phase = 8
title = "Walk a neighbour graph"
pages = ["vector-indexes"]
hints = [
  "Score a node by the dot product of its vector with the query: higher is closer.",
  "Stand at `entry`. Find the neighbour with the highest score.",
  "If it beats where you stand, move there and repeat; otherwise stop and return where you stand.",
]
+++

From memory, write `greedy_search(graph, vectors, query, entry)`, the walk at the heart of a vector index. `graph[i]` lists the neighbours of node i, `vectors` is an (N, D) tensor of length-1 vectors and `query` a (D,) tensor. Start at `entry`; step to whichever neighbour is most similar to the query (largest dot product) while that beats the current node. Return the node where you stop.

```python
def greedy_search(graph, vectors, query, entry):
    # graph: list of neighbour lists; vectors: (N, D); query: (D,). Return a node index.
    pass
```
```python solution
def greedy_search(graph, vectors, query, entry):
    score = lambda n: (vectors[n] * query).sum().item()
    here = entry
    while True:
        best = max(graph[here], key=score)
        if score(best) <= score(here):
            return here
        here = best
```
```python test
# Our 9 passages on 4 meanings, a hand-made neighbour graph, and the query "kitten on a carpet".
r = 0.5 ** 0.5
vectors = torch.tensor([[r, r, 0, 0], [0.4472, 0.8944, 0, 0], [1.0, 0, 0, 0], [1.0, 0, 0, 0], [0, 0, 1.0, 0],
                        [0, 0, 1.0, 0], [0, r, r, 0], [0, 0, 0, 0.0], [0, 0, 0, 1.0]])
graph = [[1, 2, 3], [0, 2, 6], [0, 1, 3], [0, 2, 4, 7], [3, 5, 7], [4, 6], [1, 5, 8], [3, 4], [6]]
query = torch.tensor([r, r, 0, 0])
got = greedy_search(graph, vectors, query, 5)
assert got is not None, "return the node where the walk stops"
assert got == 0, f"5 -> 6 -> 1 -> 0, then no neighbour of 0 is closer: expected 0, got {got}"
assert greedy_search(graph, vectors, query, 0) == 0, "starting at the best node: stay"
# The walk is approximate: from node 6 the only neighbour is further from the query, so it stops
# at 6 although node 3 is the true nearest.
pts = torch.tensor([[1.0, 0], [0.8, 0.6], [0.6, 0.8], [0, 1.0], [-0.6, 0.8], [0.9, -0.44], [-1.0, 0.1], [-0.9, -0.4]])
links = [[1, 5], [0, 2], [1, 3], [2, 4], [3], [0], [7], [6]]
up = torch.tensor([0, 1.0])
assert greedy_search(links, pts, up, 5) == 3, "5 -> 0 -> 1 -> 2 -> 3, then both neighbours of 3 score lower"
assert greedy_search(links, pts, up, 6) == 6, "a dead end: stop when no neighbour is closer"
```
