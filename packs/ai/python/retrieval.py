"""
retrieval.py -- Phase 8, step 43: retrieval and RAG (retrieval-augmented generation), built on
one tiny shared corpus of nine one-line documents, so every page reuses the last page's pieces.

Nothing here is trained and no model is loaded. The "embedding model" is a hand-made table
that gives a few words a 4-number meaning vector (animal, home, company, space); a passage's
embedding is the sum of its words' vectors, scaled to length 1. The cross-encoder is a
classification head on two hand-made features. The knowledge graph's triples were extracted
by hand, where GraphRAG would ask an LLM (large language model). Everything else is the real
algorithm, small: an inverted index with BM25 scoring, a navigable neighbour graph with greedy
and beam search (one layer and two, as in HNSW), reciprocal rank fusion, chunking, prompt
assembly with numbered sources, adjacency lists, breadth-first search and label propagation.
Every function runs in well under a second under real PyTorch and under minitorch (the numpy
torch used in the app). Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the slices a
concept page shows.

  Part 0  The corpus         DOCS, words(), the hand-made word vectors
  Part 1  Embedding search   embed a passage; score every passage by cosine similarity; top k
  Part 2  Keyword search     inverted index (word -> posting list) and BM25 scoring
  Part 3  Vector indexes     a navigable neighbour graph, greedy and beam search, two layers
  Part 4  Reranking          a toy cross-encoder reads query and passage together
  Part 5  Knowledge graphs   triples -> adjacency lists; follow edges; breadth-first paths
  Part 6  RAG pipeline       chunk (with context), hybrid search + reciprocal rank fusion, rerank, prompt
  Part 7  GraphRAG           communities by label propagation; local vs global search

    python packs/ai/python/retrieval.py               # real torch
    python packs/ai/python/retrieval.py --minitorch   # the numpy torch used in the app

Shapes: N passages (documents or chunks), D = 4 meaning dimensions, M links per node.
"""

import heapq
import math
import os
import random
import re
import sys
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()

import torch  # noqa: E402


# =====================================================================================
# Part 0 -- The corpus: nine one-line documents, shared by every page of the step
# =====================================================================================

DOCS = [
    "the cat sat on the mat",                 # 0
    "a kitten sleeps on the rug",             # 1
    "the dog chased the cat",                 # 2
    "Miso is a cat owned by Ana",             # 3
    "Ana works at Acme in Oslo",              # 4
    "Acme makes the RX7 robot vacuum",        # 5
    "the RX7 vacuum cleans rugs",             # 6
    "Ana lives in Oslo",                      # 7
    "the moon orbits the earth",              # 8
]


def words(text):
    """Lower-case words and numbers: "Ana's RX7" -> ["ana", "s", "rx7"]."""
    return re.findall(r"[a-z0-9]+", text.lower())


# A hand-made "embedding model": a meaning vector for a few words, over four meanings.
# Real embedding models learn about 1,000 dimensions from data; here we write 4 by hand.
MEANINGS = ["animal", "home", "company", "space"]
_ANIMAL, _HOME, _COMPANY, _SPACE = ([1.0 if i == j else 0.0 for j in range(4)] for i in range(4))
WORD_VECTORS = {
    **{w: _ANIMAL for w in ["cat", "cats", "kitten", "kittens", "dog", "dogs", "pet", "pets"]},
    **{w: _HOME for w in ["mat", "mats", "rug", "rugs", "carpet", "sleeps", "sleep", "resting"]},
    **{w: _COMPANY for w in ["acme", "company", "works", "work", "employer", "makes", "robot", "vacuum"]},
    **{w: _SPACE for w in ["moon", "earth", "orbits", "planet", "sky"]},
}
STOPWORDS = {"the", "a", "an", "is", "on", "at", "by", "in", "and", "of", "to", "s",
             "what", "which", "who", "where", "does", "did", "do"}


def content_words(text):
    """The words that carry meaning: "which company makes the robot" -> company, makes, robot."""
    return [w for w in words(text) if w not in STOPWORDS]


def top_k(scores, k):
    """Indices of the k largest scores, best first; ties keep the lower index first."""
    return sorted(range(len(scores)), key=lambda i: -scores[i])[:k]


