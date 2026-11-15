"""
high_dims.py -- Phase 10, step 61 "High dimensions and probability": PCA, the curse of
dimensionality and Bayesian updating, each as a few readable lines on hand-sized numbers.

Nothing here is trained and no model is loaded. Every function runs in well under a second,
under real PyTorch and under minitorch (the numpy torch used in the app). The random experiments
in Part 2 use Python's own seeded `random.Random`, so they give the same numbers under both.
Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

  Part 1  PCA                     center the data, take the SVD's top pieces by power iteration:
                                  the right singular vectors are the principal components and
                                  sigma^2 is each one's share of the variance; standardizing
  Part 2  Curse of dimensionality the cube's thin outer shell holds almost all its volume, the
                                  inscribed ball almost none; random unit vectors are nearly
                                  orthogonal (spread ~ 1/sqrt(d)); nearest ~ farthest neighbour
  Part 3  Bayesian thinking       Bayes' rule on a rare condition and a 95% test; updating twice;
                                  a Beta(a, b) belief about a success rate and its credible
                                  interval; weight decay as a Gaussian prior

    python packs/ai/python/high_dims.py               # real torch
    python packs/ai/python/high_dims.py --minitorch   # the numpy torch used in the app

Shapes: n points, d dimensions (features), k components kept.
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
# Part 1 -- PCA: the directions that vary most
# =====================================================================================

# Four 2-D points. Their mean is (5, 2); centered, they are (3, 3), (-3, -3), (1, -1), (-1, 1):
# a long spread along [1, 1] (sigma 6) and a short one along [1, -1] (sigma 2).
POINTS = [[8.0, 5.0], [2.0, -1.0], [6.0, 1.0], [4.0, 3.0]]


def size(M):
    """Length of a vector, or a matrix's size: the square root of the sum of squared entries."""
    return (M * M).sum().sqrt().item()


def top_direction(Xc, steps=50):
    """The SVD's biggest piece of Xc (n, d) by power iteration (the svd page's method).
    Returns (sigma: float, v: (d, 1)), v of length 1: the direction Xc stretches most."""
    v = torch.tensor([[1.0 / (i + 1)] for i in range(Xc.shape[1])])   # fixed, lopsided start
    for _ in range(steps):
        v = Xc.T @ (Xc @ v)
        v = v / size(v)
    if v[0, 0].item() < 0 or (abs(v[0, 0].item()) < 1e-9 and v.sum().item() < 0):
        v = -v                                                        # one fixed sign
    return size(Xc @ v), v


def svd_pieces(Xc, k, steps=50):
    """The top k (sigma, v) of Xc, biggest first: find one, subtract it, repeat."""
    out, rest = [], Xc
    for _ in range(k):
        sigma, v = top_direction(rest, steps)
        out.append((sigma, v))
        rest = rest - (rest @ v) @ v.T                                # remove that direction
    return out


def pca(X, k):
    """Principal component analysis of X (n, d). Returns (mean (d,), components (d, k), sigmas)."""
    # <concept:pca>
    mean = X.mean(dim=0)                       # (d,): the average point
    Xc = X - mean                              # centered: every column averages 0
    top = svd_pieces(Xc, k)                    # the SVD's top k pieces, biggest first
    comps = torch.cat([v for _, v in top], dim=1)          # (d, k): the principal components
    return mean, comps, [s for s, _ in top]    # sigma^2 is proportional to variance along each
    # </concept:pca>


def variance_shares(sigmas):
    """Share of the total variance along each component: sigma_i^2 / sum of all sigma^2."""
    squares = [s * s for s in sigmas]
    return [q / sum(squares) for q in squares]


def project(X, mean, comps):
    """Coordinates of each point along the kept components: (n, k)."""
    return (X - mean) @ comps


def reconstruct(Z, mean, comps):
    """Back to d dimensions from the k coordinates: (n, d)."""
    return Z @ comps.T + mean


def squared_error(A, B):
    """Sum of squared differences between two same-shape tensors."""
    return ((A - B) ** 2).sum().item()


def standardize(X):
    """Each column scaled to mean 0 and standard deviation 1 (divide by n)."""
    Xc = X - X.mean(dim=0)
    return Xc / (Xc * Xc).mean(dim=0).sqrt()


def rescaled(X, col, factor):
    """X with one column multiplied by `factor` (say, metres written as centimetres)."""
    scale = torch.tensor([factor if j == col else 1.0 for j in range(X.shape[1])])
    return X * scale


# =====================================================================================
# Part 2 -- The curse of dimensionality
# =====================================================================================

def shell_share(d, inner=0.9):
    """Share of a unit cube's volume outside the centred inner cube of side `inner` (a skin
    0.05 thick on every face by default): 1 - inner ** d."""
    return 1 - inner ** d


