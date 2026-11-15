+++
slug = "path-patching"
tier = "core"
review = "draft"
code = ["path-patching"]

why = "Real models have millions of activations and many routes; these tools test one route, or estimate every patch at once."
key_points = ["Path patching lets a clean value reach one head only", "Attribution patching: activation change times gradient, all at once", "A straight-line guess: exact if linear, blind where a ReLU is off"]

[pretest]
question = "A model has a million activations. One patching run each is too slow. What one extra pass could estimate them all?"
answer = "One backward pass: the gradient says how much the metric cares about each."

[mistake]
wrong = "Attribution patching is a cheaper way to get the same numbers as activation patching."
right = "It's a straight-line guess: right for small, smooth changes, badly off when a ReLU or softmax switches between the runs."

[paper]
title = "Interpretability in the Wild: a Circuit for Indirect Object Identification in GPT-2 small"
authors = ["Kevin Wang", "Alexandre Variengien", "Arthur Conmy", "Buck Shlegeris", "Jacob Steinhardt"]
venue = "ICLR 2023"
year = 2022
arxiv = "2211.00593"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
rowLabels = ["head A1", "head A2", "head A3", "A1, milder corruption"]
colLabels = ["true patch", "attribution estimate"]
data = [
  [3.0, 1.0],
  [0.0, 0.0],
  [-0.15, -0.15],
  [0.5, 0.5],
]
caption = "Each head's effect on the toy's logit difference. A1's route through head B runs through a ReLU that is off in the corrupted run, so the gradient misses two thirds of it; with a milder corruption, B stays on and the estimate is exact."

[[cards]]
id = "predict-head-reaches-metric-only"
type = "predict"
front = "A head reaches the metric only through a ReLU that is off in the corrupted run. What does attribution patching estimate?"
back = "0: the gradient through an off ReLU is 0, whatever the true effect."

[[cards]]
id = "why-path-patching-keep-head"
type = "why"
front = "Why does path patching keep head A's direct route at its corrupted value?"
back = "To measure only what flows from A through head B, not A's other routes."

[[cards]]
id = "code-write-attribution-scores-f"
type = "code"
front = "Write `attribution_scores(f, a_clean, a_bad)`: every activation's estimated patch effect from one backward pass."
exercise = "attribution-scores"
back = "`a = a_bad.clone().requires_grad_()`; `f(a).backward()`; return `(a_clean - a_bad) * a.grad`."

[[explainers]]
title = "Attribution Patching: Activation Patching At Industrial Scale"
by = "Neel Nanda"
url = "https://www.neelnanda.io/mechanistic-interpretability/attribution-patching"
kind = "article"
note = "The method, its derivation, and where the linear guess holds or breaks, checked against real patching."

[[explainers]]
title = "Interpretability in the Wild: a Circuit for Indirect Object Identification in GPT-2 small"
by = "Wang, Variengien, Conmy, Shlegeris and Steinhardt"
url = "https://arxiv.org/abs/2211.00593"
kind = "article"
note = "Path patching maps which heads find the repeated name, suppress it, and copy the other one."
+++

## In one sentence
Path patching tests one route, head A into head B; attribution patching estimates every patch at once from one gradient.

## Picture it
Plumbing: open one valve between two pipes, not the whole floor's supply. Breaks down where: the estimate reads every pipe's pressure gauge at once, and a shut valve reads zero.

## How it works
Path patching (Wang et al. 2022) lets head A's clean output reach only head B; every other route stays corrupted. It mapped how GPT-2 small completes "When Mary and John went to the store, John gave a drink to": 26 heads in 7 classes.

Attribution patching (Nanda 2023) estimates every patch from one corrupted run and one backward pass:

$$\Delta L \approx (a_{clean} - a_{corr}) \cdot \frac{\partial L}{\partial a}$$

In words: the metric L moves by about each activation's change times L's slope along it.

Exact where L is linear; blind where a ReLU switches or a softmax saturates. Syed, Rager and Conmy (2023) scored every edge this way. Practice: screen with it, confirm top hits with real patches.

