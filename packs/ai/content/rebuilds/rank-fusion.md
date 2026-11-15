+++
id = "rank-fusion"
phase = 8
title = "Merge two rankings"
pages = ["rag-pipeline"]
hints = [
  "Each list gives each passage 1 / (k + rank), with rank starting at 1 for the best.",
  "Add up a passage's shares over all the lists; a passage missing from a list gets nothing from it.",
  "Sort the passages by total score, highest first. Python's sort keeps ties in the order you first met them.",
]
+++

From memory, write `rrf(rankings, k=60)`. `rankings` is a list of ranked lists of passage ids, best first (say, one from BM25 and one from embedding search). Return every id that appears in any list, ordered by its reciprocal rank fusion (RRF) score: the sum, over the lists it appears in, of 1 ÷ (k + its rank there).

```python
def rrf(rankings, k=60):
    # rankings: list of lists of ids, best first. Return a list of ids, best first.
    pass
```
```python solution
def rrf(rankings, k=60):
    scores = {}
    for ranking in rankings:
        for rank, doc in enumerate(ranking, start=1):
            scores[doc] = scores.get(doc, 0.0) + 1 / (k + rank)
    return sorted(scores, key=lambda d: -scores[d])
```
```python test
got = rrf([[7, 4, 3], [4, 5, 6, 0]])
assert got is not None, "return a list of ids"
assert list(got) == [4, 7, 5, 3, 6, 0], f"4 is in both lists (1/62 + 1/61); expected [4, 7, 5, 3, 6, 0], got {got}"
assert rrf([[1, 2], [3, 2]])[0] == 2, "2nd in both lists (2/62) beats 1st in one list only (1/61)"
assert sorted(rrf([[1], [2, 3], []])) == [1, 2, 3], "every id from any list, once"
assert rrf([[1, 2], [2]], k=0) == [2, 1], "rank starts at 1: with k = 0, 2 scores 1/2 + 1/1, beating 1's 1/1"
assert rrf([]) == []
```
