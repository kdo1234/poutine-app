+++
slug = "graphrag"
tier = "core"
review = "checked"
code = ["graphrag"]

why = "\"What are the main themes?\" matches no single passage; summaries of linked groups of facts can answer it."
key_points = ["A language model extracts entities and relations from every chunk", "Communities of linked entities get summaries written ahead of time", "Local search follows edges; global search combines community summaries"]

[pretest]
question = "Which single passage should plain RAG retrieve for \"What are the main themes of these documents?\""
answer = "None fits: the answer is spread across every document."

[mistake]
wrong = "GraphRAG is simply better RAG: use it for every question."
right = "Building it costs many model calls. It helps on connected or whole-collection questions; for one specific detail, chunk RAG is cheaper and as good."

[paper]
title = "From Local to Global: A Graph RAG Approach to Query-Focused Summarization"
authors = ["Darren Edge", "Ha Trinh", "Newman Cheng", "Joshua Bradley", "Alex Chao", "Apurva Mody", "Steven Truitt", "Dasha Metropolitansky", "Robert Osazuwa Ness", "Jonathan Larson"]
venue = "arXiv preprint"
year = 2024
arxiv = "2404.16130"
doi = ""
url = ""

# Global search on our corpus: label propagation groups the 12 entities into 4 communities; each
# community's summary answers part of "what are the main themes?", and the parts are combined.
[viz]
primitive = "graph"
[[viz.params.nodes]]
id = "Ana"
label = "Ana"
[[viz.params.nodes]]
id = "Acme"
label = "Acme"
[[viz.params.nodes]]
id = "Oslo"
label = "Oslo"
[[viz.params.nodes]]
id = "RX7"
label = "RX7"
[[viz.params.nodes]]
id = "cat"
label = "cat"
[[viz.params.nodes]]
id = "mat"
label = "mat"
[[viz.params.nodes]]
id = "dog"
label = "dog"
[[viz.params.nodes]]
id = "Miso"
label = "Miso"
[[viz.params.nodes]]
id = "kitten"
label = "kitten"
[[viz.params.nodes]]
id = "rug"
label = "rug"
[[viz.params.nodes]]
id = "moon"
label = "moon"
[[viz.params.nodes]]
id = "earth"
label = "earth"
[[viz.params.nodes]]
id = "c1"
label = "1: Acme"
[[viz.params.nodes]]
id = "c2"
label = "2: cats"
[[viz.params.nodes]]
id = "c3"
label = "3: kitten"
[[viz.params.nodes]]
id = "c4"
label = "4: space"
[[viz.params.nodes]]
id = "answer"
label = "the themes"
[[viz.params.edges]]
from = "Ana"
to = "c1"
[[viz.params.edges]]
from = "Acme"
to = "c1"
[[viz.params.edges]]
from = "Oslo"
to = "c1"
[[viz.params.edges]]
from = "RX7"
to = "c1"
[[viz.params.edges]]
from = "cat"
to = "c2"
[[viz.params.edges]]
from = "mat"
to = "c2"
[[viz.params.edges]]
from = "dog"
to = "c2"
[[viz.params.edges]]
from = "Miso"
to = "c2"
[[viz.params.edges]]
from = "kitten"
to = "c3"
[[viz.params.edges]]
from = "rug"
to = "c3"
[[viz.params.edges]]
from = "moon"
to = "c4"
[[viz.params.edges]]
from = "earth"
to = "c4"
[[viz.params.edges]]
from = "c1"
to = "answer"
[[viz.params.edges]]
from = "c2"
to = "answer"
[[viz.params.edges]]
from = "c3"
to = "answer"
[[viz.params.edges]]
from = "c4"
to = "answer"

[[cards]]
id = "why-can-t-plain-chunk"
type = "why"
front = "Why can't plain chunk RAG answer \"what are the main themes?\"?"
back = "No single chunk holds the answer; it's spread over the whole collection."

[[cards]]
id = "predict-label-propagation-entity-labelled"
type = "predict"
front = "In label propagation, an entity labelled C has neighbours labelled A, A and B. What label does it take next?"
back = "A: two votes beat one each for B and C."

[[cards]]
id = "code-write-neighbourhood-adj-start"
type = "code"
front = "Write `neighbourhood(adj, start, hops)`: every entity within `hops` edges of `start`."
exercise = "hop-neighbourhood"
back = "Keep a reached set and a frontier; each hop, the frontier becomes its unreached neighbours."

[[explainers]]
title = "GraphRAG: Unlocking LLM discovery on narrative private data"
by = "Jonathan Larson, Steven Truitt (Microsoft Research)"
url = "https://www.microsoft.com/en-us/research/blog/graphrag-unlocking-llm-discovery-on-narrative-private-data/"
kind = "article"
note = "Side-by-side answers: baseline RAG fails 'top themes' questions that community summaries answer."

[[explainers]]
title = "GraphRAG documentation"
by = "Microsoft"
url = "https://microsoft.github.io/graphrag/"
kind = "docs"
note = "Official docs: indexing pipeline, Leiden communities, local versus global search."
+++

## In one sentence
GraphRAG builds a knowledge graph from the documents with a language model, summarises each community of linked entities, and answers from the graph.