# =====================================================================================
# Part 1 -- Embedding search: one vector per passage; similar meanings land close together
# =====================================================================================

def embed(text):
    """Text -> (D,) vector of length 1. Unknown words add nothing; a text with no known words
    stays the zero vector, which scores 0 against everything."""
    # <concept:embedding-search>
    v = torch.tensor([WORD_VECTORS.get(w, [0.0] * 4) for w in words(text)]).sum(dim=0)
    length = (v * v).sum().sqrt().item()                 # the arrow's length
    return v / length if length > 0 else v               # length 1: only the direction counts
    # </concept:embedding-search>


DOC_VECTORS = torch.stack([embed(d) for d in DOCS])     # (N, D), computed once, ahead of time


def dense_scores(query, passage_vectors=None):
    """Cosine similarity of the query with every passage: (N,)."""
    passage_vectors = DOC_VECTORS if passage_vectors is None else passage_vectors
    # <concept:embedding-search>
    return passage_vectors @ embed(query)                    # (N, D) @ (D,) -> one score per passage
    # </concept:embedding-search>


def dense_search(query, k=4):
    """Brute-force search: score every passage, keep the top k (exact, but scans all N)."""
    return top_k(dense_scores(query).tolist(), k)


# =====================================================================================
# Part 2 -- Keyword search: an inverted index and BM25
# =====================================================================================
# BM25 ("Best Match 25", Robertson and others, 1994): for each query word found in a document,
# add   IDF(word) * tf * (k1 + 1) / (tf + k1 * (1 - b + b * length / average length))
# tf = how often the word appears in the document. IDF (inverse document frequency) makes rare
# words count more. k1 sets how fast repeats stop helping; b how much long documents are
# penalised. The IDF below is the "+1" form used by Lucene, which is never negative.

def inverted_index(docs):
    """word -> {doc id: count}. Each inner dict is that word's posting list."""
    index = {}
    for d, text in enumerate(docs):
        for w in words(text):
            index.setdefault(w, Counter())[d] += 1
    return index


def idf(n_docs, n_with):
    """Rarity weight: large for a word in few documents, small for a word in most."""
    return math.log(1 + (n_docs - n_with + 0.5) / (n_with + 0.5))


def tf_part(tf, k1=1.2, b=0.75, rel_length=1.0):
    """BM25's count part: 1 match gives 1.0 at average length; it never exceeds k1 + 1."""
    return tf * (k1 + 1) / (tf + k1 * (1 - b + b * rel_length))


def bm25_scores(query, docs=None, index=None, k1=1.2, b=0.75):
    """(N,) BM25 score of every document. Only the query words' posting lists are touched."""
    docs = DOCS if docs is None else docs
    index = inverted_index(docs) if index is None else index
    lengths = [len(words(t)) for t in docs]
    avg, n = sum(lengths) / len(docs), len(docs)
    scores = [0.0] * n
    # <concept:keyword-search>
    for w in words(query):
        for d, tf in index.get(w, {}).items():          # only documents that contain w
            scores[d] += idf(n, len(index[w])) * tf * (k1 + 1) / (tf + k1 * (1 - b + b * lengths[d] / avg))
    # </concept:keyword-search>
    return torch.tensor(scores)


def keyword_search(query, k=4, docs=None):
    """The top k documents that contain at least one query word."""
    scores = bm25_scores(query, docs).tolist()
    return [d for d in top_k(scores, k) if scores[d] > 0]


# =====================================================================================
# Part 3 -- Vector indexes: a navigable neighbour graph (the idea behind HNSW)
# =====================================================================================
# Each vector is a node linked to a few similar ones. Search walks the links towards the query
# and compares the query with only the nodes it passes. "Closer" here means a larger cosine
# similarity (for length-1 vectors, the same order as a smaller distance).

def dot(a, b):
    """Dot product of two plain lists (per-node comparisons, as a graph walk makes them)."""
    return sum(x * y for x, y in zip(a, b))


# A small hand-made neighbour graph over the nine documents, as an index might link them:
# DOC_LINKS[i] lists the documents linked to document i (every link goes both ways).
DOC_LINKS = [[1, 2, 3], [0, 2, 6], [0, 1, 3], [0, 2, 4, 7], [3, 5, 7], [4, 6], [1, 5, 8], [3, 4], [6]]


