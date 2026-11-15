"""
grading.py -- Phase 10, step 56 "Grading answers": three ways to score open-ended answers,
on hand-sized toys.

Nothing here is trained and no model is loaded: the "judge" is a small deterministic stand-in
with a bias built in on purpose, and every number can be checked on paper. The code is plain
Python, so it behaves the same under real torch and under minitorch. Regions fenced
`# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

  Part 1  Text metrics      BLEU (Papineni et al. 2002): clipped n-gram precision times a brevity
                            penalty; ROUGE-N (Lin 2004): n-gram recall against a reference
  Part 2  LLM-as-judge      a model grades answers (Zheng et al. 2023): single-answer scores vs
                            pairwise verdicts, position bias and the swap check, agreement with
                            human labels
  Part 3  Arena ratings     head-to-head votes into ratings: Elo (1978) updates one game at a
                            time; Bradley-Terry fits all votes at once (Chatbot Arena's switch,
                            December 2023); a rating range from resampled votes

    python packs/ai/python/grading.py               # prints each part's toy numbers
"""

import math
import random
import re


# =====================================================================================
# Part 1 -- BLEU and ROUGE: scoring by word overlap
# =====================================================================================
# BLEU was built to score machine translation against human reference translations. It counts
# how many of the candidate's n-grams (runs of n words) appear in a reference, "clipped" so a
# word repeated 7 times only counts as often as a reference uses it, takes the geometric mean of
# those precisions for n = 1..N (N = 4 in the paper), and multiplies by a brevity penalty so a
# very short candidate can't get perfect precision by saying almost nothing. ROUGE, built for
# summaries, flips it round: the share of the reference's n-grams the candidate recovered (recall).
# The toy uses N = 2 because the sentences are six words long.

def words(text):
    """Lower-case words, punctuation dropped."""
    return re.findall(r"[a-z0-9']+", text.lower())


def ngrams(text, n):
    """Every run of n words, in order, repeats kept."""
    w = words(text)
    return [tuple(w[i:i + n]) for i in range(len(w) - n + 1)]


def _counts(grams):
    out = {}
    for g in grams:
        out[g] = out.get(g, 0) + 1
    return out


def clipped_precision(candidate, references, n):
    """Share of the candidate's n-grams found in a reference, each counted at most as often as
    the reference that uses it most."""
    cand = _counts(ngrams(candidate, n))
    refs = [_counts(ngrams(r, n)) for r in references]
    total = sum(cand.values())
    if total == 0:
        return 0.0
    # <concept:text-metrics>
    hits = sum(min(c, max(r.get(g, 0) for r in refs)) for g, c in cand.items())  # clipped matches
    return hits / total
    # </concept:text-metrics>


def brevity_penalty(cand_len, ref_len):
    """1 for a candidate at least as long as the reference, exp(1 - r / c) for a shorter one."""
    if cand_len == 0:
        return 0.0
    return 1.0 if cand_len >= ref_len else math.exp(1 - ref_len / cand_len)


def closest_ref_len(candidate, references):
    """The reference length closest to the candidate's (the shorter on a tie), as in the paper."""
    c = len(words(candidate))
    return min((abs(len(words(r)) - c), len(words(r))) for r in references)[1]


def bleu(candidate, references, max_n=2):
    """BLEU-max_n: geometric mean of the clipped 1..max_n-gram precisions, times the brevity
    penalty. Any precision of 0 makes the whole score 0."""
    ps = [clipped_precision(candidate, references, n) for n in range(1, max_n + 1)]
    if min(ps) == 0:
        return 0.0
    # <concept:text-metrics>
    mean = math.exp(sum(math.log(p) for p in ps) / max_n)           # geometric mean of p1..pN
    return brevity_penalty(len(words(candidate)), closest_ref_len(candidate, references)) * mean
    # </concept:text-metrics>


def rouge_n(candidate, reference, n):
    """ROUGE-N recall: share of the reference's n-grams the candidate also has (clipped)."""
    ref = _counts(ngrams(reference, n))
    cand = _counts(ngrams(candidate, n))
    total = sum(ref.values())
    if total == 0:
        return 0.0
    return sum(min(c, cand.get(g, 0)) for g, c in ref.items()) / total


def toy_reference():
    return "the cat sat on the mat"


def toy_candidates():
    """(label, answer, right?) for "Where did the cat sit?", reference "the cat sat on the mat"."""
    return [
        ("right, reworded", "a kitten rested on the mat", True),
        ("wrong, same words", "the mat sat on the cat", False),
        ("right, too short", "the cat", True),
    ]


