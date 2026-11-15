+++
slug = "vector-databases"
tier = "core"
review = "draft"
code = ["vector-databases"]

why = "Where the chunks live decides what a filtered search returns, how fast, and its recall."
key_points = ["Pick by where your data lives: Postgres, SQLite, files or a server", "Post-filtering can return too few rows; pre-filter or scan further", "Tune ef_search or probes by measuring recall@k against exact search"]

[pretest]
question = "An HNSW query asks for 10 rows WHERE plan = 'business'; 40 rows match. Can it return fewer than 10?"
answer = "Yes: the filter runs on the index's 40 candidates, so about 4 survive."

[mistake]
wrong = "A dedicated vector database server is always the better choice for a RAG app."
right = "The store you already run is often enough: pgvector keeps vectors, rows and filters in one Postgres. Measure recall and speed first."

[source]
title = "pgvector: Open-source vector similarity search for Postgres"
by = "Andrew Kane and contributors"
url = "https://github.com/pgvector/pgvector"
year = 2026

# Rows returned for LIMIT 10 with a filter, on average, when HNSW's 40 candidates are filtered afterwards
# (pgvector README: 10% of rows with ef_search 40 gives 4), versus filtering first.
[viz]
primitive = "line"
[viz.params]
yFromZero = true
axes = { x = "share of rows the filter matches (%)", y = "rows returned for LIMIT 10" }
series = [
  { label = "post-filter: 40 candidates, then WHERE", x = [2, 5, 10, 15, 20, 25, 50], y = [0.8, 2, 4, 6, 8, 10, 10] },
  { label = "pre-filter (or iterative scan): WHERE, then nearest", x = [2, 5, 10, 15, 20, 25, 50], y = [10, 10, 10, 10, 10, 10, 10] },
]

[[cards]]
id = "why-can-where-plus-limit"
type = "why"
front = "Why can WHERE plus LIMIT 10 on an HNSW index return only 4 rows?"
back = "The filter runs after the index's 40 candidates; only about 4 match."

[[cards]]
id = "predict-filter-matches-5-rows"
type = "predict"
front = "A filter matches 5% of rows and hnsw.ef_search is 40. About how many rows come back after filtering?"
back = "About 2 (40 × 5%), unless you enable iterative scans or pre-filter."

[[cards]]
id = "code-write-iterative-scan-search"
type = "code"
front = "Write `iterative_scan(search, keep, k, ef, max_ef)`: double ef until k candidates pass the filter."
back = "Loop: filter `search(ef)`; return the first k once k pass or ef ≥ max_ef; else ef *= 2."
exercise = "iterative-scan"

[[explainers]]
title = "Filterable HNSW Without Recall Loss"
by = "Qdrant"
url = "https://qdrant.tech/articles/filterable-hnsw/"
kind = "article"
note = "Why both pre- and post-filtering break HNSW search, and how extra graph links fix it."

[[explainers]]
title = "Metadata Filtering in LanceDB"
by = "LanceDB"
url = "https://docs.lancedb.com/search/filtering"
kind = "docs"
note = "Pre- versus post-filtering side by side, and when post-filtering returns fewer rows than the limit."
+++

## In one sentence
A vector database keeps embeddings beside their metadata and answers "nearest k where …"; pick by where your data lives, then tune filters and recall.

## Picture it
Asking a clerk for "shoes like these, in size 9": a hurried one grabs the 40 most similar pairs, then finds 4 in size 9. Breaks down where: "similar" is a distance between number lists, not taste.

## How it works
All open source, as of October 2026: pgvector 0.8 adds a `vector` type, HNSW and IVFFlat indexes and `<=>` (cosine distance) to Postgres. sqlite-vec 0.1 adds exact search to SQLite (approximate indexes in alpha). LanceDB is embedded: Lance files on disk or cloud storage. Qdrant is a Rust server.

Post-filtering applies WHERE to the index's `ef_search` candidates: with 10% matching and the default 40, about 4 survive. pgvector 0.8 can scan further; LanceDB pre-filters by default; Qdrant adds filter-aware graph links.

Merge with BM25 or Postgres full-text search by RRF. Deletes leave HNSW holes, repaired slowly. Tune `ef_search` or `probes` by recall@k against exact search.

