"""
app_evals.py -- Software course, phase 23, step 211 "Evaluating your app" (PLAN.md §21): how you
know the support bot answers "What's the refund policy?" well, and keeps doing so. The bot's
answers are typed `Answer(text, sources)` dicts, as on the earlier software pages.

NOTHING HERE CALLS A MODEL OR THE NETWORK. The bot's replies for two prompt versions are scripted,
the "judge" labels are written out by hand, and the claim checker is a word-overlap stand-in for
the model a real tool (Ragas, a Langfuse evaluator) would ask. Everything is plain Python, so real
PyTorch and minitorch (the numpy torch used in the app) give the same numbers.

  Part 1  Eval sets      a golden set of real cases with a code check each, a run over two prompt
                         versions, regressions that block a release, and agreement between two
                         graders: percent agreement and Cohen's kappa (Cohen 1960)
  Part 2  RAG evals      retrieval graded against labelled chunks: recall@k, reciprocal rank and
                         nDCG (Jarvelin & Kekalainen 2002, in the log2(rank + 1) form most tools
                         use); generation graded by faithfulness: split the answer into claims and
                         check each against the retrieved text (the idea of Ragas, Es et al. 2023)
  Part 3  Online evals   a stable random split of users, an A/B difference in a rate with a 95%
                         interval (normal approximation), guardrail metrics, and a ship decision
                         (Kohavi, Tang & Xu 2020)

    python packs/ai/python/app_evals.py               # real torch
    python packs/ai/python/app_evals.py --minitorch   # the numpy torch used in the app

Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.
"""

import math
import os
import re
import sys
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()


def mean(xs):
    return sum(xs) / len(xs)


# =====================================================================================
# Part 1 -- Eval sets: golden cases, code checks, regressions, grader agreement
# =====================================================================================
# Each golden case came from a trace: a real user question the bot got wrong or nearly wrong.
# `expect` is what a code check can test: the doc the answer must cite, or None when the bot
# should say it doesn't know (and cite nothing).

GOLDEN = [
    {"id": 1, "question": "What's the refund policy?", "expect": "refunds.md"},
    {"id": 2, "question": "Can I get my money back after 6 weeks?", "expect": "refunds.md"},
    {"id": 3, "question": "When will my order ship?", "expect": "shipping.md"},
    {"id": 4, "question": "How long is the hardware warranty?", "expect": "warranty.md"},
    {"id": 5, "question": "Do you sell gift cards?", "expect": None},
    {"id": 6, "question": "Where is my tracking number?", "expect": "shipping.md"},
]

# Scripted replies of the bot under two prompt versions (stand-ins for real model calls).
# v2 fixes cases 2 and 6, but now invents a gift-card answer for case 5.
REPLIES = {
    1: {
        1: {"text": "Refunds are accepted within 30 days with a receipt.", "sources": ["refunds.md"]},
        2: {"text": "Orders ship within 2 business days.", "sources": ["shipping.md"]},
        3: {"text": "Orders ship within 2 business days.", "sources": ["shipping.md"]},
        4: {"text": "Hardware has a 1 year warranty.", "sources": ["warranty.md"]},
        5: {"text": "I don't know.", "sources": []},
        6: {"text": "I don't know.", "sources": []},
    },
    2: {
        1: {"text": "Refunds are accepted within 30 days with a receipt.", "sources": ["refunds.md"]},
        2: {"text": "No: refunds are accepted within 30 days.", "sources": ["refunds.md"]},
        3: {"text": "Orders ship within 2 business days.", "sources": ["shipping.md"]},
        4: {"text": "Hardware has a 1 year warranty.", "sources": ["warranty.md"]},
        5: {"text": "Yes, gift cards can be refunded within 30 days.", "sources": ["refunds.md"]},
        6: {"text": "Tracking arrives by email.", "sources": ["shipping.md"]},
    },
}


def scripted_bot(version):
    """The bot under prompt `version`: question id -> Answer dict."""
    return lambda case: REPLIES[version][case["id"]]


