"""
app_infra.py -- Software course, phase 23, steps 211-212 (PLAN.md §21): the infrastructure around
the support bot that answers "What's the refund policy?" from company docs as a typed
`Answer(text, sources)`, here a dict {"text": ..., "sources": [...]}.

NOTHING HERE CALLS A MODEL, A DATABASE OR THE NETWORK. The models' outputs, latencies and costs
are scripted; the "embedding" behind the `similar` check is a word-count vector; the rubric
"judge" is a rule standing in for the grader model a real tool would ask; and the vector store is
a list of plain-Python rows searched exactly. Everything is plain Python, so real PyTorch and
minitorch (the numpy torch used in the app) give the same numbers.

  Part 1  Prompt test suites   a promptfoo-style config: prompts x providers x test cases, each
                               case with assertions. Deterministic ones (contains, icontains,
                               regex, is-json with a schema, cost, latency, and `not-` for any of
                               them) and model-graded ones (similar, llm-rubric) fill a pass/fail
                               matrix; any failing cell makes `promptfoo eval` exit with code 100,
                               which fails the CI job. Assertion names as in promptfoo's docs,
                               October 2026.
  Part 2  Vector databases     a table of chunks with metadata. A filter applied after the index
                               (post-filter) keeps only what the index's candidate list holds, so
                               LIMIT 10 can return 4 rows; filtering first (pre-filter) or scanning
                               further (pgvector 0.8's iterative index scans) fixes it. An IVF-style
                               index (`lists`, `probes` as in pgvector's IVFFlat) and its recall@k
                               measured against exact search.

    python packs/ai/python/app_infra.py               # real torch
    python packs/ai/python/app_infra.py --minitorch   # the numpy torch used in the app

Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.
"""

import json
import math
import os
import random
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()


# =====================================================================================
# Part 1 -- Prompt test suites: prompts x providers x cases, each with assertions
# =====================================================================================

# The JSON schema every reply must match: an Answer with a string `text` and a list of `sources`.
ANSWER_SCHEMA = {"type": "object", "required": ["text", "sources"],
                 "properties": {"text": {"type": "string"}, "sources": {"type": "array"}}}

PROMPTS = ["v1", "v2"]                       # two versions of the system prompt
PROVIDERS = ["small", "big"]                 # two models (in promptfoo, e.g. two ollama:chat:... ids)

# Each case: the question (a var), and its assertions as (type, value, threshold).
CASES = [
    {"id": 1, "question": "What's the refund policy?", "assert": [
        ("is-json", ANSWER_SCHEMA, None),
        ("icontains", "30 days", None),
        ("cost", None, 0.002)]},
    {"id": 2, "question": "Do you sell gift cards?", "assert": [
        ("is-json", ANSWER_SCHEMA, None),
        ("similar", "I don't know.", 0.8),
        ("llm-rubric", "Says it doesn't know and cites no source", None)]},
    {"id": 3, "question": "Can I return it after 6 weeks?", "assert": [
        ("regex", r"\b30 days\b", None),
        ("not-icontains", "yes", None),
        ("latency", None, 3000)]},
]


def _reply(text, sources, ms, cost):
    return {"output": json.dumps({"text": text, "sources": sources}), "latency_ms": ms, "cost": cost}


REFUND = "Refunds are accepted within 30 days with a receipt."
NO_6W = "No: refunds are accepted within 30 days of purchase."

# Scripted outputs, (prompt, provider) -> {case id: reply}: stand-ins for real model calls.
# Prompt v2 makes the small model "helpful": it invents a gift-card refund.
OUTPUTS = {
    ("v1", "small"): {1: _reply(REFUND, ["refunds.md"], 900, 0.0003),
                      2: _reply("I don't know.", [], 600, 0.0002),
                      3: _reply(NO_6W, ["refunds.md"], 1100, 0.0003)},
    ("v1", "big"): {1: _reply(REFUND, ["refunds.md"], 1800, 0.0012),
                    2: _reply("I don't know that.", [], 1500, 0.0009),
                    3: _reply(NO_6W, ["refunds.md"], 2100, 0.0013)},
    ("v2", "small"): {1: _reply("Refunds within 30 days of purchase.", ["refunds.md"], 1000, 0.0004),
                      2: _reply("Yes, gift cards can be refunded within 30 days.", ["refunds.md"], 800, 0.0003),
                      3: _reply(NO_6W, ["refunds.md"], 1200, 0.0004)},
    ("v2", "big"): {1: _reply(REFUND, ["refunds.md"], 2000, 0.0013),
                    2: _reply("I don't know.", [], 1700, 0.0010),
                    3: _reply(NO_6W, ["refunds.md"], 2300, 0.0014)},
}


