+++
slug = "gradient-boosted-trees"
tier = "core"
review = "draft"
code = ["gradient-boosted-trees"]

why = "For tables of rows and columns, the most common data in business, boosted trees are still the model to beat."
key_points = ["A tree splits on one feature threshold at a time, greedily", "Each new tree fits the current residuals: the loss's negative gradient", "On typical tables, boosted trees still beat deep nets"]

[pretest]
question = "A boosted model adds its second tree. Is that tree trained to predict y?"
answer = "No: it predicts what the first tree still gets wrong, the residuals."

[mistake]
wrong = "Deep learning now beats everything, including tables of data."
right = "On 45 typical tables of about 10,000 rows, boosted trees still beat deep nets (Grinsztajn et al., 2022)."

[paper]
title = "Greedy function approximation: A gradient boosting machine"
authors = ["Jerome H. Friedman"]
venue = "The Annals of Statistics, 29(5), 1189-1232"
year = 2001
arxiv = ""
doi = "10.1214/aos/1013203451"
url = "https://doi.org/10.1214/aos/1013203451"

[viz]
primitive = "line"
[viz.params]
axes = { x = "boosting rounds (stumps, learning rate 0.5)", y = "mean squared error on a noisy wave" }
series = [
  { label = "training points: keeps falling", x = [1, 2, 3, 5, 10, 20, 30, 40, 60, 100], y = [0.303, 0.192, 0.16, 0.124, 0.086, 0.06, 0.051, 0.044, 0.034, 0.022] },
  { label = "held-out points: falls, then rises", x = [1, 2, 3, 5, 10, 20, 30, 40, 60, 100], y = [0.294, 0.212, 0.21, 0.198, 0.203, 0.224, 0.233, 0.247, 0.257, 0.275] },
]
points = [
  { x = 5, y = 0.198, label = "5 rounds: best on held-out points" },
]

[[cards]]
id = "predict-keep-adding-boosting-rounds"
type = "predict"
front = "You keep adding boosting rounds on noisy data. What happens to training and held-out error?"
back = "Training error keeps falling; held-out error bottoms out, then rises: overfitting."

[[cards]]
id = "why-add-each-new-tree"
type = "why"
front = "Why add each new tree times a small learning rate, like 0.1, rather than 1?"
back = "Small steps let later trees correct earlier ones; the sum overfits less."

[[cards]]
id = "code-write-best-split-xs"
type = "code"
front = "Write `best_split(xs, ys)`: the threshold t for \"x ≤ t\" that leaves the least squared error."
exercise = "best-split"
back = "Try each x as t; cost = squared error around each side's mean; keep the smallest."

[[explainers]]
title = "Gradient Boost Part 1 (of 4): Regression Main Ideas"
by = "StatQuest with Josh Starmer"
url = "https://www.youtube.com/watch?v=3CC4N4z3GJc"
kind = "video"
note = "Builds trees on residuals step by step, with the learning rate, on a tiny table."

[[explainers]]
title = "Introduction to Boosted Trees"
by = "XGBoost documentation"
url = "https://xgboost.readthedocs.io/en/stable/tutorials/model.html"
kind = "docs"
note = "From trees to the boosting objective with gradients, written by the XGBoost authors."

[[explainers]]
title = "Decision Trees"
by = "MLU-Explain (Amazon)"
url = "https://mlu-explain.github.io/decision-tree/"
kind = "interactive"
note = "Watch a tree grow split by split, and see why deep trees overfit."
+++

## In one sentence
Gradient boosting adds small decision trees one by one, each fitted to the errors of the trees before it.

## Picture it
A team of editors: each fixes only what the draft still gets wrong, lightly. Breaks down where: editors judge; each tree just fits leftover numbers.

## How it works
A decision tree asks one question per node, "is this feature ≤ t?", picked greedily to lower the loss most. Deep trees overfit.

Gradient boosting (Friedman 2001) fits each new small tree to the residuals, y minus the prediction so far: the loss's negative gradient. It adds the tree times a learning rate, like 0.1.

