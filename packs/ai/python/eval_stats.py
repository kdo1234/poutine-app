"""
eval_stats.py -- Phase 10, "Evaluating models well": error bars for eval scores, and a map of the
famous public benchmarks, each as a few readable lines small enough to check by hand.

Nothing here is trained, no model is loaded and nothing touches the network. The two "models" are
seeded coin flips: each question has an ease, each model a chance of getting it right. Randomness
uses Python's `random` with fixed seeds, so real PyTorch and minitorch (the numpy torch used in the
app) give the same numbers; the code is plain Python and doesn't need torch at all. Regions fenced
`# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

  Part 1  Eval statistics     bootstrap intervals (resample questions with replacement; Efron
                              1979), resampling whole passages when questions come in clusters
                              (Miller 2024), a paired sign test on the questions two models
                              disagree on, run-to-run noise from sampling, and the
                              many-comparisons trap
  Part 2  Benchmark landscape what each famous benchmark tests, its year, and scores quoted from
                              the papers and official pages; how much room a flawed answer key
                              leaves at the top

    python packs/ai/python/eval_stats.py               # real torch
    python packs/ai/python/eval_stats.py --minitorch   # the numpy torch used in the app

Shapes: n questions, g passages (clusters), k samples per question, m variants tested.
"""

import math
import os
import random
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()


# =====================================================================================
# Part 1 -- Eval statistics: how much a score wobbles, and whether a gap is real
# =====================================================================================
# The `evals` page has the standard error sqrt(p (1 - p) / n) and the paired idea. Here:
# - the bootstrap (Efron 1979): pretend your n questions are the whole question bank, draw n of
#   them with replacement, score, repeat; the middle 95% of those scores is the interval. It
#   works for any metric, not just an average. For plain accuracy it lands close to +/- 2 SE
#   (Miller 2024 notes the formula is enough there).
# - clusters: questions about one passage rise and fall together, so resample whole passages.
# - the sign test: on shared questions, only the ones where the models disagree carry
#   information; if the models are equally good, each disagreement is a fair coin flip.
# - sampling noise: at temperature > 0 a question's 0/1 score is itself random; averaging k
#   samples per question shrinks the run-to-run wobble by sqrt(k).
# - many comparisons: try m useless variants at a 5% false-alarm rate each, and one "wins" with
#   chance 1 - 0.95 ** m.

def mean(xs):
    return sum(xs) / len(xs)


def toy_eval(passages=20, per_passage=5, seed=0):
    """Per-question scores of two made-up models on n = passages * per_passage questions.

    Questions come in passages that share an ease (some passages are just easier), and B is a
    little better than A on every question;
    both tend to miss the same hard ones. Returns (a, b, groups): two (n,) lists of 0/1 and
    each question's passage id."""
    rng = random.Random(seed)
    a, b, groups = [], [], []
    for g in range(passages):
        ease = rng.uniform(0.4, 1.0)                     # shared by the passage's questions
        for _ in range(per_passage):
            p = min(1.0, max(0.0, ease + rng.uniform(-0.15, 0.15)))
            u = rng.random()                             # one draw for both: same hard questions
            x, y = int(u < p * 0.9), int(u < min(1.0, p * 0.9 + 0.07))
            if rng.random() < 0.04:                      # now and then each model slips alone
                x = 1 - x
            if rng.random() < 0.04:
                y = 1 - y
            a.append(x)
            b.append(y)
            groups.append(g)
    return a, b, groups


def resample(scores, rng, groups=None):
    """One bootstrap resample: n questions drawn with replacement, or, with `groups`, as many
    whole groups (passages) as there are, drawn with replacement and all their questions kept."""
    if groups is None:
        return [scores[rng.randrange(len(scores))] for _ in scores]
    members = {}
    for s, g in zip(scores, groups):
        members.setdefault(g, []).append(s)
    ids = list(members)
    return [s for _ in ids for s in members[ids[rng.randrange(len(ids))]]]


