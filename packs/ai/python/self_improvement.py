"""
self_improvement.py -- Phase 10, "Models improving models": when can a model's own output make
the next model better? Two small ideas, each a few readable lines small enough to check by hand.

Nothing here is trained and no model or real LLM is loaded: "a try" is a coin flip that comes up
right with chance p, and "a checker" is a coin flip too, with a set chance of passing a right
answer and of wrongly passing a wrong one. Everything runs in well under a second, in plain
Python, so real PyTorch and minitorch (the numpy torch used in the app) give identical numbers.
Randomness uses Python's `random` with fixed seeds. Regions fenced `# <concept:ID>` ...
`# </concept:ID>` are the slices a concept page shows.

  Part 1  Generation vs verification   finding 391's factors takes 16 trial divisions, checking
                                       17 x 23 = 391 takes one multiplication; best-of-N with a
                                       perfect checker succeeds with 1 - (1 - p) ** N, with a
                                       noisy one it levels off at the checker's precision
  Part 2  Synthetic data and collapse   refit a bell curve to its own samples, generation after
                                       generation: the spread shrinks and the tails go first;
                                       keeping the real data in the pile stops it

    python packs/ai/python/self_improvement.py               # real torch
    python packs/ai/python/self_improvement.py --minitorch   # the numpy torch used in the app

Symbols: p = chance one try is right, N = tries per question, n = samples per generation.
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

import torch  # noqa: E402,F401  (imported so both backends load the same way)


# =====================================================================================
# Part 1 -- Creating vs verifying
# =====================================================================================
# Many problems are hard to solve but easy to check: a sudoku, a proof, code with tests, the
# factors of a number. Computer science's P vs NP question asks whether every problem whose
# answers are quick to check is also quick to solve; most researchers believe not.
#
# Cobbe et al. 2021 (arXiv 2110.14168) trained a verifier to score maths solutions and kept the
# best of 100 samples: a 6B verifier slightly beat a fine-tuned 175B model on GSM8K. Past 400
# samples their results got worse: more tries meant more wrong answers that fooled the verifier.
# Song et al. 2024 (arXiv 2412.02674) call the difference the generation-verification gap:
# self-improvement needs the model to check better than it generates.

def find_factors(n):
    """Solve: find two factors of n by trial division. Returns (a, b, divisions tried)."""
    tries = 0
    for a in range(2, int(math.isqrt(n)) + 1):
        tries += 1
        if n % a == 0:
            return a, n // a, tries
    return 1, n, tries


def check_factors(n, a, b):
    """Verify: one multiplication. Returns (right?, multiplications done)."""
    return a * b == n and a > 1 and b > 1, 1


def best_of_n_success(p, n, passes_right=1.0, passes_wrong=0.0):
    """Chance that best-of-n answers right: sample n tries (each right with chance p), return the
    first one the checker passes, or give no answer if it passes none. A perfect checker has
    passes_right = 1 and passes_wrong = 0, and the result is 1 - (1 - p) ** n."""
    # <concept:generation-verification-gap>
    right_pass = p * passes_right                  # a try is right AND the checker passes it
    wrong_pass = (1 - p) * passes_wrong            # a try is wrong but the checker passes it
    some_pass = 1 - (1 - right_pass - wrong_pass) ** n   # at least one of n tries passes
    precision = right_pass / (right_pass + wrong_pass)   # a passed try is right this often
    return some_pass * precision
    # </concept:generation-verification-gap>


def checker_cap(p, passes_right, passes_wrong):
    """What best-of-n tends to with endless tries: the checker's precision."""
    return p * passes_right / (p * passes_right + (1 - p) * passes_wrong)


def simulate_best_of_n(p, n, passes_right, passes_wrong, questions=2000, seed=0):
    """The same procedure played out with seeded coin flips; returns the share answered right."""
    rng = random.Random(seed)
    right = 0
    for _ in range(questions):
        for _ in range(n):
            ok = rng.random() < p
            if rng.random() < (passes_right if ok else passes_wrong):
                right += ok
                break
    return right / questions


# =====================================================================================
# Part 2 -- Synthetic data and model collapse
# =====================================================================================
# Shumailov et al. 2023 (arXiv 2305.17493; Nature 2024) trained each model on the previous
# model's output and found the tails of the original data disappear first. Their simplest case
# is this one: a bell curve (a mean and a spread) refitted to n of its own samples, again and
# again. Each refit's variance is on average (n - 1) / n of the last, and random luck never
# gets repaid, so the curve narrows toward a point. Gerstgrasser et al. 2024 (arXiv 2404.01413)
# showed that keeping the real data and adding each generation's samples to it (accumulating
# instead of replacing) keeps the error bounded.

REAL_MEAN, REAL_SPREAD = 0.0, 1.0
SEED = 2


def fit(samples):
    """A bell curve's mean and spread (the square root of the variance), fitted to samples."""
    mean = sum(samples) / len(samples)
    var = sum((x - mean) ** 2 for x in samples) / len(samples)
    return mean, math.sqrt(var)


def real_data(n, seed=0):
    """n samples of the real data: a bell curve with mean 0 and spread 1."""
    rng = random.Random(seed)
    return [rng.gauss(REAL_MEAN, REAL_SPREAD) for _ in range(n)]


def collapse(generations, n=10, keep_real=False, seed=SEED):
    """Refit a bell curve to its own samples, generation after generation. Returns the spread
    after each generation (index 0 = the fit to the real data). keep_real=True accumulates:
    every generation's samples join the real data instead of replacing it."""
    pile = real_data(n, seed)
    rng = random.Random(seed + 1000)     # the models' own draws, separate from the real data's
    mean, spread = fit(pile)
    spreads = [spread]
    for _ in range(generations):
        # <concept:synthetic-data>
        samples = [rng.gauss(mean, spread) for _ in range(n)]   # the model writes new data
        pile = pile + samples if keep_real else samples         # accumulate, or replace
        mean, spread = fit(pile)                                # train the next model on it
        # </concept:synthetic-data>
        spreads.append(spread)
    return spreads


def expected_variance(generations, n=10):
    """On average each refit keeps (n - 1) / n of the variance: after g generations, that ** g."""
    return ((n - 1) / n) ** generations


def tail_share(spread, cut=2.0):
    """Share of a bell curve with mean 0 and this spread lying beyond +-cut."""
    return math.erfc(cut / (spread * math.sqrt(2)))


if __name__ == "__main__":
    print("factors of 391:", find_factors(391), " check 17 x 23:", check_factors(391, 17, 23))
    for n in [1, 4, 16, 64]:
        print(f"best of {n:2d}: perfect checker {best_of_n_success(0.3, n):.3f}"
              f"  noisy checker {best_of_n_success(0.3, n, 0.9, 0.1):.3f}")
    print("replace:", [round(s, 2) for s in collapse(50)[::10]])
    print("keep real:", [round(s, 2) for s in collapse(50, keep_real=True)[::10]])