## Picture it
A library with a summary card per group of shelves: for one book, go to its shelf; for the whole library, read the cards. Breaks down where: new books mean rewriting cards.

## How it works
Indexing: a language model extracts entities and relations from every chunk as triples. Community detection groups densely linked entities; GraphRAG uses the Leiden algorithm, in levels: a few broad communities, many small ones inside. A model summarises each community ahead of time.

Local search: from entities the question names, follow edges a hop or two; prompt with those facts and their chunks.

Global search, for "what are the main themes?": pick a level (broad: cheaper, small: more detailed), answer from each summary in parallel, then combine the most helpful answers. No chunk holds that answer.

Cost: many model calls to build, redone when documents change.

## Worked example
Our label propagation: 11 triples link 12 entities; each starts with its own label, and every round all take the label most common among themselves and their neighbours.
Round 1: mat sees mat and cat, one vote each; ties go to the better-connected, so cat (3 links) beats mat (1).
Round 2 pulls RX7 in with Ana; round 3 changes nothing: {cat, mat, dog, Miso}, {kitten, rug}, {Ana, Acme, Oslo, RX7}, {moon, earth}. No fact links kitten to cat.
Local, "What does Ana's employer make?": 2 hops from Ana reach Miso, Acme, Oslo, cat and RX7; their 6 facts include "Acme makes RX7".
Global, "What are the main themes?": 4 summaries, the largest "Ana works at Acme; Acme is in Oslo; Acme makes RX7; Ana lives in Oslo". Chunk search matches only "the".

```python check
import retrieval as rt
assert len(rt.TRIPLES) == 11 and len(rt.entities()) == 12
adj = rt.adjacency(rt.TRIPLES)
assert adj["mat"] == [("~sat on", "cat")] and len(adj["cat"]) == 3 and len(adj["mat"]) == 1
final = [["cat", "mat", "dog", "Miso"], ["kitten", "rug"], ["Ana", "Acme", "Oslo", "RX7"], ["moon", "earth"]]
assert rt.communities(rounds=1) != final and rt.communities(rounds=2) == final == rt.communities()
assert rt.neighbourhood(adj, "Ana", 2) == {"Ana", "Miso", "Acme", "Oslo", "cat", "RX7"}
local = rt.local_search("What does Ana's employer make?")
assert len(local) == 6 and "Acme makes RX7" in local
themes = rt.global_search()
assert len(themes) == 4 and themes[0] == "Theme 1: Ana works at Acme; Acme is in Oslo; Acme makes RX7; Ana lives in Oslo"
assert rt.dense_scores("What are the main themes?").tolist() == [0.0] * 9
assert all(rt.inverted_index(rt.DOCS)["the"][d] > 0 for d in rt.keyword_search("What are the main themes?"))
```

## The name
- **community**: entities linked more to each other than to the rest.
- **local / global**: a few entities, or the whole collection.

## Try it
```python
import retrieval as rt
for group in rt.communities():                       # label propagation over the triples
    print(group)
print(rt.local_search("What does Ana's employer make?"))   # facts within 2 hops of Ana
for theme in rt.global_search():                     # one summary per community
    print(theme)
q = "What are the main themes?"
print("chunk RAG:", [rt.DOCS[d] for d in rt.hybrid_search(q)[:2]])   # matches only "the"
# Change: add ("kitten", "is a", "cat", 1) to rt.TRIPLES. Predict the communities.
```

## Break it
- Local-search "what circles our planet": predict which entity it starts from, and why a question naming no entity makes local search guess.

## Exercises
### hop-neighbourhood
Write `neighbourhood(adj, start, hops)`: `adj` maps each entity to a list of (relation, entity) pairs, with every edge stored both ways. Return the set of entities within `hops` edges of `start`, including `start`.

```python
def neighbourhood(adj, start, hops):
    ...
```
```python solution
def neighbourhood(adj, start, hops):
    reached, frontier = {start}, [start]
    for _ in range(hops):
        frontier = [o for e in frontier for _, o in adj.get(e, []) if o not in reached]
        reached.update(frontier)
    return reached
```
```python test
adj = {"Ana": [("owns", "Miso"), ("works at", "Acme")], "Miso": [("~owns", "Ana"), ("is a", "cat")],
       "Acme": [("~works at", "Ana"), ("makes", "RX7")], "cat": [("~is a", "Miso")], "RX7": [("~makes", "Acme")],
       "moon": [("orbits", "earth")], "earth": [("~orbits", "moon")]}
got = neighbourhood(adj, "Ana", 1)
assert got is not None, "return a set"
assert set(got) == {"Ana", "Miso", "Acme"}, f"one hop from Ana: got {got}"
assert set(neighbourhood(adj, "Ana", 2)) == {"Ana", "Miso", "Acme", "cat", "RX7"}
assert set(neighbourhood(adj, "Ana", 0)) == {"Ana"}, "0 hops: just the start"
assert set(neighbourhood(adj, "Ana", 10)) == {"Ana", "Miso", "Acme", "cat", "RX7"}, "never crosses to the moon"
assert set(neighbourhood(adj, "moon", 3)) == {"moon", "earth"}, "edges back to reached entities must not loop forever"
```