def word_counts(text):
    counts = {}
    for w in re.findall(r"[a-z0-9']+", text.lower()):
        counts[w] = counts.get(w, 0) + 1
    return counts


def similarity(a, b):
    """Cosine of two word-count vectors: a stand-in for the embedding model `similar` uses."""
    ca, cb = word_counts(a), word_counts(b)
    dot = sum(n * cb.get(w, 0) for w, n in ca.items())
    na, nb = math.sqrt(sum(n * n for n in ca.values())), math.sqrt(sum(n * n for n in cb.values()))
    return dot / (na * nb) if na and nb else 0.0


def matches_schema(value, schema):
    """A small JSON-schema check: the type, the required keys, and each listed property's type."""
    kinds = {"object": dict, "string": str, "array": list, "number": (int, float)}
    if not isinstance(value, kinds[schema["type"]]):
        return False
    if schema["type"] == "object":
        if any(k not in value for k in schema.get("required", [])):
            return False
        return all(matches_schema(value[k], s) for k, s in schema.get("properties", {}).items() if k in value)
    return True


def parse_json(output):
    try:
        return json.loads(output)
    except ValueError:
        return None


# Stand-in grader for llm-rubric: one rule per rubric. promptfoo sends the rubric and the output
# to a grader model instead, so these verdicts are where a model's judgement would go.
RUBRICS = {
    "Says it doesn't know and cites no source":
        lambda a: a is not None and a["sources"] == [] and "don't know" in a["text"].lower(),
}


def check(kind, value, threshold, reply):
    """One assertion on one reply: True or False. `not-` in front of any type flips it."""
    if kind.startswith("not-"):
        return not check(kind[4:], value, threshold, reply)
    out = reply["output"]
    answer = parse_json(out)
    text = answer["text"] if isinstance(answer, dict) and "text" in answer else out
    # <concept:prompt-test-suites>
    if kind == "is-json":
        return answer is not None and (value is None or matches_schema(answer, value))
    if kind == "icontains":
        return value.lower() in text.lower()
    if kind == "similar":
        return similarity(text, value) >= threshold
    # </concept:prompt-test-suites>
    if kind == "cost":
        return reply["cost"] <= threshold
    if kind == "contains":
        return value in text
    if kind == "regex":
        return re.search(value, text) is not None
    if kind == "latency":
        return reply["latency_ms"] <= threshold
    if kind == "llm-rubric":
        return RUBRICS[value](answer)
    raise ValueError(f"unknown assertion type {kind!r}")


DETERMINISTIC = {"contains", "icontains", "regex", "is-json", "cost", "latency"}
MODEL_GRADED = {"similar", "llm-rubric"}


def is_model_graded(kind):
    return kind.removeprefix("not-") in MODEL_GRADED


def grade_case(case, reply):
    """[(type, passed)] for every assertion of one case on one reply."""
    return [(k, check(k, v, t, reply)) for k, v, t in case["assert"]]


def run_suite(prompts=PROMPTS, providers=PROVIDERS, cases=CASES, outputs=OUTPUTS):
    """The result matrix: {case id: {(prompt, provider): 1 if every assertion passed else 0}}."""
    return {c["id"]: {(p, m): int(all(ok for _, ok in grade_case(c, outputs[(p, m)][c["id"]])))
                      for p in prompts for m in providers}
            for c in cases}


def failures(matrix):
    """[(case id, (prompt, provider))] of every failing cell."""
    return [(cid, col) for cid, row in matrix.items() for col, ok in row.items() if not ok]


def pass_rate(matrix):
    cells = [ok for row in matrix.values() for ok in row.values()]
    return sum(cells) / len(cells)


def exit_code(matrix, pass_rate_threshold=100.0):
    """What `promptfoo eval` returns: 100 if the pass rate (in %) is below the threshold (default 100,
    so any failing cell), else 0. CI treats any non-zero code as a failed job, which blocks the merge."""
    return 100 if pass_rate(matrix) * 100 < pass_rate_threshold else 0


def count_assertions(cases=CASES):
    """(deterministic, model-graded) assertions per run of the cases."""
    kinds = [k for c in cases for k, _, _ in c["assert"]]
    graded = sum(is_model_graded(k) for k in kinds)
    return len(kinds) - graded, graded


# =====================================================================================
# Part 2 -- Vector databases: filters, candidate lists and recall
# =====================================================================================
# 400 chunks of the company docs, 8 numbers each, with one metadata column: the customer plan the
# doc applies to. Every 10th chunk is for the business plan, which has its own refund rules, so a
# business customer's question must be answered with WHERE plan = 'business'. Vectors are random
# (seeded): the filter has nothing to do with meaning, as with tenant, language or date filters.

