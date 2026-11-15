+++
slug = "calibration"
tier = "core"
review = "checked"
code = ["calibration"]

why = "A model saying \"mat, 66%\" is only useful if, of all its 66% answers, about 66% are right."
key_points = ["Calibrated: answers given at 80% are right about 80% of the time", "Bin answers by confidence; each bin's gap from accuracy, averaged, is ECE", "Fix overconfidence by dividing logits by one fitted temperature"]

[pretest]
question = "A weather app says 70% rain on 10 days; it rains on 4. Is it calibrated on those days?"
answer = "No, overconfident: 70% should mean about 7 rainy days in 10."

[mistake]
wrong = "A model that is right 95% of the time has trustworthy probabilities."
right = "Accuracy counts right answers; calibration checks the stated odds. Right 90% of the time while saying 99.9% is accurate yet overconfident."

[paper]
title = "On Calibration of Modern Neural Networks"
authors = ["Chuan Guo", "Geoff Pleiss", "Yu Sun", "Kilian Q. Weinberger"]
venue = "ICML 2017"
year = 2017
arxiv = "1706.04599"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "confidence the model said", y = "share it got right" }
series = [{ label = "perfectly calibrated: accuracy = confidence", x = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0], y = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0] }]

[[viz.variants]]
label = "before: said 0.6 and 0.9"
[viz.variants.params]
bars = [{ label = "accuracy of the answers at that confidence", x = [0.6, 0.9], y = [0.5, 0.7] }]

[[viz.variants]]
label = "after temperature scaling (T = 2.7)"
[viz.variants.params]
bars = [{ label = "accuracy of the answers at that confidence", x = [0.54, 0.69], y = [0.5, 0.7] }]

[[cards]]
id = "predict-divide-every-logit-temperature"
type = "predict"
front = "You divide every logit by a temperature above 1. Does accuracy change?"
back = "No: the top pick stays the same; only the confidence drops."

[[cards]]
id = "why-isn-t-accuracy-enough"
type = "why"
front = "Why isn't accuracy enough to trust a model's probabilities?"
back = "Right 90% of the time while saying 99% is accurate but overconfident."

[[cards]]
id = "code-implement-brier-score-yes"
type = "code"
front = "Implement the Brier score for yes/no answers."
exercise = "brier-score"
back = "`((p - outcome) ** 2).mean()`: the squared distance between each probability and what happened (1 or 0), averaged."

[[explainers]]
title = "Calibrating Neural Networks"
by = "Geoff Pleiss (with Guo, Sun, Weinberger)"
url = "https://geoffpleiss.com/blog/nn_calibration.html"
kind = "article"
note = "Before-and-after reliability diagrams of an overconfident network fixed by temperature scaling; two-line PyTorch code."

[[explainers]]
title = "Probability calibration"
by = "scikit-learn"
url = "https://scikit-learn.org/stable/modules/calibration.html"
kind = "docs"
note = "Calibration curves for four classifiers, Brier score as a proper scoring rule, and fixes compared."
+++

## In one sentence
A calibrated model's confidence matches its accuracy: of the answers it gives at 80%, about 80% are right.

## Picture it
A weather forecaster: on days she says "70% rain", it should rain about 7 times in 10. Breaks down where: a model can be calibrated overall yet overconfident on one kind of question.

## How it works
Sort answers into bins by confidence, say 0.6–0.8 and 0.8–1.0. In each bin, compare average confidence with accuracy, the share that were right. On a reliability chart, calibrated bins sit where the two are equal. The expected calibration error (ECE) averages the gaps, weighting each bin by its size.

Log loss (cross-entropy) and the Brier score, the squared distance between probability and outcome (1 or 0), both reward honest probabilities: on average, the true chance scores best.

Temperature scaling fixes overconfidence: divide all logits by one temperature, chosen to minimise log loss on held-out answers. The logits keep their order, so the top pick, and accuracy, never change.

## Worked example
20 answers: 10 given at 0.9, 7 right (accuracy 0.7); 10 given at 0.6, 5 right (0.5).
Gaps: 0.9 − 0.7 = 0.2 and 0.6 − 0.5 = 0.1.
Each bin holds half the answers: ECE = 0.5 × 0.2 + 0.5 × 0.1 = 0.15.
Brier for one answer given 0.9: right costs (1 − 0.9)² = 0.01; wrong costs (0 − 0.9)² = 0.81.
Temperature: logits [2, 0] give softmax 0.88; divided by T = 2 they are [1, 0], giving 0.73. Same top pick, humbler.

```python check
import decisions as dm
conf, correct = dm.overconfident_answers()
rows = [(round(c, 2), round(a, 2), n) for c, a, n in dm.reliability(conf, correct)]
assert rows == [(0.6, 0.5, 10), (0.9, 0.7, 10)]
assert abs(0.5 * 0.2 + 0.5 * 0.1 - 0.15) < 1e-12 and abs(dm.expected_calibration_error(conf, correct) - 0.15) < 1e-6
assert round((1 - 0.9) ** 2, 2) == 0.01 and round((0 - 0.9) ** 2, 2) == 0.81
assert round(torch.softmax(torch.tensor([2.0, 0.0]), dim=-1)[0].item(), 2) == 0.88
assert round(torch.softmax(torch.tensor([2.0, 0.0]) / 2, dim=-1)[0].item(), 2) == 0.73
```

## The name
- **calibrated**: like a scale reading true weight: stated odds match results.
- **Brier score**: from Glenn Brier's 1950 work on weather forecasts.

## Try it
```python
import decisions as dm
conf, correct = dm.overconfident_answers()     # 0.9 x10 (7 right), 0.6 x10 (5 right)
print(dm.reliability(conf, correct))           # (average confidence, accuracy, count) per bin
print("ECE:", dm.expected_calibration_error(conf, correct))
print("Brier:", dm.brier_score(conf, correct).item(), "log loss:", dm.log_loss(conf, correct).item())
logits, labels = dm.overconfident_logits()     # says 0.95 every time, right 7 times in 10
T = dm.fit_temperature(logits, labels)
print("T =", T, "->", torch.softmax(logits[0] / T, dim=-1))
# Change: conf to 0.7 and 0.5 instead of 0.9 and 0.6. Predict the ECE.
```

## Break it
- Set every confidence to 0.99 but keep `correct`: predict which of ECE, Brier and log loss jumps most, and why.

## Exercises
### brier-score
Write `brier(p, outcome)`: the average squared distance between each probability `p` and what happened, `outcome` (1.0 or 0.0).

```python
def brier(p, outcome):
    ...  # mean of (probability - outcome) squared
```
```python solution
def brier(p, outcome):
    return ((p - outcome) ** 2).mean()
```
```python test
# Perfectly sure and right costs 0; perfectly sure and wrong costs 1.
assert brier(torch.tensor([1.0, 0.0]), torch.tensor([1.0, 0.0])).item() == 0.0
assert abs(brier(torch.tensor([1.0]), torch.tensor([0.0])).item() - 1.0) < 1e-6

# The worked example: 0.9 costs 0.01 if right, 0.81 if wrong.
assert abs(brier(torch.tensor([0.9, 0.9]), torch.tensor([1.0, 0.0])).item() - 0.41) < 1e-6

# Right 7 times in 10: honest 0.7 beats overconfident 0.95.
out = torch.tensor([1.0] * 7 + [0.0] * 3)
assert brier(torch.full((10,), 0.7), out).item() < brier(torch.full((10,), 0.95), out).item()
```