## Worked example
Heads A1, A2, A3 write [2, 1, 0] clean, [0, 1, 0.5] corrupted. L = 0.5 × A1 + 0.3 × A3 + 2 × B, where head B = ReLU(A1 − 1).
Clean: B = 1, L = 1 + 0 + 2 = 3. Corrupted: B = ReLU(−1) = 0, L = 0.15.
Patch A1: L = 3.15, effect 3. By path: direct alone 1, through B alone 2.
Gradient in the corrupted run: [0.5, 0, 0.3], since B is off. Estimates: A1 2 × 0.5 = 1 (true 3); A3 −0.5 × 0.3 = −0.15 (exact).
Milder corruption, A1 = 1.8: B stays on, gradient 0.5 + 2 = 2.5, estimate 0.2 × 2.5 = 0.5, the true effect exactly.

```python check
import interp_more as im
a_c, a_b = im.heads_toy()
assert abs(im.metric(a_c).item() - 3.0) < 1e-6 and abs(im.metric(a_b).item() - 0.15) < 1e-6
assert abs(im.metric(im.patched(a_c, a_b, 0)).item() - 3.15) < 1e-6
assert [round(e, 4) for e in im.patch_effects(a_c, a_b)] == [3.0, 0.0, -0.15] and [round(e, 4) for e in im.path_effects(a_c, a_b, 0)] == [1.0, 2.0, 3.0]
a = a_b.clone().requires_grad_(); im.metric(a).backward()
assert [round(g, 4) for g in a.grad.tolist()] == [0.5, 0.0, 0.3] and [round(e, 4) for e in im.attribution(im.metric, a_c, a_b).tolist()] == [1.0, 0.0, -0.15]
mild = im.toward(a_c, a_b, 0.1)
assert round(mild[0].item(), 4) == 1.8 and round(im.attribution(im.metric, a_c, mild)[0].item(), 4) == 0.5 and round(im.patch_effects(a_c, mild)[0], 4) == 0.5
```

## The name
- **path patching**: patching one path between two parts, not everything downstream.
- **attribution**: crediting each activation with its share of the change.

## Try it
```python
import interp_more as im
a_clean, a_bad = im.heads_toy()                          # heads A1, A2, A3
print("metric clean, corrupted:", im.metric(a_clean).item(), round(im.metric(a_bad).item(), 2))
print("true patch, one run each:", [round(e, 2) for e in im.patch_effects(a_clean, a_bad)])
print("attribution, one backward:", [round(e, 2) for e in im.attribution(im.metric, a_clean, a_bad).tolist()])
print("A1 by path (direct, via B, both):", [round(e, 2) for e in im.path_effects(a_clean, a_bad, 0)])
for t in (1.0, 0.5, 0.1):                                # how far the corruption goes
    mild = im.toward(a_clean, a_bad, t)
    print(t, "true", round(im.patch_effects(a_clean, mild)[0], 3), "estimate", round(im.attribution(im.metric, a_clean, mild)[0].item(), 3))
# Change: im.B_BIAS = -3.0 before the prints. Predict A1's effect through B.
```

## Break it
- Take the gradient in the clean run instead (`a_clean` inside `attribution`): predict A1's estimate, and why it now overshoots the true 3.

## Exercises
### attribution-scores
Write `attribution_scores(f, a_clean, a_bad)`: `f` maps activations to a scalar metric. Take the gradient of `f` at the *corrupted* activations with one backward pass, and return each activation's estimated patch effect, (clean − corrupted) × gradient.

```python
def attribution_scores(f, a_clean, a_bad):
    ...
```
```python solution
def attribution_scores(f, a_clean, a_bad):
    a = a_bad.clone().requires_grad_()       # a leaf we can take the gradient for
    f(a).backward()                          # one backward pass
    return (a_clean - a_bad) * a.grad
```
```python test
import interp_more as im
a_c, a_b = im.heads_toy()
assert attribution_scores(im.metric, a_c, a_b) is not None
assert [round(v, 4) for v in attribution_scores(im.metric, a_c, a_b).tolist()] == [1.0, 0.0, -0.15], "B is off: A1's route through it is invisible"
f = lambda a: a @ torch.tensor([1.0, -2.0, 0.5])
assert attribution_scores(f, torch.tensor([1.0, 2.0, 3.0]), torch.zeros(3)).tolist() == [1.0, -4.0, 1.5], "linear: exact"
sq = lambda a: (a ** 2).sum()
assert attribution_scores(sq, torch.tensor([1.0]), torch.tensor([3.0])).tolist() == [-12.0], "gradient at the corrupted run (6), not the clean one (2)"
```
