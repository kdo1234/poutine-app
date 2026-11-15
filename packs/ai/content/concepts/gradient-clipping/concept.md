+++
slug = "gradient-clipping"
tier = "core"
review = "draft"
code = ["gradient-clipping"]

why = "One unlucky batch can hand back a huge gradient; clipping caps that step so it can't wreck the weights."
key_points = ["Measure all gradients together as one long vector", "Over max_norm: shrink all by one factor, keeping the direction", "Clipping by value clamps each number alone and can bend the direction"]

[pretest]
question = "Two gradients, 3 and 4, and a limit of 1 on their combined length. What do they become?"
answer = "0.6 and 0.8: both shrink by the same factor, 1/5."

[mistake]
wrong = "Clipping throws away the bad batch's gradient."
right = "The step still happens, in the same direction, just shorter. Only its length is capped."

[paper]
title = "On the difficulty of training recurrent neural networks"
authors = ["Razvan Pascanu", "Tomas Mikolov", "Yoshua Bengio"]
venue = "ICML 2013 (PMLR 28(3):1310–1318)"
year = 2013
arxiv = "1211.5063"
doi = ""
url = "https://proceedings.mlr.press/v28/pascanu13.html"

[viz]
primitive = "line"
[viz.params]
equalAspect = true
axes = { x = "gradient for parameter 1", y = "gradient for parameter 2" }
series = [
  { label = "length 1: the limit for clipping by norm", x = [1.0, 0.924, 0.707, 0.383, 0.0, -0.383, -0.707, -0.924, -1.0, -0.924, -0.707, -0.383, 0.0, 0.383, 0.707, 0.924, 1.0], y = [0.0, 0.383, 0.707, 0.924, 1.0, 0.924, 0.707, 0.383, 0.0, -0.383, -0.707, -0.924, -1.0, -0.924, -0.707, -0.383, 0.0] },
  { label = "each number within ±1: the limit for clipping by value", x = [-1.0, 1.0, 1.0, -1.0, -1.0], y = [-1.0, -1.0, 1.0, 1.0, -1.0] },
]
arrows = [
  { from = [0.0, 0.0], to = [3.0, 4.0], label = "raw gradient (3, 4), length 5" },
  { from = [0.0, 0.0], to = [0.6, 0.8], label = "by norm: (0.6, 0.8), same direction" },
  { from = [0.0, 0.0], to = [1.0, 1.0], label = "by value: (1, 1), direction bent", dashed = true },
]

[[cards]]
id = "predict-gradients-combined-length-0"
type = "predict"
front = "The gradients' combined length is 0.5 and max_norm is 1. What does clipping do?"
back = "Nothing: it only acts when the length is over the limit."

[[cards]]
id = "why-clip-all-gradients-shared"
type = "why"
front = "Why clip all gradients by one shared factor, not each number alone?"
back = "One factor keeps the step's direction; clamping numbers separately bends it."

[[cards]]
id = "code-write-clip-grad-norm"
type = "code"
front = "Write `clip_grad_norm(grads, max_norm)`: clip several tensors' gradients by their combined length."
exercise = "clip-grad-norm"
back = "total = √(sum of every squared entry); multiply all by min(1, max_norm / total)."

[[explainers]]
title = "Gradient Clipping (Dive into Deep Learning, 9.5.3)"
by = "Dive into Deep Learning (Zhang, Lipton, Li, Smola)"
url = "https://d2l.ai/chapter_recurrent-neural-networks/rnn-scratch.html#gradient-clipping"
kind = "article"
note = "Derives why a capped gradient length bounds the step, then clips a recurrent network in code."

[[explainers]]
title = "Let's reproduce GPT-2 (124M): hyperparameters, AdamW, gradient clipping"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=l8pRSuU81PU&t=8095s"
kind = "video"
note = "Adds clip_grad_norm_ at 1.0 and prints the gradient norm every step to watch for trouble."

[[explainers]]
title = "torch.nn.utils.clip_grad_norm_"
by = "PyTorch documentation"
url = "https://docs.pytorch.org/docs/stable/generated/torch.nn.utils.clip_grad_norm_.html"
kind = "docs"
note = "The exact rule: one norm over all gradients as a single vector, scaled in place."
+++

## In one sentence
Gradient clipping caps the length of each step: if all gradients together are longer than a limit, shrink them to it.

