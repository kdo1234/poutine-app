+++
slug = "adamw"
review = "draft"
name = "The \"W\" stands for (decoupled) Weight decay: not a new optimizer built from scratch, but Adam with one targeted fix to how weight decay had been combined with it by mistake beforehand."
code = ["adamw"]

[paper]
title = "Decoupled Weight Decay Regularization"
authors = ["Ilya Loshchilov", "Frank Hutter"]
venue = "International Conference on Learning Representations (ICLR), 2019"
year = 2017
arxiv = "1711.05101"
doi = ""       # VERIFY: no DOI confirmed for the arXiv preprint or the ICLR proceedings entry.
url = ""       # VERIFY: same as above.

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "Adam + L2 (coupled)", x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], y = [1.0, 0.99, 0.985, 0.983, 0.981, 0.98, 0.979, 0.979, 0.978, 0.978] },
  { label = "AdamW (decoupled)", x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], y = [1.0, 0.95, 0.9, 0.86, 0.82, 0.79, 0.76, 0.74, 0.72, 0.7] },
]

[[cards]]
type = "fact"
front = "Who introduced AdamW, and when?"
back = "Ilya Loshchilov and Frank Hutter, in 2017 (arXiv:1711.05101), published at ICLR 2019."

[[cards]]
type = "name"
front = "What does the \"W\" in AdamW stand for?"
back = "(Decoupled) Weight decay — AdamW is Adam plus one targeted fix to how weight decay had usually been folded into it, not a new optimizer built from scratch."

[[cards]]
type = "formula"
front = "AdamW's decoupled update, applied as two separate steps each with its own theta update: ▢, then $\\theta \\leftarrow \\theta - \\text{lr}\\cdot\\hat m_t / (\\sqrt{\\hat v_t}+\\epsilon)$"
back = "$\\theta \\leftarrow \\theta - \\text{lr}\\cdot\\lambda\\cdot\\theta$ — decay applied directly to theta, computed from $m_t$ and $v_t$ that never saw $\\lambda\\theta$ in the first place."

[[cards]]
type = "order"
front = "Put one AdamW step in order: (a) apply decoupled decay to theta, (b) update $m_t$ and $v_t$ from the raw gradient, (c) apply the bias-corrected Adam step to theta."
back = "(b) update $m_t$, $v_t$ from the raw gradient → (a) apply decoupled decay to theta → (c) apply the Adam step to theta. Decay never touches $m_t$ or $v_t$, and can be applied before or interleaved with the Adam step since it doesn't depend on them."

[[cards]]
type = "predict"
front = "In plain \"Adam + L2\" (decay folded into the gradient before computing $m_t$/$v_t$), why does a parameter with a large, noisy gradient history end up under-regularized compared to a quiet, small-gradient parameter?"
back = "The decay term $\\lambda\\theta$ gets mixed into $m_t$, then the whole thing is divided by $\\sqrt{\\hat v_t}$ — and $\\hat v_t$ is large exactly for that noisy parameter. Dividing the decay by a large number shrinks its effect, so the parameter that most needs regularizing gets the least of it."

[[cards]]
type = "code"
front = "Implement one AdamW update step, and check it matches `torch.optim.AdamW` itself."
exercise = "adamw-step"
back = "Compute $m_t$, $v_t$ from the raw gradient only (exactly as plain Adam), apply `theta -= lr * wd * theta` as its own step, then apply the ordinary Adam update on top."
+++

## Explain

Adam divides each parameter's step by the square root of that parameter's own running mean-of-squared-gradients, $\sqrt{\hat v_t}$ — the adaptive-step trick from Adam. Naively adding weight decay to Adam the way plain gradient descent does it — fold $\lambda\theta$ into the gradient before computing $m_t$ and $v_t$ — quietly breaks that trick: the decay term itself now gets divided by $\sqrt{\hat v_t}$ too, so parameters with large, noisy gradients (large $v_t$) have their decay shrunk down along with their gradient step, and end up under-regularized precisely when they most need it.

AdamW's fix, as the paper's title says, is to *decouple* weight decay from the gradient-based moment estimates entirely. Compute $m_t$ and $v_t$ from the raw gradient only, exactly as plain Adam does — weight decay never enters them. Then apply the decay directly to the parameter, as its own separate step, alongside the ordinary Adam update:

$$\theta \leftarrow \theta - \text{lr}\cdot\lambda\cdot\theta \qquad\text{(decoupled decay, untouched by } \hat v_t\text{)}$$
$$\theta \leftarrow \theta - \text{lr}\cdot\frac{\hat m_t}{\sqrt{\hat v_t} + \epsilon} \qquad\text{(the Adam step, exactly as before)}$$

Every parameter now decays by the same proportional amount regardless of how noisy or large its own gradient history has been — decoupled, as advertised.

`torch.optim.AdamW` is real PyTorch's implementation of exactly this. `configure_optimizer` in the reference code builds it in one call: the parameter groups — decayed 2-D matrices, undecayed 1-D vectors, weight decay's own split — go straight in alongside Adam's `betas`, and the optimizer applies both pieces internally, in the decoupled order above, on every `.step()`.

