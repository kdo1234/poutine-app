+++
slug = "rag-evals"
tier = "core"
review = "draft"
code = ["rag-evals"]

why = "A wrong RAG answer has two suspects, the search and the model; grading each half says which to fix."
key_points = ["Retrieval: recall@k, MRR and nDCG against labelled chunks", "Generation: split the answer into claims; check each against retrieved text", "Low recall: fix search. Good recall, unfaithful: fix prompt or model"]

[pretest]
question = "Search put the right chunk in the prompt, but the answer adds a made-up refund time. Is search to blame?"
answer = "No: search did its job; the answer isn't faithful to the text."

[mistake]
wrong = "If the bot's final answer is wrong, the retriever needs fixing."
right = "Grade each half. If the right chunk was retrieved, the prompt or model strayed from it; fix that instead."

[paper]
title = "RAGAs: Automated Evaluation of Retrieval Augmented Generation"
authors = ["Shahul Es", "Jithin James", "Luis Espinosa-Anke", "Steven Schockaert"]
venue = "EACL 2024 System Demonstrations"
year = 2024
arxiv = "2309.15217"
doi = ""
url = ""

# Four test questions, each half graded on its own.
[viz]
primitive = "matrix"
[viz.params]
showValues = true
data = [[1.0, 1.0], [0.5, 1.0], [1.0, 0.5], [0.0, 0.0]]
rowLabels = ["refund policy", "money back after 6 weeks", "gift cards", "tracking"]
colLabels = ["retrieval: recall@3", "generation: faithfulness"]
caption = "Low recall: fix retrieval first. Full recall but unfaithful (gift cards): fix the prompt or model."

[[cards]]
id = "name-faithfulness-measure-rag-answer"
type = "name"
front = "What does faithfulness measure in a RAG answer?"
back = "The share of the answer's claims that the retrieved text supports."

[[cards]]
id = "predict-recall-5-1-0"
type = "predict"
front = "Recall@5 is 1.0 but faithfulness is 0.4. Which half do you fix?"
back = "Generation: the right text was there; the prompt or model strayed."

[[cards]]
id = "code-write-ndcg-ranked-grades"
type = "code"
front = "Write `ndcg(ranked, grades)`: DCG of this order over DCG of the best order."
back = "Sum grade ÷ log₂(rank + 1) for both orders; divide; 0 if the best is 0."
exercise = "ndcg"

[[explainers]]
title = "Evaluation Measures in Information Retrieval"
by = "Pinecone (James Briggs)"
url = "https://www.pinecone.io/learn/offline-evaluation/"
kind = "article"
note = "Recall@K, MRR and NDCG@K worked through on small ranked lists, with code."

[[explainers]]
title = "Faithfulness"
by = "Ragas"
url = "https://docs.ragas.io/en/stable/concepts/metrics/available_metrics/faithfulness/"
kind = "docs"
note = "How Ragas splits an answer into claims and checks each against the retrieved context."
+++

## In one sentence
RAG evals grade the two halves apart: did retrieval find the right chunks, and does the answer stick to them?

## Picture it
A researcher fetches pages; a writer reports from them. Check the pages, then that the report says only what they say. Breaks down where: the checkers are code or a model.

## How it works
Retrieval, against labelled chunks: recall@k is the share of relevant chunks in the top k. MRR (mean reciprocal rank) averages 1 ÷ the first relevant rank over questions. nDCG (normalized discounted cumulative gain; Järvelin & Kekäläinen 2002) uses graded labels: divide each grade by log₂(rank + 1), add up, divide by the best order's total.

Generation: faithfulness splits the answer into claims and checks each against the retrieved text; answer relevance asks if it addresses the question. Ragas (Es et al. 2023) has both, plus context precision and recall (October 2026).

Low recall: fix search, chunking or the reranker. Good recall, unfaithful answer: fix the prompt or model.