## Worked example
400 chunks; every 10th is for the business plan: 40 rows, 10%. A business customer asks: LIMIT 10 WHERE plan = 'business'.
Post-filter: HNSW hands back its 40 best; on average 40 × 10% = 4 are business. Here exactly 4: you get 4 rows, not 10.
Iterative scan: widen to 80 candidates; 11 are business, so 10 come back, the same 10 a pre-filter finds.
Pre-filter: search only the 40 business rows: the exact top 10.
IVF with 20 lists: `probes` = 1 compares 24 rows on average and finds 0.35 of the true top 10; `probes` = 8 compares 162 for 0.96.

```python check
import app_infra as ai
rows, q = ai.ROWS, ai.QUERY
assert len(rows) == 400 and sum(ai.is_business(r) for r in rows) == 40 and ai.expected_post_filter_rows(0.1) == 4
assert len(ai.post_filter(rows, q, 10, ai.is_business, ef=40)) == 4
assert sum(rows[i]["plan"] == "business" for i in ai.nearest(rows, q, 80)) == 11
ids, ef = ai.iterative_scan(rows, q, 10, ai.is_business)
pre = ai.pre_filter(rows, q, 10, ai.is_business)
assert ef == 80 and len(ids) == 10 and ids == pre and len(pre) == 10
assert ai.measure_ivf(rows, ai.random_queries(20), probes_list=(1, 8)) == [(1, 0.35, 24), (8, 0.96, 162)]
```

## The name
- **pre-/post-filter**: WHERE runs before or after the vector search.
- **extension**: a plug-in adding types and indexes to a database.

## Real code
pgvector in SQL (Structured Query Language), as in its README for version 0.8.7, October 2026 (not run here). `$1` is the question's embedding.

```sql
CREATE EXTENSION vector;
CREATE TABLE chunks (id bigserial PRIMARY KEY, plan text, content text, embedding vector(768));
CREATE INDEX ON chunks USING hnsw (embedding vector_cosine_ops);

SET hnsw.ef_search = 40;                    -- the candidate list (default 40)
SET hnsw.iterative_scan = strict_order;     -- 0.8+: keep scanning until LIMIT is met

SELECT id, content FROM chunks
WHERE plan = 'business'
ORDER BY embedding <=> $1
LIMIT 10;
```

## Try it
```python
import app_infra as ai
for every in (2, 5, 10, 50):                       # the filter matches 1 row in `every`
    rows = ai.make_rows(every=every)
    post = ai.post_filter(rows, ai.QUERY, 10, ai.is_business, ef=40)
    ids, ef = ai.iterative_scan(rows, ai.QUERY, 10, ai.is_business)
    pre = ai.pre_filter(rows, ai.QUERY, 10, ai.is_business)
    print(f"1 in {every}: post-filter {len(post)}, iterative {len(ids)} (ef {ef}), pre-filter {len(pre)}")
for probes, recall, compared in ai.measure_ivf(ai.ROWS, ai.random_queries(20)):
    print(f"IVF probes={probes}: recall@10 {recall}, {compared} of 400 rows compared")
# Change: ef=100 in post_filter. Predict the rows returned at 1 in 10.
```

## Break it
- Filter on a column nearly every row matches, `where=lambda r: r["id"] != 7`: predict post-filter's count, and why filters only hurt when they're selective.

## Exercises
### iterative-scan
Write `iterative_scan(search, keep, k, ef=40, max_ef=640)`. `search(ef)` returns the ids of the `ef` nearest rows, best first; `keep(i)` says whether row `i` passes the filter. Filter the candidates; if fewer than `k` pass and `ef < max_ef`, double `ef` and search again. Return `(first k passing ids, final ef)`.

```python
def iterative_scan(search, keep, k, ef=40, max_ef=640):
    ...
```
```python solution
def iterative_scan(search, keep, k, ef=40, max_ef=640):
    while True:
        kept = [i for i in search(ef) if keep(i)]
        if len(kept) >= k or ef >= max_ef:
            return kept[:k], ef
        ef *= 2
```
```python test
import app_infra as ai
search = lambda ef: ai.nearest(ai.ROWS, ai.QUERY, ef)
business = lambda i: ai.ROWS[i]["plan"] == "business"
got = iterative_scan(search, business, 10)
assert got is not None, "return (ids, ef)"
ids, ef = got
assert ef == 80, f"40 candidates hold 4 business rows, 80 hold 11: expected ef 80, got {ef}"
assert ids == ai.pre_filter(ai.ROWS, ai.QUERY, 10, ai.is_business), "the same 10 rows a pre-filter finds, best first"
assert iterative_scan(search, business, 4) == ([i for i in search(40) if business(i)], 40), "4 pass at once: don't widen"
assert iterative_scan(search, lambda i: False, 10) == ([], 640), "nothing matches: stop at max_ef"
```
