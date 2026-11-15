+++
slug = "weight-decay"
tier = "core"
review = "draft"
code = ["weight-decay"]

why = "Big weights let a model bend to fit quirks; a steady pull toward zero keeps only weights that earn it."
key_points = ["The L2 penalty adds decay/2 × every weight squared to the loss", "Its gradient shrinks each weight by the same fraction every step", "Inside Adam, L2 decays unevenly; AdamW shrinks weights directly"]

[pretest]
question = "Each step, every weight is multiplied by 0.99 before the usual update. What happens to a weight the loss never uses?"
answer = "It fades toward zero: about 0.37 of its size after 100 steps."

[mistake]
wrong = "Adding the L2 penalty to Adam's gradient is the same as AdamW."
right = "Adam divides that pull by each weight's gradient size, so weights with big gradients barely decay. AdamW pulls every weight equally."

[paper]
title = "A Simple Weight Decay Can Improve Generalization"
authors = ["Anders Krogh", "John A. Hertz"]
venue = "Advances in Neural Information Processing Systems 4 (NIPS 1991)"
year = 1991
arxiv = ""
doi = ""
url = "https://proceedings.neurips.cc/paper/1991/hash/8eefcfdf5990e441f0fb6f3fad709e21-Abstract.html"

[viz]
primitive = "line"
[viz.params]
axes = { x = "Adam step (learning rate 0.01, decay 0.1)", y = "weight, starting at 1" }
series = [
  { label = "no decay", x = [0, 20, 40, 60, 80, 100, 120, 140, 160, 180, 200], y = [1.0, 0.983, 0.982, 0.982, 0.982, 0.982, 0.982, 0.982, 0.982, 0.982, 0.982] },
  { label = "L2 inside Adam, gradients ±10", x = [0, 20, 40, 60, 80, 100, 120, 140, 160, 180, 200], y = [1.0, 0.981, 0.979, 0.977, 0.975, 0.973, 0.971, 0.969, 0.967, 0.965, 0.963] },
  { label = "L2 inside Adam, gradients ±0.1", x = [0, 20, 40, 60, 80, 100, 120, 140, 160, 180, 200], y = [1.0, 0.859, 0.734, 0.622, 0.525, 0.44, 0.368, 0.306, 0.254, 0.21, 0.173] },
  { label = "AdamW, gradients ±10 or ±0.1 (same line)", x = [0, 20, 40, 60, 80, 100, 120, 140, 160, 180, 200], y = [1.0, 0.964, 0.944, 0.925, 0.907, 0.889, 0.871, 0.854, 0.837, 0.82, 0.804] },
]

[[cards]]
id = "predict-decay-0-1-learning"
type = "predict"
front = "Decay 0.1, learning rate 0.1, and no pull from the loss. What is left of a weight after one step?"
back = "0.99 of it: each step multiplies it by 1 − 0.1 × 0.1."

[[cards]]
id = "why-l2-added-adam-s"
type = "why"
front = "Why does L2 added to Adam's gradient decay some weights far less than others?"
back = "Adam divides it by each weight's gradient size, so big-gradient weights barely decay."

[[cards]]
id = "code-write-decay-names-params"
type = "code"
front = "Write `decay_names(params)`: the names of the parameters that get weight decay."
back = "Keep names whose tensor has `dim() >= 2`: weight matrices, not biases or LayerNorm gains."
exercise = "decay-names"

[[explainers]]
title = "Weight Decay (Dive into Deep Learning, 3.7)"
by = "Aston Zhang, Zachary Lipton, Mu Li, Alexander Smola"
url = "https://d2l.ai/chapter_linear-regression/weight-decay.html"
kind = "course"
note = "Shows the L2 penalty turning into the shrink-every-step update, with code to see its effect."

[[explainers]]
title = "AdamW and Super-convergence is now the fastest way to train neural nets"
by = "Sylvain Gugger and Jeremy Howard (fast.ai)"
url = "https://www.fast.ai/posts/2018-07-02-adam-weight-decay.html"
kind = "article"
note = "Plain-language code comparison of L2 inside Adam versus AdamW's decoupled weight decay."

[[explainers]]
title = "Overfitting: L2 regularization"
by = "Google Machine Learning Crash Course"
url = "https://developers.google.com/machine-learning/crash-course/overfitting/regularization"
kind = "course"
note = "Shows one big weight dominating the penalty, and how the regularization rate changes the weights."
+++

## In one sentence
Weight decay pulls every weight a little toward zero each step, so only weights that clearly lower the loss stay big.