## Worked example
"What's the refund policy?" ranks: shipping (grade 0), receipt (1), 30-day rule (2), warranty (0).
Recall@1 = 0 of 2; recall@3 = 2 of 2 = 1. Reciprocal rank = 1 ÷ 2 = 0.5.
DCG = 0 + 1 ÷ 1.585 + 2 ÷ 2 + 0 = 1.631. Best order 2, 1, 0, 0: 2 ÷ 1 + 1 ÷ 1.585 = 2.631. nDCG = 0.62.
Answer: "Refunds are accepted within 30 days. You need a receipt. Refunds reach your card within 5 days."
The 30-day chunk backs the first two claims, not the third: faithfulness 2 ÷ 3 = 0.67.

```python check
import math
import app_evals as ae
rel = ["refund-30d", "receipt"]
assert [ae.GRADES[c] for c in ae.RANKED] == [0, 1, 2, 0]
assert ae.recall_at_k(ae.RANKED, rel, 1) == 0 and ae.recall_at_k(ae.RANKED, rel, 3) == 1 and ae.reciprocal_rank(ae.RANKED, rel) == 0.5
assert round(math.log2(3), 3) == 1.585 and round(ae.dcg([0, 1, 2, 0]), 3) == 1.631 and round(ae.dcg([2, 1, 0, 0]), 3) == 2.631
assert round(ae.ndcg(ae.RANKED, ae.GRADES), 2) == 0.62
cs = ae.claims(ae.ANSWER)
assert len(cs) == 3 and [ae.supported(c, ae.CHUNKS["refund-30d"]) for c in cs] == [True, True, False]
assert round(ae.faithfulness(ae.ANSWER, ae.CHUNKS["refund-30d"]), 2) == 0.67
```

## The name
- **faithful**: true to the source, like a faithful translation; not necessarily true.
- **discounted**: lower ranks count less, as if the reader tires.

## Try it
```python
import app_evals as ae
rel = [c for c, g in ae.GRADES.items() if g > 0]
print("ranked:", ae.RANKED, "grades:", ae.GRADES)
for k in (1, 2, 3):
    print("recall@%d" % k, ae.recall_at_k(ae.RANKED, rel, k))
print("reciprocal rank", ae.reciprocal_rank(ae.RANKED, rel), "nDCG", round(ae.ndcg(ae.RANKED, ae.GRADES), 3))
for c in ae.claims(ae.ANSWER):
    print(ae.supported(c, ae.CHUNKS["refund-30d"]), c)
print("faithfulness", round(ae.faithfulness(ae.ANSWER, ae.CHUNKS["refund-30d"]), 2))
print([(q, ae.diagnose(r, f)) for q, r, f in ae.RAG_CASES])
# Change: put "refund-30d" first in the ranking. Predict nDCG.
```

## Break it
- Grade the answer against no text at all, `ae.faithfulness(ae.ANSWER, "")`: predict the score, and why faithfulness means little when retrieval found nothing.

## Exercises
### ndcg
Write `ndcg(ranked, grades)`: `ranked` is a list of chunk ids, `grades` maps ids to relevance (missing = 0). DCG adds `grade / math.log2(rank + 1)` with rank 1 first. Return this order's DCG divided by the DCG of all grades sorted high to low, or 0.0 if that is 0.

```python
import math

def ndcg(ranked, grades):
    ...
```
```python solution
import math

def ndcg(ranked, grades):
    dcg = lambda gs: sum(g / math.log2(i + 2) for i, g in enumerate(gs))
    best = dcg(sorted(grades.values(), reverse=True)[:len(ranked)])
    return dcg([grades.get(c, 0) for c in ranked]) / best if best else 0.0
```
```python test
grades = {"refund-30d": 2, "receipt": 1, "ship": 0, "warranty": 0}
got = ndcg(["ship", "receipt", "refund-30d", "warranty"], grades)
assert got is not None, "return a number"
assert round(got, 3) == 0.620, f"expected 0.620, got {got}"
assert ndcg(["refund-30d", "receipt", "ship", "warranty"], grades) == 1.0, "the best order scores 1"
assert round(ndcg(["refund-30d", "ship", "receipt", "warranty"], grades), 3) == 0.950
assert ndcg(["ship", "warranty"], {"ship": 0}) == 0.0, "nothing relevant: 0, not a division by zero"
assert ndcg(["new-chunk", "refund-30d"], grades) < 1.0, "an unlabelled chunk counts as grade 0"
```
