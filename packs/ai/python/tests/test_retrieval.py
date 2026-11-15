"""Tests for retrieval.py (Phase 8, step 43: retrieval and RAG): each function's key claim, under
real PyTorch and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_retrieval.py
"""

import contextlib
import importlib
import math
import os
import re
import sys
from types import SimpleNamespace

import numpy as np
import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

_LOADED = {}


def _load(backend):
    """Import retrieval.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("retrieval", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            rt = importlib.import_module("retrieval")
    finally:
        sys.modules.pop("retrieval", None)
        if saved is not None:
            sys.modules["retrieval"] = saved
    ns = SimpleNamespace(torch=lib, rt=rt, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== the corpus

def test_corpus_and_words(M):
    rt = M.rt
    assert 6 <= len(rt.DOCS) <= 10 and rt.DOCS[0] == "the cat sat on the mat"
    assert rt.words("Ana's RX7!") == ["ana", "s", "rx7"]
    assert rt.content_words("which company makes the robot vacuum") == ["company", "makes", "robot", "vacuum"]
    assert rt.top_k([0.5, 0.9, 0.9, 0.1], 3) == [1, 2, 0]                  # ties keep the lower index first


# ================================================================== embedding search

def test_embeddings_have_length_one(M):
    rt = M.rt
    assert tuple(rt.DOC_VECTORS.shape) == (9, 4)
    for row in rt.DOC_VECTORS.tolist():
        n = math.sqrt(sum(x * x for x in row))
        assert abs(n - 1) < 1e-5 or n == 0.0                                 # "Ana lives in Oslo": no known word
    assert rt.DOC_VECTORS[7].tolist() == [0.0, 0.0, 0.0, 0.0]
    q = rt.embed("kitten on a carpet").tolist()
    assert [round(x, 2) for x in q] == [0.71, 0.71, 0.0, 0.0]
    # scaling a vector changes nothing: only the direction counts
    assert np.allclose(rt.embed("cat mat").tolist(), rt.embed("cat cat mat mat").tolist(), atol=1e-6)


def test_dense_search_finds_meaning_without_words(M):
    rt = M.rt
    s = rt.dense_scores("kitten on a carpet").tolist()
    assert [round(x, 2) for x in s] == [1.0, 0.95, 0.71, 0.71, 0.0, 0.0, 0.5, 0.0, 0.0]
    assert rt.dense_search("kitten on a carpet", 2) == [0, 1]
    # page arithmetic: 0.71 x 0.45 + 0.71 x 0.89 = 0.95; exactly 3 / (sqrt 2 * sqrt 5)
    assert abs(s[1] - 3 / (math.sqrt(2) * math.sqrt(5))) < 1e-5
    # "planet" is no passage's word, yet it finds the moon
    assert rt.dense_search("what circles our planet", 1) == [8]
    assert rt.bm25_scores("what circles our planet").tolist() == [0.0] * 9
    # a name the toy model never learned: every score is 0
    assert rt.dense_scores("who owns Miso").tolist() == [0.0] * 9


def test_dense_scores_equal_cosine(M):
    rt = M.rt
    raw = [sum((rt.WORD_VECTORS.get(w, [0.0] * 4)[i] for w in rt.words(d)), 0.0) for d in rt.DOCS for i in range(4)]
    raw = np.array(raw).reshape(9, 4)
    q = np.array([1.0, 2.0, 0.0, 0.0])                                      # "kitten resting on a carpet"
    norms = np.linalg.norm(raw, axis=1)
    expect = np.where(norms > 0, raw @ q / (np.where(norms > 0, norms, 1) * np.linalg.norm(q)), 0)
    assert np.allclose(rt.dense_scores("a kitten resting on a carpet").tolist(), expect, atol=1e-5)


# ================================================================== keyword search

def test_inverted_index_posting_lists(M):
    rt = M.rt
    index = rt.inverted_index(rt.DOCS)
    assert dict(index["cat"]) == {0: 1, 2: 1, 3: 1}
    assert dict(index["the"]) == {0: 2, 1: 1, 2: 2, 5: 1, 6: 1, 8: 2}
    assert dict(index["miso"]) == {3: 1}
    assert "rug" in index and "rugs" in index and dict(index["rug"]) == {1: 1}


def test_idf_and_saturation(M):
    rt = M.rt
    assert [round(rt.idf(9, n), 2) for n in (6, 3, 1)] == [0.43, 1.05, 1.9]
    assert rt.idf(9, 9) > 0                                                  # the "+1" form is never negative
    assert [round(rt.tf_part(t), 2) for t in (1, 2, 10)] == [1.0, 1.38, 1.96]
    assert round(22 / 11.2, 2) == 1.96 and round(4.4 / 3.2, 2) == 1.38
    assert all(rt.tf_part(t) < 2.2 for t in range(1, 1000))                  # never above k1 + 1
    assert rt.tf_part(1, rel_length=2.0) < rt.tf_part(1) < rt.tf_part(1, rel_length=0.5)   # long pages pay


def test_bm25_matches_the_formula(M):
    rt = M.rt
    lengths = [len(rt.words(d)) for d in rt.DOCS]
    avg = sum(lengths) / 9
    expect = []
    for d, text in enumerate(rt.DOCS):
        ws, total = rt.words(text), 0.0
        for w in rt.words("the cat"):
            tf = ws.count(w)
            if tf:
                n = sum(w in rt.words(t) for t in rt.DOCS)
                total += math.log(1 + (9 - n + 0.5) / (n + 0.5)) * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * lengths[d] / avg))
        expect.append(total)
    assert np.allclose(rt.bm25_scores("the cat").tolist(), expect, atol=1e-5)


def test_bm25_finds_names_and_misses_plurals(M):
    rt = M.rt
    assert rt.keyword_search("who owns Miso") == [3]                         # only one posting list touched
    assert abs(rt.bm25_scores("who owns Miso")[3].item() - 1.71) < 0.005     # 1.90 x 0.90 (7 words, longer than average)
    assert rt.keyword_search("rug") == [1]                                    # "rugs" is another word
    assert rt.keyword_search("what cleans rugs")[0] == 6
    assert rt.keyword_search("zebra") == []


# ================================================================== vector indexes

def test_doc_links_walk(M):
    rt = M.rt
    links = rt.DOC_LINKS
    assert all(i in links[j] for i in range(9) for j in links[i])            # every link goes both ways
    vecs, q = rt.DOC_VECTORS.tolist(), rt.embed("kitten on a carpet").tolist()
    assert rt.greedy_path(links, vecs, q, 5) == [5, 6, 1, 0]
    node, comparisons = rt.greedy_search(links, vecs, q, 5)
    assert node == 0 == rt.brute_force(vecs, q) and comparisons == 8
    assert [round(rt.dot(vecs[d], q), 2) for d in (5, 4, 6, 1, 8, 0, 2, 3)] == [0.0, 0.0, 0.5, 0.95, 0.0, 1.0, 0.71, 0.71]


def test_build_graph_links(M):
    rt = M.rt
    vectors = rt.random_unit_vectors(200, seed=3)
    graph = rt.build_graph(vectors, M=4)
    assert all(i in graph[j] or len(graph[j]) == 8 for i in range(200) for j in graph[i])
    assert max(len(g) for g in graph) <= 8                                   # at most 2M links
    # connected: a breadth-first walk from node 0 reaches every node
    seen, queue = {0}, [0]
    for n in queue:
        for m in graph[n]:
            if m not in seen:
                seen.add(m)
                queue.append(m)
    assert len(seen) == 200


def test_greedy_stops_at_a_local_best(M):
    rt = M.rt
    vectors = rt.random_unit_vectors(300, seed=5)
    graph, vecs = rt.build_graph(vectors, 4), vectors.tolist()
    for q in rt.random_unit_vectors(20, seed=6).tolist():
        node, comps = rt.greedy_search(graph, vecs, q, 0)
        assert all(rt.dot(vecs[n], q) <= rt.dot(vecs[node], q) for n in graph[node])
        assert comps < 300
        assert rt.beam_search(graph, vecs, q, 0, ef=1)[0][0] == node         # ef = 1 is greedy


def test_recall_and_cost(M):
    rt = M.rt
    idx = rt.two_layer_index(rt.random_unit_vectors(500), M=4)
    queries = rt.random_unit_vectors(50, seed=1)
    assert len(idx["top"]) == 115
    r1, c1 = rt.measure(idx, queries, ef=1, layers=1)
    r2, c2 = rt.measure(idx, queries, ef=1, layers=2)
    r8, c8 = rt.measure(idx, queries, ef=8, layers=1)
    assert (round(r1, 2), round(r2, 2), round(r8, 2)) == (0.42, 0.72, 0.96)
    assert r1 < r2 and r1 < r8 < 1.0                                         # approximate: still misses
    assert c1 < c8 < 60 < 500                                                # a tenth of brute force


# ================================================================== reranking

Q_VAC = "which company makes the robot vacuum"


def test_first_stage_ties_and_cross_encoder_splits(M):
    rt = M.rt
    first = rt.dense_search(Q_VAC, 3)
    assert first == [4, 5, 6]
    s = rt.dense_scores(Q_VAC).tolist()
    assert abs(s[4] - 1) < 1e-6 and abs(s[5] - 1) < 1e-6 and round(s[6], 2) == 0.71
    assert rt.rerank_features(Q_VAC, rt.DOCS[4]) == [0.0, 1.0]
    assert rt.rerank_features(Q_VAC, rt.DOCS[5]) == [0.75, 1.0]
    assert rt.rerank_features(Q_VAC, rt.DOCS[6]) == [0.25, 1.0]
    probs = [round(rt.cross_encoder(Q_VAC, rt.DOCS[d]), 2) for d in first]
    assert probs == [0.27, 0.88, 0.5]
    assert round(1 / (1 + math.exp(1)), 2) == 0.27 and round(1 / (1 + math.exp(-2)), 2) == 0.88
    assert rt.rerank(Q_VAC, first, keep=3) == [5, 6, 4]


def test_rerank_only_reorders(M):
    rt = M.rt
    for q, _ in rt.EVAL:
        cands = rt.dense_search(q, 3)
        kept = rt.rerank(q, cands, keep=2)
        assert len(kept) == 2 and set(kept) <= set(cands)                    # never adds a passage


def test_rerank_calls_once_per_candidate(M, monkeypatch):
    rt = M.rt
    calls = []
    real = rt.cross_encoder
    monkeypatch.setattr(rt, "cross_encoder", lambda q, p: calls.append(p) or real(q, p))
    rt.rerank(Q_VAC, [4, 5, 6, 0], keep=1)
    assert len(calls) == 4


# ================================================================== knowledge graphs

def test_adjacency_both_ways(M):
    rt = M.rt
    adj = rt.adjacency(rt.TRIPLES)
    assert adj["Ana"] == [("owns", "Miso"), ("works at", "Acme"), ("lives in", "Oslo")]
    assert adj["Acme"] == [("~works at", "Ana"), ("is in", "Oslo"), ("makes", "RX7")]
    assert sum(len(v) for v in adj.values()) == 2 * len(rt.TRIPLES)
    assert all(d < len(rt.DOCS) for *_, d in rt.TRIPLES)


def test_hops_and_paths(M):
    rt = M.rt
    adj = rt.adjacency(rt.TRIPLES)
    assert rt.follow(adj, "Ana", "works at") == ["Acme"]
    assert rt.two_hop(adj, "Ana", "works at", "makes") == ["RX7"]
    assert rt.follow(adj, "Miso", "~owns") == ["Ana"]
    assert rt.path(adj, "Miso", "RX7") == [("Miso", "~owns", "Ana"), ("Ana", "works at", "Acme"), ("Acme", "makes", "RX7")]
    assert rt.path(adj, "cat", "moon") == []
    assert rt.neighbourhood(adj, "Ana", 0) == {"Ana"}
    assert rt.neighbourhood(adj, "Ana", 1) == {"Ana", "Miso", "Acme", "Oslo"}
    assert rt.neighbourhood(adj, "Ana", 2) == {"Ana", "Miso", "Acme", "Oslo", "cat", "RX7"}


def test_find_entity(M):
    rt = M.rt
    assert rt.find_entity("What does Ana's employer make?") == "Ana"
    assert rt.find_entity("what circles our planet") in {"moon", "earth"}      # by embedding
    assert len(rt.entities()) == 12


def test_chunk_search_misses_the_second_hop(M):
    rt = M.rt
    q = "What does Ana's employer make?"
    assert rt.keyword_search(q) == [7, 4, 3]                                 # the Ana documents, not d5
    assert 5 not in rt.keyword_search(q)


# ================================================================== RAG pipeline

TEXT = "Miso is a cat owned by Ana who works at Acme"


def test_chunk_overlap(M):
    rt = M.rt
    assert rt.chunk(TEXT, 6, 2) == ["Miso is a cat owned by", "owned by Ana who works at", "works at Acme"]
    assert rt.chunk(TEXT, 6, 0) == ["Miso is a cat owned by", "Ana who works at Acme"]
    assert rt.chunk("one two three", 6, 2) == ["one two three"]
    ten = " ".join(str(i) for i in range(10))
    assert rt.chunk(ten, 6, 2) == ["0 1 2 3 4 5", "4 5 6 7 8 9"]                # no chunk that is only overlap


def test_contextual_chunks_find_a_lost_subject(M):
    rt = M.rt
    plain = rt.chunk(TEXT, 6, 2)
    ctx = rt.add_context(plain, "From Ana's profile")
    assert ctx[2] == "From Ana's profile: works at Acme"
    q = "where does Ana work"
    assert rt.bm25_scores(q, docs=plain)[2].item() == 0                     # "works" is not "work"; no "Ana"
    assert rt.bm25_scores(q, docs=ctx)[2].item() > 0                        # the context line puts Ana back


def test_rrf(M):
    rt = M.rt
    assert rt.rrf([[7, 4, 3], [4, 5, 6, 0]]) == [4, 7, 5, 3, 6, 0]
    assert round(1 / 62 + 1 / 61, 4) == 0.0325 and round(1 / 61, 4) == 0.0164
    assert rt.rrf([[1], [2, 3]])[0] == 1                                     # equal scores: first list first
    assert rt.rrf([[1, 9], [9, 1]], k=60) == [1, 9]
    # second in both beats first in one only
    assert rt.rrf([[1, 2], [3, 2]])[0] == 2 and 2 / 62 > 1 / 61


def test_hybrid_recall(M):
    rt = M.rt
    assert rt.keyword_search("where does Ana work") == [7, 4, 3]
    assert rt.dense_search("where does Ana work") == [4, 5, 6, 0]
    assert rt.hybrid_search("where does Ana work")[0] == 4
    r = [round(rt.recall_at_k(f, 1), 2) for f in (rt.keyword_search, rt.dense_search, rt.hybrid_search)]
    assert r == [0.67, 0.5, 1.0]
    assert rt.recall_at_k(rt.hybrid_search, 2) == 1.0


def test_prompt_budget_and_numbers(M):
    rt = M.rt
    passages = [rt.DOCS[4], rt.DOCS[7], rt.DOCS[5]]                          # 6 + 4 + 6 words
    messages, used = rt.build_prompt("where does Ana work", passages, budget=10)
    assert used == passages[:2]
    assert [m["role"] for m in messages] == ["system", "user"]
    user = messages[1]["content"]
    assert "[1] Ana works at Acme in Oslo" in user and "[2] Ana lives in Oslo" in user and "[3]" not in user
    assert user.endswith("Question: where does Ana work")
    assert "cite" in messages[0]["content"] and "don't know" in messages[0]["content"]


def test_rag_end_to_end(M):
    rt = M.rt
    messages, kept = rt.rag("who owns Miso")
    assert kept[0] == 3 and "[1] Miso is a cat owned by Ana" in messages[1]["content"]
    messages, kept = rt.rag("where does Ana work")
    assert kept[0] == 4


# ================================================================== GraphRAG

def test_communities(M):
    rt = M.rt
    assert rt.communities() == [["cat", "mat", "dog", "Miso"], ["kitten", "rug"],
                                ["Ana", "Acme", "Oslo", "RX7"], ["moon", "earth"]]
    groups = rt.communities()
    assert sorted(e for g in groups for e in g) == sorted(rt.entities())     # every entity in exactly one


def test_local_and_global(M):
    rt = M.rt
    local = rt.local_search("What does Ana's employer make?")
    assert "Acme makes RX7" in local and "Ana works at Acme" in local and "moon orbits earth" not in local
    themes = rt.global_search()
    assert len(themes) == 4
    assert themes[0] == "Theme 1: Ana works at Acme; Acme is in Oslo; Acme makes RX7; Ana lives in Oslo"
    # plain retrieval has nothing to go on for a whole-collection question
    assert rt.dense_scores("what are the main themes").tolist() == [0.0] * 9
    assert set(rt.keyword_search("what are the main themes")) <= {0, 1, 2, 5, 6, 8}   # only "the" matches


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
STEP = {"embedding-search", "keyword-search", "vector-indexes", "reranking", "knowledge-graphs",
        "rag-pipeline", "graphrag"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "retrieval.py"), encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            if not re.match(r"\s*#\s*</?concept:", line):
                continue
            m = MARKER.search(line)
            assert m and line.strip() == m.group(0), f"line {n}: {line!r}"
            closing, cid = m.group(1) == "/", m.group(2)
            assert cid in ids, f"line {n}: unknown concept id {cid!r}"
            if closing:
                assert stack and stack[-1][0] == cid, f"line {n}: unbalanced close {cid}"
                assert n - stack[-1][1] > 1, f"line {n}: empty region {cid}"
                stack.pop()
            else:
                assert cid not in [s[0] for s in stack], f"line {n}: {cid} nested in itself"
                stack.append((cid, n))
                seen.add(cid)
    assert not stack, f"unclosed: {stack}"
    assert seen == STEP


def test_marker_regions_are_short():
    """A page shows each region; keep them readable (<= 8 lines each, <= 6 code lines per id)."""
    with open(os.path.join(LEARN, "retrieval.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at, code = {}, {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                assert n - open_at[m.group(2)] - 1 <= 8, f"{m.group(2)} region at line {n} too long"
                body = [ln.strip() for ln in lines[open_at[m.group(2)] + 1:n]]
                code[m.group(2)] = code.get(m.group(2), 0) + sum(1 for ln in body if ln and not ln.startswith("#"))
            else:
                open_at[m.group(2)] = n
    assert all(v <= 6 for v in code.values()), code