def metric_table(max_n=2):
    """[(label, BLEU, ROUGE-1, ROUGE-2, right?)] for the toy candidates."""
    ref = toy_reference()
    return [(label, bleu(c, [ref], max_n), rouge_n(c, ref, 1), rouge_n(c, ref, 2), ok)
            for label, c, ok in toy_candidates()]


# =====================================================================================
# Part 2 -- LLM-as-judge: a model grades the answers
# =====================================================================================
# Zheng et al. (2023) asked GPT-4 to grade chatbot answers, either one answer at a time on a 1-10
# scale (single-answer grading) or two at a time ("which is better?", pairwise). Strong judges
# agreed with human experts over 80% of the time, about as often as the humans agreed with each
# other. They also found biases: a preference for whichever answer is shown first (position), for
# longer answers (verbosity), and for the judge's own answers (self-enhancement). The fix for
# position: ask twice with the order swapped and keep only a verdict that survives the swap.
#
# No LLM runs here. The stand-in judge "reads" each answer's true quality (written by hand) and
# adds two biases on purpose: a bonus for being shown first and a bonus per word.

def toy_pairs():
    """Pairs for "Where did the cat sit?": (answer_a, quality_a, answer_b, quality_b, human pick)."""
    return [
        ("On the mat.", 9, "On the dog.", 5, "A"),
        ("Somewhere in the house.", 6, "On the mat by the door.", 7, "B"),
        ("The cat sat on the mat.", 8, "Cats sit.", 3, "A"),
        ("It sat.", 2, "On the mat, as the story says.", 9, "B"),
    ]


def judge_score(answer, quality, length_bias=0.0):
    """Single-answer grading: the stand-in judge's score for one answer, alone."""
    return quality + length_bias * len(words(answer))


def biased_judge(first, second, position_bias=1.5, length_bias=0.0):
    """Pairwise verdict on two (answer, quality) shown in this order: "first" or "second".
    The answer shown first gets `position_bias` extra points."""
    # <concept:llm-as-judge>
    s1 = judge_score(*first, length_bias) + position_bias       # the bonus for being shown first
    s2 = judge_score(*second, length_bias)
    return "first" if s1 >= s2 else "second"
    # </concept:llm-as-judge>


def raw_verdict(a, b, **bias):
    """Ask once, A shown first: "A" or "B"."""
    return "A" if biased_judge(a, b, **bias) == "first" else "B"


def swapped_verdict(a, b, **bias):
    """Ask twice, once in each order; keep the verdict only if both orders agree, else "tie"."""
    # <concept:llm-as-judge>
    ab = "A" if biased_judge(a, b, **bias) == "first" else "B"
    ba = "B" if biased_judge(b, a, **bias) == "first" else "A"   # B shown first this time
    return ab if ab == ba else "tie"
    # </concept:llm-as-judge>


def first_shown_win_rate(pairs, **bias):
    """How often the answer shown first wins, over both orders of every pair (0.5 if unbiased)."""
    wins = 0
    for qa_a, q_a, qa_b, q_b, _ in pairs:
        wins += biased_judge((qa_a, q_a), (qa_b, q_b), **bias) == "first"
        wins += biased_judge((qa_b, q_b), (qa_a, q_a), **bias) == "first"
    return wins / (2 * len(pairs))


def agreement(verdicts, humans):
    """Share of the decided verdicts (not "tie") that match the human pick, and how many were decided."""
    decided = [(v, h) for v, h in zip(verdicts, humans) if v != "tie"]
    if not decided:
        return 0.0, 0
    return sum(v == h for v, h in decided) / len(decided), len(decided)


def judge_report(position_bias=1.5, length_bias=0.0):
    """(raw verdicts, swap-checked verdicts, human picks) for the toy pairs."""
    pairs = toy_pairs()
    bias = dict(position_bias=position_bias, length_bias=length_bias)
    raw = [raw_verdict((a, qa), (b, qb), **bias) for a, qa, b, qb, _ in pairs]
    swap = [swapped_verdict((a, qa), (b, qb), **bias) for a, qa, b, qb, _ in pairs]
    return raw, swap, [h for *_, h in pairs]


# =====================================================================================
# Part 3 -- Arena ratings: head-to-head votes into a leaderboard
# =====================================================================================
# Chatbot Arena (Chiang et al. 2024) shows a visitor two anonymous models' replies to their own
# prompt and asks which is better. Each vote is one game: "A beat B". Elo's chess system (Elo
# 1978) nudges both ratings after every game, so the result depends on the order of the games.
# Bradley-Terry (the same sigmoid-of-a-gap rule a reward model trains with) fits one strength per
# model to all the votes at once; the arena switched to it in December 2023 for steadier ratings
# and proper confidence intervals. Ratings are put on Elo's scale: a 400-point gap means 10:1 odds.