## Picture it
A speed limiter on a car: floor the pedal and it still won't pass the limit, but it goes where you steer. Breaks down where: a bad batch's direction may be poor too; clipping only shortens the step, it can't fix where it points.

## How it works
Between `loss.backward()` and `optimizer.step()`, take every gradient in the model as one long vector and measure its length (its norm): the square root of the sum of squares. If that length is over `max_norm`, multiply every gradient by max_norm ÷ length. The step keeps its direction; shorter gradients pass unchanged.

Clipping by value is cruder: clamp each number into [−limit, limit] alone, which can bend the direction. Pascanu, Mikolov and Bengio (2013) proposed clipping by norm for exploding gradients. GPT-3 and nanoGPT, like the reference code, use `max_norm = 1.0`.

## Worked example
Two parameters in different tensors have gradients 3 and 4. Together: length √(3² + 4²) = 5.
max_norm = 1: multiply both by 1 ÷ 5 = 0.2, giving 0.6 and 0.8. Still 3 : 4, length 1.
Clipping by value at 1 gives 1 and 1: now 1 : 1, a different direction.
Gradients 0.3 and 0.4 have length 0.5, under 1: unchanged.
```python check
import training_stability as st
assert st.global_norm([[3.0], [4.0]]) == 5.0 and st.global_norm([[0.3], [0.4]]) < 0.5000001
clipped, total = st.clip_global_norm([[3.0], [4.0]], 1.0)
assert total == 5.0 and [round(t[0], 6) for t in clipped] == [0.6, 0.8]
assert abs(st.global_norm(clipped) - 1.0) < 1e-6 and abs(clipped[0][0] / clipped[1][0] - 0.75) < 1e-12
assert st.clip_by_value([[3.0], [4.0]], 1.0) == [[1.0], [1.0]]
assert st.clip_global_norm([[0.3], [0.4]], 1.0)[0] == [[0.3], [0.4]]
```

## The name
- **norm**: a vector's length. Not LayerNorm, which rescales activations.
- **global norm**: one length over every gradient in the model, not per tensor.

## Try it
```python
w1, w2 = nn.Parameter(torch.zeros(1)), nn.Parameter(torch.zeros(2))    # two tensors of a model
for g1, g2 in [([3.0], [4.0, 0.0]), ([0.3], [0.4, 0.0]), ([30.0], [0.0, 40.0])]:
    w1.grad, w2.grad = torch.tensor(g1), torch.tensor(g2)
    total = torch.nn.utils.clip_grad_norm_([w1, w2], max_norm=1.0)
    after = [round(g, 3) for g in w1.grad.tolist() + w2.grad.tolist()]
    print(f"length {total.item():5.1f} -> {after}")
print("clip by value at 1:", torch.tensor([3.0, 4.0]).clamp(min=-1.0, max=1.0).tolist())
# Change: max_norm=10.0. Predict which of the three rows still change.
```

## Break it
- Clip each tensor on its own to length 1: predict what gradients 3 and 4 become, and whether the direction survives.

## Exercises
### clip-grad-norm
Write `clip_grad_norm(grads, max_norm)`. `grads` is a list of tensors' gradients, each a list of numbers. Measure all of them together as one long vector; if that length is over `max_norm`, multiply every number by `max_norm / (length + 1e-6)`. Otherwise return them unchanged.

```python
def clip_grad_norm(grads, max_norm):
    ...
```
```python solution
def clip_grad_norm(grads, max_norm):
    total = sum(g * g for t in grads for g in t) ** 0.5
    scale = min(1.0, max_norm / (total + 1e-6))
    return [[g * scale for g in t] for t in grads]
```
```python test
out = clip_grad_norm([[3.0], [4.0]], 1.0)
assert abs(out[0][0] - 0.6) < 1e-5 and abs(out[1][0] - 0.8) < 1e-5
out = clip_grad_norm([[3.0, 0.0], [4.0]], 1.0)                  # one length across both tensors
assert abs(out[0][0] - 0.6) < 1e-5 and abs(out[1][0] - 0.8) < 1e-5, "clip the combined length, not each tensor"
assert clip_grad_norm([[0.3], [0.4]], 1.0) == [[0.3], [0.4]]    # short already: unchanged
assert clip_grad_norm([[0.0], [0.0, 0.0]], 1.0) == [[0.0], [0.0, 0.0]]   # edge case: a zero gradient
```