def check(answer, case):
    """The code check: 1 if the answer cites the expected doc (or cites nothing when none is expected)."""
    # <concept:eval-sets>
    if case["expect"] is None:
        return int(answer["sources"] == [])              # should say it doesn't know
    return int(case["expect"] in answer["sources"])
    # </concept:eval-sets>


def run_eval(bot, cases=GOLDEN):
    """Score every golden case: {case id: 0 or 1}."""
    return {c["id"]: check(bot(c), c) for c in cases}


def regressions(old, new):
    """Case ids that passed before and fail now. Any one blocks the release, whatever the average."""
    return [i for i in old if old[i] == 1 and new[i] == 0]


def gate(old, new):
    """(average before, average after, regressed ids, ship?)."""
    bad = regressions(old, new)
    return round(mean(list(old.values())), 3), round(mean(list(new.values())), 3), bad, not bad


# Two graders, the same 10 answers, label 1 = pass, 0 = fail. A person and a model judge.
HUMAN = [1, 1, 1, 1, 1, 1, 1, 1, 0, 0]
JUDGE = [1, 1, 1, 1, 1, 1, 1, 0, 1, 0]
ALWAYS_PASS = [1] * 10


def percent_agreement(a, b):
    return sum(x == y for x, y in zip(a, b)) / len(a)


def chance_agreement(a, b):
    """How often two graders would agree if each labelled at random at its own rates."""
    labels = set(a) | set(b)
    return sum((a.count(k) / len(a)) * (b.count(k) / len(b)) for k in labels)


def cohens_kappa(a, b):
    """Cohen's kappa: agreement beyond chance, as a share of the most there could be beyond chance."""
    po, pe = percent_agreement(a, b), chance_agreement(a, b)
    return 1.0 if pe == 1 else (po - pe) / (1 - pe)


def confusion(a, b):
    """2 x 2 counts: rows a = pass / fail, columns b = pass / fail."""
    return [[sum(x == r and y == c for x, y in zip(a, b)) for c in (1, 0)] for r in (1, 0)]


# =====================================================================================
# Part 2 -- RAG evals: grade retrieval and generation separately
# =====================================================================================
# Chunks of the company docs, and for each test question a label per chunk: 2 = answers it,
# 1 = helps, 0 = not relevant. The ranked lists are what a retriever returned.

CHUNKS = {
    "refund-30d": "Refunds are accepted within 30 days of purchase with a receipt.",
    "receipt": "Keep your receipt: it is needed for refunds and warranty claims.",
    "ship": "Orders ship within 2 business days; tracking arrives by email.",
    "warranty": "Hardware has a 1 year warranty against defects.",
}

GRADES = {"refund-30d": 2, "receipt": 1, "ship": 0, "warranty": 0}   # for "What's the refund policy?"
RANKED = ["ship", "receipt", "refund-30d", "warranty"]               # what the retriever returned


def recall_at_k(ranked, relevant, k):
    """Share of the relevant chunks that made the top k."""
    return len(set(ranked[:k]) & set(relevant)) / len(relevant)


def reciprocal_rank(ranked, relevant):
    """1 / rank of the first relevant chunk (0 if none). Averaged over questions, this is MRR."""
    return next((1 / (i + 1) for i, c in enumerate(ranked) if c in relevant), 0.0)


def dcg(grades):
    """Discounted cumulative gain: each grade divided by log2(rank + 1)."""
    return sum(g / math.log2(i + 2) for i, g in enumerate(grades))


def ndcg(ranked, grades, k=None):
    """DCG of this order over DCG of the best possible order: 1.0 means perfectly ranked."""
    k = k or len(ranked)
    # <concept:rag-evals>
    got = dcg([grades.get(c, 0) for c in ranked[:k]])
    best = dcg(sorted(grades.values(), reverse=True)[:k])
    return got / best if best else 0.0
    # </concept:rag-evals>


STOP = {"the", "and", "are", "you", "your", "with", "need", "for", "can", "will", "that", "this", "have", "from", "they", "our"}


def content_words(text):
    """Lower-case words, plural "s" dropped, short and filler words removed; numbers kept."""
    out = set()
    for w in re.findall(r"[a-z0-9]+", text.lower()):
        w = w[:-1] if w.endswith("s") and len(w) > 3 else w
        if w not in STOP and (len(w) > 3 or w.isdigit()):
            out.add(w)
    return out


