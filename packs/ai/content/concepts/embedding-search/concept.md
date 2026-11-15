+++
slug = "embedding-search"
tier = "core"
review = "checked"
code = ["embedding-search"]

why = "Searching \"kitten on a carpet\" should find \"the cat sat on the mat\", though they share only \"on\"."
key_points = ["An embedding model turns each passage into one vector", "Score passages by cosine: dot product of length-1 vectors", "Passages are embedded once, ahead of time; queries at search time"]

[pretest]
question = "\"kitten on a carpet\" shares only \"on\" with \"the cat sat on the mat\". Can a search still find it?"
answer = "Yes, by meaning: their embeddings point the same way."

[mistake]
wrong = "Embedding search finds the passages that contain the query's words."
right = "It compares meanings, not words: \"kitten on a carpet\" finds \"the cat sat on the mat\". A rare name can slip past it."

[paper]
title = "Dense Passage Retrieval for Open-Domain Question Answering"
authors = ["Vladimir Karpukhin", "Barlas Oğuz", "Sewon Min", "Patrick Lewis", "Ledell Wu", "Sergey Edunov", "Danqi Chen", "Wen-tau Yih"]
venue = "EMNLP 2020"
year = 2020
arxiv = "2004.04906"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
rowLabels = ["QUERY: kitten on a carpet", "the cat sat on the mat", "a kitten sleeps on the rug", "the dog chased the cat", "Miso is a cat owned by Ana", "Ana works at Acme in Oslo", "Acme makes the RX7 robot vacuum", "the RX7 vacuum cleans rugs", "Ana lives in Oslo", "the moon orbits the earth"]
colLabels = ["animal", "home", "company", "space"]
data = [[0.71, 0.71, 0.0, 0.0], [0.71, 0.71, 0.0, 0.0], [0.45, 0.89, 0.0, 0.0], [1.0, 0.0, 0.0, 0.0], [1.0, 0.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0], [0.0, 0.0, 1.0, 0.0], [0.0, 0.71, 0.71, 0.0], [0.0, 0.0, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0]]
caption = "Each row is a passage's length-1 embedding in our toy model. Its score is its dot product with the query row: cat-mat 1.0, kitten-rug 0.95, moon 0."

[[cards]]
id = "predict-double-every-number-passage"
type = "predict"
front = "You double every number in a passage's embedding. Does its cosine score change?"
back = "No: vectors are scaled to length 1 first, so only direction counts."

[[cards]]
id = "why-can-bi-encoder-search"
type = "why"
front = "Why can a bi-encoder search millions of passages quickly?"
back = "Passages are embedded once, ahead of time; each search embeds only the query."

[[cards]]
id = "code-implement-cosine-top-k"
type = "code"
front = "Implement `cosine_top_k(q, docs, k)`: the indices of the k passages most similar to the query."
exercise = "cosine-top-k"
back = "Scale `q` and each row of `docs` to length 1, then `torch.topk(docs @ q, k).indices`."

[[explainers]]
title = "Embeddings: What they are and why they matter"
by = "Simon Willison"
url = "https://simonwillison.net/2023/Oct/23/embeddings/"
kind = "article"
note = "Friendly talk write-up: related-content search on his blog, cosine similarity, hands-on tools."

[[explainers]]
title = "Semantic Search"
by = "Sentence Transformers (SBERT) docs"
url = "https://sbert.net/examples/sentence_transformer/applications/semantic-search/README.html"
kind = "docs"
note = "Short code to embed a corpus and fetch top-k; explains symmetric versus asymmetric search."
+++

## In one sentence
Embedding search turns the query and every passage into vectors and returns the passages pointing most the same way: meaning, not words.

## Picture it
A library shelved by topic: go where your question would sit; take the nearest books. Breaks down where: shelves run in hundreds of directions; an unknown name lands on the wrong shelf.

## How it works
An embedding model turns a whole passage into one vector; similar meanings point the same way, as with CLIP. Keep passages short: one mixing topics points between them, matching none well. Scaled to length 1, two vectors' dot product is their cosine similarity: 1 for the same direction, 0 for unrelated.

Search: embed the query, score every passage by dot product, keep the top k. Brute force is exact but compares the query with all N.

