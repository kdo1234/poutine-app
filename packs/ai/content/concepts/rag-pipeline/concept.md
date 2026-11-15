+++
slug = "rag-pipeline"
tier = "core"
review = "checked"
code = ["rag-pipeline"]

why = "A chat model knows nothing about your files; retrieval pastes the right passages into its prompt, with sources."
key_points = ["Overlapping chunks, each starting with its source; index for vectors and BM25", "Fuse the rankings with RRF, rerank, fill the prompt with numbered sources", "Measure retrieval by recall@k, answers by faithfulness to sources"]

[pretest]
question = "Search ranks the passage with the answer 8th, but only 5 passages fit in the prompt. Can the model answer?"
answer = "No: it only sees what's in the prompt."

[mistake]
wrong = "With RAG, the model looks facts up itself while it writes the answer."
right = "Your code retrieves before the model runs and pastes passages into the prompt. The model sees only that text; a missed passage can't help."

[paper]
title = "Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks"
authors = ["Patrick Lewis", "Ethan Perez", "Aleksandra Piktus", "Fabio Petroni", "Vladimir Karpukhin", "Naman Goyal", "Heinrich Küttler", "Mike Lewis", "Wen-tau Yih", "Tim Rocktäschel", "Sebastian Riedel", "Douwe Kiela"]
venue = "NeurIPS 2020"
year = 2020
arxiv = "2005.11401"
doi = ""
url = ""

# The pipeline for "where does Ana work?" on our 9 documents: how many passages each stage keeps.
[viz]
primitive = "graph"
[[viz.params.nodes]]
id = "docs"
label = "9 documents"
[[viz.params.nodes]]
id = "chunks"
label = "9 chunks"
[[viz.params.nodes]]
id = "bm25"
label = "BM25: 3 hits"
[[viz.params.nodes]]
id = "vec"
label = "vectors: 4"
[[viz.params.nodes]]
id = "rrf"
label = "RRF: 6"
[[viz.params.nodes]]
id = "rerank"
label = "rerank: 2"
[[viz.params.nodes]]
id = "prompt"
label = "[1] [2] + Q"
[[viz.params.nodes]]
id = "answer"
label = "answer [1]"
[[viz.params.edges]]
from = "docs"
to = "chunks"
[[viz.params.edges]]
from = "chunks"
to = "bm25"
[[viz.params.edges]]
from = "chunks"
to = "vec"
[[viz.params.edges]]
from = "bm25"
to = "rrf"
[[viz.params.edges]]
from = "vec"
to = "rrf"
[[viz.params.edges]]
from = "rrf"
to = "rerank"
[[viz.params.edges]]
from = "rerank"
to = "prompt"
[[viz.params.edges]]
from = "prompt"
to = "answer"

[[cards]]
id = "predict-passage-1st-bm25-missing"
type = "predict"
front = "A passage is 1st in BM25 and missing from the vector list; another is 2nd in both. Which wins RRF?"
back = "2nd in both: 1/62 + 1/62 = 0.032 beats 1/61 = 0.016."

[[cards]]
id = "why-neighbouring-chunks-overlap"
type = "why"
front = "Why do neighbouring chunks overlap?"
back = "So a fact cut at one chunk's edge is whole in the next."

[[cards]]
id = "code-write-chunk-words-size"
type = "code"
front = "Write `chunk(words, size, overlap)`: windows of `size` words, each starting `size - overlap` after the last."
exercise = "chunk-words"
back = "`[words[i:i + size] for i in range(0, max(len(words) - overlap, 1), size - overlap)]`."

[[explainers]]
title = "Introducing Contextual Retrieval"
by = "Anthropic"
url = "https://www.anthropic.com/engineering/contextual-retrieval"
kind = "article"
note = "Hybrid BM25 + embeddings + reranking pipeline, with diagrams and measured drops in retrieval failures."

[[explainers]]
title = "Patterns for Building LLM-based Systems & Products: Retrieval-Augmented Generation"
by = "Eugene Yan"
url = "https://eugeneyan.com/writing/llm-patterns/#retrieval-augmented-generation-to-add-knowledge"
kind = "article"
note = "Clear RAG section: why retrieve, hybrid search, and practical lessons from real systems."
+++

## In one sentence
Retrieval-augmented generation (RAG) finds passages answering a question, pastes them numbered into the prompt, and has the model answer citing them.

## Picture it
An open-book exam: bookmark the right pages, answer citing them. Breaks down where: a student can reread the book; the model sees only the pages you hand it.

## How it works
Ahead of time: split documents into overlapping chunks of a few hundred tokens. Start each with its source ("From Ana's profile:"); index them for vectors and BM25. Anthropic measured 49% fewer answers missing from the top 20 this way; 67% adding reranking.