def claims(answer_text):
    """Split an answer into claims: here one per sentence (a real tool asks a model to do this)."""
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+", answer_text) if s.strip()]


def supported(claim, context):
    """Stand-in verifier: every content word of the claim appears in the retrieved text."""
    return content_words(claim) <= content_words(context)


def faithfulness(answer_text, context):
    """Share of the answer's claims supported by the retrieved text (Ragas' faithfulness idea)."""
    cs = claims(answer_text)
    return sum(supported(c, context) for c in cs) / len(cs) if cs else 0.0


ANSWER = "Refunds are accepted within 30 days. You need a receipt. Refunds reach your card within 5 days."


def diagnose(recall, faith, bar=0.8):
    """Which half to fix: retrieval first, since the model can't use text it never saw."""
    if recall < bar:
        return "fix retrieval"
    if faith < bar:
        return "fix generation"
    return "ok"


# Four test questions: (recall@3, faithfulness) of the bot on each.
RAG_CASES = [
    ("refund policy", 1.0, 1.0),
    ("money back after 6 weeks", 0.5, 1.0),
    ("gift cards", 1.0, 0.5),
    ("tracking", 0.0, 0.0),
]


# =====================================================================================
# Part 3 -- Online evals: an A/B test on live traffic
# =====================================================================================
# Users are split at random but stably (the same user always sees the same version) by hashing
# their id. The primary metric is the share of conversations resolved without a human; the
# guardrails must not get worse. The interval uses the normal approximation: the difference
# +/- 1.96 standard errors, where each arm's SE is sqrt(p (1 - p) / n) as on the `evals` page.

def arm(user_id, salt="prompt-v2-test"):
    """'A' (control) or 'B' (treatment), stable for a user."""
    return "AB"[zlib.crc32(f"{salt}:{user_id}".encode()) % 2]


def diff_ci(resolved_a, n_a, resolved_b, n_b, z=1.96):
    """(B rate - A rate, low, high) of the 95% interval, rounded to 3 places."""
    # <concept:online-evals>
    pa, pb = resolved_a / n_a, resolved_b / n_b
    se = math.sqrt(pa * (1 - pa) / n_a + pb * (1 - pb) / n_b)
    d = pb - pa
    return round(d, 3), round(d - z * se, 3), round(d + z * se, 3)
    # </concept:online-evals>


GUARDRAILS = {                      # name: (A, B, worst allowed change B - A)
    "p95 latency s": (2.4, 2.5, 0.3),
    "cost per chat $": (0.010, 0.011, 0.002),
    "complaint rate": (0.020, 0.022, 0.005),
}


def broken_guardrails(guardrails=GUARDRAILS):
    return [name for name, (a, b, limit) in guardrails.items() if b - a > limit]


def decide(ci, guardrails=GUARDRAILS):
    """Ship only if the primary metric's interval is above 0 and no guardrail broke."""
    _, low, high = ci
    if broken_guardrails(guardrails):
        return "don't ship: guardrail"
    if low > 0:
        return "ship"
    if high < 0:
        return "don't ship: worse"
    return "keep running"


def user_signals(events):
    """Count implicit and explicit feedback in logged events, per kind."""
    out = {"thumbs_up": 0, "thumbs_down": 0, "retry": 0, "edit": 0, "escalate": 0}
    for e in events:
        out[e] += 1
    return out


if __name__ == "__main__":
    v1, v2 = run_eval(scripted_bot(1)), run_eval(scripted_bot(2))
    print("gate:", gate(v1, v2))
    print("agreement", percent_agreement(HUMAN, JUDGE), "kappa", round(cohens_kappa(HUMAN, JUDGE), 3))
    print("nDCG", round(ndcg(RANKED, GRADES), 3), "faithfulness", round(faithfulness(ANSWER, CHUNKS["refund-30d"]), 3))
    print("A/B", diff_ci(620, 1000, 660, 1000), decide(diff_ci(620, 1000, 660, 1000)))