def random_unit_vectors(n, dim=4, seed=0):
    """(n, dim) random directions of length 1. Python's `random`, so both backends agree."""
    r = random.Random(seed)
    rows = []
    for _ in range(n):
        v = [r.gauss(0.0, 1.0) for _ in range(dim)]
        s = math.sqrt(sum(x * x for x in v))
        rows.append([x / s for x in v])
    return torch.tensor(rows)


def build_graph(vectors, M=4):
    """Insert vectors one at a time; link each to its M most similar EARLIER vectors, both ways.
    Early nodes see few others, so their links reach far: the long-range shortcuts. A node
    keeps at most 2M links (its most similar ones). Real HNSW finds the M neighbours with its
    own search; brute force here keeps the code short. Returns a list of neighbour lists."""
    sims = (vectors @ vectors.T).tolist()
    graph = [[] for _ in sims]
    for i in range(1, len(sims)):
        for j in sorted(range(i), key=lambda j: -sims[i][j])[:M]:
            graph[i].append(j)
            graph[j].append(i)
            if len(graph[j]) > 2 * M:
                graph[j] = sorted(graph[j], key=lambda n: -sims[j][n])[:2 * M]
    return graph


def greedy_search(graph, vecs, query, entry=0):
    """Walk from `entry` to whichever neighbour is closer to the query, until none is.
    vecs: list of vectors (plain lists); query: a plain list. Returns (node, comparisons)."""
    seen = {entry: dot(vecs[entry], query)}              # every node compared with the query
    here = entry
    # <concept:vector-indexes>
    while True:
        for n in graph[here]:                            # compare the query with each neighbour
            if n not in seen: seen[n] = dot(vecs[n], query)
        best = max(graph[here], key=seen.get)
        if seen[best] <= seen[here]: return here, len(seen)   # no neighbour is closer: stop
        here = best                                      # step to the closest neighbour
    # </concept:vector-indexes>


def greedy_path(graph, vecs, query, entry=0):
    """The nodes greedy search visits, in order (for pictures and worked examples)."""
    path = [entry]
    while True:
        here = path[-1]
        best = max(graph[here], key=lambda n: dot(vecs[n], query))
        if dot(vecs[best], query) <= dot(vecs[here], query):
            return path
        path.append(best)


def beam_search(graph, vecs, query, entry=0, ef=8):
    """Greedy search with a candidate list: keep the ef best nodes found so far and expand the
    most promising unexpanded one, until none of them can improve the list. ef = 1 is greedy.
    Returns (nodes best first, comparisons)."""
    seen = {entry: dot(vecs[entry], query)}
    todo = [(-seen[entry], entry)]                       # max-heap of nodes to expand
    found = [(seen[entry], entry)]                       # min-heap of the ef best so far
    while todo:
        s, c = heapq.heappop(todo)
        if len(found) >= ef and -s < found[0][0]:
            break                                        # the best unexpanded node can't help
        for n in graph[c]:
            if n in seen:
                continue
            seen[n] = dot(vecs[n], query)
            if len(found) < ef or seen[n] > found[0][0]:
                heapq.heappush(todo, (-seen[n], n))
                heapq.heappush(found, (seen[n], n))
                if len(found) > ef:
                    heapq.heappop(found)
    return [n for _, n in sorted(found, reverse=True)], len(seen)


def two_layer_index(vectors, M=4, seed=0):
    """HNSW with two layers: every node is in the bottom layer; about 1 in M also in the top
    layer, whose graph has the same M but over far fewer nodes, so its links are long."""
    r = random.Random(seed)
    top = [i for i in range(len(vectors)) if r.random() < 1 / M]
    return {"vecs": vectors.tolist(), "graph": build_graph(vectors, M),
            "top": top, "top_graph": build_graph(vectors[top], M)}


def layered_search(index, query, ef=8, layers=2):
    """layers=2: greedy on the sparse top layer (the express train), then beam search on the
    bottom layer from where it stopped (the local train). layers=1 starts at node 0.
    query: plain list. Returns (best node, comparisons)."""
    vecs, entry, count = index["vecs"], 0, 0
    if layers == 2:
        top_vecs = [vecs[i] for i in index["top"]]
        t, count = greedy_search(index["top_graph"], top_vecs, query, 0)
        entry = index["top"][t]
    nodes, c = beam_search(index["graph"], vecs, query, entry, ef)
    return nodes[0], count + c


