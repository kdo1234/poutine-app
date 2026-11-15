+++
slug = "vector-indexes"
tier = "core"
review = "checked"
code = ["vector-indexes"]

why = "Scoring a billion passages for every question is too slow; a neighbour graph compares a few thousand instead."
key_points = ["Each vector is a node linked to a few similar ones", "Greedy search steps to a closer neighbour until none is closer", "Sparse upper layers jump far; results are approximate, recall below 100%"]

[pretest]
question = "To find the nearest of a million vectors, must you compare the query with every one?"
answer = "No: follow links between neighbours, accepting you may miss the very nearest."

[mistake]
wrong = "A vector database always returns the true nearest passages."
right = "Its index, like HNSW, is approximate: fast, but a walk can stop at a near-best node. Recall is measured, often 95–99%."

[paper]
title = "Efficient and robust approximate nearest neighbor search using Hierarchical Navigable Small World graphs"
authors = ["Yu. A. Malkov", "D. A. Yashunin"]
venue = "arXiv 2016; IEEE Transactions on Pattern Analysis and Machine Intelligence, 2018"
year = 2016
arxiv = "1603.09320"
doi = ""
url = ""

# The greedy walk of the worked example: each column is one hop, v = the node's similarity to the
# query "kitten on a carpet". It starts at d5 and steps to the best neighbour until none is better.
[viz]
primitive = "graph"
[[viz.params.nodes]]
id = "d5"
label = "d5 start"
value = 0
[[viz.params.nodes]]
id = "d4"
label = "d4 Acme"
value = 0
[[viz.params.nodes]]
id = "d6"
label = "d6 rugs"
value = 0.5
[[viz.params.nodes]]
id = "d8"
label = "d8 moon"
value = 0
[[viz.params.nodes]]
id = "d1"
label = "d1 kitten"
value = 0.95
[[viz.params.nodes]]
id = "d0"
label = "d0 nearest"
value = 1.0
[[viz.params.nodes]]
id = "d2"
label = "d2 dog"
value = 0.71
[[viz.params.nodes]]
id = "d3"
label = "d3 Miso"
value = 0.71
[[viz.params.edges]]
from = "d5"
to = "d4"
[[viz.params.edges]]
from = "d5"
to = "d6"
[[viz.params.edges]]
from = "d6"
to = "d8"
[[viz.params.edges]]
from = "d6"
to = "d1"
[[viz.params.edges]]
from = "d1"
to = "d0"
[[viz.params.edges]]
from = "d1"
to = "d2"
[[viz.params.edges]]
from = "d0"
to = "d3"

[[cards]]
id = "predict-500-vectors-raise-candidate"
type = "predict"
front = "On 500 vectors, you raise the candidate list ef from 1 to 8. What happens to recall and comparisons?"
back = "Both rise: recall 0.42 to 0.96, comparisons 26 to 50 of 500."

[[cards]]
id = "why-hnsw-add-sparse-top"
type = "why"
front = "Why does HNSW add a sparse top layer of nodes?"
back = "Its long links cross the space in a few hops, like an express train."

[[cards]]
id = "code-write-link-new-graph"
type = "code"
front = "Write `link_new(graph, sims, i, M)`: link node i to its M most similar earlier nodes, both ways."
exercise = "link-new"
back = "`sorted(range(i), key=lambda j: -sims[i][j])[:M]`, then append j to `graph[i]` and i to `graph[j]`."

[[explainers]]
title = "Hierarchical Navigable Small Worlds (HNSW)"
by = "James Briggs, Pinecone"
url = "https://www.pinecone.io/learn/series/faiss/hnsw/"
kind = "article"
note = "Diagrams build from skip lists to small-world graphs to HNSW's layers and greedy search."

[[explainers]]
title = "Nearest Neighbor Indexes for Similarity Search"
by = "Pinecone"
url = "https://www.pinecone.io/learn/series/faiss/vector-indexes/"
kind = "article"
note = "Compares flat, LSH, HNSW and IVF indexes on speed, memory and recall."
+++

## In one sentence
A vector index links each vector to a few similar ones; search walks towards the query instead of checking all.

## Picture it
Asking directions across town: each person sends you to someone nearer. Breaks down where: you can stall at a near-looking spot when the address lies past a gap.

## How it works
Build: add vectors one by one, linking each both ways to its M most similar already in the graph. Early ones see few others, so some links reach far.

