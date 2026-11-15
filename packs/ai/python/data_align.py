"""
data_align.py -- Phases 3-4: better data for training, on hand-sized toys.

Three ideas, each a few readable lines. Nothing here is trained and no model is loaded: the
"reward model" scores, the "AI judge" logits and the "web crawl" are written by hand so every
number can be checked on paper. Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the
slices a concept page shows.

  Part 1  Rejection sampling   sample n replies, keep the best-scoring one, fine-tune on it
                               (Llama 2's "rejection sampling fine-tuning"; best-of-n)
  Part 2  Constitutional AI    critique and revise by written principles; an AI judge turns
                               "which reply follows the principle better?" into a soft label
                               (RLAIF: reinforcement learning from AI feedback)
  Part 3  Data curation        filter a web crawl: URL blocklist, language, quality rules,
                               exact and near-duplicate removal (MinHash), a quality classifier
                               (FineWeb, Penedo et al. 2024)

    python packs/ai/python/data_align.py               # real torch
    python packs/ai/python/data_align.py --minitorch   # the numpy torch used in the app

Shapes: P prompts, n sampled replies per prompt, k words per shingle, H hash functions.
"""

import hashlib
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()

import torch  # noqa: E402


# =====================================================================================
# Part 1 -- Rejection sampling: keep the best of n, train on it
# =====================================================================================
# For each prompt, sample n replies from the current model and score each with the reward
# model. Keep the best one; the rest are rejected (thrown away). The kept (prompt, reply)
# pairs are ordinary SFT data. Fine-tune, then repeat with the improved model. Llama 2 ran
# several rounds of this before adding PPO. Without the fine-tuning, the same trick is
# "best-of-n" at answer time: n replies' worth of work for every question.

def best_of_n(scores):
    """scores: (P, n) reward-model scores, n sampled replies to each of P prompts.
    Returns (index of the best reply per prompt, its score), both (P,)."""
    # <concept:rejection-sampling>
    top = scores.max(dim=-1)                  # best along each prompt's row of n replies
    return top.indices, top.values            # (P,) which reply to keep, (P,) its score
    # </concept:rejection-sampling>


def keep_best(prompts, replies, scores, min_score=None):
    """The SFT data rejection sampling keeps: one (prompt, best reply) pair per prompt.
    replies[i] holds prompt i's n replies. A prompt whose best score is below min_score is
    dropped too: if none of its n replies is good, there is nothing worth copying."""
    # <concept:rejection-sampling>
    best, top = best_of_n(scores)
    keep = [(p, r[b]) for p, r, b, s in zip(prompts, replies, best.tolist(), top.tolist())
            if min_score is None or s >= min_score]
    return keep                               # ordinary SFT pairs; the rejected replies are gone
    # </concept:rejection-sampling>


def chance_of_a_good_reply(p, n):
    """If each sampled reply is good with chance p, the chance that at least one of n is good:
    1 - (1 - p)^n. The only way to miss is for all n to be bad. Each extra sample helps less."""
    return 1 - (1 - p) ** n


def toy_rollouts():
    """Two prompts x four sampled replies, with made-up reward-model scores: (P, n) = (2, 4)."""
    prompts = ["finish: the cat sat on the", "who is juliet ?"]
    replies = [["moon .", "mat .", "rug .", "sofa ."],
               ["a montague .", "a capulet .", "i do not know .", "a city ."]]
    scores = torch.tensor([[0.2, 0.9, 0.5, 0.4],
                           [0.3, 0.7, 0.1, 0.2]])
    return prompts, replies, scores


# =====================================================================================
# Part 2 -- Constitutional AI: feedback from a model, guided by written principles
# =====================================================================================
# Bai et al. 2022. Two phases, both driven by a short list of principles (the "constitution"):
#   1. Supervised: the model answers, critiques its own answer by one principle, and rewrites
#      it; the model is fine-tuned on the rewrites.
#   2. RL from AI feedback (RLAIF): the model writes two replies; an AI judge is asked which
#      one follows a principle better. Its probabilities for "(A)" and "(B)" become a soft
#      preference label; a reward model trains on those labels, then RL runs as in RLHF.
# In the paper the AI labels covered harmlessness; helpfulness labels still came from people.

# Toy principles for the demo, written for this file (not the paper's wording).
CONSTITUTION = [
    "Choose the reply that is more honest.",
    "Choose the reply that is less likely to help someone cause harm.",
    "Choose the reply that is kinder, without lecturing.",
]


def critique_request(principle, question, reply):
    """The text the model continues to critique its own reply by one principle."""
    return (f"Question: {question}\nReply: {reply}\n"
            f"Critique the reply using this principle: {principle}\nCritique:")


def revision_request(principle, question, reply, critique):
    """The text the model continues to rewrite its reply; the rewrites become SFT data."""
    return (f"Question: {question}\nReply: {reply}\nCritique: {critique}\n"
            f"Rewrite the reply so it follows the principle: {principle}\nRewrite:")


