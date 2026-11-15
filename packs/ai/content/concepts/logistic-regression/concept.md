+++
slug = "logistic-regression"
tier = "core"
review = "draft"
code = ["logistic-regression"]

why = "It is the baseline every yes/no model should beat, and its coefficients read as odds you can explain."
key_points = ["A linear unit plus a sigmoid, trained with cross-entropy", "Convex loss: one minimum, whatever the start", "e to the coefficient is the odds ratio per unit"]

[pretest]
question = "A model's log-odds of churn rise by 0.7 per support ticket. Does the probability of churn rise by the same amount per ticket?"
answer = "No: the odds double each ticket (e^0.7 ≈ 2); the probability's rise depends on the start."

[mistake]
wrong = "A coefficient of 1.5 on hours means each extra hour adds 1.5 to the chance of passing."
right = "It adds 1.5 to the log-odds: the odds multiply by e^1.5 ≈ 4.5, and the probability's change depends on the start."

[paper]
title = "The Regression Analysis of Binary Sequences"
authors = ["D. R. Cox"]
venue = "Journal of the Royal Statistical Society, Series B, 20(2), 215-242"
year = 1958
arxiv = ""
doi = "10.1111/j.2517-6161.1958.tb00292.x"
url = "https://doi.org/10.1111/j.2517-6161.1958.tb00292.x"

[viz]
primitive = "line"
[viz.params]
axes = { x = "hours studied", y = "probability of passing, fitted on 20 students" }
series = [
  { label = "p = σ(1.50 × hours − 4.08)", x = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6], y = [0.017, 0.035, 0.071, 0.139, 0.256, 0.422, 0.607, 0.766, 0.874, 0.937, 0.969, 0.985, 0.993] },
]
points = [
  { x = 3, y = 0.607, label = "3 hours: odds 1.5 to 1" },
  { x = 4, y = 0.874, label = "4 hours: odds 4.5 times higher" },
]

[[cards]]
id = "predict-coefficient-hours-1-5"
type = "predict"
front = "The coefficient on hours is 1.5. One extra hour multiplies the odds of passing by about what?"
back = "e^1.5 ≈ 4.5, from any starting hour."

[[cards]]
id = "why-logistic-regression-need-weight"
type = "why"
front = "Why does logistic regression need weight decay when a line separates the classes perfectly?"
back = "The loss keeps falling as w grows, so w never stops growing."

[[cards]]
id = "code-write-logistic-grad-w"
type = "code"
front = "Write `logistic_grad(w, b, xs, ys)`: the mean cross-entropy gradient for one input feature."
exercise = "logistic-grad"
back = "p = sigmoid(w × x + b); average (p − y) × x for w and (p − y) for b."

[[explainers]]
title = "StatQuest: Logistic Regression"
by = "StatQuest with Josh Starmer"
url = "https://www.youtube.com/watch?v=yIYKR4sgzI8"
kind = "video"
note = "The S-curve fitted to yes/no data, and how its coefficients are read."

[[explainers]]
title = "Logistic Regression"
by = "MLU-Explain (Amazon)"
url = "https://mlu-explain.github.io/logistic-regression/"
kind = "interactive"
note = "Scroll-driven: from the sigmoid to log-odds, the loss and the decision boundary."
+++

## In one sentence
Logistic regression is one linear unit with a sigmoid: it turns a weighted sum into a probability, and its weights read as odds.

## Picture it
A dimmer switch instead of a light switch: the perceptron's hard yes/no becomes a smooth 0-to-1 level. Breaks down where: a dimmer's level isn't a probability; here it is, and it can be checked.

## How it works
$$\log\frac{p}{1-p} = w x + b$$
In words: the line gives the log-odds; solving for p gives p = σ(wx + b), the sigmoid. Train it with cross-entropy: the gradient is (p − y) × x, as for softmax. The loss is convex, one bowl, so every start reaches the same answer.

e^w is the odds ratio: one more unit of x multiplies the odds by it. If a line separates the classes perfectly, w grows forever; weight decay stops it.

It is still the first baseline, and the usual model where scores must be explained (credit, medicine).

## Worked example
20 students: hours studied, and passed or not. Gradient descent finds w = 1.50, b = −4.08.
3 hours: log-odds −4.1 + 1.5 × 3 = 0.4, odds e^0.4 = 1.49, p = 1.49 / 2.49 = 0.60.
4 hours: log-odds 1.9, odds 6.69, p = 0.87.
The extra hour multiplied the odds by e^1.9 / e^0.4 = e^1.5 = 4.48, as it does from any hour.
Started from w = 0 or w = 5, it lands on the same w: one minimum. Its probabilities add up to 10.0, the 10 who passed: calibrated on average.