The "W" in AdamW stands for exactly this: Adam, plus (decoupled) Weight decay — one targeted fix to how Adam and weight decay had commonly been combined by mistake beforehand, not a new optimizer built from scratch.

A learning-rate schedule, up next, decides how `lr` itself changes over the course of training — AdamW is almost always paired with one.

## Math

**Coupled ("Adam + L2"), for contrast.** Fold decay into the gradient before anything else: $g'_t = g_t + \lambda\theta_{t-1}$, then compute $m_t, v_t$ from $g'_t$ as usual. The decay contribution $\lambda\theta_{t-1}$ is now buried inside $\hat m_t$, and the whole thing is divided by $\sqrt{\hat v_t}$ — a parameter with a large, noisy gradient history (large $v_t$) has its share of decay shrunk along with its gradient step.

**Decoupled (AdamW).** Compute $m_t, v_t$ from the *raw* gradient $g_t$ only — never mix in $\lambda\theta$:

$$m_t = \beta_1 m_{t-1} + (1-\beta_1)g_t, \qquad v_t = \beta_2 v_{t-1} + (1-\beta_2)g_t^2$$

Then apply decay and the Adam step as two separate updates to $\theta$:

$$\theta \leftarrow \theta - \text{lr}\cdot\lambda\cdot\theta, \qquad\text{then}\qquad \theta \leftarrow \theta - \text{lr}\cdot\frac{\hat m_t}{\sqrt{\hat v_t}+\epsilon}$$

The decay term $\text{lr}\cdot\lambda\cdot\theta$ never passes through $\sqrt{\hat v_t}$ at all, so its size depends only on $\theta$ itself and the fixed constants $\text{lr}, \lambda$ — identical proportional decay for every parameter, independent of that parameter's own gradient history.

**Shapes.** Exactly as in Adam: $g_t, m_t, v_t, \theta$ all share the same shape; every operation above, decay included, is elementwise.

## Try it

```python
# Same theta, lr, wd -- only v_hat (a parameter's recent squared-gradient average) differs.
theta, lr, wd = 1.0, 0.1, 0.1
for v_hat in (0.01, 100.0):          # a quiet parameter vs a noisy, large-gradient one
    coupled_decay = lr * wd * theta / (v_hat ** 0.5)   # decay is buried inside m_hat, divided by sqrt(v_hat)
    decoupled_decay = lr * wd * theta                   # untouched by v_hat -- always the same fraction
    print(f"v_hat={v_hat:>6}: coupled shrinks theta by {coupled_decay:.4f}, decoupled by {decoupled_decay:.4f}")
```

## Exercises

### adamw-step
Implement one AdamW update step — raw-gradient moments, then decoupled decay, then the Adam step — and check it against `torch.optim.AdamW` itself.

```python
def adamw_step(theta, m, v, grad, t, lr=0.1, beta1=0.9, beta2=0.999, eps=1e-8, wd=0.0):
    ...  # your code -- return (new_theta, new_m, new_v)
```
```python solution
def adamw_step(theta, m, v, grad, t, lr=0.1, beta1=0.9, beta2=0.999, eps=1e-8, wd=0.0):
    m_new = beta1 * m + (1 - beta1) * grad
    v_new = beta2 * v + (1 - beta2) * grad ** 2
    m_hat = m_new / (1 - beta1 ** t)
    v_hat = v_new / (1 - beta2 ** t)
    theta_new = theta - lr * wd * theta
    theta_new = theta_new - lr * m_hat / (torch.sqrt(v_hat) + eps)
    return theta_new, m_new, v_new
```
```python test
theta0 = torch.tensor([1.0])
m0 = torch.tensor([0.0])
v0 = torch.tensor([0.0])
grad = torch.tensor([0.5])

theta1, m1, v1 = adamw_step(theta0, m0, v0, grad, t=1, lr=0.1, wd=0.1)
assert torch.allclose(m1, torch.tensor([0.05]), atol=1e-6)
assert torch.allclose(v1, torch.tensor([0.00025]), atol=1e-8)
assert torch.allclose(theta1, torch.tensor([0.89]), atol=1e-3)

# Edge case: wd=0 removes decoupled decay entirely -- reduces to plain Adam.
theta_plain, _, _ = adamw_step(torch.tensor([1.0]), torch.tensor([0.0]), torch.tensor([0.0]), grad, t=1, lr=0.1, wd=0.0)
assert torch.allclose(theta_plain, torch.tensor([0.9]), atol=1e-3)

# Cross-check against torch.optim.AdamW itself, same hyperparameters, one step.
param = torch.nn.Parameter(torch.tensor([1.0]))
param.grad = torch.tensor([0.5])
opt = torch.optim.AdamW([{"params": [param], "weight_decay": 0.1}], lr=0.1, betas=(0.9, 0.999), eps=1e-8)
opt.step()
assert torch.allclose(param.detach(), theta1, atol=1e-3)
```
