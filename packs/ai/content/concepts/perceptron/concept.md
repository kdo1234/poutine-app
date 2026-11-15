+++
slug = "perceptron"
tier = "core"
review = "draft"
code = ["perceptron"]

why = "It is the unit every network is built from, and its XOR failure is why networks have hidden layers."
key_points = ["Predict the sign of w·x + b; on a mistake, w += y × x", "Separable data: it stops after a bounded number of mistakes (Novikoff 1962)", "One line can't do XOR; a hidden layer can"]

[pretest]
question = "A perceptron classifies a training point correctly. How much does that point change its weights?"
answer = "Not at all: it learns only from mistakes."

[mistake]
wrong = "Given enough passes, a perceptron can learn any yes/no rule."
right = "Only rules one straight line can split. On XOR it cycles forever; a hidden layer is needed."

[paper]
title = "The perceptron: a probabilistic model for information storage and organization in the brain"
authors = ["Frank Rosenblatt"]
venue = "Psychological Review, 65(6), 386-408"
year = 1958
arxiv = ""
doi = "10.1037/h0042519"
url = "https://doi.org/10.1037/h0042519"

[viz]
primitive = "line"
[viz.params]
axes = { x = "pass over the 4 points", y = "mistakes in that pass" }
series = [
  { label = "AND: falls to 0, then it stops", x = [1, 2, 3, 4, 5, 6, 7, 8, 9], y = [2, 3, 3, 2, 2, 3, 2, 1, 0] },
  { label = "XOR: 4 every pass, forever", x = [1, 2, 3, 4, 5, 6, 7, 8, 9], y = [4, 4, 4, 4, 4, 4, 4, 4, 4] },
]
points = [
  { x = 9, y = 0, label = "AND done: w = (3, 2), b = −4" },
]

[[cards]]
id = "predict-run-perceptron-xor-1"
type = "predict"
front = "You run the perceptron on XOR for 1,000 passes. How many mistakes does the last pass make?"
back = "Four, like every pass: each one ends back at its starting weights."

[[cards]]
id = "why-can-t-single-perceptron"
type = "why"
front = "Why can't a single perceptron learn XOR?"
back = "Its boundary is one straight line; XOR's two classes need two lines."

[[cards]]
id = "code-write-perceptron-step-w"
type = "code"
front = "Write `perceptron_step(w, b, x, y)`: one perceptron update on one point, labels +1 / −1."
exercise = "perceptron-step"
back = "If y × (w·x + b) ≤ 0: w += y × x and b += y. Otherwise unchanged."

[[explainers]]
title = "Lecture 3: The Perceptron"
by = "Kilian Weinberger, Cornell CS4780"
url = "https://www.cs.cornell.edu/courses/cs4780/2018fa/lectures/lecturenote03.html"
kind = "article"
note = "The update drawn step by step, the convergence proof in a page, and XOR."

[[explainers]]
title = "Perceptron"
by = "Wikipedia"
url = "https://en.wikipedia.org/wiki/Perceptron"
kind = "article"
note = "The Mark I machine, the learning rule, Novikoff's bound and the Minsky–Papert history."
+++

## In one sentence
The perceptron is one linear unit with a yes/no output, learning by nudging its line towards each point it gets wrong.

## Picture it
A ruler between red and blue coins: when a coin sits on the wrong side, shift the ruler towards it. Breaks down where: if no straight ruler separates the colours, you shift it forever.

## How it works
Rosenblatt (1958): predict the sign of w·x + b, labels +1 and −1. On a mistake, add y × x to w and y to b; correct points change nothing. No smooth loss, no learning rate.

Novikoff (1962): if a line separates the classes with a gap γ, it stops after at most (R/γ)² mistakes, R the farthest point's distance from the origin.

Minsky and Papert (1969): one unit can't do XOR (exclusive or: 1 when exactly one input is 1). A hidden layer can.