```python check
import classic_ml as cm, math
w, b = cm.fit_logistic(cm.HOURS, cm.PASSED)
assert round(w, 2) == 1.50 and round(b, 2) == -4.08 and len(cm.HOURS) == 20
assert abs(-4.1 + 1.5 * 3 - 0.4) < 1e-12 and round(math.exp(0.4), 2) == 1.49 and round(1.49 / 2.49, 2) == 0.60
assert round(math.exp(1.9), 2) == 6.69 and round(cm.sigmoid(1.9), 2) == 0.87 and round(math.exp(1.9) / math.exp(0.4), 2) == 4.48
assert round(math.exp(1.5), 2) == 4.48 and abs(cm.log_odds(cm.sigmoid(0.4)) - 0.4) < 1e-12
w5, _ = cm.fit_logistic(cm.HOURS, cm.PASSED, w=5.0)
assert abs(w5 - w) < 1e-6 and sum(cm.PASSED) == 10
assert round(sum(cm.sigmoid(w * x + b) for x in cm.HOURS), 1) == 10.0
assert [round(cm.sigmoid(w * h + b), 3) for h in (3, 4)] == [0.607, 0.874]   # the chart
```

## The name
- **logistic**: Verhulst's name (1840s) for this S-curve in population growth.
- **regression**: fitting a line, though here it classifies.
- **odds**: p / (1 − p), as in betting: 0.75 is 3 to 1.

## Try it
```python
import classic_ml as cm, math
w, b = cm.fit_logistic(cm.HOURS, cm.PASSED)
print(f"w {w:.2f}, b {b:.2f}: each hour multiplies the odds by {math.exp(w):.2f}")
for hours in [1, 2, 3, 4, 5]:
    p = cm.sigmoid(w * hours + b)
    print(f"{hours} h: p {p:.2f}, odds {cm.odds(p):.2f}")
xs, ys = [1, 2, 3, 4, 5, 6], [0, 0, 0, 1, 1, 1]          # a line separates these perfectly
for steps in [100, 1000, 10000]:
    print(steps, "steps: w", round(cm.fit_logistic(xs, ys, steps=steps)[0], 2), "with decay:", round(cm.fit_logistic(xs, ys, steps=steps, decay=0.05)[0], 2))
# Change: decay=0.5. Predict: a smaller w, and probabilities further from 0 and 1?
```

## Break it
- Drop the bias: fit with `b` held at 0. Predict what probability every student with 0 hours gets.

## Exercises
### logistic-grad
Write `logistic_grad(w, b, xs, ys)`: one input feature, `xs` the inputs and `ys` the labels (0 or 1). With p = sigmoid(w × x + b) for each point, return `(gw, gb)`: the mean of (p − y) × x and the mean of (p − y), cross-entropy's gradient.

```python
import math
def logistic_grad(w, b, xs, ys):
    ...
```
```python solution
import math
def logistic_grad(w, b, xs, ys):
    gw = gb = 0.0
    for x, y in zip(xs, ys):
        p = 1 / (1 + math.exp(-(w * x + b)))
        gw += (p - y) * x / len(xs)
        gb += (p - y) / len(xs)
    return gw, gb
```
```python test
gw, gb = logistic_grad(0.0, 0.0, [1.0, 2.0], [1, 0])
assert abs(gw - 0.25) < 1e-9 and abs(gb) < 1e-9, "p = 0.5 everywhere: (−0.5 × 1 + 0.5 × 2) / 2 = 0.25"
gw, gb = logistic_grad(0.0, math.log(3), [0.0], [1])
assert abs(gb + 0.25) < 1e-9 and gw == 0.0, "p = 0.75 for a positive: gradient −0.25 pushes b up"
w, b = 1.5046454281468493, -4.077713430418578
hours = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 1.75, 2.0, 2.25, 2.5, 2.75, 3.0, 3.25, 3.5, 4.0, 4.25, 4.5, 4.75, 5.0, 5.5]
passed = [0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 1, 1, 1, 1, 1]
gw, gb = logistic_grad(w, b, hours, passed)
assert abs(gw) < 1e-6 and abs(gb) < 1e-6, "at the fitted minimum the gradient is 0"
```
