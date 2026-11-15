"""
generalization.py -- Phase 9, "Memorizing vs. generalizing": three pictures of when a model that
fits its training data also does well on new data, each small enough to check by hand.

Nothing here is trained and no model is loaded. Parts 1 and 2 fit their models by solving small
linear equations (least squares), in plain Python floats, so real PyTorch and minitorch (the numpy
torch used in the app) give exactly the same numbers. Part 3's curves were recorded once, offline,
with real PyTorch (`record_grokking_run`, never called by a page); the app only replays them.
Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

  Part 1  Bias and variance   fit polynomials of degree 0..9 to 10 noisy points of sin(pi x);
                              over 100 redrawn training sets, error = bias^2 + variance (+ noise).
                              Too simple: high bias. Too flexible: high variance. k-fold
                              cross-validation picks the degree from one small data set.
  Part 2  Double descent      a hidden layer of p random ReLU units (frozen), only the output
                              weights fitted: least squares while p <= n, the smallest weights
                              that fit exactly once p > n. Test error falls, peaks at p = n = 20
                              training examples, then falls again, below the first dip.
  Part 3  Grokking            a recorded run on (a + b) mod 47: training accuracy reaches 99.5% at
                              step 300, validation accuracy stays near 0 until about step 4000,
                              then reaches 99.6% at step 8500; without weight decay it stays near 0.
                              Plus the "clock" algorithm grokked networks use (Nanda et al. 2023).

    python packs/ai/python/generalization.py               # real torch
    python packs/ai/python/generalization.py --minitorch   # the numpy torch used in the app

Shapes: n training examples, p features (parameters fitted), d inputs per example.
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

import torch  # noqa: E402,F401  (kept for parity with the other lesson files; the maths is plain Python)


# =====================================================================================
# Shared: least squares by hand (no torch.linalg in the app's minitorch)
# =====================================================================================

def solve(A, b):
    """Solve A x = b for a square list-of-lists A by Gaussian elimination with partial pivoting."""
    n = len(A)
    M = [list(row) + [bb] for row, bb in zip(A, b)]
    for c in range(n):
        piv = max(range(c, n), key=lambda r: abs(M[r][c]))
        M[c], M[piv] = M[piv], M[c]
        if M[c][c] == 0:
            raise ValueError("singular system")
        for r in range(c + 1, n):
            f = M[r][c] / M[c][c]
            if f:
                for k in range(c, n + 1):
                    M[r][k] -= f * M[c][k]
    x = [0.0] * n
    for r in range(n - 1, -1, -1):
        x[r] = (M[r][n] - sum(M[r][k] * x[k] for k in range(r + 1, n))) / M[r][r]
    return x


def transpose(A):
    return [list(col) for col in zip(*A)]


def matmul(A, B):
    Bt = transpose(B)
    return [[sum(a * b for a, b in zip(row, col)) for col in Bt] for row in A]


def matvec(A, v):
    return [sum(a * b for a, b in zip(row, v)) for row in A]


def fit_least_squares(Phi, y):
    """Output weights for features Phi: (n, p) and targets y: (n,). With p <= n, ordinary least
    squares. With p > n many weight vectors fit every example exactly; take the one with the
    smallest sum of squared weights (what gradient descent started from zero finds)."""
    # <concept:double-descent>
    Pt = transpose(Phi)
    if len(Pt) <= len(Phi):                          # p <= n: the best fit, usually not exact
        return solve(matmul(Pt, Phi), matvec(Pt, y))
    alpha = solve(matmul(Phi, Pt), y)                # p > n: many exact fits; take the smallest
    return matvec(Pt, alpha)
    # </concept:double-descent>


def mean_squared(a, b):
    return sum((x - y) ** 2 for x, y in zip(a, b)) / len(a)


# =====================================================================================
# Part 1 -- Bias and variance: polynomial fits to 10 noisy points of sin(pi x)
# =====================================================================================
# Geman, Bienenstock & Doursat 1992. Redraw the training set many times (same x's, fresh noise),
# fit the same kind of model to each, and look at the predictions at one test x:
#   bias^2   = (average prediction - true value)^2   how far off the model is on average
#   variance = average (prediction - average)^2      how much it swings with the training set
# Their sum is the average squared error against the true curve; the noise in fresh test labels
# (NOISE^2 = 0.09 here) adds on top and no model can remove it.

N_POINTS = 10
NOISE = 0.3
X_TRAIN = [-1 + 2 * i / (N_POINTS - 1) for i in range(N_POINTS)]   # 10 evenly spaced x in [-1, 1]
X_TEST = [-1 + 2 * i / 40 for i in range(41)]                      # 41 evenly spaced x in [-1, 1]


def target(x):
    """The true pattern behind the data."""
    return math.sin(math.pi * x)


def noisy_labels(seed, xs=X_TRAIN):
    """One training set: target(x) plus Gaussian noise of size NOISE, drawn with a fixed seed."""
    rng = random.Random(seed)
    return [target(x) + rng.gauss(0, NOISE) for x in xs]


def poly_fit(xs, ys, degree):
    """Coefficients c_0..c_degree of the least-squares polynomial (degree + 1 parameters)."""
    return fit_least_squares([[x ** k for k in range(degree + 1)] for x in xs], ys)


def poly_predict(coefs, x):
    return sum(c * x ** k for k, c in enumerate(coefs))


def decompose(preds, truth):
    """Predictions at one x from several training sets -> (bias^2, variance).
    bias^2 + variance equals the average of (pred - truth)^2 exactly."""
    # <concept:bias-variance>
    avg = sum(preds) / len(preds)                                  # the average model's answer
    bias2 = (avg - truth) ** 2                                     # how far off it is on average
    variance = sum((p - avg) ** 2 for p in preds) / len(preds)     # how much the answers swing
    return bias2, variance
    # </concept:bias-variance>


def bias_variance(degree, datasets=100):
    """(bias^2, variance) of a degree-`degree` polynomial, averaged over X_TEST, over
    `datasets` redrawn training sets (seeds 0, 1, ...)."""
    fits = [poly_fit(X_TRAIN, noisy_labels(s), degree) for s in range(datasets)]
    parts = [decompose([poly_predict(c, x) for c in fits], target(x)) for x in X_TEST]
    return sum(b for b, _ in parts) / len(parts), sum(v for _, v in parts) / len(parts)


def k_fold_error(xs, ys, degree, k=5):
    """k-fold cross-validation: split the points into k folds (point i goes to fold i % k); fit on
    k - 1 folds, measure squared error on the one left out; every point is left out once.
    Returns the average held-out squared error."""
    errs = []
    for fold in range(k):
        keep = [i for i in range(len(xs)) if i % k != fold]
        coefs = poly_fit([xs[i] for i in keep], [ys[i] for i in keep], degree)
        errs += [(poly_predict(coefs, xs[i]) - ys[i]) ** 2 for i in range(len(xs)) if i % k == fold]
    return sum(errs) / len(errs)


def cv_pick(seed, degrees=range(8), k=5):
    """The degree 5-fold cross-validation picks on training set `seed`, and every degree's score."""
    ys = noisy_labels(seed)
    scores = [k_fold_error(X_TRAIN, ys, d, k) for d in degrees]
    return list(degrees)[scores.index(min(scores))], scores


