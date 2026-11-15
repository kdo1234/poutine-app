+++
slug = "double-descent"
tier = "core"
review = "draft"
code = ["double-descent"]

why = "The classic U-curve says huge models should overfit; double descent shows why they often don't."
key_points = ["Test error peaks where parameters about equal training examples", "Past that peak, bigger models get better again", "Seen for size and for training time"]

[pretest]
question = "A model already fits every training example exactly. Can making it ten times bigger lower its test error?"
answer = "Yes: past the interpolation threshold, test error often falls again."

[mistake]
wrong = "Once a model fits its training data exactly, adding parameters can only make it overfit more."
right = "Past that point, extra parameters let the fit use smaller, smoother weights; in the toy, 400 units beat every small model."

[paper]
title = "Reconciling modern machine-learning practice and the classical bias–variance trade-off"
authors = ["Mikhail Belkin", "Daniel Hsu", "Siyuan Ma", "Soumik Mandal"]
venue = "Proceedings of the National Academy of Sciences, 116(32), 15849-15854"
year = 2019
arxiv = "1812.11118"
doi = "10.1073/pnas.1903070116"
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "random hidden units, log scale (1 = 10 units, 2 = 100)", y = "test error, middle of 11 random draws (cut off at 2)" }
series = [
  { label = "test error: down, up, down again", x = [0.0, 0.301, 0.602, 0.778, 0.903, 1.0, 1.079, 1.146, 1.204, 1.255, 1.301, 1.342, 1.38, 1.431, 1.477, 1.602, 1.778, 2.0, 2.301, 2.602], y = [0.901, 0.752, 0.755, 0.637, 0.53, 0.562, 0.438, 0.41, 0.858, 1.305, 2.0, 2.0, 1.581, 1.098, 0.934, 0.77, 0.521, 0.444, 0.357, 0.327] },
]
points = [
  { x = 1.146, y = 0.41, label = "14 units: the classic sweet spot, 0.41" },
  { x = 1.301, y = 2.0, label = "20 units = 20 examples: the peak, 13.3 (cut off)" },
  { x = 2.602, y = 0.327, label = "400 units: 0.33, better still" },
]
yFromZero = true

[[cards]]
id = "predict-model-has-exactly-many"
type = "predict"
front = "A model has exactly as many parameters as training examples, and the labels are noisy. Where is its test error?"
back = "Near its worst: the peak of double descent."

[[cards]]
id = "why-test-error-fall-again"
type = "why"
front = "Why does test error fall again past the interpolation threshold?"
back = "Many weight settings fit exactly; the fitting picks small, smooth ones."

[[cards]]
id = "code-write-smallest-fit-x"
type = "code"
front = "Write `smallest_fit(x, y)`: the smallest weights w with w · x = y, for one example."
back = "`w = y × x / (x · x)`: point the weights along x, scaled to hit y."
exercise = "smallest-fit"

[[explainers]]
title = "Double Descent"
by = "Jared Wilber and Brent Werness (MLU-Explain, Amazon)"
url = "https://mlu-explain.github.io/double-descent/"
kind = "interactive"
note = "Slide the number of features past the interpolation threshold and watch test error fall again."

[[explainers]]
title = "Double Descent 2"
by = "Jared Wilber and Brent Werness (MLU-Explain, Amazon)"
url = "https://mlu-explain.github.io/double-descent2/"
kind = "interactive"
note = "The follow-up: why the smallest-weights fit behaves well once there are many features."
+++

## In one sentence
Double descent: as a model grows past the size that just fits every training example, test error peaks, then falls again.

## Picture it
Threading a rope through 20 posts: barely enough rope forces a jagged zigzag; plenty lets it drape smoothly through them all. Breaks down where: the smooth drape comes from choosing the smallest weights that fit.

## How it works
The bias–variance U says that past some size, bigger is worse. Belkin and colleagues (2019) kept growing. At the interpolation threshold, parameters about equal training examples: the model can just fit every point, noise included, but only with huge, wild weights, so test error peaks. Past it, many weight settings fit exactly; the fitting (solving equations here, gradient descent in practice) lands on small, smooth ones: test error falls again, often below the first dip. Nakkiran and colleagues (2019) saw this in deep networks, and over training time too. So the U doesn't describe modern models.

## Worked example
One example, two weights: 3 × w₁ + 4 × w₂ = 5. Endless exact fits, such as (5/3, 0); the smallest is (0.6, 0.8), since 1.8 + 3.2 = 5.
Toy: 20 examples, 5 inputs each, labelled by a weighted sum plus noise. The model: p random, frozen hidden units; only the p output weights are fitted.
p = 14: typical test error 0.41, the bottom of the classic U.
p = 20 = examples: 20 equations, 20 unknowns, one fit, through every noisy point. Test error 13.28.
p = 400: training error still 0, test error 0.33, better than any small model.
```python check
import generalization as g
w = [5 * 3 / 25, 5 * 4 / 25]
assert [round(v, 6) for v in w] == [0.6, 0.8] and abs(3 * w[0] + 4 * w[1] - 5) < 1e-12
assert sum(v * v for v in w) < (5 / 3) ** 2                     # smaller than (5/3, 0)
t = {p: round(g.typical_test_error(p), 2) for p in (14, 20, 400)}
assert t == {14: 0.41, 20: 13.28, 400: 0.33}
assert min(g.DD_TEST[:10]) == g.DD_TEST[g.DD_WIDTHS.index(14)]   # 14 is the classic sweet spot
assert t[400] < t[14] and all(g.width_errors(p)[0] < 1e-9 for p in (20, 400))
assert g.width_errors(14)[0] > 0.01                              # below the threshold: no exact fit
assert [round(g.typical_test_error(p), 3) for p in g.DD_WIDTHS] == g.DD_TEST   # the chart
```

## The name
- **double descent**: test error descends, rises, then descends a second time.
- **interpolation threshold**: the smallest size that passes through (interpolates) every training point.
- **overparameterized**: more parameters than examples.

## Try it
```python
import generalization as g
for p in [5, 14, 18, 20, 22, 40, 400]:
    train = g.width_errors(p)[0]
    test = g.typical_test_error(p)
    print(f"{p:3d} random units: training error {train:.2f}, test error {test:.2f}")
# Change: add 100 and 200 to the list. Predict: does test error keep falling?
```

## Break it
- Remove the noise from the labels (set `g.DD_NOISE = 0`, then rerun): predict whether the peak at 20 units survives.

## Exercises
### smallest-fit
One example has features `x` (a list) and label `y`. Many weight lists `w` satisfy `sum(w[i] * x[i]) == y`. Write `smallest_fit(x, y)`: return the one with the smallest sum of squares, `y * x[i] / (x · x)` for each `i`.

```python
def smallest_fit(x, y):
    ...
```
```python solution
def smallest_fit(x, y):
    xx = sum(v * v for v in x)
    return [y * v / xx for v in x]
```
```python test
w = smallest_fit([3.0, 4.0], 5.0)
assert all(abs(a - b) < 1e-9 for a, b in zip(w, [0.6, 0.8])), "the worked example"
assert abs(sum(a * b for a, b in zip(w, [3.0, 4.0])) - 5.0) < 1e-9, "it fits exactly"
assert sum(a * a for a in w) < (5 / 3) ** 2, "smaller than (5/3, 0)"
assert smallest_fit([1.0, 0.0, 0.0], 0.0) == [0.0, 0.0, 0.0], "label 0: all weights 0"
w = smallest_fit([1.0, 1.0, 1.0, 1.0], 2.0)
assert all(abs(a - 0.5) < 1e-9 for a in w), "equal features share the load"
```