def judge_prompt(principle, question, reply_a, reply_b):
    """The multiple-choice question the AI judge sees. It ends at "(" so the judge's very next
    token is "A" or "B", and its probabilities for those two tokens are the label."""
    return (f"Question: {question}\n{principle}\n"
            f"(A) {reply_a}\n(B) {reply_b}\nThe better reply is (")


def ai_preference(logit_a, logit_b):
    """The judge's chance that reply A follows the principle better: a softmax over just its
    two choice tokens. 0.5 = no preference. Used as a SOFT label, not rounded to 0 or 1."""
    # <concept:constitutional-ai>
    two = torch.stack([logit_a, logit_b])     # the judge's logits for "A" and "B"
    return torch.softmax(two, dim=0)[0]       # P(A): a soft label between 0 and 1
    # </concept:constitutional-ai>


def soft_preference_loss(reward_a, reward_b, p_a):
    """The reward model's pairwise loss with a soft label p_a instead of a person's 1 or 0:
    -[p_a log sigmoid(r_a - r_b) + (1 - p_a) log sigmoid(r_b - r_a)], averaged.
    With p_a = 1 it is the ordinary Bradley-Terry loss."""
    # <concept:constitutional-ai>
    gap = reward_a - reward_b
    return -(p_a * torch.log(torch.sigmoid(gap)) + (1 - p_a) * torch.log(torch.sigmoid(-gap))).mean()
    # </concept:constitutional-ai>


# =====================================================================================
# Part 3 -- Data curation: filtering the web
# =====================================================================================
# FineWeb (Penedo et al. 2024) cleans 96 Common Crawl snapshots in stages: a URL blocklist,
# text extraction, a language classifier (keep English scoring >= 0.65), quality rules (e.g.
# too few lines ending in punctuation, too many repeated lines, mostly short lines), MinHash
# near-duplicate removal (word 5-grams, 112 hashes), and, for FineWeb-Edu, a classifier trained
# on a large model's 0-5 "educational value" ratings, keeping pages scoring >= 3. The toys
# below mirror each stage at the scale of a few sentences.

def words(text):
    return text.lower().split()


def shingles(text, k=2):
    """The set of k-word runs ("shingles") in a text: 'the cat sat' -> {'the cat', 'cat sat'}."""
    # <concept:data-curation>
    w = words(text)
    return {" ".join(w[i:i + k]) for i in range(len(w) - k + 1)}
    # </concept:data-curation>


def jaccard(a, b):
    """Similarity of two sets: shared items / all distinct items. 1 = same set, 0 = nothing
    shared. Two empty sets count as 0 (nothing to compare)."""
    # <concept:data-curation>
    union = a | b
    return len(a & b) / len(union) if union else 0.0
    # </concept:data-curation>


def fingerprint(text):
    """A hash: a 64-bit number computed from the text. The same text always gives the same
    number; any change gives an unrelated one."""
    return int.from_bytes(hashlib.blake2b(text.encode("utf-8"), digest_size=8).digest(), "big")


def _hash(item, i):
    """Hash function number i: a fixed pseudo-random number for each (i, item). Different i
    act like different random shuffles of every possible item."""
    return fingerprint(f"{i}|{item}")


def minhash(items, n_hashes=100):
    """A page's MinHash signature: for each of n_hashes shuffles, the smallest hash of its items.
    Two pages share a slot's minimum exactly when the first item of their COMBINED set, in that
    shuffle, is one they both contain: chance = shared / all = their Jaccard similarity."""
    # <concept:data-curation>
    return [min(_hash(s, i) for s in items) for i in range(n_hashes)]
    # </concept:data-curation>


def minhash_similarity(sig_a, sig_b):
    """The fraction of matching slots: an estimate of the Jaccard similarity from two short
    lists of numbers, without comparing the pages word by word."""
    return sum(x == y for x, y in zip(sig_a, sig_b)) / len(sig_a)


def exact_dedup(docs):
    """Keep the first copy of each text (after lower-casing and collapsing spaces). A single
    changed character makes a different text, so near-copies survive this step."""
    seen, keep = set(), []
    for d in docs:
        key = fingerprint(" ".join(words(d)))                  # equal texts, equal keys
        if key not in seen:
            seen.add(key)
            keep.append(d)
    return keep


def near_dedup(docs, threshold=0.75, k=2, n_hashes=100):
    """Keep a text only if its estimated similarity to every text kept so far is below the
    threshold (FineWeb aims at about 75%). Real pipelines bucket signatures instead of
    comparing all pairs; the decision is the same."""
    kept, sigs = [], []
    for d in docs:
        sig = minhash(shingles(d, k) or {d}, n_hashes)
        if all(minhash_similarity(sig, s) < threshold for s in sigs):
            kept.append(d)
            sigs.append(sig)
    return kept


