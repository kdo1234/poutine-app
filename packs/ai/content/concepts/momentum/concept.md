+++
slug = "momentum"
review = "draft"
name = "The name comes from the physical analogy: a heavy ball rolling downhill picks up speed along a consistent direction and doesn't reverse instantly just because the slope wiggles underfoot. Momentum gives gradient descent the same inertia — it steps in the direction of a running average of recent gradients, not the current gradient alone."
code = []

[paper]
title = "Some methods of speeding up the convergence of iteration methods"
authors = ["Boris T. Polyak"]
venue = "USSR Computational Mathematics and Mathematical Physics, 4(5), 1-17"
year = 1964
arxiv = ""
doi = "10.1016/0041-5553(64)90137-5"
url = "https://doi.org/10.1016/0041-5553(64)90137-5"

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "gradient at each step", x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], y = [3.0, -2.0, 3.0, -2.0, 3.0, -2.0, 3.0, -2.0, 3.0, -2.0] },
  { label = "momentum velocity (beta=0.8)", x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], y = [0.0, 0.6, 0.08, 0.664, 0.131, 0.705, 0.164, 0.731, 0.185, 0.748] },
]

[[cards]]
type = "fact"
front = "Who introduced this way of speeding up gradient methods, and when?"
back = "Boris Polyak, in 1964 — the \"heavy-ball\" method: add inertia to gradient descent by moving in the direction of an accumulated average of recent gradients, not just the current one."

[[cards]]
type = "name"
front = "Why 'momentum'? Why 'heavy ball'?"
back = "The analogy is a heavy ball rolling down a valley: it picks up speed along a consistently downhill direction, and its inertia keeps it from reversing course just because the slope wiggles locally. Momentum gives gradient descent the same inertia by averaging recent gradients instead of reacting to only the latest one."

[[cards]]
type = "formula"
front = "Momentum's velocity update, blending the old velocity with the new gradient by a decay factor $\\beta$: $v_t = ▢$, then $\\theta_t = \\theta_{t-1} - \\text{lr} \\cdot v_t$"
back = "$\\beta v_{t-1} + (1 - \\beta) g_t$ — mostly keep the old velocity, nudge it slightly toward the newest gradient."

[[cards]]
type = "predict"
front = "What does momentum's update reduce to when $\\beta = 0$? What changes qualitatively as $\\beta$ gets very close to 1 (say 0.99)?"
back = "$\\beta = 0$: $v_t = g_t$ exactly — no memory at all, identical to plain minibatch SGD. $\\beta$ near 1: $v_t$ barely changes step to step — it averages over roughly $1/(1-\\beta)$ recent gradients, very smooth but slower to react to a genuine change in gradient direction."

[[cards]]
type = "code"
front = "Implement one momentum update step: blend the velocity with the new gradient, then move theta against the blended velocity."
exercise = "momentum-step"
back = "`v_new = beta * v + (1 - beta) * grad`, then `theta_new = theta - lr * v_new`. Setting beta = 0 must reduce exactly to a plain gradient step."
+++

## Explain

Minibatch SGD takes each step using only the current batch's gradient, with no memory of where previous steps pointed. On a loss surface that curves much more steeply in one direction than another — a narrow valley — that means the gradient points back and forth across the valley's walls almost as much as it points along the valley toward the minimum: progress is slow, and the path zig-zags.

Momentum fixes this by keeping a running, exponentially-weighted average of recent gradients — the *velocity*, $v$ — and stepping in the direction of $v$ instead of the raw gradient. Directions that show up consistently across recent steps (the useful "along the valley" direction) reinforce each other and accumulate in the average; directions that flip sign from step to step (the "across the valley" wobble) partially cancel out. The name comes from the physical analogy: a heavy ball rolling down the valley picks up speed along a consistent downhill direction and doesn't reverse instantly just because the slope wiggles underfoot.

