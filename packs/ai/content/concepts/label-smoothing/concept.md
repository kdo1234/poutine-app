+++
slug = "label-smoothing"
tier = "core"
review = "draft"
code = ["label-smoothing"]

why = "Aiming for 100% on the right word pushes a model into overconfidence; a slightly softer target keeps it honest."
key_points = ["Target: 1 − ε on the right token, plus ε/V on every token", "The best guess becomes the soft target, not 100%", "The 2017 Transformer used ε = 0.1"]

[pretest]
question = "The target gives the right word 0.93 instead of 1. Does predicting it at 0.998 still lower the loss?"
answer = "No: past 0.93 the loss rises again."

[mistake]
wrong = "Label smoothing teaches the model wrong answers."
right = "The right token still gets by far the biggest target, 0.93 of 1; only certainty is capped. The 2017 Transformer translated better with it."

[paper]
title = "Rethinking the Inception Architecture for Computer Vision"
authors = ["Christian Szegedy", "Vincent Vanhoucke", "Sergey Ioffe", "Jonathon Shlens", "Zbigniew Wojna"]
venue = "CVPR 2016, pp. 2818-2826"
year = 2016
arxiv = "1512.00567"
doi = ""
url = "https://openaccess.thecvf.com/content_cvpr_2016/html/Szegedy_Rethinking_the_Inception_CVPR_2016_paper.html"

[viz]
primitive = "distribution"
[viz.params]
labels = ["mat", "rug", "moon"]
probs = [0.9333, 0.0333, 0.0334]
highlight = 0

[[viz.variants]]
label = "hard target (plain training)"
[viz.variants.params]
probs = [1.0, 0.0, 0.0]

[[viz.variants]]
label = "smoothed target, ε = 0.1"
[viz.variants.params]
probs = [0.9333, 0.0333, 0.0334]

[[viz.variants]]
label = "the model's guess"
[viz.variants.params]
probs = [0.66, 0.24, 0.10]

[[cards]]
id = "predict-0-1-vocabulary-3"
type = "predict"
front = "With ε = 0.1 and a vocabulary of 3 tokens, what target does the right token get?"
back = "0.9 + 0.1/3 ≈ 0.93; each other token gets about 0.03."

[[cards]]
id = "why-label-smoothing-stop-right"
type = "why"
front = "Why does label smoothing stop the right token's logit from growing forever?"
back = "The loss is lowest at the soft target, so going past it costs more."

[[cards]]
id = "code-write-smooth-targets-v"
type = "code"
front = "Write `smooth(targets, V, eps)`: the (N, V) smoothed target rows."
back = "`(1 - eps) * F.one_hot(targets, V).float() + eps / V`: every row sums to 1."
exercise = "smooth-targets"

[[explainers]]
title = "When Does Label Smoothing Help?"
by = "Rafael Müller, Simon Kornblith, Geoffrey Hinton"
url = "https://arxiv.org/abs/1906.02629"
kind = "article"
note = "Pictures how smoothing tightens each class's cluster, improves calibration, and hurts distillation."

[[explainers]]
title = "The Annotated Transformer: Label Smoothing"
by = "Harvard NLP"
url = "https://nlp.seas.harvard.edu/annotated-transformer/#label-smoothing"
kind = "code"
note = "Runnable PyTorch for the Transformer's ε = 0.1 smoothing, with plots of the soft targets."
+++

## In one sentence
Label smoothing trains toward a slightly softened target, so the model never tries to be 100% sure of the next token.

## Picture it
A teacher who marks "mat" right but gives "rug" and "moon" a sliver of credit, so you never stake everything on one answer. Breaks down where: the sliver goes to every token equally, even absurd ones.

## How it works
With a target of 1 on the right token, the loss keeps shrinking as its probability nears 1: logits grow without end. Label smoothing gives every token ε/V (V = vocabulary size), plus 1 − ε on the right one. The loss is the cross-entropy against that target q:

$$\ell = -\sum_i q_i \log p_i$$

