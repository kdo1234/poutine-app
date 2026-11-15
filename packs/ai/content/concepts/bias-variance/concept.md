+++
slug = "bias-variance"
tier = "core"
review = "draft"
code = ["bias-variance"]

why = "It explains why the best model size is neither tiny nor huge, and how to pick it from little data."
key_points = ["For squared error: test error = bias² + variance + noise", "Too simple means high bias; too flexible means high variance", "k-fold cross-validation picks a model size from little data"]

[pretest]
question = "You fit a straight line to points lying on a wave. Is its error mostly from being too simple, or from swinging with the data?"
answer = "From being too simple: that's bias."

[mistake]
wrong = "More training data fixes a model that is too simple."
right = "More data mostly cuts variance. A straight line through a wave stays wrong however many points you give it."

[paper]
title = "Neural Networks and the Bias/Variance Dilemma"
authors = ["Stuart Geman", "Elie Bienenstock", "René Doursat"]
venue = "Neural Computation, 4(1), 1-58"
year = 1992
arxiv = ""
doi = "10.1162/neco.1992.4.1.1"
url = "https://doi.org/10.1162/neco.1992.4.1.1"

[viz]
primitive = "line"
[viz.params]
axes = { x = "polynomial degree (parameters = degree + 1), fitted to 10 noisy points", y = "error on new points, averaged over 100 training sets" }
series = [
  { label = "bias²: how far the average fit misses", x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], y = [0.488, 0.232, 0.232, 0.007, 0.007, 0.001, 0.001, 0.001, 0.001, 0.003] },
  { label = "variance: how much the fits swing", x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], y = [0.009, 0.017, 0.025, 0.031, 0.04, 0.048, 0.058, 0.076, 0.129, 0.602] },
  { label = "bias² + variance: the U", x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], y = [0.497, 0.249, 0.257, 0.038, 0.048, 0.049, 0.059, 0.077, 0.13, 0.605] },
]
points = [
  { x = 3, y = 0.038, label = "degree 3: the bottom of the U" },
]

[[cards]]
id = "predict-small-model-fitted-10"
type = "predict"
front = "A small model fitted to 10 points gets many more parameters. What happens to its bias and its variance?"
back = "Bias falls, variance rises: it can bend to the noise."

[[cards]]
id = "why-don-t-large-language"
type = "why"
front = "Why don't large language model teams choose sizes by k-fold cross-validation?"
back = "Training k times costs too much, and one big held-out split is already reliable."

[[cards]]
id = "code-write-bias-variance-preds"
type = "code"
front = "Write `bias_and_variance(preds, truth)`: split several fits' predictions at one point into bias² and variance."
back = "Average the predictions: bias² = (average − truth)², variance = mean of (prediction − average)²."
exercise = "bias-and-variance"

[[explainers]]
title = "The Bias Variance Tradeoff"
by = "Jared Wilber and Brent Werness (MLU-Explain, Amazon)"
url = "https://mlu-explain.github.io/bias-variance/"
kind = "interactive"
note = "Drag model complexity and watch bias fall, variance rise and test error trace a U."

[[explainers]]
title = "Machine Learning Fundamentals: Bias and Variance"
by = "StatQuest with Josh Starmer"
url = "https://www.youtube.com/watch?v=EuBBz3bI-aA"
kind = "video"
note = "A straight line versus a squiggle on the same points, in six friendly minutes."

[[explainers]]
title = "Machine Learning Fundamentals: Cross Validation"
by = "StatQuest with Josh Starmer"
url = "https://www.youtube.com/watch?v=fSytzGwwBVw"
kind = "video"
note = "Shows the folds rotating: each block of data takes one turn as the test set."
+++

## In one sentence
A model's error on new data splits into bias (too simple for the pattern), variance (swinging with the training set) and unavoidable noise.

## Picture it
Two archers: a bent sight hits the same wrong spot every time (bias); a shaky hand scatters arrows around the bullseye (variance). Breaks down where: each "arrow" is a fit to a different training set, and you usually have one.

## How it works
$$\text{error} = \text{bias}^2 + \text{variance} + \text{noise}$$
In words: redraw the training set many times. Bias is how far the average fit misses, variance how much the fits swing around it, noise the labels' randomness (for squared error). More parameters cut bias but raise variance: test error traces a U. With little data, pick the size by k-fold cross-validation: split the data into k parts, train on k − 1, test on the one left out, rotate, average. Large language models skip it: k trainings cost too much, and one big held-out split suffices.

