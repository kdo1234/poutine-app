+++
slug = "knowledge-graphs"
tier = "core"
review = "checked"
code = ["knowledge-graphs"]

why = "\"What does Ana's employer make?\" needs two facts from two documents; a graph joins them through Acme."
key_points = ["A fact is a (subject, relation, object) triple", "Entities are nodes; relations are labelled edges in adjacency lists", "Multi-hop questions follow edges, one hop per fact"]

[pretest]
question = "One note says \"Ana works at Acme\", another \"Acme makes the RX7\". What does Ana's employer make?"
answer = "The RX7: join the two facts through Acme."

[mistake]
wrong = "If every fact is in some document, embedding search will find the answer."
right = "Only if one passage holds it. Ana's employer's product needs two passages joined through Acme, and the second never mentions Ana."

[paper]
title = "Knowledge Graphs"
authors = ["Aidan Hogan", "Eva Blomqvist", "Michael Cochez", "Claudia d'Amato", "Gerard de Melo", "Claudio Gutierrez", "Sabrina Kirrane", "José Emilio Labra Gayo", "Roberto Navigli", "Sebastian Neumaier", "Axel-Cyrille Ngonga Ngomo", "Axel Polleres", "Sabbir M. Rashid", "Anisa Rula", "Lukas Schmelzeisen", "Juan Sequeda", "Steffen Staab", "Antoine Zimmermann"]
venue = "ACM Computing Surveys 54(4)"
year = 2021
arxiv = ""
doi = "10.1145/3447772"
url = ""

# Part of the graph built from our documents' triples. Each relation is drawn as its own box
# between the two entities it links, since the graph primitive doesn't label edges.
[viz]
primitive = "graph"
[[viz.params.nodes]]
id = "Ana"
label = "Ana"
[[viz.params.nodes]]
id = "r-owns"
label = "owns →"
[[viz.params.nodes]]
id = "r-works"
label = "works at →"
[[viz.params.nodes]]
id = "r-lives"
label = "lives in →"
[[viz.params.nodes]]
id = "Miso"
label = "Miso"
[[viz.params.nodes]]
id = "Acme"
label = "Acme"
[[viz.params.nodes]]
id = "r-isa"
label = "is a →"
[[viz.params.nodes]]
id = "r-makes"
label = "makes →"
[[viz.params.nodes]]
id = "r-isin"
label = "is in →"
[[viz.params.nodes]]
id = "cat"
label = "cat"
[[viz.params.nodes]]
id = "RX7"
label = "RX7"
[[viz.params.nodes]]
id = "Oslo"
label = "Oslo"
[[viz.params.edges]]
from = "Ana"
to = "r-owns"
[[viz.params.edges]]
from = "r-owns"
to = "Miso"
[[viz.params.edges]]
from = "Miso"
to = "r-isa"
[[viz.params.edges]]
from = "r-isa"
to = "cat"
[[viz.params.edges]]
from = "Ana"
to = "r-works"
[[viz.params.edges]]
from = "r-works"
to = "Acme"
[[viz.params.edges]]
from = "Acme"
to = "r-makes"
[[viz.params.edges]]
from = "r-makes"
to = "RX7"
[[viz.params.edges]]
from = "Acme"
to = "r-isin"
[[viz.params.edges]]
from = "r-isin"
to = "Oslo"
[[viz.params.edges]]
from = "Ana"
to = "r-lives"
[[viz.params.edges]]
from = "r-lives"
to = "Oslo"

[[cards]]
id = "name-triple-ana-works-acme"
type = "name"
front = "In the triple (Ana, works at, Acme), which part is the edge?"
back = "\"works at\": the relation, a labelled edge from Ana to Acme."

[[cards]]
id = "predict-miso-entity-following-edge"
type = "predict"
front = "From Miso, which entity does following the edge \"owns\" backwards reach?"
back = "Ana: the triple is (Ana, owns, Miso)."

[[cards]]
id = "code-write-hop-adj-entity"
type = "code"
front = "Write `two_hop(adj, entity, r1, r2)`: follow an r1 edge, then an r2 edge."
exercise = "two-hop"
back = "For each (r, mid) of `adj[entity]` with r == r1, collect each x of `adj[mid]` whose relation is r2."

[[explainers]]
title = "Introducing the Knowledge Graph: things, not strings"
by = "Amit Singhal, Google"
url = "https://blog.google/products-and-platforms/products/search/introducing-knowledge-graph-things-not/"
kind = "article"
note = "Classic launch post: entities, not keywords; \"Taj Mahal\" the monument versus the musician."

[[explainers]]
title = "Knowledge Graphs"
by = "Aidan Hogan et al."
url = "https://kgbook.org/"
kind = "course"
note = "Free textbook built on small example graphs: triples, queries, reasoning, and building graphs."
+++