def brute_force(vecs, query):
    """The exact nearest node, comparing the query with all N."""
    return max(range(len(vecs)), key=lambda i: dot(vecs[i], query))


def measure(index, queries, ef=8, layers=2):
    """(recall@1, average comparisons): the share of queries whose true nearest node the
    index returns, and how many nodes each search compared (brute force compares all N)."""
    qs = queries.tolist()
    hits, comps = 0, 0
    for q in qs:
        node, c = layered_search(index, q, ef, layers)
        hits += node == brute_force(index["vecs"], q)
        comps += c
    return hits / len(qs), comps / len(qs)


# =====================================================================================
# Part 4 -- Reranking: a cross-encoder reads the query and one passage together
# =====================================================================================
# A real cross-encoder is a transformer that reads "[query] [SEP] [passage]" as one input and
# ends in a one-logit classification head, fine-tuned on (query, passage, relevant?) examples.
# Ours replaces the transformer with two features it can only compute by seeing both texts at
# once, and hand-sets the head's weights.

def word_sim(a, b):
    """1 for the same word, else the cosine of the two words' meaning vectors (0 if unknown)."""
    if a == b:
        return 1.0
    return dot(WORD_VECTORS.get(a, [0.0] * 4), WORD_VECTORS.get(b, [0.0] * 4))


def rerank_features(query, passage):
    """[exact, meaning]: the share of query words found word for word in the passage, and the
    average best meaning match of each query word among the passage's words."""
    q, p = content_words(query), content_words(passage)
    if not q or not p:
        return [0.0, 0.0]
    exact = sum(w in p for w in q) / len(q)
    meaning = sum(max(word_sim(w, c) for c in p) for w in q) / len(q)
    return [exact, meaning]


HEAD_W, HEAD_B = [4.0, 2.0], -3.0                        # the head's weights, set by hand


def cross_encoder(query, passage):
    """P(relevant): a one-logit classification head (sigmoid) on the pair's features."""
    # <concept:reranking>
    exact, meaning = rerank_features(query, passage)     # needs both texts at once
    logit = HEAD_W[0] * exact + HEAD_W[1] * meaning + HEAD_B
    return torch.sigmoid(torch.tensor(logit)).item()
    # </concept:reranking>


def rerank(query, candidates, keep=2, docs=None):
    """Score each first-stage candidate with the cross-encoder (one call per candidate) and
    keep the best `keep`, best first."""
    docs = DOCS if docs is None else docs
    # <concept:reranking>
    scores = [cross_encoder(query, docs[d]) for d in candidates]
    return [candidates[i] for i in top_k(scores, keep)]
    # </concept:reranking>


# =====================================================================================
# Part 5 -- Knowledge graphs: (subject, relation, object) triples as labelled edges
# =====================================================================================
# Hand-extracted from DOCS: (subject, relation, object, the document it came from).
TRIPLES = [
    ("cat", "sat on", "mat", 0),
    ("kitten", "sleeps on", "rug", 1),
    ("dog", "chased", "cat", 2),
    ("Miso", "is a", "cat", 3),
    ("Ana", "owns", "Miso", 3),
    ("Ana", "works at", "Acme", 4),
    ("Acme", "is in", "Oslo", 4),
    ("Acme", "makes", "RX7", 5),
    ("RX7", "cleans", "rug", 6),
    ("Ana", "lives in", "Oslo", 7),
    ("moon", "orbits", "earth", 8),
]


def adjacency(triples):
    """entity -> [(relation, other entity)]. Each edge is stored both ways; the backward copy
    has "~" in front: ("~owns", "Ana") under Miso means "Ana owns Miso"."""
    adj = {}
    # <concept:knowledge-graphs>
    for s, r, o, *_ in triples:
        adj.setdefault(s, []).append((r, o))            # s --r--> o
        adj.setdefault(o, []).append(("~" + r, s))      # the same edge, walked backwards
    # </concept:knowledge-graphs>
    return adj