## Worked example
At one point the truth is 1.0. Four training sets give a stiff model's fits 0.6, 0.7, 0.5, 0.6: average 0.6, bias² = 0.4² = 0.16, variance = (0 + 0.01 + 0.01 + 0) / 4 = 0.005.
A flexible model's fits: 1.4, 0.5, 1.3, 0.8. Average 1.0, so bias² = 0, but variance = (0.16 + 0.25 + 0.09 + 0.04) / 4 = 0.135.
Check the stiff one: its average squared miss is (0.16 + 0.09 + 0.25 + 0.16) / 4 = 0.165 = 0.16 + 0.005.
Toy: polynomials (degree 1 is a line, degree 3 an S-curve) fitted to 10 noisy points of a wave. Bias² + variance: degree 1, 0.23 + 0.02; degree 3, 0.01 + 0.03; degree 9, 0.00 + 0.60.
5-fold cross-validation, run on one training set, picks degree 3.
```python check
import generalization as g
b, v = g.decompose([0.6, 0.7, 0.5, 0.6], 1.0)
assert abs(b - 0.16) < 1e-12 and abs(v - 0.005) < 1e-12
assert abs(sum((p - 1.0) ** 2 for p in [0.6, 0.7, 0.5, 0.6]) / 4 - 0.165) < 1e-12
b, v = g.decompose([1.4, 0.5, 1.3, 0.8], 1.0)
assert abs(b) < 1e-12 and abs(v - 0.135) < 1e-12
assert [round(x, 2) for d in (1, 3, 9) for x in g.bias_variance(d)] == [0.23, 0.02, 0.01, 0.03, 0.0, 0.6]
assert g.cv_pick(1)[0] == 3
curve = [round(sum(g.bias_variance(d)), 3) for d in range(10)]          # the chart
assert curve == [0.497, 0.249, 0.257, 0.038, 0.048, 0.049, 0.059, 0.077, 0.13, 0.605]
assert curve.index(min(curve)) == 3
```

## The name
- **bias**: a steady one-sided miss, not a layer's +b term.
- **variance**: the fits' spread, as in statistics.
- **cross-validation**: parts take turns checking a model trained on the rest.

## Try it
```python
import generalization as g
for degree in [1, 3, 9]:
    bias2, variance = g.bias_variance(degree)
    print(f"degree {degree}: bias² {bias2:.3f} + variance {variance:.3f} = {bias2 + variance:.3f}")
best, scores = g.cv_pick(1)
print("5-fold cross-validation error, degrees 0-7:", [round(s, 2) for s in scores])
print("cross-validation picks degree", best)
# Change: cv_pick(0) (another training set). Predict: does it still pick a degree near 3?
```

## Break it
- Score each degree on the same points it was fitted to, not held-out ones: predict which degree wins.

## Exercises
### bias-and-variance
Write `bias_and_variance(preds, truth)`: `preds` holds several fits' predictions at one point, `truth` the true value there. Return `(bias2, variance)`: the squared miss of the average prediction, and the average squared distance of each prediction from that average.

```python
def bias_and_variance(preds, truth):
    ...
```
```python solution
def bias_and_variance(preds, truth):
    avg = sum(preds) / len(preds)
    return (avg - truth) ** 2, sum((p - avg) ** 2 for p in preds) / len(preds)
```
```python test
b, v = bias_and_variance([0.6, 0.7, 0.5, 0.6], 1.0)
assert abs(b - 0.16) < 1e-9 and abs(v - 0.005) < 1e-9, "the stiff model"
b, v = bias_and_variance([1.4, 0.5, 1.3, 0.8], 1.0)
assert abs(b) < 1e-9 and abs(v - 0.135) < 1e-9, "the flexible model"
preds = [0.2, 0.9, 1.7]
b, v = bias_and_variance(preds, 1.0)
assert abs(b + v - sum((p - 1.0) ** 2 for p in preds) / 3) < 1e-9, "bias² + variance = average squared miss"
assert bias_and_variance([2.0], 1.0) == (1.0, 0.0), "one fit: no swing at all"
```