def ball_share(d):
    """Share of a cube's volume taken by the ball that just fits inside it (radius 1/2)."""
    return math.exp(d / 2 * math.log(math.pi) - math.lgamma(d / 2 + 1) - d * math.log(2))


def random_unit(d, rng):
    """A random direction in d dimensions: Gaussian numbers, rescaled to length 1 (a list)."""
    g = [rng.gauss(0.0, 1.0) for _ in range(d)]
    n = math.sqrt(sum(x * x for x in g))
    return [x / n for x in g]


def dot_spread(d, pairs=200, seed=0):
    """Standard deviation of the dot product of two random unit vectors, over `pairs` pairs.
    Close to 1 / sqrt(d): in high dimensions random directions are nearly at right angles."""
    rng = random.Random(seed)
    # <concept:curse-of-dimensionality>
    dots = [sum(a * b for a, b in zip(random_unit(d, rng), random_unit(d, rng))) for _ in range(pairs)]
    # </concept:curse-of-dimensionality>
    return math.sqrt(sum(x * x for x in dots) / pairs)


def distance_contrast(d, n=100, seed=0):
    """Random points in the unit cube and one random query. Returns (nearest, farthest, ratio):
    ratio = (farthest - nearest) / nearest, which falls toward 0 as d grows (Beyer et al. 1999)."""
    rng = random.Random(seed)
    q = [rng.random() for _ in range(d)]
    # <concept:curse-of-dimensionality>
    dist = [math.dist(q, [rng.random() for _ in range(d)]) for _ in range(n)]
    near, far = min(dist), max(dist)
    return near, far, (far - near) / near      # how much farther the farthest is
    # </concept:curse-of-dimensionality>


def grid_points(d, per_axis=10):
    """How many points a grid with `per_axis` values per dimension needs: per_axis ** d."""
    return per_axis ** d


# =====================================================================================
# Part 3 -- Bayesian thinking: priors, evidence and uncertainty
# =====================================================================================

def posterior(prior, hit_rate, false_alarm_rate):
    """Chance the condition is present after one positive test, by Bayes' rule.
    prior: share of people with it; hit_rate: chance a sick person tests positive;
    false_alarm_rate: chance a healthy person tests positive."""
    # <concept:bayesian-thinking>
    sick_and_pos = prior * hit_rate                    # likelihood x prior
    healthy_and_pos = (1 - prior) * false_alarm_rate
    return sick_and_pos / (sick_and_pos + healthy_and_pos)   # divided by all positives
    # </concept:bayesian-thinking>


def counts_per(people, prior, hit_rate, false_alarm_rate):
    """The same thing as whole people: (sick, sick and positive, healthy and positive)."""
    sick = people * prior
    return sick, sick * hit_rate, (people - sick) * false_alarm_rate


def beta_update(a, b, successes, failures):
    """A Beta(a, b) belief about a success rate, after the evidence: Beta(a + s, b + f)."""
    # <concept:bayesian-thinking>
    return a + successes, b + failures
    # </concept:bayesian-thinking>


def beta_mean(a, b):
    """The Beta(a, b) belief's average success rate: a / (a + b)."""
    return a / (a + b)


def credible_interval(a, b, mass=0.9, grid=2000):
    """The central `mass` interval of Beta(a, b) on a grid: the rate lies inside with that
    probability, given the prior and the evidence. Returns (low, high)."""
    xs = [(i + 0.5) / grid for i in range(grid)]
    w = [x ** (a - 1) * (1 - x) ** (b - 1) for x in xs]
    total, run, low, high = sum(w), 0.0, None, None
    for x, wi in zip(xs, w):
        run += wi / total
        if low is None and run >= (1 - mass) / 2:
            low = x
        if high is None and run >= 1 - (1 - mass) / 2:
            high = x
    return low, high


def neg_log_gaussian_prior(w, prior_std):
    """Minus the log of a Gaussian prior on one weight, constant dropped: w^2 / (2 std^2).
    That is the L2 penalty (decay / 2) w^2 with decay = 1 / std^2: weight decay is a prior."""
    return w * w / (2 * prior_std ** 2)


def demo():
    X = torch.tensor(POINTS)
    mean, comps, sigmas = pca(X, 2)
    print("mean", mean.tolist(), "sigmas", [round(s, 3) for s in sigmas], "shares", variance_shares(sigmas))
    for d in (2, 10, 100, 1000):
        print(d, round(shell_share(d), 4), ball_share(d), round(dot_spread(d), 4), distance_contrast(d)[2])
    print("posterior", posterior(0.01, 0.95, 0.05), "then", posterior(posterior(0.01, 0.95, 0.05), 0.95, 0.05))
    print("Beta(8, 4) 90% interval", credible_interval(8, 4))


if __name__ == "__main__":
    demo()