def bootstrap_ci(scores, reps=1000, level=0.95, groups=None, seed=0):
    """Percentile bootstrap interval for the average score: (low, high), rounded to 3 places."""
    rng = random.Random(seed)
    # <concept:eval-statistics>
    means = sorted(mean(resample(scores, rng, groups)) for _ in range(reps))
    cut = int(reps * (1 - level) / 2)                    # 25 of 1000 cut from each end
    return round(means[cut], 3), round(means[reps - 1 - cut], 3)
    # </concept:eval-statistics>


def naive_se(scores):
    """The `evals` page's standard error: sqrt(p (1 - p) / n), every question independent."""
    p = mean(scores)
    return math.sqrt(p * (1 - p) / len(scores))


def clustered_se(scores, groups):
    """Standard error that lets a passage's questions move together (Miller 2024, clustered
    standard errors): add up each passage's deviations from the average before squaring."""
    p = mean(scores)
    sums = {}
    for s, g in zip(scores, groups):
        sums[g] = sums.get(g, 0.0) + (s - p)
    return math.sqrt(sum(v * v for v in sums.values())) / len(scores)


def diffs(a, b):
    """Per-question differences b - a (each -1, 0 or +1) on the same questions."""
    return [y - x for x, y in zip(a, b)]


def disagreements(a, b):
    """(questions only B got right, questions only A got right)."""
    return sum(1 for x, y in zip(a, b) if y > x), sum(1 for x, y in zip(a, b) if x > y)


def sign_test(a, b):
    """Two-sided sign test on the questions where the models disagree: the chance of a split at
    least this lopsided if each disagreement were a fair coin flip."""
    wins_b, wins_a = disagreements(a, b)
    m, k = wins_b + wins_a, max(wins_b, wins_a)
    if m == 0:
        return 1.0
    tail = sum(math.comb(m, i) for i in range(k, m + 1)) / 2 ** m
    return min(1.0, 2 * tail)


def toy_probs(n=100, seed=1):
    """Each question's chance of a right answer when the model samples at temperature > 0."""
    rng = random.Random(seed)
    return [round(rng.uniform(0.2, 1.0), 2) for _ in range(n)]


def sample_scores(probs, k, seed=0):
    """One eval run: each question answered k times; its score is the share of right answers."""
    rng = random.Random(seed)
    return [sum(1 for _ in range(k) if rng.random() < p) / k for p in probs]


def run_to_run_sd(probs, k):
    """How much the eval's average score wobbles from run to run, from sampling alone, when each
    question's score averages k samples: sqrt(sum p (1 - p) / k) / n."""
    return math.sqrt(sum(p * (1 - p) for p in probs) / k) / len(probs)


def false_win_chance(m, alpha=0.05):
    """Chance at least one of m useless variants passes a test with false-alarm rate alpha."""
    return 1 - (1 - alpha) ** m


def luckiest_variant(m, n=100, p=0.7, seed=0):
    """m prompt variants, all truly p accurate, each scored on n questions: the best score."""
    rng = random.Random(seed)
    return max(sum(1 for _ in range(n) if rng.random() < p) / n for _ in range(m))


# =====================================================================================
# Part 2 -- The benchmark landscape: what each famous test measures
# =====================================================================================
# Scores are as reported by the source named in each row, not re-run. "Year" is the paper or
# release year. SWE-bench's details belong to the `agent-evals` page.

BENCHMARKS = [
    # name, year, area, what it tests
    ("MMLU", 2020, "knowledge", "4-option questions in 57 subjects"),
    ("GSM8K", 2021, "math", "8.5K grade-school word problems"),
    ("MATH", 2021, "math", "12,500 competition problems"),
    ("HumanEval", 2021, "code", "164 Python functions checked by tests"),
    ("ARC-AGI", 2019, "puzzles", "colored-grid puzzles, a few examples each"),
    ("GPQA", 2023, "knowledge", "448 'Google-proof' science questions"),
    ("SWE-bench", 2023, "code", "real GitHub issues (see agent evals)"),
    ("MMLU-Pro", 2024, "knowledge", "10-option, harder MMLU-style questions"),
    ("FrontierMath", 2024, "math", "unpublished research-level problems"),
    ("Humanity's Last Exam", 2025, "everything", "2,500 expert questions"),
]

