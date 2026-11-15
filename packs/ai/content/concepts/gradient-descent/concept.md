+++
slug = "gradient-descent"
tier = "core"
review = "checked"
code = ["gradient-descent"]

why = "This is the actual learning step: move every parameter a little downhill, then repeat."
key_points = ["Subtract learning rate times gradient from every parameter", "Too small crawls; too large overshoots and can run away", "Each step uses one random batch: noisy but cheap"]

[pretest]
question = "What happens if the learning rate is far too large?"
answer = "Steps overshoot the bottom and can make the loss grow."

[mistake]
wrong = "A bigger learning rate always means faster learning."
right = "On L = w², lr = 1 flips w 5 → −5 → 5 forever; lr = 1.5 jumps 5 → −10 → 20. Only lr below 1 settles."

[paper]
title = "Méthode générale pour la résolution des systèmes d'équations simultanées"
authors = ["Augustin-Louis Cauchy"]
venue = "Comptes Rendus de l'Académie des Sciences (Paris), vol. 25"
year = 1847
arxiv = ""
doi = ""       # historical work: no DOI
url = ""

[viz]
bespoke = "descent-bowl"
[viz.params]
start = 5
stepSize = 0.2

[[cards]]
id = "name-call-step-size-learning"
type = "name"
front = "Why call the step size a \"learning rate\" instead of a \"step size\"?"
back = "Same idea — a bigger number means a bigger step, not faster learning."

[[cards]]
id = "predict-too-large-learning-rate"
type = "predict"
front = "With too large a learning rate, does gradient descent always converge?"
back = "No — it can overshoot and diverge, growing farther from the minimum."

[[cards]]
id = "code-write-gd-step-theta"
type = "code"
front = "Write `gd_step(theta, grad, lr)`: one gradient-descent update on lists of numbers."
back = "`[t - lr * g for t, g in zip(theta, grad)]`: every knob steps against its own slope."
exercise = "gd-step"

[[explainers]]
title = "Gradient descent, how neural networks learn"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=IHZwWFHWa-w"
kind = "video"
note = "Ball rolling downhill on a cost landscape; builds from one knob to 13,000 with gorgeous animation."

[[explainers]]
title = "Linear regression: Gradient descent"
by = "Google Machine Learning Crash Course"
url = "https://developers.google.com/machine-learning/crash-course/linear-regression/gradient-descent"
kind = "course"
note = "Loss curves and a short interactive exercise showing iterations converge; plain language for beginners."
+++

## In one sentence
Gradient descent repeatedly nudges every parameter a little against its own slope, so the loss keeps getting smaller.

## Picture it
Walking downhill in fog: feel which way is down and how steep, take a stride, repeat. The learning rate sets your stride length. Breaks down where: a real loss has millions of directions, not one hillside.

## How it works
Take the gradient (previous page), multiply it by a small number called the learning rate, and subtract that from the parameters $\theta$. Repeat:

$$\theta \leftarrow \theta - \text{lr} \cdot \nabla L(\theta)$$

In words: ← means "replace with". Move every parameter a small step opposite its own slope, the way the loss goes down. Too small a rate crawls; too large overshoots the bottom and can run away from it. Each step uses one random batch, not all the data: noisier, far cheaper, still downhill on average.

## Worked example
Start w = 5, lr = 0.2, L(w) = w², so the slope is 2w (from the gradient page).
step 1: slope 2·5 = 10, w = 5 − 0.2·10 = 3
step 2: slope 2·3 = 6, w = 3 − 0.2·6 = 1.8 (heading toward the bottom at 0)
```python check
w = 5.0
lr = 0.2
for _ in range(2):
    w = w - lr * (2 * w)
assert abs(w - 1.8) < 1e-9
```

## The name
- **learning rate**: a step size, not a speed of learning.
- **SGD**: stochastic gradient descent — one random batch instead of all the data, a poll not a census.
- **step vs. epoch**: one update vs. one full pass over the data.

## Try it
```python
def L(w):
    return w ** 2

def step(w, lr):
    grad = 2 * w
    return w - lr * grad

lr = 0.2  # @slider 0.05..1.5 step 0.05
w = 5.0
for i in range(4):
    w = step(w, lr)
    print(f"step {i + 1}: w = {w:.3f}")
```

## Break it
- Set the learning rate to exactly 1.0 and predict w after each step. Then try 0.95 and 1.05: which one settles?
- Use a different random batch each step instead of the same data — predict: smoother path, or noisier?

## Exercises
### gd-step
Implement `gd_step(theta, grad, lr)`: one gradient-descent update, given the parameters and their already-computed gradient as same-length lists.

```python
def gd_step(theta, grad, lr):
    ...  # your code: return the updated theta
```
```python solution
def gd_step(theta, grad, lr):
    return [t - lr * g for t, g in zip(theta, grad)]
```
```python test
theta = [5.0]
grad = [10.0]  # f(x) = x^2 at x=5: f'(x) = 2x = 10
new_theta = gd_step(theta, grad, lr=0.2)
assert abs(new_theta[0] - 3.0) < 1e-6

# Edge case: lr = 0 means the parameters do not move at all.
same = gd_step([2.0, -1.0], [100.0, -50.0], lr=0.0)
assert same == [2.0, -1.0]
```