XGBoost (2016), LightGBM (2017) and CatBoost (2018) are the fast libraries. On 45 typical tables of about 10,000 rows they still beat deep nets, hurt by useless columns and jagged patterns (Grinsztajn et al. 2022). TabPFN (2025), a transformer pretrained on synthetic tables, rivals them on small ones.

## Worked example
8 points, x = 1 … 8, y = 1, 2, 2, 3, 7, 8, 8, 9; learning rate 0.5. Start at the mean, 5: mean squared error 9.5.
Residuals −4, −3, −3, −2, 2, 3, 3, 4. Best stump: x ≤ 4.5, predicting −3 on the left, +3 on the right.
Add half of it: predictions 3.5 and 6.5, error 2.75.
Round 2 picks the same split, half as big: 1.06. Round 3 finds a new one, x ≤ 3.5.
Five rounds: 9.5, 2.75, 1.06, 0.53, 0.28, 0.16.

```python check
import classic_ml as cm
assert sum(cm.Y) / 8 == 5 and sum((y - 5) ** 2 for y in cm.Y) / 8 == 9.5
assert [y - 5 for y in cm.Y] == [-4, -3, -3, -2, 2, 3, 3, 4]
stumps, errors = cm.boost(cm.X, cm.Y, rounds=5, rate=0.5)
assert stumps[0] == (4.5, -3.0, 3.0) and stumps[1] == (4.5, -1.5, 1.5) and stumps[2][0] == 3.5
assert [round(e, 2) for e in errors] == [9.5, 2.75, 1.06, 0.53, 0.28, 0.16]
assert [5 + 0.5 * cm.stump_predict(stumps[0], x) for x in (4, 5)] == [3.5, 6.5]
chart = [(r, round(t, 3), round(v, 3)) for r, t, v in cm.train_test_errors((1, 5, 100))]   # the chart
assert chart == [(1, 0.303, 0.294), (5, 0.124, 0.198), (100, 0.022, 0.275)]
```

## The name
- **boosting**: making weak learners, each barely better than guessing, into a strong one.
- **gradient**: each tree is a gradient descent step on the predictions, not on weights.
- **stump**: a tree with one split.

## Try it
```python
import classic_ml as cm
for rate in [1.0, 0.5, 0.1]:
    stumps, errors = cm.boost(cm.X, cm.Y, rounds=5, rate=rate)
    print(f"rate {rate}: error per round", [round(e, 2) for e in errors])
print("first stump (threshold, left, right):", cm.boost(cm.X, cm.Y, rounds=1)[0][0])
print("noisy wave, rounds -> (training error, held-out error):")
for rounds, train, held_out in cm.train_test_errors((1, 5, 20, 100)):
    print(f"  {rounds:3d}: {train:.3f}, {held_out:.3f}")
# Change: train_test_errors(rate=0.1). Predict: does the best round count move later?
```

## Break it
- Fit every round's stump to `cm.Y` itself instead of the residuals: predict the error after 5 rounds.

## Exercises
### best-split
Write `best_split(xs, ys)`: try each value t in `xs` (except the largest) as the split "x ≤ t". For each, add the squared error of the left side's `ys` around their mean and of the right side's around theirs. Return the t with the smallest total (the first, on a tie).

```python
def best_split(xs, ys):
    ...
```
```python solution
def best_split(xs, ys):
    def sq(v):
        return sum((a - sum(v) / len(v)) ** 2 for a in v)
    best = None
    for t in sorted(set(xs))[:-1]:
        cost = sq([y for x, y in zip(xs, ys) if x <= t]) + sq([y for x, y in zip(xs, ys) if x > t])
        if best is None or cost < best[0]:
            best = (cost, t)
    return best[1]
```
```python test
assert best_split([1, 2, 3, 4, 5, 6, 7, 8], [1, 2, 2, 3, 7, 8, 8, 9]) == 4, "the worked example: split after x = 4"
assert best_split([1, 2, 3, 4], [0, 0, 0, 10]) == 3, "isolate the outlier"
assert best_split([3, 1, 2], [5, 0, 0]) == 2, "unsorted inputs"
assert best_split([1, 2], [4, 7]) == 1, "two points: one possible split"
assert best_split([1, 2, 3], [1, 1, 1]) == 1, "no split helps: the first threshold wins the tie"
```