def follow(adj, entity, relation):
    """Every entity one `relation` edge away: follow(adj, "Ana", "works at") -> ["Acme"]."""
    # <concept:knowledge-graphs>
    return [o for r, o in adj.get(entity, []) if r == relation]
    # </concept:knowledge-graphs>


def two_hop(adj, entity, r1, r2):
    """Follow r1, then r2: "what does Ana's employer make?" = two_hop(adj, "Ana", "works at", "makes")."""
    # <concept:knowledge-graphs>
    return [x for mid in follow(adj, entity, r1) for x in follow(adj, mid, r2)]
    # </concept:knowledge-graphs>


def neighbourhood(adj, start, hops=1):
    """Every entity within `hops` edges of `start` (breadth-first), including start."""
    reached, frontier = {start}, [start]
    for _ in range(hops):
        frontier = [o for e in frontier for _, o in adj.get(e, []) if o not in reached]
        reached.update(frontier)
    return reached


def path(adj, start, goal):
    """The shortest chain of edges from start to goal, found breadth-first: nearest entities
    first, so the first time we reach the goal is by the fewest hops. [] if none."""
    prev, queue = {start: None}, [start]
    for node in queue:
        for r, nxt in adj.get(node, []):
            if nxt not in prev:
                prev[nxt] = (node, r)
                queue.append(nxt)
    if goal not in prev:
        return []
    steps, node = [], goal
    while prev[node] is not None:
        before, r = prev[node]
        steps.append((before, r, node))
        node = before
    return steps[::-1]


def entities(triples=TRIPLES):
    """Every entity, in first-seen order."""
    seen = []
    for s, _, o, *_ in triples:
        for e in (s, o):
            if e not in seen:
                seen.append(e)
    return seen


def find_entity(text, triples=TRIPLES):
    """The entity a question is about: an exact name if one appears, else the entity whose
    name's embedding is closest to the question's (embedding search over entity names)."""
    names = entities(triples)
    ws = words(text)
    for e in names:
        if e.lower() in ws:
            return e
    q = embed(text)
    return max(names, key=lambda e: (embed(e) @ q).item())


# =====================================================================================
# Part 6 -- RAG pipeline: chunk, retrieve two ways, fuse, rerank, assemble the prompt
# =====================================================================================

def chunk(text, size=6, overlap=2):
    """Split a text into windows of `size` words, each starting `size - overlap` words after
    the last, so a fact cut at one edge is whole in the next chunk."""
    ws = text.split()
    step = size - overlap
    return [" ".join(ws[i:i + size]) for i in range(0, max(len(ws) - overlap, 1), step)]


def add_context(chunks, source):
    """Contextual chunks: start every chunk with a line saying where it comes from, before it is
    indexed, so a chunk that lost its subject ("works at Acme") is still found by it. (Anthropic's
    "contextual retrieval" has an LLM write that line for each chunk; here it is given.)"""
    return [f"{source}: {c}" for c in chunks]


def rrf(rankings, k=60):
    """Reciprocal rank fusion: merge ranked lists by  score = sum of 1 / (k + rank).
    Uses only ranks, so BM25 scores and cosines never need to be put on one scale."""
    # <concept:rag-pipeline>
    scores = {}
    for ranking in rankings:
        for rank, doc in enumerate(ranking, start=1):
            scores[doc] = scores.get(doc, 0.0) + 1 / (k + rank)
    return sorted(scores, key=lambda d: -scores[d])      # best fused score first
    # </concept:rag-pipeline>


def hybrid_search(query, k=4):
    """Both retrievers, top k each, fused by RRF."""
    return rrf([keyword_search(query, k), dense_search(query, k)])


def build_prompt(question, passages, budget=30):
    """Chat messages with numbered sources, adding passages best first while their words fit
    the budget (we count one token per word here). Returns (messages, sources used)."""
    used, total = [], 0
    for p in passages:
        n = len(words(p))
        if total + n > budget:
            break
        used.append(p)
        total += n
    sources = "\n".join(f"[{i}] {p}" for i, p in enumerate(used, start=1))
    return [
        {"role": "system", "content": "Answer only from the sources and cite them like [1]. "
                                      "If they don't contain the answer, say you don't know."},
        {"role": "user", "content": f"Sources:\n{sources}\n\nQuestion: {question}"},
    ], used