Greedy search: from an entry node, step to the neighbour closest to the query, until none is closer. Beam search keeps the ef best nodes so far, so a dead end rarely stops it.

HNSW (Hierarchical Navigable Small World, 2016) adds a sparse top layer of long links, an express train above the local one. It's approximate: recall, how often it finds the true nearest, is under 100%. IVF (inverted file) indexes instead sort vectors into clusters, then search the nearest few clusters.

## Worked example
Query "kitten on a carpet"; our 9 passages, numbered d0 to d8, each linked to 1–4 others. Start at d5 "Acme makes the RX7 robot vacuum": similarity 0.
Its neighbours: d4 scores 0; d6 "the RX7 vacuum cleans rugs" scores 0.5. Step to d6.
d6's other neighbours: d1 "a kitten sleeps on the rug" 0.95, d8 0. Step to d1.
d1's: d0 "the cat sat on the mat" 1.0, d2 0.71. Step to d0.
d0's: d1 0.95, d2 and d3 0.71, none above 1.0: stop at d0, the true nearest, after comparing 8 of 9.

```python check
import retrieval as rt
vecs, q = rt.DOC_VECTORS.tolist(), rt.embed("kitten on a carpet").tolist()
links = rt.DOC_LINKS
assert links[5] == [4, 6] and 8 in links[6] and 1 in links[6] and links[1] == [0, 2, 6] and links[0] == [1, 2, 3]
assert [round(rt.dot(vecs[d], q), 2) for d in (5, 4, 6, 1, 8, 0, 2, 3)] == [0.0, 0.0, 0.5, 0.95, 0.0, 1.0, 0.71, 0.71]
assert rt.greedy_path(links, vecs, q, 5) == [5, 6, 1, 0]
assert rt.greedy_search(links, vecs, q, 5) == (0, 8) and rt.brute_force(vecs, q) == 0
```

## The name
- **small world**: any two nodes are a few links apart.
- **navigable**: greedy steps find those short paths.
- **hierarchical**: in layers.

## Try it
```python
import retrieval as rt
idx = rt.two_layer_index(rt.random_unit_vectors(500), M=4)    # 500 random vectors, 4 numbers each
queries = rt.random_unit_vectors(50, seed=1)
print("top layer:", len(idx["top"]), "of 500 nodes")
for ef in (1, 4, 8):                                           # ef = 1 is plain greedy search
    for layers in (1, 2):
        recall, comps = rt.measure(idx, queries, ef, layers)
        print(f"ef={ef}, {layers} layer(s): recall {recall:.2f}, {comps:.0f} comparisons of 500")
# Change: M=8 in two_layer_index. Predict greedy recall and the comparisons.
```

## Break it
- Build with `M=2`: predict one-layer greedy recall, and why so few links trap the walk.

## Exercises
### link-new
Inserting a node: write `link_new(graph, sims, i, M)`. `graph` is a list of neighbour lists, one per node, and `sims[i][j]` is the similarity of nodes i and j. Link node i to its M most similar nodes among 0 … i − 1, both ways, and return `graph`.

```python
def link_new(graph, sims, i, M):
    ...
```
```python solution
def link_new(graph, sims, i, M):
    nearest = sorted(range(i), key=lambda j: -sims[i][j])[:M]
    for j in nearest:
        graph[i].append(j)
        graph[j].append(i)
    return graph
```
```python test
sims = [[1.0, 0.2, 0.9, 0.1, 0.3],
        [0.2, 1.0, 0.4, 0.8, 0.95],
        [0.9, 0.4, 1.0, 0.7, 0.5],
        [0.1, 0.8, 0.7, 1.0, 0.99],
        [0.3, 0.95, 0.5, 0.99, 1.0]]
graph = [[2], [], [0], [], []]
got = link_new(graph, sims, 3, 2)
assert got is not None, "return the graph"
assert sorted(got[3]) == [1, 2], f"node 3's two most similar EARLIER nodes are 1 (0.8) and 2 (0.7): got {got[3]}"
assert 4 not in got[3], "node 4 is not in the graph yet: link only to nodes 0 .. i-1"
assert 3 in got[1] and 3 in got[2] and got[0] == [2], "links go both ways, and only for the chosen nodes"
g = link_new([[], []], [[1.0, 0.5], [0.5, 1.0]], 1, 4)
assert g == [[1], [0]], "M larger than the graph: link to every earlier node"
```