# (benchmark, year of the result, who, score in %, source)
SCORES = [
    ("MMLU", 2020, "GPT-3, few-shot", 43.9, "Hendrycks et al. 2020, Table 1"),
    ("MMLU", 2023, "GPT-4, 5-shot", 86.4, "OpenAI 2023, GPT-4 Technical Report, Table 2"),
    ("GSM8K", 2023, "GPT-4, 5-shot chain of thought", 92.0, "GPT-4 Technical Report, Table 2"),
    ("HumanEval", 2021, "GPT-3", 0.0, "Chen et al. 2021"),
    ("HumanEval", 2021, "Codex", 28.8, "Chen et al. 2021"),
    ("HumanEval", 2023, "GPT-4, 0-shot", 67.0, "GPT-4 Technical Report, Table 2"),
    ("GPQA", 2023, "skilled non-experts with the web", 34.0, "Rein et al. 2023"),
    ("GPQA", 2023, "GPT-4", 39.0, "Rein et al. 2023"),
    ("GPQA", 2023, "PhD experts in the field", 65.0, "Rein et al. 2023"),
    ("ARC-AGI", 2024, "GPT-4o", 5.0, "ARC Prize, December 2024"),
    ("ARC-AGI", 2024, "o3 (December 2024)", 75.7, "ARC Prize, December 2024, semi-private set"),
    ("Humanity's Last Exam", 2025, "GPT-4o", 2.7, "lastexam.ai"),
    ("Humanity's Last Exam", 2025, "o1", 8.0, "lastexam.ai"),
]

FRONTIERMATH_AT_RELEASE = "under 2%"   # "solve under 2% of problems" (Glazer et al. 2024 abstract)
MMLU_GUESS = 25.0           # four options
MMLU_FLAWED = 6.49          # % of MMLU questions with errors (Gema et al. 2024, "Are We Done with MMLU?")


def scores_for(name):
    """[(year, who, score %)] for one benchmark, in the order listed."""
    return [(y, who, s) for b, y, who, s, _ in SCORES if b == name]


def headroom(score, flawed=MMLU_FLAWED):
    """Points left before a rough ceiling: questions with a wrong key or no clear answer can't
    be scored right on merit, so the ceiling is about 100 - flawed."""
    # <concept:benchmark-landscape>
    ceiling = 100.0 - flawed                 # % of questions with a sound answer key
    return round(ceiling - score, 2)         # what's left to climb; near 0 = saturated
    # </concept:benchmark-landscape>


def first_year_within(history, ceiling, within):
    """The first year whose best score is within `within` points of `ceiling`, or None."""
    for year, best in history:
        if best >= ceiling - within:
            return year
    return None


def table():
    """Rows of (name, year, area, what it tests) sorted by year, for printing."""
    return sorted(BENCHMARKS, key=lambda r: r[1])


def _demo():
    a, b, groups = toy_eval()
    print("A", mean(a), "B", mean(b), "bootstrap A:", bootstrap_ci(a), "by passage:", bootstrap_ci(a, groups=groups))
    print("naive SE", round(naive_se(a), 3), "clustered SE", round(clustered_se(a, groups), 3))
    print("B - A:", bootstrap_ci(diffs(a, b)), "disagreements", disagreements(a, b), "sign test", round(sign_test(a, b), 3))
    probs = toy_probs()
    print("run-to-run sd, k=1:", round(run_to_run_sd(probs, 1), 4), "k=5:", round(run_to_run_sd(probs, 5), 4))
    for m in (1, 5, 20):
        print(m, "variants: best", luckiest_variant(m), "false-win chance", round(false_win_chance(m), 2))
    for row in table():
        print(row, scores_for(row[0]))


if __name__ == "__main__":
    _demo()
