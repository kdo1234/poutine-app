+++
slug = "matryoshka-embeddings"
tier = "core"
review = "draft"
code = ["matryoshka-embeddings"]

why = "Cutting embeddings from 3,072 numbers to 256 makes a search index 12 times smaller, if trained for it."
key_points = ["Training adds up the loss at several prefix lengths", "Keep the first m numbers, then rescale to length 1", "Shortlist with short vectors, rerank the shortlist with full ones"]

[pretest]
question = "Can you keep only the first 256 of an embedding's 3,072 numbers and still search well?"
answer = "Only if it was trained so its first numbers work alone."

[mistake]
wrong = "Any embedding can be cut short: the first numbers are as good as any others."
right = "An ordinary embedding spreads information over all numbers; only Matryoshka training puts the most useful ones first."

[paper]
title = "Matryoshka Representation Learning"
authors = ["Aditya Kusupati", "Gantavya Bhatt", "Aniket Rege", "Matthew Wallingford", "Aditya Sinha", "Vivek Ramanujan", "William Howard-Snyder", "Kaifeng Chen", "Sham Kakade", "Prateek Jain", "Ali Farhadi"]
venue = "NeurIPS 2022"
year = 2022
arxiv = "2205.13147"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "numbers kept (of 16)", y = "queries whose top hit is right (of 64)" }
[[viz.params.series]]
label = "most informative first (Matryoshka order)"
x = [2, 4, 8, 16]
y = [16, 52, 64, 64]
[[viz.params.series]]
label = "same vectors, information spread out"
x = [2, 4, 8, 16]
y = [10, 32, 61, 64]
points = [
  { x = 4, y = 52, label = "52 of 64 from a quarter of the numbers" },
  { x = 16, y = 64, label = "full length: the two are the same" },
]

[[cards]]
id = "predict-index-stores-3-072"
type = "predict"
front = "An index stores 3,072 numbers per document. Cut to the first 256: how much smaller?"
back = "12 times: 3,072 ÷ 256."

[[cards]]
id = "why-rescale-cut-embedding-length"
type = "why"
front = "Why rescale a cut embedding to length 1 before scoring?"
back = "Cosine scores assume length-1 vectors; each cut vector shrinks by a different amount."

[[cards]]
id = "code-write-shortlist-rerank-q"
type = "code"
front = "Write `shortlist_rerank(q, docs, m, s)`: shortlist `s` documents with the first `m` numbers, return the best by full cosine."
exercise = "shortlist-rerank"
back = "Top `s` of `cut(docs, m) @ cut(q, m)`, then the one with the highest full-length cosine."

[[explainers]]
title = "Introduction to Matryoshka Embedding Models"
by = "Tom Aarsen, Joshua and Omar Sanseviero (Hugging Face)"
url = "https://huggingface.co/blog/matryoshka"
kind = "article"
note = "The summed-over-sizes loss in code, and how much quality survives as you cut."

[[explainers]]
title = "Matryoshka embeddings: faster OpenAI vector search using Adaptive Retrieval"
by = "Supabase"
url = "https://supabase.com/blog/matryoshka-embeddings"
kind = "article"
note = "Shortlist with short OpenAI vectors, rerank with full ones, in Postgres, with speed and accuracy."
+++

## In one sentence
A Matryoshka embedding is trained so its first 64, 128, 256… numbers each work as a smaller embedding: cut it to any trained length.

## Picture it
Russian nesting dolls: the smallest doll is a whole doll, just with less detail. Breaks down where: there's one vector, not separate dolls; you cut it at a length it was trained for.

## How it works
Training adds up the loss at several prefix lengths, the first 64, 128, … up to all, so the first numbers must carry the most useful information on their own. To use m numbers, keep the first m and rescale to length 1.

OpenAI's text-embedding-3 models take a `dimensions` argument; the large one, cut from 3,072 to 256, beat the older 1,536-number ada-002 on a public benchmark. nomic-embed-text-v1.5 cuts from 768 to 64.

Adaptive retrieval: shortlist with short vectors, rerank the shortlist with full ones. Cutting an ordinary embedding loses more: its information is spread over all its numbers.

