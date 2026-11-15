+++
slug = "differential-privacy"
tier = "core"
review = "draft"
code = ["differential-privacy"]

why = "Models can memorize and recite training text; differential privacy bounds what they can reveal about any one person."
key_points = ["The output barely changes with or without any one person's data", "DP-SGD clips each example's gradient, then adds noise", "More noise: more privacy, less accuracy"]

[pretest]
question = "A model trained on emails can recite one person's phone number. Would deleting names from the emails fix it?"
answer = "No: the number itself identifies them, and the model memorized it."

[mistake]
wrong = "Removing names from the training text makes a trained model private."
right = "Other details still identify people, and models can recite rare text; differential privacy limits what any one person's data can change."

[paper]
title = "Deep Learning with Differential Privacy"
authors = ["Martín Abadi", "Andy Chu", "Ian Goodfellow", "H. Brendan McMahan", "Ilya Mironov", "Kunal Talwar", "Li Zhang"]
venue = "ACM CCS 2016"
year = 2016
arxiv = "1607.00133"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
rowLabels = ["person 1", "person 2", "person 3", "person 4 (outlier)"]
colLabels = ["x", "y", "length", "clipped x", "clipped y", "clipped length"]
data = [
  [0.3, 0.4, 0.5, 0.3, 0.4, 0.5],
  [0.0, 1.0, 1.0, 0.0, 1.0, 1.0],
  [0.6, 0.0, 0.6, 0.6, 0.0, 0.6],
  [3.0, 4.0, 5.0, 0.6, 0.8, 1.0],
]
showValues = true
caption = "Four people's gradients, clipped to length C = 1. Only the outlier changes: same direction, a fifth the length."

[[cards]]
id = "predict-dp-sgd-s-noise"
type = "predict"
front = "DP-SGD's noise multiplier σ doubles. What happens to each step's noise, and to privacy?"
back = "Twice the noise: stronger privacy, less accurate steps."

[[cards]]
id = "name-measure-differential-privacy"
type = "name"
front = "What does ε measure in differential privacy?"
back = "How much any one person's data can change the output; smaller is more private."

[[cards]]
id = "code-write-clip-g-c"
type = "code"
front = "Write `clip(g, C)`: shrink the gradient list `g` to length `C` if it is longer, keeping its direction."
exercise = "clip-one-gradient"
back = "`n = math.sqrt(sum(x * x for x in g))`; return `g` if `n <= C`, else `[x * C / n for x in g]`."

[[explainers]]
title = "A friendly, non-technical introduction to differential privacy"
by = "Damien Desfontaines"
url = "https://desfontain.es/blog/friendly-intro-to-differential-privacy.html"
kind = "article"
note = "The guarantee in plain words, with ε explained through a guessing game."

[[explainers]]
title = "Programming Differential Privacy: Machine Learning"
by = "Joseph P. Near and Chiké Abuah"
url = "https://programming-dp.com/chapter12/"
kind = "course"
note = "Builds private gradient descent in runnable Python: per-example clipping, then noise."
+++

## In one sentence
Differential privacy: a promise that the trained model barely changes whether or not any one person's data was in training.

## Picture it
You can hear a crowd's song, but not whether one more singer joined. Breaks down where: the crowd noise also blurs the song a little; privacy costs accuracy.

## How it works
Why bother: Carlini et al. (2021) pulled verbatim training text, names and phone numbers included, out of GPT-2.

ε (epsilon) measures the promise: any output is at most about $e^{\varepsilon}$ times likelier with you in than out. Smaller ε, stronger promise.

DP-SGD (differentially private stochastic gradient descent, Abadi et al. 2016), per batch:
1. Clip each example's gradient to length C: no one pushes harder than C.
2. Add them up, then add random bell-curve (Gaussian) noise of size σ × C to hide any one push.
3. Divide by the batch size and step.

An accountant adds each step's leak into one ε budget. More noise buys privacy with accuracy.

## Worked example
Gradients (0.3, 0.4), (0, 1), (0.6, 0), (3, 4); C = 1.
Lengths 0.5, 1, 0.6, 5: only the last is clipped, to (3, 4) ÷ 5 = (0.6, 0.8).
Clipped sum: (1.5, 2.2). Without person 4: (0.9, 1.4). They moved it by length 1 = C; unclipped, by 5.
Then add noise of size σ × C to each number and divide by 4. With σ = 0: (0.375, 0.55).
```python check
import random
import trust as tr
g = tr.toy_grads()
assert g == [[0.3, 0.4], [0.0, 1.0], [0.6, 0.0], [3.0, 4.0]]
assert [round(tr.length(x), 9) for x in g] == [0.5, 1.0, 0.6, 5.0]
assert [[round(v, 9) for v in tr.clip(x, 1.0)] for x in g] == [[0.3, 0.4], [0.0, 1.0], [0.6, 0.0], [0.6, 0.8]]
assert [round(v, 9) for v in tr.add([tr.clip(x, 1.0) for x in g])] == [1.5, 2.2] and [round(v, 9) for v in tr.add(g[:3])] == [0.9, 1.4]
assert round(tr.one_person_push(g, 3, 1.0), 9) == 1.0 and tr.one_person_push(g, 3) == 5.0
assert [round(v, 9) for v in tr.dp_sgd_gradient(g, 1.0, 0.0, random.Random(0))] == [0.375, 0.55]
```

## The name
- **differential**: about the difference one person's data can make.
- **privacy budget**: the total ε a training run may spend; smaller is more private.

## Try it
```python
import random
import trust as tr
g = tr.toy_grads()
print("clipped:", [[round(v, 2) for v in tr.clip(x, 1.0)] for x in g])
print("person 4's push, raw vs clipped:", tr.one_person_push(g, 3), round(tr.one_person_push(g, 3, 1.0), 2))
rng = random.Random(0)
for sigma in [0.0, 0.5, 1.0, 2.0]:
    print("sigma", sigma, "step", [round(v, 3) for v in tr.dp_sgd_gradient(g, 1.0, sigma, rng)])
print("average error per sigma:", tr.noise_vs_signal([0.0, 0.5, 1.0, 2.0]))
# Change: use C = 5. Predict person 4's clipped push, and the noise size at sigma 1.
```

## Break it
- Skip the clipping and keep the noise. Predict how far person 4 moves the step, and whether σ = 1 still hides them.

## Exercises

### clip-one-gradient
Write `clip(g, C)`: `g` is a list of numbers (one example's gradient). If its length (the square root of the sum of squares) is more than `C`, return it scaled down to length exactly `C`; otherwise return it unchanged. `math` is imported.

```python
import math

def clip(g, C):
    ...
```
```python solution
import math

def clip(g, C):
    n = math.sqrt(sum(x * x for x in g))
    return list(g) if n <= C else [x * C / n for x in g]
```
```python test
assert clip([0.3, 0.4], 1.0) == [0.3, 0.4], "short gradients pass unchanged"
assert [round(x, 6) for x in clip([3.0, 4.0], 1.0)] == [0.6, 0.8], "same direction, length C"
assert clip([0.6, 0.8], 1.0) == [0.6, 0.8], "exactly C: unchanged"
assert clip([0.0, 0.0], 1.0) == [0.0, 0.0], "a zero gradient must not divide by zero"
assert [round(x, 6) for x in clip([-6.0, 8.0], 2.0)] == [-1.2, 1.6], "signs are kept"
```
