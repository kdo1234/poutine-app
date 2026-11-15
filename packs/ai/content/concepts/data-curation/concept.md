+++
slug = "data-curation"
tier = "core"
review = "checked"
code = ["data-curation"]

why = "Web text is mostly junk and copies; cleaning it buys a better model for the same training cost."
key_points = ["Filter by URL, language and simple quality rules", "Remove exact copies by hash and near-copies by MinHash", "Cleaner tokens give a lower loss for the same compute"]

[pretest]
question = "Two pages hold the same article, one with a date added at the end. Does an exact-match check catch the copy?"
answer = "No: one changed character breaks an exact match. MinHash catches near-copies."

[mistake]
wrong = "Pretraining uses the whole web as crawled; more text is always better."
right = "Most crawled text is thrown away: spam, menus and copies cost compute but teach little, so filtered data reaches a lower loss."

[paper]
title = "The FineWeb Datasets: Decanting the Web for the Finest Text Data at Scale"
authors = ["Guilherme Penedo", "Hynek Kydlíček", "Loubna Ben allal", "Anton Lozhkov", "Margaret Mitchell", "Colin Raffel", "Leandro Von Werra", "Thomas Wolf"]
venue = "NeurIPS 2024 Datasets and Benchmarks Track"
year = 2024
arxiv = "2406.17557"
doi = ""
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [
  { id = "crawl", label = "web crawl" },
  { id = "url", label = "URL blocklist" },
  { id = "lang", label = "English only" },
  { id = "rules", label = "quality rules" },
  { id = "dedup", label = "dedup" },
  { id = "edu", label = "edu scorer" },
  { id = "out", label = "training text" },
]
edges = [
  { from = "crawl", to = "url" },
  { from = "url", to = "lang", op = "− blocked sites" },
  { from = "lang", to = "rules", op = "− other languages" },
  { from = "rules", to = "dedup", op = "− menus, spam" },
  { from = "dedup", to = "edu", op = "− copies" },
  { from = "edu", to = "out", op = "− score under 3" },
]

[[cards]]
id = "predict-pages-b-share-4"
type = "predict"
front = "Pages A and B share 4 of their 6 different word pairs. What is their Jaccard similarity?"
back = "4 ÷ 6 ≈ 0.67."

[[cards]]
id = "why-remove-near-copies-instead"
type = "why"
front = "Why remove near-copies instead of training on them again?"
back = "Repeats cost compute but teach little new; the same budget buys more variety."

[[cards]]
id = "code-implement-jaccard-b-shared"
type = "code"
front = "Implement `jaccard(a, b)`: shared items over all distinct items, and 0.0 for two empty sets."
exercise = "jaccard"
back = "`union = a | b`; return `len(a & b) / len(union)` if `union` else `0.0`."

[[explainers]]
title = "FineWeb: decanting the web for the finest text data at scale"
by = "Hugging Face (Guilherme Penedo et al.)"
url = "https://huggingface.co/spaces/HuggingFaceFW/blogpost-fineweb-v1"
kind = "interactive"
note = "Every filtering and dedup choice, each backed by a small model's benchmark curves."

[[explainers]]
title = "Deep Dive into LLMs like ChatGPT — chapter \"pretraining data (internet)\""
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=7xTGNNLPyMI&t=60s"
kind = "video"
note = "Walks through FineWeb's pipeline from Common Crawl to 44 terabytes of clean text."

[[explainers]]
title = "Large-scale Near-deduplication Behind BigCode"
by = "Chenghao Mou (Hugging Face)"
url = "https://huggingface.co/blog/dedup"
kind = "article"
note = "MinHash near-duplicate detection explained with shingles, signatures and buckets, plus code."
+++

## In one sentence
Data curation filters a raw web crawl down to clean, varied text, so each training token teaches the model something.

## Picture it
Panning for gold: wash away the mud (spam, menus), toss back pebbles you already hold (copies), keep the nuggets. Breaks down where: "gold" is judged by rules and a scoring model, so some good text is lost, some junk kept.

## How it works
Most of a web crawl is junk. FineWeb, a 2024 dataset, cleans one in stages:

1. Drop blocklisted URLs (web addresses); keep pages a small model judges to be English.
2. Quality rules drop menus and spam: too few lines ending in punctuation, many repeated lines.
3. Remove exact copies by hash, and near-copies by MinHash.
4. FineWeb-Edu adds a scoring model, trained on a large model's 0–5 ratings of "educational value", keeping scores of 3 or more.

Same compute, cleaner tokens, lower loss: FineWeb-Edu matched another dataset's knowledge-test score with almost 10 times fewer tokens.

## Worked example
Page A "the cat sat on the mat", page B "the cat sat on the rug". Cut each into 2-word runs ("shingles").
A: the cat, cat sat, sat on, on the, the mat. B: the same four, then the rug. Shared: 4. Different runs in all: 6.
Similarity (Jaccard) = 4 ÷ 6 ≈ 0.67. An exact-match check only says "different".
MinHash: shuffle all 6 runs at random. A's first run equals B's first run only when the overall first is one of the 4 shared: chance 4 ÷ 6.
Over 100 shuffles, about 67 match: each page is summed up by 100 numbers, cheap to compare across billions of pages.
```python check
import data_align as da
a, b = da.shingles("the cat sat on the mat"), da.shingles("the cat sat on the rug")
assert a == {"the cat", "cat sat", "sat on", "on the", "the mat"} and len(a & b) == 4 and len(a | b) == 6
assert round(da.jaccard(a, b), 2) == 0.67
sig_a, sig_b = da.minhash(a, 100), da.minhash(b, 100)
assert len(sig_a) == 100 and abs(da.minhash_similarity(sig_a, sig_b) - 0.67) < 0.05
```

## The name
- **hash**: a fingerprint number computed from text; equal texts, equal numbers.
- **MinHash**: compares pages by the smallest (min) hash of their word runs.
- **dedup**: deduplication, removing copies.

## Try it
```python
import data_align as da
a, b = da.shingles("the cat sat on the mat"), da.shingles("the cat sat on the rug")
print(len(a & b), "shared of", len(a | b), "-> jaccard", round(da.jaccard(a, b), 2))
print("minhash estimate:", da.minhash_similarity(da.minhash(a), da.minhash(b)))
kept, dropped = da.curate(da.toy_crawl())       # 7 hand-written web pages
print("dropped per stage:", dropped)
for text in kept:
    print("kept:", text.splitlines()[0])
# Change: 3-word shingles, da.shingles(text, k=3). Predict: does the similarity rise or fall?
```

## Break it
- Deduplicate by exact match only. Predict what happens to the blog's copy that adds "Posted on 3 May."
- Keep only pages the edu scorer rates 5. Predict what kinds of text the model then rarely sees.

## Exercises

### jaccard
Implement `jaccard(a, b)` for two sets of shingles: the number of shared items divided by the number of distinct items in either. Two empty sets give `0.0`.

```python
def jaccard(a, b):
    ...  # your code
```
```python solution
def jaccard(a, b):
    union = a | b                      # every distinct item in either set
    if not union:
        return 0.0
    return len(a & b) / len(union)     # shared / all
```
```python test
a = {"the cat", "cat sat", "sat on", "on the", "the mat"}
b = {"the cat", "cat sat", "sat on", "on the", "the rug"}
assert abs(jaccard(a, b) - 4 / 6) < 1e-9
assert jaccard(a, a) == 1.0 and jaccard(a, {"x y"}) == 0.0
assert jaccard(a, b) == jaccard(b, a)

# Edge case: two empty pages share nothing, and must not divide by zero.
assert jaccard(set(), set()) == 0.0
```