Per question: run both searches; merge by reciprocal rank fusion (RRF): a chunk sums 1 ÷ (60 + its rank) across lists, using ranks, not raw scores. Rerank the top 20–50; add the best until your token budget fills. The system message: cite only the sources, or say you don't know.

Failures: a split fact, a missed passage, too much text. Measure recall@k (answer's chunk in the top k?) and faithfulness (every claim backed by its source?).

## Worked example
Chunks of 6 words overlapping 2: "Miso is a cat owned by Ana who works at Acme" gives "Miso is a cat owned by", "owned by Ana who works at", "works at Acme". With no overlap, "owned by" and "Ana" land in different chunks.
Chunk 3 no longer says whose job it is; as "From Ana's profile: works at Acme", BM25 finds it for "where does Ana work?".
"where does Ana work?": BM25 ranks d7 "Ana lives in Oslo" 1st and d4 "Ana works at Acme in Oslo" 2nd; the vector index ranks d4 1st and lacks d7.
RRF: d4 = 1/62 + 1/61 = 0.0161 + 0.0164 = 0.0325; d7 = 1/61 = 0.0164. d4 wins, and goes into the prompt as source [1].
On our 6 test questions, recall@1 is 0.67 for BM25, 0.50 for embeddings and 1.00 fused.

```python check
import retrieval as rt
text = "Miso is a cat owned by Ana who works at Acme"
assert rt.chunk(text, 6, 2) == ["Miso is a cat owned by", "owned by Ana who works at", "works at Acme"]
assert rt.chunk(text, 6, 0) == ["Miso is a cat owned by", "Ana who works at Acme"]
q = "where does Ana work"
plain = rt.chunk(text, 6, 2)
ctx = rt.add_context(plain, "From Ana's profile")
assert ctx[2] == "From Ana's profile: works at Acme"
assert rt.bm25_scores(q, docs=plain)[2].item() == 0 and rt.bm25_scores(q, docs=ctx)[2].item() > 0
assert rt.keyword_search(q)[:2] == [7, 4] and rt.dense_search(q)[0] == 4 and 7 not in rt.dense_search(q)
assert round(1 / 62, 4) == 0.0161 and round(1 / 61, 4) == 0.0164 and round(1 / 62 + 1 / 61, 4) == 0.0325
assert rt.hybrid_search(q)[:2] == [4, 7]
messages, kept = rt.rag(q)
assert kept[0] == 4 and "[1] Ana works at Acme in Oslo" in messages[1]["content"]
r = [round(rt.recall_at_k(f, 1), 2) for f in (rt.keyword_search, rt.dense_search, rt.hybrid_search)]
assert r == [0.67, 0.5, 1.0]
```

## The name
- **augmented**: the prompt gains retrieved text.
- **reciprocal rank**: 1 ÷ rank, softened by adding 60.

## Try it
```python
import retrieval as rt
q = "where does Ana work"
print("BM25:", rt.keyword_search(q), " vectors:", rt.dense_search(q))
print("fused:", rt.hybrid_search(q))                    # reciprocal rank fusion, k = 60
messages, kept = rt.rag(q, keep=2, budget=30)
print(messages[1]["content"])                           # numbered sources, then the question
for name, search in [("BM25", rt.keyword_search), ("vectors", rt.dense_search), ("fused", rt.hybrid_search)]:
    print(name, "recall@1:", round(rt.recall_at_k(search, 1), 2))
print(rt.chunk("Miso is a cat owned by Ana who works at Acme", size=6, overlap=0))
# Change: budget=8 in rt.rag. Predict which sources fit.
```

## Break it
- Ask `rt.rag("What does Ana's employer make?")`: predict the two sources, and why neither says what Acme makes.

## Exercises
### chunk-words
Write `chunk(words, size, overlap)`: split a list of words into windows of `size` words, each starting `size - overlap` words after the one before. Stop once a window reaches the end, so no window is only overlap.

```python
def chunk(words, size, overlap):
    ...
```
```python solution
def chunk(words, size, overlap):
    step = size - overlap
    return [words[i:i + size] for i in range(0, max(len(words) - overlap, 1), step)]
```
```python test
w = "Miso is a cat owned by Ana who works at Acme".split()        # 11 words
got = chunk(w, 6, 2)
assert got is not None, "return a list of chunks"
assert [" ".join(c) for c in got] == ["Miso is a cat owned by", "owned by Ana who works at", "works at Acme"], f"got {got}"
assert [" ".join(c) for c in chunk(w, 6, 0)] == ["Miso is a cat owned by", "Ana who works at Acme"]
ten = list("abcdefghij")
assert chunk(ten, 6, 2) == [list("abcdef"), list("efghij")], "no final chunk that is only overlap"
assert chunk(["cat", "mat"], 6, 2) == [["cat", "mat"]], "a short text is one chunk"
```
