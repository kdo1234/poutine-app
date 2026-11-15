"""
classic_ml.py -- Phase 10, step 60 "The classic toolkit": four methods from before deep learning
that are still in daily use, each as a few readable lines small enough to check by hand.

Nothing here loads a model. Everything is plain Python (lists and floats), so it gives the same
numbers under real PyTorch and under minitorch (the numpy torch used in the app). Randomness uses
Python's `random` with fixed seeds. Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the
slices a concept page shows.

  Part 1  Perceptron              Rosenblatt 1958: on a mistake, w += y * x. Converges on AND,
                                  cycles forever on XOR; a hand-set hidden layer solves XOR
  Part 2  Logistic regression     Cox 1958: sigmoid(w * x + b), fitted by gradient descent on
                                  cross-entropy; coefficients are log-odds; weight decay keeps
                                  separable data from sending w to infinity
  Part 3  Gradient-boosted trees  Friedman 2001: stumps fitted one after another to the current
                                  residuals, each added with a small learning rate
  Part 4  k-means                 Lloyd 1957/1982: assign to the nearest centroid, move each
                                  centroid to its points' mean, repeat; k-means++ seeding

    python packs/ai/python/classic_ml.py               # real torch (unused: plain Python)
    python packs/ai/python/classic_ml.py --minitorch   # the numpy torch used in the app

Shapes: N points, each a tuple of d numbers; k clusters.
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
# Part 1 -- Perceptron: learn a line from mistakes only
# =====================================================================================
# Labels are +1 / -1. The prediction is the sign of w . x + b. A point is a mistake when
# y * (w . x + b) <= 0 (wrong side, or on the line). The update nudges the line towards it.
# There is no smooth loss and no learning rate: the step is the input itself.
# Novikoff 1962: if a line with margin gamma separates the data, and every point lies within
# radius R, the perceptron makes at most (R / gamma)^2 mistakes, whatever the order.

AND = [((0, 0), -1), ((0, 1), -1), ((1, 0), -1), ((1, 1), 1)]
OR = [((0, 0), -1), ((0, 1), 1), ((1, 0), 1), ((1, 1), 1)]
XOR = [((0, 0), -1), ((0, 1), 1), ((1, 0), 1), ((1, 1), -1)]


def perceptron(data, epochs=20):
    """Rosenblatt's rule on 2-D points. Returns (w, b, mistakes per pass, (w, b) after each pass,
    starting with the zero start). Stops after the first pass with no mistakes."""
    w, b = [0, 0], 0
    history, states = [], [(tuple(w), b)]
    for _ in range(epochs):
        mistakes = 0
        for x, y in data:
            # <concept:perceptron>
            if y * (w[0] * x[0] + w[1] * x[1] + b) <= 0:   # wrong side, or on the line
                w = [w[0] + y * x[0], w[1] + y * x[1]]     # tilt the line towards x
                b = b + y
                mistakes += 1
            # </concept:perceptron>
        history.append(mistakes)
        states.append((tuple(w), b))
        if mistakes == 0:
            break
    return w, b, history, states


def predict(w, b, x):
    return 1 if w[0] * x[0] + w[1] * x[1] + b > 0 else -1


def first_repeat(states):
    """(i, j): the first end-of-pass state j that equals an earlier one i, or None. The data
    come in the same order every pass, so a repeat means the perceptron cycles forever."""
    seen = {}
    for j, s in enumerate(states):
        if s in seen:
            return seen[s], j
        seen[s] = j
    return None


def step(z):
    return 1 if z > 0 else 0


def xor_net(x):
    """A hand-set hidden layer of two perceptrons: OR and NAND (not-AND), then AND on top."""
    h_or = step(x[0] + x[1] - 0.5)
    h_nand = step(-x[0] - x[1] + 1.5)
    return step(h_or + h_nand - 1.5)


# =====================================================================================
# Part 2 -- Logistic regression: a line that gives probabilities
# =====================================================================================
# p = sigmoid(w * x + b): one linear unit with a sigmoid, trained with cross-entropy (log loss).
# The gradient per point is (p - y) * x for w and (p - y) for b. The loss is convex in (w, b),
# so gradient descent from any start reaches the same single minimum.
# w is a change in log-odds per unit of x: e^w multiplies the odds.
# Data: hours studied vs passed, 20 students, the classic textbook example (Wikipedia's
# "Logistic regression" article), whose fit is b = -4.08, w = 1.50.

HOURS = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 1.75, 2.0, 2.25, 2.5,
         2.75, 3.0, 3.25, 3.5, 4.0, 4.25, 4.5, 4.75, 5.0, 5.5]
PASSED = [0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 1, 1, 1, 1, 1]


def sigmoid(z):
    return 1 / (1 + math.exp(-z))


def log_odds(p):
    return math.log(p / (1 - p))


def log_loss(w, b, xs, ys, decay=0.0):
    total = 0.0
    for x, y in zip(xs, ys):
        p = sigmoid(w * x + b)
        total -= math.log(p) if y else math.log(1 - p)
    return total / len(xs) + decay / 2 * w * w


def fit_logistic(xs, ys, w=0.0, b=0.0, lr=0.5, steps=3000, decay=0.0):
    """Plain gradient descent on the mean log loss (+ decay/2 * w^2 on the weight)."""
    n = len(xs)
    for _ in range(steps):
        gw, gb = decay * w, 0.0
        for x, y in zip(xs, ys):
            # <concept:logistic-regression>
            p = sigmoid(w * x + b)          # a probability, not a +1/-1 vote
            gw += (p - y) * x / n           # cross-entropy's gradient: (p - y) times the input
            gb += (p - y) / n
            # </concept:logistic-regression>
        w, b = w - lr * gw, b - lr * gb
    return w, b


def odds(p):
    return p / (1 - p)


# =====================================================================================
# Part 3 -- Gradient-boosted trees: many small trees, each fixing the last ones' errors
# =====================================================================================
# A stump is a one-split tree: "if x <= t, predict a, else predict c". Fitting it is greedy:
# try every threshold between neighbouring x values; keep the one whose two side-means leave
# the smallest squared error. Boosting starts from the mean of y, then each round fits a stump
# to the residuals y - F(x) (for squared error, the negative gradient) and adds it times a
# learning rate.

X = [1, 2, 3, 4, 5, 6, 7, 8]
Y = [1, 2, 2, 3, 7, 8, 8, 9]


def squared_error(values):
    m = sum(values) / len(values)
    return sum((v - m) ** 2 for v in values)


def fit_stump(xs, rs):
    """Best single split of xs for targets rs. Returns (threshold, left value, right value)."""
    best = None
    pts = sorted(set(xs))
    for lo, hi in zip(pts, pts[1:]):
        t = (lo + hi) / 2
        left = [r for x, r in zip(xs, rs) if x <= t]
        right = [r for x, r in zip(xs, rs) if x > t]
        cost = squared_error(left) + squared_error(right)
        if best is None or cost < best[0] - 1e-12:
            best = (cost, t, sum(left) / len(left), sum(right) / len(right))
    return best[1:]


def stump_predict(stump, x):
    t, a, c = stump
    return a if x <= t else c


def boost(xs, ys, rounds=5, rate=0.5):
    """Gradient boosting with stumps. Returns (stumps, mean squared error after each round,
    starting with round 0 = predict the mean)."""
    base = sum(ys) / len(ys)
    F = [base] * len(xs)
    errors = [sum((y - f) ** 2 for y, f in zip(ys, F)) / len(ys)]
    stumps = []
    for _ in range(rounds):
        # <concept:gradient-boosted-trees>
        residuals = [y - f for y, f in zip(ys, F)]          # what the model still gets wrong
        stump = fit_stump(xs, residuals)                     # a small tree fitted to that
        F = [f + rate * stump_predict(stump, x) for f, x in zip(F, xs)]
        # </concept:gradient-boosted-trees>
        stumps.append(stump)
        errors.append(sum((y - f) ** 2 for y, f in zip(ys, F)) / len(ys))
    return stumps, errors


def noisy_wave(n=40, seed=0, noise=0.3):
    """n points of a sine wave plus noise, for the Try it: train and held-out halves."""
    rng = random.Random(seed)
    xs = [i / n * 6 for i in range(n)]
    ys = [math.sin(x) + rng.gauss(0, noise) for x in xs]
    return xs, ys


def boost_predict(base, stumps, x, rate=0.5):
    return base + rate * sum(stump_predict(s, x) for s in stumps)


def train_test_errors(rounds_list=(1, 5, 20, 100), rate=0.5, seed=0):
    """Fit on the even points of a noisy wave, score on the odd ones."""
    xs, ys = noisy_wave(seed=seed)
    tx, ty, vx, vy = xs[0::2], ys[0::2], xs[1::2], ys[1::2]
    stumps, _ = boost(tx, ty, rounds=max(rounds_list), rate=rate)
    base = sum(ty) / len(ty)
    out = []
    for r in rounds_list:
        def mse(px, py):
            return sum((y - boost_predict(base, stumps[:r], x, rate)) ** 2 for x, y in zip(px, py)) / len(px)
        out.append((r, mse(tx, ty), mse(vx, vy)))
    return out


# =====================================================================================
# Part 4 -- k-means: grouping points without labels
# =====================================================================================
# Lloyd's algorithm: assign each point to its nearest centroid, move each centroid to the mean
# of its points, repeat until nothing moves. Each half-step can only lower the inertia (the sum
# of squared distances to the assigned centroid), so it always stops, but at a local minimum
# that depends on the start. k-means++ (Arthur & Vassilvitskii 2007) seeds the first centroid at
# a random point and each next one at a point drawn with probability proportional to its squared
# distance from the nearest centroid chosen so far.

def dist2(a, b):
    return sum((u - v) ** 2 for u, v in zip(a, b))


def mean(points):
    return tuple(sum(c) / len(points) for c in zip(*points))


def assign(points, centroids):
    return [min(range(len(centroids)), key=lambda j: dist2(p, centroids[j])) for p in points]


def inertia(points, centroids, labels):
    return sum(dist2(p, centroids[j]) for p, j in zip(points, labels))


def kmeans(points, centroids, iters=20):
    """Lloyd's algorithm from the given starting centroids. Returns (centroids, labels,
    inertia after each assignment and each update)."""
    centroids = [tuple(c) for c in centroids]
    trace = []
    for _ in range(iters):
        # <concept:k-means>
        labels = assign(points, centroids)                   # each point to its nearest centroid
        trace.append(inertia(points, centroids, labels))
        groups = [[p for p, j in zip(points, labels) if j == c] for c in range(len(centroids))]
        new = [mean(g) if g else centroids[c] for c, g in enumerate(groups)]   # move to the mean
        # </concept:k-means>
        trace.append(inertia(points, new, labels))
        if new == centroids:
            break
        centroids = new
    return centroids, labels, trace


def kmeans_pp(points, k, seed=0):
    """k-means++ seeding: spread the starting centroids out, favouring far points."""
    rng = random.Random(seed)
    centroids = [points[rng.randrange(len(points))]]
    while len(centroids) < k:
        d = [min(dist2(p, c) for c in centroids) for p in points]
        r, acc = rng.random() * sum(d), 0.0
        for p, w in zip(points, d):
            acc += w
            if acc >= r:
                centroids.append(p)
                break
    return centroids


def random_init(points, k, seed=0):
    rng = random.Random(seed)
    return rng.sample(points, k)


BLOB_CENTERS = [(0.0, 0.0), (6.0, 0.0), (3.0, 5.0)]


def blobs(n_per=30, seed=0, spread=0.6):
    """Three seeded Gaussian blobs in 2-D."""
    rng = random.Random(seed)
    return [(cx + rng.gauss(0, spread), cy + rng.gauss(0, spread))
            for cx, cy in BLOB_CENTERS for _ in range(n_per)]


def final_inertia(points, start):
    centroids, labels, _ = kmeans(points, start, iters=50)
    return inertia(points, centroids, labels)


def restarts(points, k=3, trials=40, plus_plus=False):
    """Final inertia of `trials` runs, each from a different seeded start."""
    seed_fn = kmeans_pp if plus_plus else random_init
    return [final_inertia(points, seed_fn(points, k, s)) for s in range(trials)]


def elbow(points, ks=(1, 2, 3, 4, 5, 6), seed=0):
    """Final inertia for each k, seeded with k-means++."""
    return [(k, final_inertia(points, kmeans_pp(points, k, seed))) for k in ks]


def _demo():
    w, b, hist, _ = perceptron(AND)
    print("AND:", w, b, hist)
    w, b, hist, states = perceptron(XOR)
    print("XOR mistakes per pass:", hist, "repeat:", first_repeat(states))
    print("XOR net:", [xor_net(x) for x, _ in XOR])
    w, b = fit_logistic(HOURS, PASSED)
    print(f"logistic: w {w:.3f} b {b:.3f}  odds x{math.exp(w):.2f} per hour")
    print("boost errors:", [round(e, 3) for e in boost(X, Y)[1]])
    print("train/test:", train_test_errors())
    pts = blobs()
    print("elbow:", [(k, round(i, 1)) for k, i in elbow(pts)])


if __name__ == "__main__":
    _demo()