# =====================================================================================
# Part 2 -- Double descent: more random features than examples, and it gets better again
# =====================================================================================
# Belkin, Hsu, Ma & Mandal 2019 (random features, as here) and Nakkiran et al. 2019 (deep nets).
# The data: n = 20 examples of d = 5 random inputs, labelled by a fixed weighted sum plus noise
# 0.3. The model: p hidden ReLU units with random, frozen input weights; only the p output weights
# are fitted, by `fit_least_squares`. At p = n the fit must pass exactly through every noisy point
# with only just enough weights, and they come out huge: the error peak. Past it, many exact fits
# exist and the smallest one is smooth, so test error falls again.

D_IN = 5
N_TRAIN = 20
N_HELD_OUT = 100
DD_NOISE = 0.3
DD_SEEDS = 11                                     # draws of the random hidden layer; report the middle
DD_WIDTHS = [1, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 27, 30, 40, 60, 100, 200, 400]
# typical_test_error(p) for p in DD_WIDTHS (checked by the tests; the page's chart shows these)
DD_TEST = [0.901, 0.752, 0.755, 0.637, 0.53, 0.562, 0.438, 0.41, 0.858, 1.305, 13.276, 3.535,
           1.581, 1.098, 0.934, 0.77, 0.521, 0.444, 0.357, 0.327]