Logistic regression has replaced it: its answer doesn't depend on the data's order.

## Worked example
AND, labels −1, −1, −1, +1, from w = (0, 0), b = 0. Point (0, 0): score 0, on the line, a mistake, so b = −1.
Point (1, 1), label +1: score −1, wrong, so w = (1, 1), b = 0.
After 18 mistakes over 8 passes, pass 9 is clean: w = (3, 2), b = −4, and only (1, 1) scores above 0: 3 + 2 − 4 = 1.
XOR, same start: pass 1 makes 4 mistakes and ends at w = (0, 0), b = 0, where it began. It repeats forever.
Hidden layer: units for OR and NAND (not-AND), then AND of the two, give 0, 1, 1, 0.

```python check
import classic_ml as cm
w, b, hist, states = cm.perceptron(cm.AND)
assert states[0] == ((0, 0), 0) and hist == [2, 3, 3, 2, 2, 3, 2, 1, 0] and sum(hist) == 18 and len(hist) == 9
assert (w, b) == ([3, 2], -4) and [cm.predict(w, b, x) for x, _ in cm.AND] == [-1, -1, -1, 1]
assert 3 + 2 - 4 == 1
w, b, hist, states = cm.perceptron(cm.XOR, epochs=9)
assert hist == [4] * 9 and states[1] == ((0, 0), 0) and cm.first_repeat(states) == (0, 1)
assert [cm.xor_net(x) for x, _ in cm.XOR] == [0, 1, 1, 0]
```

## The name
- **perceptron**: Rosenblatt's machine that "perceives"; here, one unit.
- **linearly separable**: one straight line (or flat plane) splits the classes.
- **multilayer perceptron**: your MLP, stacked units with smooth activations.

## Try it
```python
import classic_ml as cm
for name, data in [("AND", cm.AND), ("OR", cm.OR), ("XOR", cm.XOR)]:
    w, b, mistakes, states = cm.perceptron(data, epochs=10)
    print(f"{name}: w {w}, b {b}, mistakes per pass {mistakes}")
    print("   learned:", [cm.predict(w, b, x) for x, _ in data], "wanted:", [y for _, y in data])
print("hand-set hidden layer on XOR:", [cm.xor_net(x) for x, _ in cm.XOR])
# Change: put AND's points in reverse order (cm.AND[::-1]). Predict: the same final w and b?
```

## Break it
- Change the mistake test from `<= 0` to `< 0`: predict what happens from the all-zero start.

## Exercises
### perceptron-step
Write `perceptron_step(w, b, x, y)`: `w` and `x` are lists of numbers, `b` a number, `y` the label +1 or −1. If the point is on the wrong side or on the line (y × (w·x + b) ≤ 0), return the updated `(w, b)`: w + y × x and b + y. Otherwise return them unchanged.

```python
def perceptron_step(w, b, x, y):
    ...
```
```python solution
def perceptron_step(w, b, x, y):
    score = sum(wi * xi for wi, xi in zip(w, x)) + b
    if y * score <= 0:
        return [wi + y * xi for wi, xi in zip(w, x)], b + y
    return w, b
```
```python test
assert perceptron_step([0, 0], 0, [0, 0], -1) == ([0, 0], -1), "score 0 is on the line: a mistake"
assert perceptron_step([0, 0], -1, [1, 1], 1) == ([1, 1], 0), "the worked example's second step"
assert perceptron_step([3, 2], -4, [1, 1], 1) == ([3, 2], -4), "right side: no change"
assert perceptron_step([1, -1, 2], 0, [1, 2, 0.5], -1) == ([0, -3, 1.5], -1), "works in 3 dimensions"
w, b = [0, 0], 0
for x, y in [([0, 0], -1), ([0, 1], 1), ([1, 0], 1), ([1, 1], -1)]:
    w, b = perceptron_step(w, b, x, y)
assert (w, b) == ([0, 0], 0), "one pass of XOR ends where it started"
```