def elo_expected(r_a, r_b):
    """Elo's predicted chance that A beats B: 1 / (1 + 10 ** ((r_b - r_a) / 400))."""
    return 1 / (1 + 10 ** ((r_b - r_a) / 400))


def elo_update(r_win, r_lose, k=32):
    """Ratings after one game: the winner gains k x (1 - expected), the loser loses the same."""
    # <concept:arena-ratings>
    surprise = 1 - elo_expected(r_win, r_lose)      # small if the winner was expected to win
    return r_win + k * surprise, r_lose - k * surprise
    # </concept:arena-ratings>


def elo_ratings(votes, models, k=32, start=1000.0):
    """Play the votes [(winner, loser)] in order; return {model: rating}."""
    r = {m: start for m in models}
    for w, l in votes:
        r[w], r[l] = elo_update(r[w], r[l], k)
    return r


def elo_history(votes, models, k=32, start=1000.0):
    """[{model: rating}] after 0, 1, ..., len(votes) games."""
    r = {m: start for m in models}
    out = [dict(r)]
    for w, l in votes:
        r[w], r[l] = elo_update(r[w], r[l], k)
        out.append(dict(r))
    return out


def bradley_terry(votes, models, iters=200):
    """Fit one strength p per model to all votes at once (Zermelo / Hunter's update:
    p_i = wins_i / sum over games of 1 / (p_i + p_opponent)), then put the strengths on Elo's
    scale: 1000 + 400 log10(p / geometric mean). Every model needs at least one win and one loss."""
    p = {m: 1.0 for m in models}
    wins = {m: sum(w == m for w, _ in votes) for m in models}
    for _ in range(iters):
        # <concept:arena-ratings>
        new = {m: wins[m] / sum(1 / (p[w] + p[l]) for w, l in votes if m in (w, l)) for m in models}
        # </concept:arena-ratings>
        g = math.exp(sum(math.log(v) for v in new.values()) / len(new))
        p = {m: v / g for m, v in new.items()}                       # fix the scale: geometric mean 1
    return {m: 1000 + 400 * math.log10(p[m]) for m in models}


def toy_votes():
    """11 votes among three models, chosen so Bradley-Terry's strengths come out exactly 4 : 2 : 1."""
    return ([("A", "B")] * 2 + [("B", "A")] + [("A", "C")] * 4 + [("C", "A")]
            + [("B", "C")] * 2 + [("C", "B")])


def interleaved_votes():
    """The same 11 votes in a mixed-up order, as they might arrive on a live site."""
    return [("C", "A"), ("A", "B"), ("B", "C"), ("A", "C"), ("C", "B"), ("A", "C"),
            ("B", "A"), ("A", "C"), ("B", "C"), ("A", "B"), ("A", "C")]


def rating_range(votes, models, n=200, seed=0, iters=100):
    """Refit Bradley-Terry on n resampled vote sets (votes drawn with replacement); return
    {model: (low, high)}, the middle 90% of each model's ratings. Resamples where a model has no
    win or no loss can't be fitted and are skipped."""
    rng = random.Random(seed)
    fits = {m: [] for m in models}
    for _ in range(n):
        sample = [votes[rng.randrange(len(votes))] for _ in votes]
        if any(all(w != m for w, _ in sample) or all(l != m for _, l in sample) for m in models):
            continue
        for m, r in bradley_terry(sample, models, iters).items():
            fits[m].append(r)
    out = {}
    for m, rs in fits.items():
        rs.sort()
        out[m] = (rs[int(0.05 * (len(rs) - 1))], rs[int(0.95 * (len(rs) - 1))])
    return out


if __name__ == "__main__":
    print("Part 1: reference", repr(toy_reference()))
    for label, b, r1, r2, ok in metric_table():
        print(f"  {label:18s} BLEU-2 {b:.3f}  ROUGE-1 {r1:.2f}  ROUGE-2 {r2:.2f}  right? {ok}")
    print("Part 2:")
    raw, swap, human = judge_report()
    print("  raw", raw, "swap-checked", swap, "human", human)
    print("  agreement raw", agreement(raw, human), "swap-checked", agreement(swap, human))
    print("  first-shown win rate", first_shown_win_rate(toy_pairs()))
    print("Part 3:")
    models = ["A", "B", "C"]
    print("  Elo, grouped order    ", {m: round(v) for m, v in elo_ratings(toy_votes(), models).items()})
    print("  Elo, interleaved order", {m: round(v) for m, v in elo_ratings(interleaved_votes(), models).items()})
    print("  Bradley-Terry         ", {m: round(v, 1) for m, v in bradley_terry(toy_votes(), models).items()})
    print("  range", {m: (round(a), round(b)) for m, (a, b) in rating_range(toy_votes(), models).items()})