## In one sentence
A knowledge graph stores facts as (subject, relation, object) triples: entities are nodes, relations labelled edges you follow from fact to fact.

## Picture it
A family tree: to find a cousin, go up to a grandparent, then down. Breaks down where: a family tree is complete; a graph holds only extracted facts.

## How it works
A triple is one fact: (Ana, works at, Acme). Decide first which names are one entity ("Ana", "Ana Silva") and which aren't (two different Anas): wrong merges create false paths. Store facts in an adjacency list: a dictionary from each entity to its (relation, entity) pairs. Keep each edge both ways, so "who owns Miso?" works.

A question becomes a walk, one hop per fact: "What does Ana's employer make?" follows "works at", then "makes". Breadth-first search visits everything 1 hop away, then 2, and so on: it finds shortest paths.

Embedding search over entity names finds where to start. Graphs shine at relationships and counting; passages at detail.

## Worked example
Triples from our documents include (Ana, owns, Miso), (Ana, works at, Acme), (Acme, makes, RX7), (Acme, is in, Oslo).
Adjacency list: Ana → [(owns, Miso), (works at, Acme), (lives in, Oslo)]; Acme → [(~works at, Ana), (is in, Oslo), (makes, RX7)], where "~" marks an edge stored backwards.
"What does Ana's employer make?" Hop 1: from Ana follow "works at" to Acme. Hop 2: from Acme follow "makes" to RX7.
Breadth-first from Miso to RX7: Miso, (~owns) Ana, (works at) Acme, (makes) RX7: 3 hops.
Keyword search for the question finds the three Ana documents, never "Acme makes the RX7 robot vacuum": it doesn't mention Ana.

```python check
import retrieval as rt
adj = rt.adjacency(rt.TRIPLES)
assert adj["Ana"] == [("owns", "Miso"), ("works at", "Acme"), ("lives in", "Oslo")]
assert adj["Acme"] == [("~works at", "Ana"), ("is in", "Oslo"), ("makes", "RX7")]
assert rt.follow(adj, "Ana", "works at") == ["Acme"] and rt.follow(adj, "Acme", "makes") == ["RX7"]
assert rt.two_hop(adj, "Ana", "works at", "makes") == ["RX7"]
assert rt.path(adj, "Miso", "RX7") == [("Miso", "~owns", "Ana"), ("Ana", "works at", "Acme"), ("Acme", "makes", "RX7")]
assert sorted(rt.keyword_search("What does Ana's employer make?")) == [3, 4, 7]
```

## The name
- **triple**: one fact in three parts.
- **adjacency list**: each node's list of adjacent nodes, one edge away.
- **hop**: following one edge.

## Try it
```python
import retrieval as rt
adj = rt.adjacency(rt.TRIPLES)                       # entity -> [(relation, other entity)]
print(adj["Acme"])
print(rt.two_hop(adj, "Ana", "works at", "makes"))   # what Ana's employer makes
print(rt.follow(adj, "Miso", "~owns"))               # who owns Miso: the edge walked backwards
for step in rt.path(adj, "Miso", "RX7"):             # breadth-first: fewest hops
    print(step)
print(rt.find_entity("What does Ana's employer make?"))   # where a question starts
# Change: add ("Acme", "makes", "Z9", 5) to rt.TRIPLES, then rebuild adj.
# Predict what two_hop returns.
```

## Break it
- Ask `rt.path(adj, "cat", "moon")`: predict the answer, and what it says about questions linking facts the graph never connected.

## Exercises
### two-hop
Write `two_hop(adj, entity, r1, r2)`: `adj` maps each entity to a list of (relation, entity) pairs. Return a list of every entity reached by following an `r1` edge from `entity`, then an `r2` edge.

```python
def two_hop(adj, entity, r1, r2):
    ...
```
```python solution
def two_hop(adj, entity, r1, r2):
    out = []
    for r, mid in adj.get(entity, []):
        if r == r1:
            out += [x for rel, x in adj.get(mid, []) if rel == r2]
    return out
```
```python test
adj = {"Ana": [("owns", "Miso"), ("works at", "Acme")],
       "Miso": [("is a", "cat")],
       "Acme": [("makes", "RX7"), ("makes", "Z9"), ("is in", "Oslo")]}
got = two_hop(adj, "Ana", "works at", "makes")
assert got is not None, "return a list"
assert sorted(got) == ["RX7", "Z9"], f"Ana works at Acme, which makes RX7 and Z9: got {got}"
assert two_hop(adj, "Ana", "makes", "works at") == [], "the order of the hops matters"
assert two_hop(adj, "Ana", "owns", "is a") == ["cat"]
assert two_hop(adj, "Oslo", "is in", "makes") == [], "an entity with no edges gives nothing"
assert two_hop(adj, "Acme", "is in", "makes") == [], "Oslo has no edges of its own: no crash"
```