## Worked example
One million documents at 4 bytes a number: 3,072 numbers each take 12,288,000,000 bytes; 256 take 1,024,000,000: 12 times smaller.
Full search: 1,000,000 × 3,072 = 3,072,000,000 multiplies. Shortlist 100 with 256 numbers, rerank with 3,072: 256,307,200, about 12 times fewer.
Toy: 64 documents of 16 numbers, most informative first. Top hit right with the first 2, 4, 8, 16: 16, 52, 64, 64 queries of 64.
The same vectors spread out by a rotation: 10, 32, 61, 64.
Shortlist 8 with 4 numbers, rerank with 16: 63 of 64.
```python check
import tokens_positions as tp
assert tp.storage_bytes(1_000_000, 3072) == 12_288_000_000 and tp.storage_bytes(1_000_000, 256) == 1_024_000_000 and 3072 // 256 == 12
assert tp.search_multiplies(1_000_000, 256, 100, 3072) == (3_072_000_000, 256_307_200) and round(3_072_000_000 / 256_307_200) == 12
(docs, qs), (sdocs, sqs) = tp.toy_retrieval()
assert tuple(docs.shape) == (64, 16) and [tp.recall_at_1(docs, qs, m) * 64 for m in (2, 4, 8, 16)] == [16, 52, 64, 64]
assert [tp.recall_at_1(sdocs, sqs, m) * 64 for m in (2, 4, 8, 16)] == [10, 32, 61, 64]
assert tp.adaptive_recall(docs, qs, 4, 8) * 64 == 63
```

## The name
- **Matryoshka**: Russian nesting dolls; each prefix is a smaller, complete embedding.
- **adaptive retrieval**: a cheap first pass, then a precise one on the few survivors.

## Try it
```python
import tokens_positions as tp
(docs, qs), (sdocs, sqs) = tp.toy_retrieval()
for m in (2, 4, 8, 16):
    print(f"first {m:2} numbers: Matryoshka order {tp.recall_at_1(docs, qs, m):.2f}, spread {tp.recall_at_1(sdocs, sqs, m):.2f}")
target = torch.arange(0, 64)
for name, q, d in [("Matryoshka", qs, docs), ("spread", sqs, sdocs)]:
    print(name, "loss summed over 4, 8, 16:", round(tp.matryoshka_loss(q, d, target, (4, 8, 16)).item(), 3))
print("shortlist 8 with 4 numbers, rerank:", tp.adaptive_recall(docs, qs, 4, 8))
# Change: shortlist 2, then 16. Predict when reranking stops helping.
```

## Break it
- Skip the rescaling in `truncate`: which documents now win just because their first numbers happen to be big?

## Exercises

### shortlist-rerank
Write `shortlist_rerank(q, docs, m, s)`: `q` is a query (D,), `docs` is (N, D). Score every document by cosine using only the first `m` numbers, keep the top `s`, then return the index of the one with the highest cosine using all D numbers.

```python
def shortlist_rerank(q, docs, m, s):
    ...
```
```python solution
def shortlist_rerank(q, docs, m, s):
    def cut(v, n):
        v = v[..., :n]
        return v / (v * v).sum(dim=-1, keepdim=True).sqrt()
    short = torch.topk(cut(docs, m) @ cut(q, m), s).indices.tolist()
    full = (cut(docs, docs.shape[-1]) @ cut(q, q.shape[-1])).tolist()
    return max(short, key=lambda i: full[i])
```
```python test
docs = torch.tensor([[1.0, 0.0, 0.0], [0.9, 0.3, 0.9], [0.0, 1.0, 0.0]])
q = torch.tensor([1.0, 0.1, 1.0])
got = shortlist_rerank(q, docs, 2, 2)
assert got is not None, "return an index"
# First 2 numbers shortlist docs 0 and 1 (doc 0 scores higher); all 3 numbers pick doc 1.
assert got == 1, f"rerank the shortlist with full vectors: expected 1, got {got}"
assert shortlist_rerank(q, docs, 2, 1) == 0, "a shortlist of 1 misses the best full match"
assert shortlist_rerank(q, docs, 3, 1) == 1, "all numbers, shortlist of 1: just the best"
# Cosine, not raw dot product: the long vector [10, 0, 1] must not win.
assert shortlist_rerank(torch.tensor([1.0, 0.0, 1.0]), torch.tensor([[10.0, 0.0, 1.0], [1.0, 0.0, 1.0]]), 1, 2) == 1
```