In words: every token's surprise, weighted by its share of the target. Wrong tokens now cost something if their probability nears 0, so the best guess is q itself, not 100%. The 2017 Transformer used ε = 0.1: its loss got worse, its translations better. It often improves calibration.

## Worked example
ε = 0.1, V = 3: target mat 0.9 + 0.1/3 ≈ 0.933, rug and moon ≈ 0.033 each.
Guess mat 0.66, rug 0.24, moon 0.10: plain loss −log 0.66 ≈ 0.42; smoothed 0.51.
Guess mat 0.998 (rest 0.001 each): plain 0.002, almost free; smoothed 0.46.
The best possible guess is the target itself: smoothed loss 0.29, never 0.
```python check
import math
import regularization as rg
q = rg.smooth_targets(torch.tensor([0]), 3, 0.1)[0].tolist()
assert [round(v, 3) for v in q] == [0.933, 0.033, 0.033] and abs(0.9 + 0.1 / 3 - q[0]) < 1e-6
assert round(-math.log(0.66), 2) == 0.42 and round(rg.smoothed_loss_from_probs([0.66, 0.24, 0.10], 0, 0.1), 2) == 0.51
assert round(-math.log(0.998), 3) == 0.002 and round(rg.smoothed_loss_from_probs([0.998, 0.001, 0.001], 0, 0.1), 2) == 0.46
assert round(rg.best_loss(3, 0.1), 2) == 0.29
assert abs(rg.smoothed_loss_from_probs([0.9 + 0.1 / 3, 0.1 / 3, 0.1 / 3], 0, 0.1) - rg.best_loss(3, 0.1)) < 1e-12
```

## The name
- **label**: the right answer, here the real next token.
- **smoothing**: flattening the target's sharp 1 and 0s.
- **ε (epsilon)**: the share of target spread over all tokens.

## Try it
```python
import regularization as rg
logits = torch.tensor([[2.0, 1.0, 0.1]])       # mat, rug, moon
target = torch.tensor([0])                      # the real next word: mat
for smoothing in [0.0, 0.1, 0.3]:
    q = rg.smooth_targets(target, 3, smoothing)
    print(smoothing, [round(v, 3) for v in q[0].tolist()], "loss", round(rg.smoothed_loss(logits, target, smoothing).item(), 3))
for p_mat in [0.66, 0.93, 0.998]:
    rest = (1 - p_mat) / 2
    print(f"p(mat) = {p_mat}: smoothed loss {rg.smoothed_loss_from_probs([p_mat, rest, rest], 0, 0.1):.3f}")
# Change: smoothing to 0.3 in the second loop. Predict: where does the best p(mat) move?
```

## Break it
- Set ε = 1: predict what the target becomes, and what the model learns about the next token.

## Exercises
### smooth-targets
Write `smooth(targets, V, eps)`: given `targets` of shape `(N,)` (int64 token ids), return the `(N, V)` smoothed targets: `1 - eps` on each row's right token plus `eps / V` on every token.

```python
def smooth(targets, V, eps):
    ...  # your code
```
```python solution
def smooth(targets, V, eps):
    return (1 - eps) * F.one_hot(targets, V).float() + eps / V
```
```python test
q = smooth(torch.tensor([0, 2]), 3, 0.1)
assert q.shape == (2, 3)
assert torch.allclose(q, torch.tensor([[0.9 + 0.1 / 3, 0.1 / 3, 0.1 / 3], [0.1 / 3, 0.1 / 3, 0.9 + 0.1 / 3]]), atol=1e-6)
assert torch.allclose(q.sum(dim=-1), torch.ones(2), atol=1e-6)

# Edge case: eps = 0 is the plain one-hot target.
assert torch.allclose(smooth(torch.tensor([1]), 4, 0.0), torch.tensor([[0.0, 1.0, 0.0, 0.0]]))
# Edge case: eps = 1 is uniform, whatever the target.
assert torch.allclose(smooth(torch.tensor([3]), 4, 1.0), torch.full((1, 4), 0.25))
```
