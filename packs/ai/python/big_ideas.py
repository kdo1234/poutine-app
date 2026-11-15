"""
big_ideas.py -- Phase 10, "Why scale wins": four big ideas about why bigger networks and more
compute keep working, each as a few readable lines small enough to check by hand.

Nothing here is trained and no model is loaded. Every function runs in well under a second,
under real PyTorch and under minitorch (the numpy torch used in the app). Randomness uses
Python's `random` with fixed seeds, so both backends give the same numbers. Regions fenced
`# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

  Part 1  Universal approximation  one hidden layer of ReLUs, each a ramp starting at a knot,
                                   added up to join a curve's dots; doubling the width quarters
                                   the error on x * x
  Part 2  The bitter lesson        a hand-built rule ("it's roughly a circle") against a general
                                   learner (copy the nearest labelled example) that keeps
                                   improving as it gets more examples and compute
  Part 3  Emergent abilities       per-token accuracy p rising smoothly with scale, and exact
                                   match on a k-token answer, p ** k, which looks like a jump
  Part 4  Lottery ticket           prune the smallest trained weights, rewind the survivors to
                                   their original starting values; the paper's own numbers

    python packs/ai/python/big_ideas.py               # real torch
    python packs/ai/python/big_ideas.py --minitorch   # the numpy torch used in the app

Shapes: N points, n hidden units (the width), k answer tokens.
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

import torch  # noqa: E402


# =====================================================================================
# Part 1 -- Universal approximation: enough ReLU ramps join any curve's dots
# =====================================================================================
# Cybenko 1989 and Hornik, Stinchcombe & White 1989: one hidden layer, wide enough, gets as
# close as you like to any continuous function on a bounded range. The construction below is
# the easy version for ReLU (Leshno et al. 1993 cover ReLU): unit i is relu(x - knot_i), a ramp
# that starts at knot i; the output weight on it is how much the slope changes there. Added
# up, the ramps join the curve's values at width + 1 evenly spaced dots with straight lines.
# It is an MLP layer by hand: first-layer weights 1, biases -knot_i, ReLU, output weights.
# The theorem says such weights exist; it doesn't say how many units, or that training finds them.

def square(x):
    """The running example's curve: x * x on [0, 1]."""
    return x * x


def relu_fit(f, width, lo=0.0, hi=1.0):
    """Weights for one hidden layer of `width` ReLUs that joins f at width + 1 evenly spaced
    dots. Returns (knots: (width,), weights: (width,), bias: float)."""
    xs = [lo + (hi - lo) * i / width for i in range(width + 1)]
    ys = [f(x) for x in xs]
    slopes = [(ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]) for i in range(width)]
    changes = [slopes[0]] + [slopes[i] - slopes[i - 1] for i in range(1, width)]
    return torch.tensor(xs[:-1]), torch.tensor(changes), ys[0]


def relu_net(x, knots, weights, bias):
    """x: (N,) inputs -> (N,) outputs of the one-hidden-layer ReLU network."""
    # <concept:universal-approximation>
    h = torch.relu(x.unsqueeze(1) - knots.unsqueeze(0))  # (N, n): unit i, a ramp from knot i
    return h @ weights + bias                            # (N,): add the ramps, each scaled
    # </concept:universal-approximation>


def max_error(f, width, lo=0.0, hi=1.0, points=1001):
    """The largest gap between f and its width-`width` ReLU fit, checked at `points` inputs."""
    x = torch.linspace(lo, hi, points)
    y = relu_net(x, *relu_fit(f, width, lo, hi))
    return max(abs(a - f(b)) for a, b in zip(y.tolist(), x.tolist()))


# =====================================================================================
# Part 2 -- The bitter lesson: a hand-built rule vs a general method that scales
# =====================================================================================
# Sutton 2019: across 70 years of AI, methods that use more computation (search and
# learning) ended up beating methods built on human knowledge of the problem. A cartoon of
# that history: points in a square are labelled "in" when they fall inside a five-petalled
# flower. A person's rule, "it's roughly a circle", is right 88.5% of the time, now and
# forever. A general learner, "copy the label of the nearest example you've seen", starts
# worse, then keeps improving as it gets more examples (and does more work per answer).

def in_flower(x, y):
    """The true label: inside a flower whose radius wobbles with 5 petals."""
    return x * x + y * y < 0.4 + 0.25 * math.cos(5 * math.atan2(y, x))


def circle_rule(x, y):
    """The hand-built rule: a circle of the flower's average size."""
    return x * x + y * y < 0.4


def random_points(n, seed):
    """n points spread evenly at random over the square [-1, 1] x [-1, 1]."""
    rng = random.Random(seed)
    return [(rng.uniform(-1, 1), rng.uniform(-1, 1)) for _ in range(n)]


def test_points():
    """The fixed 400 points every rule is scored on."""
    return random_points(400, seed=1)


def nearest_rule(examples):
    """The general learner: answer with the label of the closest labelled example."""
    labels = [in_flower(x, y) for x, y in examples]

    # <concept:bitter-lesson>
    def rule(x, y):
        d = [(ex - x) ** 2 + (ey - y) ** 2 for ex, ey in examples]   # distance to every example
        return labels[d.index(min(d))]                              # the closest one's label
    # </concept:bitter-lesson>
    return rule