def rag(question, k=4, keep=2, budget=30):
    """The whole pipeline over DOCS (each one line, so each document is one chunk):
    hybrid search -> rerank -> prompt. Returns (messages, doc ids kept)."""
    fused = hybrid_search(question, k)
    kept = rerank(question, fused, keep)
    messages, _ = build_prompt(question, [DOCS[d] for d in kept], budget)
    return messages, kept


# Questions with the one document that answers each: a tiny test set for retrieval.
EVAL = [
    ("a kitten resting on a carpet", 1),
    ("who owns Miso", 3),
    ("which company makes the robot vacuum", 5),
    ("what circles our planet", 8),
    ("where does Ana work", 4),
    ("what cleans rugs", 6),
]


def recall_at_k(search, k, eval_set=EVAL):
    """The share of questions whose answering document is in the search's top k."""
    return sum(doc in search(q)[:k] for q, doc in eval_set) / len(eval_set)


# =====================================================================================
# Part 7 -- GraphRAG: communities of entities, pre-written summaries, local and global search
# =====================================================================================

def communities(triples=TRIPLES, rounds=10):
    """Label propagation: every entity starts as its own community; each round, each entity
    takes the label most common among itself and its neighbours (ties: the label of the
    best-connected entity). Stops when nothing changes. Returns a list of entity lists.
    (GraphRAG uses the Leiden algorithm; this is the simplest community step.)"""
    adj = adjacency(triples)
    order = entities(triples)
    degree = {e: len(adj[e]) for e in order}

    def vote(e, label):
        votes = Counter(label[m] for m in [e] + [o for _, o in adj[e]])
        return max(votes, key=lambda l: (votes[l], degree[l], -order.index(l)))

    label = {e: e for e in order}                        # everyone starts alone
    # <concept:graphrag>
    for _ in range(rounds):
        new = {e: vote(e, label) for e in order}         # all entities vote at once
        if new == label: break                           # nobody moved: done
        label = new
    # </concept:graphrag>
    groups = {}
    for e in order:
        groups.setdefault(label[e], []).append(e)
    return list(groups.values())


def fact(triple):
    s, r, o = triple[:3]
    return f"{s} {r} {o}"


def community_summaries(triples=TRIPLES):
    """One summary per community, written ahead of time: its facts, largest community first.
    (GraphRAG asks an LLM to write each summary as a short report.)"""
    out = []
    for group in communities(triples):
        facts = [fact(t) for t in triples if t[0] in group and t[2] in group]
        out.append("; ".join(facts))
    return sorted(out, key=lambda s: -len(s.split(";")))


def local_search(question, triples=TRIPLES, hops=2):
    """Start at the entity the question names; return every fact among entities within
    `hops` edges of it: the context for a question about specific things."""
    adj = adjacency(triples)
    # <concept:graphrag>
    near = neighbourhood(adj, find_entity(question, triples), hops)
    return [fact(t) for t in triples if t[0] in near and t[2] in near]
    # </concept:graphrag>


def global_search(triples=TRIPLES):
    """For "what are the main themes?": every community summary answers part of it, so all of
    them are combined. (GraphRAG's communities come in levels; at the chosen level an LLM answers
    from each summary in parallel, scores each answer's helpfulness, and combines the most helpful.)"""
    return [f"Theme {i}: {s}" for i, s in enumerate(community_summaries(triples), start=1)]


if __name__ == "__main__":
    print("dense  'a kitten resting on a carpet':", [DOCS[d] for d in dense_search("a kitten resting on a carpet")])
    print("bm25   'who owns Miso':", [DOCS[d] for d in keyword_search("who owns Miso")])
    idx = two_layer_index(random_unit_vectors(500), M=4)
    for layers in (1, 2):
        print(f"{layers} layer(s), ef=8: recall, comparisons =", measure(idx, random_unit_vectors(50, seed=1), 8, layers))
    print("rerank:", rerank("which company makes the robot vacuum", dense_search("which company makes the robot vacuum", 3), 3))
    print("2 hops:", two_hop(adjacency(TRIPLES), "Ana", "works at", "makes"))
    print("rag:", rag("who owns Miso")[0][1]["content"])
    print("communities:", communities())
    print("global:", global_search())