Each step blends the previous velocity with the new gradient using a decay factor $\beta$, typically close to 1 (0.9 is a common default): mostly keep the old velocity, nudge it slightly toward the newest gradient. $\beta = 0$ has no memory at all and is exactly plain minibatch SGD; $\beta$ close to 1 averages over many past steps — smoother, but slower to react when the true gradient direction genuinely changes.

There's no separate "momentum" region in the reference code — it lives inside the `betas` (decay rates) argument of `torch.optim.AdamW` (Adam with decoupled weight decay, met properly later), whose first entry (`beta1`) runs exactly this running-average trick as one ingredient of a larger update.

Adam, up next, pairs this same running-average trick with a second running average that gives every parameter its own adaptive step size.

## Math

**Definition.** Starting from $v_0 = 0$:

$$v_t = \beta v_{t-1} + (1 - \beta) g_t, \qquad \theta_t = \theta_{t-1} - \text{lr} \cdot v_t$$

**Unrolled, $v_t$ is a weighted average of past gradients.** Expanding the recursion:

$$v_t = (1 - \beta)\sum_{k=1}^t \beta^{\,t-k} g_k$$

The most recent gradient $g_t$ gets weight $(1-\beta)$; each gradient one step further back is weighted by an extra factor of $\beta < 1$ — a geometrically decaying average, not a plain running sum.

**$\beta = 0$ recovers plain SGD.** Substituting $\beta = 0$: $v_t = 1 \cdot g_t = g_t$ for every $t$, and the update becomes $\theta_t = \theta_{t-1} - \text{lr}\cdot g_t$ — exactly minibatch SGD with no momentum term at all.

**Shapes.** $v$ has exactly the same shape as $\theta$ and $g_t$ — one running velocity value per parameter, updated elementwise; a $(C_{\text{out}}, C_{\text{in}})$ weight matrix gets its own $(C_{\text{out}}, C_{\text{in}})$ velocity buffer.

## Try it

```python
grads = [3.0, -2.0, 3.0, -2.0, 3.0, -2.0]
for beta in (0.0, 0.8):
    v = 0.0
    trace = []
    for g in grads:
        v = beta * v + (1 - beta) * g
        trace.append(round(v, 2))
    print(f"beta={beta}: velocity = {trace}")
```

## Exercises

### momentum-step
Implement one momentum update step: blend the running velocity with the new gradient, then move theta against the blended velocity.

```python
def momentum_step(theta, v, grad, lr, beta):
    ...  # your code -- return (new_theta, new_v)
```
```python solution
def momentum_step(theta, v, grad, lr, beta):
    v_new = beta * v + (1 - beta) * grad
    theta_new = theta - lr * v_new
    return theta_new, v_new
```
```python test
theta0 = torch.tensor([1.0, 2.0])
v0 = torch.tensor([0.0, 0.0])
theta1, v1 = momentum_step(theta0, v0, torch.tensor([2.0, -4.0]), lr=0.1, beta=0.9)
assert torch.allclose(v1, torch.tensor([0.2, -0.4]), atol=1e-6)
assert torch.allclose(theta1, torch.tensor([0.98, 2.04]), atol=1e-6)

theta2, v2 = momentum_step(theta1, v1, torch.tensor([1.0, -1.0]), lr=0.1, beta=0.9)
assert torch.allclose(v2, torch.tensor([0.28, -0.46]), atol=1e-6)
assert torch.allclose(theta2, torch.tensor([0.952, 2.086]), atol=1e-6)

# Edge case: beta=0 has no memory at all -- reduces exactly to plain SGD.
theta_sgd, v_sgd = momentum_step(torch.tensor([5.0]), torch.tensor([0.0]), torch.tensor([2.0]), lr=0.5, beta=0.0)
assert torch.allclose(v_sgd, torch.tensor([2.0]))
assert torch.allclose(theta_sgd, torch.tensor([4.0]))  # 5 - 0.5*2
```