def accuracy(rule, points=None):
    """Fraction of the test points where `rule` agrees with the true flower."""
    points = test_points() if points is None else points
    return sum(rule(x, y) == in_flower(x, y) for x, y in points) / len(points)


def learner_accuracy(n, seed=2):
    """Accuracy of the nearest-example learner after seeing n random labelled points."""
    return accuracy(nearest_rule(random_points(n, seed)))


def years_for(factor, doubling_years=2.0):
    """Years of compute doubling every `doubling_years` to get `factor` times more."""
    return doubling_years * math.log2(factor)


# =====================================================================================
# Part 3 -- Emergent abilities: a smooth skill scored all-or-nothing looks like a jump
# =====================================================================================
# Wei et al. 2022 call an ability emergent when it is absent in smaller models and present in
# larger ones. Schaeffer, Miranda & Koyejo 2023: many such jumps come from the metric. If each
# answer token is right with chance p, independently, a k-token answer is exactly right with
# chance p ** k. A made-up model family below gains 0.1 per-token accuracy per 10x parameters:
# a smooth climb. Exact match on 10 tokens sits near 0, then shoots up.

def per_token_accuracy(n_params):
    """The made-up family: 0.5 at 100 million parameters, +0.1 for every 10x, capped at 1."""
    return min(1.0, 0.5 + 0.1 * (math.log10(n_params) - 8))


def exact_match(p, k):
    """Chance that all k answer tokens are right, each right with chance p independently."""
    # <concept:emergent-abilities>
    return p ** k        # all k right: p, times p, ... k times
    # </concept:emergent-abilities>


def per_token_needed(target, k):
    """The per-token accuracy that gives exact match `target` on a k-token answer."""
    return target ** (1 / k)


def emergence_table(k=10, sizes=(1e8, 1e9, 1e10, 1e11, 1e12)):
    """[(parameters, per-token accuracy, exact match on k tokens)] for the made-up family."""
    return [(n, per_token_accuracy(n), exact_match(per_token_accuracy(n), k)) for n in sizes]


# =====================================================================================
# Part 4 -- Lottery ticket: prune small trained weights, rewind survivors to their start
# =====================================================================================
# Frankle & Carbin 2018 (ICLR 2019): train, prune the weights with the smallest trained
# size, reset each survivor to its ORIGINAL starting value, retrain. On small image networks
# the result, a "winning ticket", matches the full network; the same mask with fresh random
# starting values does worse. The training runs are too long for here, so this part holds the
# mask-and-rewind mechanics on 8 hand-written weights, plus the paper's reported numbers.

# 8 weights, before and after (a pretend) training.
INIT = [0.9, -0.2, 0.5, -1.1, 0.1, 0.7, -0.4, 0.3]
TRAINED = [1.6, -0.1, 0.9, -2.0, 0.05, 1.2, -0.3, 0.2]

# Frankle & Carbin, Lenet-300-100 on MNIST digits: 266K weights, 20% pruned per round.
LENET_WEIGHTS = 266_000
PRUNE_RATE = 0.2


def magnitude_mask(trained, keep):
    """1 for the `keep` fraction of weights with the largest trained size, else 0."""
    n_keep = round(keep * trained.numel())
    cutoff = torch.sort(trained.abs(), descending=True)[0][n_keep - 1]
    return (trained.abs() >= cutoff).float()


def winning_ticket(init, trained, keep):
    """The lottery ticket: the mask from the trained weights, applied to the ORIGINAL init."""
    # <concept:lottery-ticket>
    mask = magnitude_mask(trained, keep)   # 1 = survives: among the largest trained weights
    return mask * init, mask               # rewind: survivors restart from their first values
    # </concept:lottery-ticket>


def random_reinit(mask, seed=0, scale=0.7):
    """The control: the same mask, but fresh random starting values."""
    rng = random.Random(seed)
    return mask * torch.tensor([rng.gauss(0.0, scale) for _ in range(mask.numel())])


def fraction_left(rounds, rate=PRUNE_RATE):
    """Share of weights left after `rounds` rounds, each pruning `rate` of the survivors."""
    return (1 - rate) ** rounds


def _demo():
    for w in (1, 2, 4, 8, 16):
        print(f"width {w:2d}: max error on x*x {max_error(square, w):.5f}")
    print("circle rule:", accuracy(circle_rule))
    for n in (10, 100, 300, 1000):
        print(f"nearest example, {n} examples:", learner_accuracy(n))
    for n, p, em in emergence_table():
        print(f"{n:.0e} params: per-token {p:.2f}, exact match on 10 tokens {em:.3f}")
    ticket, mask = winning_ticket(torch.tensor(INIT), torch.tensor(TRAINED), 0.5)
    print("mask:", mask.tolist(), "ticket:", ticket.tolist())
    print("left after 7 rounds:", fraction_left(7))


if __name__ == "__main__":
    _demo()