def dd_data():
    """(X_train: (n, d), y_train: (n,), X_test: (100, d), clean test targets: (100,))."""
    rng = random.Random(0)
    beta = [rng.gauss(0, 1) / math.sqrt(D_IN) for _ in range(D_IN)]
    X = [[rng.gauss(0, 1) for _ in range(D_IN)] for _ in range(N_TRAIN)]
    Xt = [[rng.gauss(0, 1) for _ in range(D_IN)] for _ in range(N_HELD_OUT)]
    y = [sum(a * b for a, b in zip(x, beta)) + rng.gauss(0, DD_NOISE) for x in X]
    yt = [sum(a * b for a, b in zip(x, beta)) for x in Xt]
    return X, y, Xt, yt


def relu_features(X, W):
    """X: (n, d), W: (p, d) frozen random weights -> (n, p): relu(w . x) for every unit."""
    return [[max(0.0, sum(a * b for a, b in zip(w, x))) for w in W] for x in X]


def random_layer(p, seed):
    rng = random.Random(100 + seed)
    return [[rng.gauss(0, 1 / math.sqrt(D_IN)) for _ in range(D_IN)] for _ in range(p)]


def width_errors(p, seed=0):
    """(training error, test error) of p random ReLU units with fitted output weights."""
    X, y, Xt, yt = dd_data()
    W = random_layer(p, seed)
    c = fit_least_squares(relu_features(X, W), y)
    return mean_squared(matvec(relu_features(X, W), c), y), mean_squared(matvec(relu_features(Xt, W), c), yt)


