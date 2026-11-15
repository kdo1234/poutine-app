+++
slug = "reranking"
tier = "core"
review = "checked"
code = ["reranking"]

why = "Fast search ranks by topic; a closer read of the top few puts the passage that answers first."
key_points = ["First stage: cheap search returns about 50–100 candidates", "A cross-encoder reads query and passage together: one score", "Too slow for everything: rerank the candidates, keep a few"]

[pretest]
question = "Why not score every passage in the collection with your most accurate model?"
answer = "Too slow: it must read every passage again for each new query."

[mistake]
wrong = "Reranking finds good passages the first search missed."
right = "It only reorders the candidates it's handed; a passage the first stage dropped never comes back."

[paper]
title = "Passage Re-ranking with BERT"
authors = ["Rodrigo Nogueira", "Kyunghyun Cho"]
venue = "arXiv preprint"
year = 2019
arxiv = "1901.04085"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
rowLabels = ["d4 Ana works at Acme in Oslo", "d5 Acme makes the RX7 robot vacuum", "d6 the RX7 vacuum cleans rugs"]
colLabels = ["first stage: cosine", "cross-encoder: P(relevant)"]
data = [[1.0, 0.27], [1.0, 0.88], [0.71, 0.5]]
caption = "\"which company makes the robot vacuum?\": the first stage ties d4 and d5; reading query and passage together puts d5 first."

[[cards]]
id = "why-can-t-cross-encoder"
type = "why"
front = "Why can't a cross-encoder's scores be computed ahead of time, like embeddings?"
back = "Each score reads query and passage together, and queries aren't known in advance."

[[cards]]
id = "predict-first-stage-returns-100"
type = "predict"
front = "The first stage returns 100 candidates and you keep 3. How many cross-encoder runs per query?"
back = "100: one per candidate, each reading the query and passage together."

[[cards]]
id = "code-write-rerank-query-candidates"
type = "code"
front = "Write `rerank(query, candidates, score, keep)`: the `keep` best candidates by `score(query, passage)`."
exercise = "rerank-top"
back = "`sorted(candidates, key=lambda p: -score(query, p))[:keep]`: one score per candidate."

[[explainers]]
title = "Rerankers and Two-Stage Retrieval"
by = "Pinecone"
url = "https://www.pinecone.io/learn/series/rag/rerankers/"
kind = "article"
note = "Diagrams contrast bi-encoder vectors with a cross-encoder reading query and document together."

[[explainers]]
title = "Retrieve & Re-Rank"
by = "Sentence Transformers (SBERT) docs"
url = "https://sbert.net/examples/sentence_transformer/applications/retrieve_rerank/README.html"
kind = "docs"
note = "Bi-encoder retrieves, cross-encoder reranks: pipeline figure and working code."
+++

## In one sentence
Reranking re-scores the first search's top candidates with a slower, more accurate model that reads the query and each passage together.

## Picture it
A hiring shortlist: a quick scan of CVs picks 50, then interviews pick 3. Breaks down where: an interviewer can ask about someone off the list; a reranker never sees what the first stage dropped.

## How it works
The first stage, embedding or keyword search, returns 50–100 candidates in milliseconds, using vectors or an index built before any question arrived.

A cross-encoder reads the query and one passage as a single input, "[query] [SEP] [passage]" ([SEP] is a separator token), so every word can attend to every word of the other. A one-logit classification head turns its last vector into P(relevant). Nogueira and Cho (2019) fine-tuned BERT this way.

It's more accurate, but can't run ahead of time: one full model run per (query, passage) pair. So it scores only the candidates, and you keep the top 3–5.