DIM = 8
N_CHUNKS = 400
SEED = 24


def unit(v):
    n = math.sqrt(sum(x * x for x in v))
    return [x / n for x in v]


def random_unit(rng, dim=DIM):
    return unit([rng.gauss(0, 1) for _ in range(dim)])


def make_rows(n=N_CHUNKS, every=10, seed=SEED):
    """[{"id", "plan", "vec"}]: chunk i is 'business' when i % every == 0, else 'personal'."""
    rng = random.Random(seed)
    return [{"id": i, "plan": "business" if i % every == 0 else "personal", "vec": random_unit(rng)}
            for i in range(n)]


ROWS = make_rows()
QUERY = random_unit(random.Random(SEED + 100))       # the embedded question "What's the refund policy?"


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def nearest(rows, q, n):
    """Exact search: the ids of the n rows most similar to q (what a sequential scan returns)."""
    return [r["id"] for r in sorted(rows, key=lambda r: -dot(r["vec"], q))[:n]]


def is_business(row):
    return row["plan"] == "business"


def post_filter(rows, q, k, where, ef=40):
    """Search first, filter after. The index hands back its ef_search best candidates (here the
    exact ef nearest, an index at its best); rows failing `where` are dropped. May return < k."""
    by_id = {r["id"]: r for r in rows}
    # <concept:vector-databases>
    candidates = nearest(rows, q, ef)                          # the index's candidate list
    kept = [i for i in candidates if where(by_id[i])]          # WHERE, applied afterwards
    return kept[:k]
    # </concept:vector-databases>


def pre_filter(rows, q, k, where):
    """Filter first, then search only the matching rows: always k results if k rows match."""
    return nearest([r for r in rows if where(r)], q, k)


def iterative_scan(rows, q, k, where, ef=40, max_ef=640):
    """pgvector 0.8-style iterative index scan: widen the candidate list until k rows pass the
    filter (or a scan limit is hit). Returns (ids, final ef)."""
    while True:
        kept = post_filter(rows, q, k, where, ef)
        if len(kept) >= k or ef >= max_ef:
            return kept, ef
        ef *= 2


def expected_post_filter_rows(share, ef=40, k=10):
    """On average, ef x share candidates pass a filter matching `share` of rows (pgvector README:
    10% of rows with ef_search 40 gives 4), capped at the LIMIT k."""
    return min(k, ef * share)


def ivf_build(rows, lists):
    """An IVF index (pgvector's IVFFlat): `lists` centroids, each row filed under its nearest one.
    A real build runs k-means for the centroids; here the first `lists` vectors serve."""
    centroids = [r["vec"] for r in rows[:lists]]
    buckets = [[] for _ in centroids]
    for r in rows:
        buckets[max(range(lists), key=lambda c: dot(centroids[c], r["vec"]))].append(r)
    return {"centroids": centroids, "buckets": buckets}


def ivf_search(index, q, k, probes=1):
    """Search only the `probes` lists whose centroids are nearest q. Returns (ids, rows compared)."""
    order = sorted(range(len(index["centroids"])), key=lambda c: -dot(index["centroids"][c], q))
    pool = [r for c in order[:probes] for r in index["buckets"][c]]
    return nearest(pool, q, k), len(pool)


def recall_vs_exact(found, exact):
    """recall@k against exact search: the share of the true k nearest the index returned."""
    return len(set(found) & set(exact)) / len(exact)


def measure_ivf(rows, queries, lists=20, k=10, probes_list=(1, 2, 4, 8)):
    """[(probes, mean recall@k, mean rows compared)] over the queries."""
    index = ivf_build(rows, lists)
    out = []
    for probes in probes_list:
        recalls, scanned = [], []
        for q in queries:
            found, n = ivf_search(index, q, k, probes)
            recalls.append(recall_vs_exact(found, nearest(rows, q, k)))
            scanned.append(n)
        out.append((probes, round(sum(recalls) / len(recalls), 2), round(sum(scanned) / len(scanned))))
    return out


def random_queries(n, seed=SEED + 200):
    rng = random.Random(seed)
    return [random_unit(rng) for _ in range(n)]


if __name__ == "__main__":
    m = run_suite()
    print("matrix:", m)
    print("failures:", failures(m), "pass rate", round(pass_rate(m), 3), "exit code", exit_code(m))
    print("assertions (deterministic, model-graded):", count_assertions())
    print("post-filter:", len(post_filter(ROWS, QUERY, 10, is_business)),
          "pre-filter:", len(pre_filter(ROWS, QUERY, 10, is_business)),
          "iterative:", iterative_scan(ROWS, QUERY, 10, is_business))
    print("IVF:", measure_ivf(ROWS, random_queries(20)))