A bi-encoder embeds query and passages separately, so passages are embedded once, ahead of time. Dense Passage Retrieval (2020) trained one for question answering.

## Worked example
Our toy model has 4 meanings: animal, home, company, space. "kitten on a carpet" = kitten [1, 0, 0, 0] + carpet [0, 1, 0, 0] = [1, 1, 0, 0]; words it doesn't know (on, a, the, sat) add nothing.
Its length is the square root of 1 × 1 + 1 × 1: 1.41. Divide: q = [0.71, 0.71, 0, 0].
"the cat sat on the mat" is also [0.71, 0.71, 0, 0]: 0.71 × 0.71 + 0.71 × 0.71 = 1.0.
"a kitten sleeps on the rug" = [1, 2, 0, 0] ÷ 2.24 = [0.45, 0.89, 0, 0]: 0.71 × 0.45 + 0.71 × 0.89 = 0.95.
"the dog chased the cat" [1, 0, 0, 0] scores 0.71; "the moon orbits the earth" [0, 0, 0, 1] scores 0. Top hit: the mat.

```python check
import math
import retrieval as rt
assert round(math.sqrt(2), 2) == 1.41 and round(1 / math.sqrt(2), 2) == 0.71
assert [round(x, 2) for x in rt.embed("kitten on a carpet").tolist()] == [0.71, 0.71, 0.0, 0.0]
assert round(0.71 * 0.71 + 0.71 * 0.71, 1) == 1.0 and round(math.sqrt(5), 2) == 2.24
assert [round(x, 2) for x in rt.DOC_VECTORS[1].tolist()] == [0.45, 0.89, 0.0, 0.0] and round(0.71 * 0.45 + 0.71 * 0.89, 2) == 0.95
s = [round(x, 2) for x in rt.dense_scores("kitten on a carpet").tolist()]
assert s[0] == 1.0 and s[1] == 0.95 and s[2] == 0.71 and s[8] == 0.0 and rt.dense_search("kitten on a carpet", 1) == [0]
```

## The name
- **cosine similarity**: the cosine of the angle between two arrows.
- **dense**: every number counts, unlike a mostly-zero keyword list.
- **bi-encoder**: query and passage are encoded separately.

## Try it
```python
import retrieval as rt
print(rt.DOC_VECTORS.shape)                     # (9, 4): every passage embedded ahead of time
for query in ["kitten on a carpet", "what circles our planet", "a pet on a rug"]:
    scores = rt.dense_scores(query)             # one cosine per passage
    best = rt.top_k(scores.tolist(), 2)
    print(query, "->", [(rt.DOCS[d], round(scores[d].item(), 2)) for d in best])
# "planet" is in no passage, yet the moon wins. Change: "rug" to "sofa", a word
# our toy model lacks. Predict the new top two.
```

## Break it
- Search "who owns Miso": predict every score, and why a name the model never learned defeats embedding search.

## Exercises
### cosine-top-k
Write `cosine_top_k(q, docs, k)`: `q` is a query vector (D,), `docs` holds one passage vector per row (N, D), neither scaled yet. Return the indices of the k rows with the highest cosine similarity to `q`, best first, as a list.

```python
def cosine_top_k(q, docs, k):
    ...
```
```python solution
def cosine_top_k(q, docs, k):
    q = q / (q * q).sum().sqrt()
    docs = docs / (docs * docs).sum(dim=-1, keepdim=True).sqrt()
    return torch.topk(docs @ q, k).indices.tolist()
```
```python test
docs = torch.tensor([[10.0, 0.0], [0.6, 0.8], [0.0, 1.0]])
q = torch.tensor([0.6, 0.8])
got = cosine_top_k(q, docs, 2)
assert got is not None, "return a list of indices"
# cosines 0.6, 1.0, 0.8; the raw dot products (6, 1, 0.8) would wrongly put the long row 0 first
assert list(got) == [1, 2], f"scale every vector to length 1 first: expected [1, 2], got {got}"
assert list(cosine_top_k(torch.tensor([3.0, 4.0]), docs, 3)) == [1, 2, 0], "the query's length must not matter either"
assert list(cosine_top_k(torch.tensor([1.0, 0.0]), docs, 1)) == [0]
```