## Worked example
"which company makes the robot vacuum?": the first stage ties d4 "Ana works at Acme in Oslo" and d5 "Acme makes the RX7 robot vacuum" at 1.0, both company talk.
Our toy cross-encoder reads both texts: exact = the share of the question's words (company, makes, robot, vacuum) found in the passage; meaning = how close, on average, each of those words comes in meaning to some passage word: 1 here, all company words.
Its head: logit = 4 × exact + 2 × meaning − 3, then sigmoid.
d4: exact 0 ÷ 4 = 0, logit −1, P = 0.27. d5: exact 3 ÷ 4 = 0.75, logit 3 + 2 − 3 = 2, P = 0.88.
d6 "the RX7 vacuum cleans rugs", 0.71 at first: exact 1 ÷ 4 = 0.25, logit 0, P = 0.5. New order: d5, d6, d4.

```python check
import math
import retrieval as rt
q = "which company makes the robot vacuum"
s = rt.dense_scores(q).tolist()
assert rt.dense_search(q, 3) == [4, 5, 6] and round(s[4], 2) == round(s[5], 2) == 1.0 and round(s[6], 2) == 0.71
assert rt.content_words(q) == ["company", "makes", "robot", "vacuum"] and rt.HEAD_W == [4.0, 2.0] and rt.HEAD_B == -3.0
assert [rt.rerank_features(q, rt.DOCS[d]) for d in (4, 5, 6)] == [[0.0, 1.0], [0.75, 1.0], [0.25, 1.0]]
sig = lambda z: 1 / (1 + math.exp(-z))
assert 4 * 0.75 + 2 * 1 - 3 == 2 and round(sig(-1), 2) == 0.27 and round(sig(2), 2) == 0.88 and sig(0) == 0.5
assert [round(rt.cross_encoder(q, rt.DOCS[d]), 2) for d in (4, 5, 6)] == [0.27, 0.88, 0.5]
assert rt.rerank(q, [4, 5, 6], keep=3) == [5, 6, 4]
```

## The name
- **rerank**: rank again, a second pass over the first list.
- **cross-encoder**: query and passage are encoded across each other, in one input.

## Try it
```python
import retrieval as rt
q = "which company makes the robot vacuum"
first = rt.dense_search(q, 3)                     # fast first stage, by embedding
print("first stage:", [(rt.DOCS[d], round(rt.dense_scores(q)[d].item(), 2)) for d in first])
for d in first:                                   # one cross-encoder run per candidate
    print(rt.rerank_features(q, rt.DOCS[d]), round(rt.cross_encoder(q, rt.DOCS[d]), 2), rt.DOCS[d])
print("reranked:", [rt.DOCS[d] for d in rt.rerank(q, first, keep=2)])
# Change: rt.HEAD_W[0] = 0.0, so exact words count for nothing. Predict the order.
```

## Break it
- Rerank only the first stage's top 1 for this question: predict what `rt.rerank(q, first[:1], keep=1)` returns, and why no reranker can fix it.

## Exercises
### rerank-top
Write `rerank(query, candidates, score, keep)`: `candidates` is a list of passages from a first stage, and `score(query, passage)` returns a relevance number. Return the `keep` best candidates, best first. Call `score` once per candidate: it's the slow part.

```python
def rerank(query, candidates, score, keep):
    ...
```
```python solution
def rerank(query, candidates, score, keep):
    return sorted(candidates, key=lambda p: -score(query, p))[:keep]
```
```python test
calls = []
def score(query, passage):
    calls.append(passage)
    return len(set(query.split()) & set(passage.split()))   # shared words
cands = ["Ana works at Acme", "Acme makes the RX7 robot vacuum", "the RX7 vacuum cleans rugs", "the moon"]
got = rerank("which company makes the robot vacuum", cands, score, 2)
assert got is not None, "return a list of passages"
assert list(got) == ["Acme makes the RX7 robot vacuum", "the RX7 vacuum cleans rugs"], f"best first: got {got}"
assert len(calls) == len(cands), f"score each candidate exactly once ({len(cands)} calls), got {len(calls)}"
assert rerank("q", ["a"], score, 3) == ["a"], "keep more than you have: return them all"
```