## Picture it
A small tax on savings: each step, every weight pays the same percentage, and only weights the loss keeps topping up stay large. Breaks down where: inside Adam, plain L2 charges each weight a different rate.

## How it works
Add the L2 penalty (the sum of squared weights, times decay λ/2) to the loss:

$$L_{\text{total}} = L + \frac{\lambda}{2} \sum_i w_i^2$$

In words: the usual loss plus a cost for big weights. Its gradient for one weight is λw, so each step shrinks it by the same small fraction unless the loss pulls back.

Adam divides that λw by the weight's typical gradient size, so weights with big gradients barely decay. AdamW (Loshchilov and Hutter, 2017) instead shrinks each weight directly, outside Adam. The reference code decays only 2-D weight matrices, never biases or LayerNorm gains.

## Worked example
w = 2, λ = 0.1: penalty 0.05 × 2² = 0.2, gradient 0.1 × 2 = 0.2.
Learning rate 0.1: one step gives 2 − 0.1 × 0.2 = 1.98, i.e. × 0.99. After 100 steps: 0.99¹⁰⁰ ≈ 0.37 of the start.
AdamW, learning rate 0.01, w = 1: pull 0.01 × 0.1 × 1 = 0.001 per step, for every weight.
L2 inside Adam divides it by the gradient size: 0.0001 if gradients are about 10, 0.01 if about 0.1.
200 steps of gradients ±10 or ±0.1: L2 in Adam leaves 0.96 and 0.17; AdamW 0.80 for both.
```python check
import regularization as rg
assert abs(rg.l2_penalty([2.0], 0.1) - 0.2) < 1e-12 and abs(rg.l2_grad(2.0, 0.1) - 0.2) < 1e-12
assert abs(rg.decay_step(2.0, 0.1, 0.1) - 1.98) < 1e-12 and abs(1.98 / 2 - 0.99) < 1e-12
assert round(0.99 ** 100, 2) == 0.37
assert abs(rg.pull_per_step(1.0, 0.1, 0.01, 10.0, coupled=False) - 0.001) < 1e-12
assert abs(rg.pull_per_step(1.0, 0.1, 0.01, 10.0, coupled=True) - 0.0001) < 1e-12
assert abs(rg.pull_per_step(1.0, 0.1, 0.01, 0.1, coupled=True) - 0.01) < 1e-12
assert [round(rg.noisy_run(s, rg.adam_l2_step), 2) for s in (10.0, 0.1)] == [0.96, 0.17]
assert [round(rg.noisy_run(s, rg.adamw_step), 2) for s in (10.0, 0.1)] == [0.80, 0.80]
```

## The name
- **decay**: like radioactivity, the same fraction lost every step.
- **L2**: after the "L2 norm", a vector's length; its square is the sum of squared weights.
- **decoupled**: AdamW's pull sits outside Adam's gradient rescaling.

## Try it
```python
import regularization as rg
w = 1.0
for step in range(1, 4):
    w = rg.decay_step(w, 0.1, 0.1)             # learning rate 0.1, decay 0.1
    print(f"step {step}: w = {w:.4f}")
for size in [10.0, 1.0, 0.1]:                  # gradients +size, -size, ... for 200 Adam steps
    l2, adamw = rg.noisy_run(size, rg.adam_l2_step), rg.noisy_run(size, rg.adamw_step)
    print(f"gradients ±{size}: L2 inside Adam -> {l2:.2f}, AdamW -> {adamw:.2f}")
# Change: decay=0.3 in both noisy_run calls. Predict: which result moves the most?
```

## Break it
- Decay the LayerNorm gains too: predict what a steady pull toward zero does to a scale that should sit near 1.
- Set decay to 10 with learning rate 0.1: predict what one step does to every weight.

## Exercises
### decay-names
Write `decay_names(params)`: given a list of `(name, tensor)` pairs, return the names that get weight decay, in order. The rule: 2-D (or bigger) weight matrices only; biases and LayerNorm gains are 1-D and are skipped.

```python
def decay_names(params):
    ...  # your code
```
```python solution
def decay_names(params):
    return [name for name, p in params if p.dim() >= 2]
```
```python test
params = [
    ("wte.weight", torch.zeros(5, 3)),
    ("h.0.ln_1.weight", torch.ones(3)),
    ("h.0.mlp.c_fc.weight", torch.zeros(12, 3)),
    ("h.0.mlp.c_fc.bias", torch.zeros(12)),
]
assert decay_names(params) == ["wte.weight", "h.0.mlp.c_fc.weight"]

# Edge case: no parameters at all gives an empty list, not None.
assert decay_names([]) == []
assert decay_names([("bias", torch.zeros(4))]) == []
```