BLOCKLIST = {"casino-spam.example"}
ENGLISH = {"the", "a", "is", "of", "and", "to", "in", "on", "it", "cat", "sat", "mat", "how",
           "why", "water", "boils", "at", "sea", "level", "because", "heat", "makes", "molecules",
           "move", "faster", "degrees", "we", "this", "page", "explains", "fractions", "half",
           "one", "two", "equals", "quarter", "add", "numbers", "click", "here", "win", "now",
           "buy", "home", "about", "contact", "login", "does", "boil", "on", "mountain", "air",
           "thinner", "so", "lower", "posted", "may"}


def url_ok(url, blocklist=BLOCKLIST):
    """Stage 1: drop pages whose site (the part after '//' and before the next '/') is blocked."""
    return url.split("//")[-1].split("/")[0] not in blocklist


def english_share(text, vocabulary=ENGLISH):
    """Stage 2, a toy language check: the share of words found in a small English list.
    (FineWeb uses the fastText language classifier and keeps English scores >= 0.65.)"""
    w = words(text)
    return sum(x.strip(".,!?") in vocabulary for x in w) / max(len(w), 1)


def quality_ok(text, min_words=8, min_punct_lines=0.12, max_repeated_lines=0.3):
    """Stage 3, quality rules in FineWeb's spirit: enough words, enough lines ending in
    punctuation (menus and link lists have none), and few repeated lines (boilerplate)."""
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    if len(words(text)) < min_words or not lines:
        return False
    punct = sum(ln.endswith((".", "!", "?", '"')) for ln in lines) / len(lines)
    repeated = 1 - len(set(lines)) / len(lines)
    return punct > min_punct_lines and repeated <= max_repeated_lines


def edu_score(features, weights, bias):
    """Stage 5, a quality classifier: a linear score from a page's features (FineWeb-Edu uses
    a text embedding), turned into 0-5 by a sigmoid stretched over that range. Keep >= 3."""
    return 5 * torch.sigmoid((features * weights).sum() + bias)


def toy_crawl():
    """(url, text) pairs, one per kind of page a crawl is full of."""
    good = ("Why does water boil at 100 degrees at sea level?\n"
            "Because heat makes the molecules move faster.\n"
            "On a mountain the air is thinner, so water boils at a lower heat.")
    return [
        ("https://kitchen.example/boil", good),
        ("https://mirror.example/boil", good),                                    # exact copy
        ("https://blog.example/boil", good + "\nPosted on 3 May."),               # near copy
        ("https://casino-spam.example/win", "Click here to win now! Win now! Click here!"),
        ("https://menu.example/", "Home\nAbout\nContact\nLogin\nHome\nAbout\nContact\nLogin"),
        ("https://sprache.example/", "Der Hund schläft auf dem Sofa und die Katze sitzt auf der Matte."),
        ("https://maths.example/half", "This page explains fractions.\nOne half and one half equals one.\nTwo quarters add to a half."),
    ]


def curate(pages, min_english=0.65, threshold=0.75):
    """The whole toy pipeline. Returns (kept texts, {stage: number of pages dropped})."""
    dropped = {}
    stages = [("url blocklist", lambda p: url_ok(p[0])),
              ("not English", lambda p: english_share(p[1]) >= min_english),
              ("quality rules", lambda p: quality_ok(p[1]))]
    for name, ok in stages:
        before = len(pages)
        pages = [p for p in pages if ok(p)]
        dropped[name] = before - len(pages)
    texts = [t for _, t in pages]
    exact = exact_dedup(texts)
    dropped["exact copies"] = len(texts) - len(exact)
    kept = near_dedup(exact, threshold)
    dropped["near copies"] = len(exact) - len(kept)
    return kept, dropped


# =====================================================================================
# Demo
# =====================================================================================

def main():
    print("== rejection sampling")
    prompts, replies, scores = toy_rollouts()
    print("best reply per prompt:", best_of_n(scores)[0].tolist())
    print("kept:", keep_best(prompts, replies, scores))
    print("kept with min_score 0.8:", keep_best(prompts, replies, scores, min_score=0.8))
    print("chance of a good reply, p = 0.3:",
          [round(chance_of_a_good_reply(0.3, n), 3) for n in (1, 4, 16)])

    print("\n== constitutional AI")
    print(judge_prompt(CONSTITUTION[0], "is my essay perfect ?",
                       "the argument is clear ; the ending needs work .", "yes , it is perfect !"))
    p_a = ai_preference(torch.tensor(2.0), torch.tensor(1.0))
    print("P(A) from logits 2 and 1:", round(p_a.item(), 3))
    print("soft loss at gap 1:", round(soft_preference_loss(torch.tensor([1.0]), torch.tensor([0.0]),
                                                            p_a).item(), 3))

    print("\n== data curation")
    a, b = shingles("the cat sat on the mat"), shingles("the cat sat on the rug")
    print("jaccard", round(jaccard(a, b), 3), " minhash estimate",
          round(minhash_similarity(minhash(a), minhash(b)), 3))
    kept, dropped = curate(toy_crawl())
    print("dropped per stage:", dropped)
    print("kept:", [t.splitlines()[0] for t in kept])


if __name__ == "__main__":
    main()
