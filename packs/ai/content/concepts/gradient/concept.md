+++
slug = "gradient"
tier = "core"
review = "checked"

why = "To lower the loss, each of millions of knobs must know which way to turn; the gradient tells it."
key_points = ["A slope says how much the loss moves per small nudge", "Each knob gets its own slope, holding the others fixed", "The gradient is all those slopes together, one per parameter"]

[pretest]
question = "At the very bottom of a bowl-shaped loss, what is the slope?"
answer = "Zero: flat in every direction."

[mistake]
wrong = "The gradient points the way that lowers the loss."
right = "It points uphill. At w = 2 the slope of w² is +4: raising w raises the loss. Training steps the opposite way."

[paper]
title = "On Quaternions"      # VERIFY: Hamilton introduced the del/nabla vector-differential operator across several 1840s communications on quaternions to the Royal Irish Academy; the exact paper/volume for its first appearance is not confirmed from a primary source.
authors = ["William Rowan Hamilton"]
venue = "Proceedings of the Royal Irish Academy"     # VERIFY: see above.
year = 1847
arxiv = ""
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
fn = "x2"
xRange = [-2, 4]
controls = ["h"]

[[cards]]
id = "name-call-gradient-rather-just"
type = "name"
front = "Why call it the gradient rather than just \"slope\"?"
back = "It bundles every knob's own slope into one vector, one per knob."

[[cards]]
id = "predict-very-bottom-bowl-shaped"
type = "predict"
front = "At the very bottom of a bowl-shaped loss, what is the gradient?"
back = "Zero — flat in every direction, no way to go further down."

[[cards]]
id = "order-s-right-order-estimate"
type = "order"
front = "What's the right order to estimate one knob's slope by hand?"
items = ["nudge the knob by h", "rerun the loss", "subtract the two losses", "divide by h"]
back = "Nudge by h, rerun the loss, subtract, then divide by h."

[[explainers]]
title = "The spelled-out intro to neural networks and backpropagation: building micrograd"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=VMj-3S1tku0"
kind = "video"
note = "Opening section estimates slopes by nudging an input by a tiny h, exactly our approach, in Python."

[[explainers]]
title = "Gradient descent, how neural networks learn"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=IHZwWFHWa-w"
kind = "video"
note = "Animates the gradient as one arrow of many slopes; shows each entry's size says which knob matters most."
+++

## In one sentence
The gradient lists one slope per knob: how fast the loss rises when you nudge that knob up a little.

## Picture it
Hiking in fog: you can't see the hill, but your feet feel which way the ground tilts, and how steeply. Breaks down where: a hillside tilts in two directions; a model's loss tilts in millions, one per knob.

## How it works
Pick one knob (parameter) $w$, and write $L(w)$ for the loss at that setting. Nudge $w$ by a tiny $h$ and rerun:

$$\frac{\partial L}{\partial w} \approx \frac{L(w+h) - L(w)}{h}$$

In words: how much the loss moved, divided by the size of the nudge. That is this knob's slope, written $\partial L / \partial w$. Do it for every knob, holding the others fixed, and list the slopes: that list is the gradient, written $\nabla L$. In PyTorch it's `p.grad`, the same shape as the parameter `p`.

## Worked example
L(w) = w², w = 2, h = 0.001
L(2.001) = 4.004001, L(2) = 4
slope ≈ (4.004001 − 4) / 0.001 = 4.001, near w²'s exact slope 2w = 4 (off by 0.001 because h isn't 0)
Two knobs: L = w1² + 3·w2 at w1 = 2, w2 = 0. Nudge w1: slope ≈ 4, as above. Nudge w2: slope 3 (3·w2 rises 3 per unit).
Gradient = [4, 3]: here w1 moves the loss most per nudge.
```python check
w, h = 2.0, 0.001
L = lambda x: x ** 2
slope = (L(w + h) - L(w)) / h
assert abs(slope - 4.001) < 1e-3
assert abs(slope - 2 * w) < 0.01
L2 = lambda w1, w2: w1 ** 2 + 3 * w2
g = [(L2(2 + h, 0) - L2(2, 0)) / h, (L2(2, 0 + h) - L2(2, 0)) / h]
assert abs(g[0] - 4) < 0.01 and abs(g[1] - 3) < 1e-6
```

## The name
- **derivative**: the slope for one input.
- **partial derivative** (∂, a curly d): the slope for one of many inputs, others held fixed.
- **gradient** (∇, "nabla"): all the partials at once, as a list.

## Try it
```python
def L(w):
    return w ** 2

def slope(w, h=1e-3):
    return (L(w + h) - L(w)) / h

for w in (2.0, -1.0, 0.0):
    print(f"w={w}: slope ~ {slope(w):.3f}")
# Change h to 0.1 -- predict whether the estimate gets better or worse.
```

## Break it
- Make h huge (like 10) instead of 0.001 — predict whether the slope estimate still matches 2w.
- Give L two inputs, w1 and w2 — predict: does nudging w1 change w2's own slope value?

## Exercises
### numerical-gradient
Implement `numerical_gradient(f, xs, h=1e-4)`, returning one slope per entry of `xs`. Nudge that entry both ways and use `(f(x + h) - f(x - h)) / (2 * h)`, the "central difference": more accurate than a one-sided nudge.

```python
def numerical_gradient(f, xs, h=1e-4):
    ...  # your code: return a list, one partial derivative per entry of xs
```
```python solution
def numerical_gradient(f, xs, h=1e-4):
    grad = []
    for i in range(len(xs)):
        xs_plus = list(xs)
        xs_plus[i] += h
        xs_minus = list(xs)
        xs_minus[i] -= h
        grad.append((f(xs_plus) - f(xs_minus)) / (2 * h))
    return grad
```
```python test
def f(xs):
    x, y = xs
    return x ** 2 + 3 * x * y

g = numerical_gradient(f, [1.0, 1.0])
assert abs(g[0] - 5.0) < 1e-3  # df/dx = 2x + 3y = 5
assert abs(g[1] - 3.0) < 1e-3  # df/dy = 3x = 3

# Edge case: a function that ignores one input entirely has zero partial derivative there.
def g_ignores_y(xs):
    x, y = xs
    return x ** 2

g2 = numerical_gradient(g_ignores_y, [2.0, 100.0])
assert abs(g2[0] - 4.0) < 1e-3
assert abs(g2[1] - 0.0) < 1e-3
```