def typical_test_error(p, seeds=DD_SEEDS):
    """The middle (median) test error over `seeds` draws of the random hidden layer."""
    errs = sorted(width_errors(p, s)[1] for s in range(seeds))
    return errs[len(errs) // 2]


# =====================================================================================
# Part 3 -- Grokking: generalizing long after memorizing
# =====================================================================================
# Power et al. 2022 trained small transformers on binary-operation tables mod 97 with half the
# table held out. For division mod 97 (their Figure 1), training accuracy was close to perfect
# within 1,000 steps; validation accuracy took close to 1,000,000 steps. Weight decay helped most.
#
# The run below is a smaller version, recorded once with `record_grokking_run()` (real PyTorch,
# about a minute on a laptop CPU): (a + b) mod 47, a random half of the 47 x 47 table for
# training, a 2-layer MLP (embeddings 32, hidden 128), full-batch AdamW, learning rate 1e-3,
# betas (0.9, 0.98), seed 0; weight decay 1.0 versus 0.

GROK_P = 47
GROK_STEPS = [0, 100, 200, 300, 400, 500] + list(range(1000, 15001, 500))
GROK_TRAIN_ACC = [0.024, 0.312, 0.812, 0.995] + [1.0] * 31             # weight decay 1.0
GROK_VAL_ACC = [0.014, 0.0, 0.001, 0.001, 0.001, 0.001, 0.0, 0.001, 0.003, 0.008, 0.017, 0.037,
                0.067, 0.108, 0.2, 0.329, 0.501, 0.693, 0.831, 0.933, 0.98, 0.996] + [1.0] * 13
GROK_TRAIN_ACC_NO_DECAY = [0.023, 0.358, 0.934] + [1.0] * 32
GROK_VAL_ACC_NO_DECAY = [0.014, 0.0, 0.001, 0.002, 0.002, 0.002, 0.001, 0.001, 0.002, 0.002, 0.002,
                         0.002, 0.001, 0.001, 0.003, 0.003, 0.002, 0.002, 0.0, 0.001, 0.001, 0.0, 0.0,
                         0.0, 0.0, 0.001, 0.001, 0.002, 0.002, 0.002, 0.0, 0.002, 0.003, 0.002, 0.002]


def first_step_at(steps, accs, level=0.99):
    """The first recorded step whose accuracy reaches `level`, or None."""
    for s, a in zip(steps, accs):
        if a >= level:
            return s
    return None


def clock_scores(a, b, p, k=1):
    """Nanda et al. 2023's reading of a grokked network, by hand: put a and b on a clock of p
    hours as angles (frequency k), add the angles, and score every answer c by how well its
    angle lines up. The highest score is (a + b) mod p."""
    # <concept:grokking>
    w = 2 * math.pi * k / p                                         # one hour, as an angle
    ca, sa, cb, sb = math.cos(w * a), math.sin(w * a), math.cos(w * b), math.sin(w * b)
    cab, sab = ca * cb - sa * sb, sa * cb + ca * sb                 # a's angle turned by b's
    return [cab * math.cos(w * c) + sab * math.sin(w * c) for c in range(p)]   # line-up with c
    # </concept:grokking>


def clock_add(a, b, p, k=1):
    scores = clock_scores(a, b, p, k)
    return scores.index(max(scores))


def record_grokking_run(weight_decay=1.0, steps=15000, p=GROK_P, frac=0.5, seed=0):  # pragma: no cover
    """Re-record Part 3's curves with real PyTorch (offline only: pages never call this).
    Returns (steps, train accuracy, validation accuracy) at the logged steps."""
    import torch.nn as nn
    torch.manual_seed(seed)
    pairs = torch.tensor([(a, b) for a in range(p) for b in range(p)])
    labels = (pairs[:, 0] + pairs[:, 1]) % p
    perm = torch.randperm(len(pairs))
    tr, va = perm[: int(frac * len(pairs))], perm[int(frac * len(pairs)):]

    class MLP(nn.Module):
        def __init__(self, d=32, h=128):
            super().__init__()
            self.e, self.l1, self.l2 = nn.Embedding(p, d), nn.Linear(2 * d, h), nn.Linear(h, p)

        def forward(self, x):
            return self.l2(torch.relu(self.l1(self.e(x).flatten(1))))

    model = MLP()
    opt = torch.optim.AdamW(model.parameters(), lr=1e-3, weight_decay=weight_decay, betas=(0.9, 0.98))
    log = ([], [], [])
    for step in range(steps + 1):
        loss = nn.functional.cross_entropy(model(pairs[tr]), labels[tr])
        opt.zero_grad()
        loss.backward()
        opt.step()
        if step % 500 == 0 or step in (100, 200, 300, 400):
            with torch.no_grad():
                acc = [(model(pairs[i]).argmax(1) == labels[i]).float().mean().item() for i in (tr, va)]
            for lst, v in zip(log, [step] + acc):
                lst.append(v)
    return log


if __name__ == "__main__":
    for deg in (1, 3, 9):
        b2, var = bias_variance(deg)
        print(f"degree {deg}: bias^2 {b2:.3f}  variance {var:.3f}")
    print("5-fold CV picks degree", cv_pick(1)[0])
    for p in (14, 20, 400):
        print(f"{p} random units: typical test error {typical_test_error(p):.3f}")
    print("clock: (30 + 40) mod 47 =", clock_add(30, 40, GROK_P))
