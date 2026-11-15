+++
slug = "softmax-ce-gradient"
tier = "core"
review = "checked"

why = "For mat 0.66, rug 0.24, moon 0.10 with mat correct, the push on each score is surprisingly simple."
key_points = ["The gradient on the scores is predicted probabilities minus the truth", "The correct token is pushed up, every other token down", "Each push is sized by how far off the probability was"]

[pretest]
question = "Will training push the correct word's score up or down?"
answer = "Up: its gradient, p minus 1, is negative."

[mistake]
wrong = "Only the correct word's score changes; the wrong words are left alone."
right = "Every score gets a push: mat's slope −0.34 raises it, while rug's 0.24 and moon's 0.10 lower theirs."

[paper]
title = "Probabilistic Interpretation of Feedforward Classification Network Outputs, with Relationships to Statistical Pattern Recognition"
authors = ["John S. Bridle"]
venue = "Neurocomputing: Algorithms, Architectures and Applications, NATO ASI Series F68, Springer, 1990"
year = 1990
arxiv = ""
doi = "10.1007/978-3-642-76153-9_28"
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[-0.341, 0.242, 0.099]]
rowLabels = ["p - y"]
colLabels = ["mat", "rug", "moon"]
diverging = true
caption = "green = pushed toward, red = pushed away"

[[cards]]
id = "predict-real-next-token-p"
type = "predict"
front = "At the real next token, is p − y positive or negative?"
back = "Negative — so gradient descent pushes that logit up."

[[cards]]
id = "name-y-mean-p-y"
type = "name"
front = "What does y mean in p − y?"
back = "The one-hot target: 1 at the real next token, 0 elsewhere."

[[cards]]
id = "code-write-ce-grad-logits"
type = "code"
front = "Write `ce_grad(logits, target)`: the gradient of mean cross-entropy, without autograd."
back = "`(softmax(logits) - one_hot(target)) / N`: p − y, averaged over the batch."
exercise = "ce-gradient-check"

[[explainers]]
title = "Building makemore Part 4: Becoming a Backprop Ninja"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=q8SA3rM6ckI"
kind = "video"
note = "Derives dlogits = softmax − one-hot by hand, then pictures it as pulls up and pushes down."

[[explainers]]
title = "The Softmax function and its derivative"
by = "Eli Bendersky"
url = "https://eli.thegreenplace.net/2016/the-softmax-function-and-its-derivative/"
kind = "article"
note = "Careful step-by-step derivation ending in p − y, for readers who want the algebra."
+++

## In one sentence
The slope of the cross-entropy loss for each logit is strikingly simple: the predicted probability minus the truth, p − y.

## Picture it
A thermostat pushes harder the further the room is from target. The real token's score is pushed up by how far its probability fell short of 1; every other score is pushed down by its own probability. Breaks down where: one push isn't a fix; training repeats it many times.

## How it works
Take logits $z$, their probabilities $p = \text{softmax}(z)$, the loss $\ell$, and the truth $y$: 1 for the real next token, 0 for every other token.

$$\frac{\partial \ell}{\partial z} = p - y$$

In words: each logit's slope is its probability, minus 1 for the real token. Gradient descent subtracts the slope, so the real token's negative slope raises its logit, and every other token's positive slope lowers its logit. This is what `loss.backward()` computes after `F.cross_entropy`.

## Worked example
Logits mat 2, rug 1, moon 0.1; the real word is mat, so y = [1, 0, 0].
p ≈ [0.659, 0.242, 0.099]
p − y ≈ [−0.341, 0.242, 0.099]: raise mat, lower rug and moon.
The row sums to 0: mat's pull up (0.341) equals the push down on rug and moon (0.242 + 0.099).
```python check
import math
z = [2.0, 1.0, 0.1]
exps = [math.exp(v) for v in z]
p = [e / sum(exps) for e in exps]
y = [1, 0, 0]
grad = [pi - yi for pi, yi in zip(p, y)]
assert abs(grad[0] - (-0.341)) < 1e-3
assert abs(grad[1] - 0.242) < 1e-3
assert abs(sum(grad)) < 1e-12 and round(0.242 + 0.099, 3) == 0.341
```

## The name
- **y**: the one-hot target: all zeros except a 1 at the real next token ("one-hot": exactly one entry is on).

## Try it
```python
logits = torch.tensor([[2.0, 1.0, 0.1]], requires_grad=True)
target = torch.tensor([0])
loss = F.cross_entropy(logits, target)
loss.backward()
p = F.softmax(logits, dim=-1).detach()
print("p - y:", p[0, 0].item() - 1, p[0, 1].item(), p[0, 2].item())
print("autograd:", logits.grad.squeeze())
```

## Break it
- Make the model very confident and correct (a huge logit at the target) — predict: does the gradient shrink toward 0?
- Swap the target to a wrong, low-scoring class — predict: which sign flips, and where?

## Exercises
### ce-gradient-check
Implement `ce_grad(logits, target)`: return `d(loss)/d(logits)` for `F.cross_entropy`'s default mean reduction, using only `softmax(logits) - one_hot(target)`, divided by the batch size `N`.

```python
def ce_grad(logits, target):
    ...  # your code: return softmax(logits) - one_hot(target), divided by N
```
```python solution
def ce_grad(logits, target):
    N, V = logits.shape
    p = F.softmax(logits, dim=-1)
    classes = torch.arange(0, V).view(1, V)
    one_hot = (classes == target.view(N, 1)).float()
    return (p - one_hot) / N
```
```python test
import torch.nn as nn

logits = torch.tensor([[2.0, 1.0, 0.1], [0.5, 0.5, 3.0]])
target = torch.tensor([0, 2])

leaf = nn.Parameter(logits.clone())
loss = F.cross_entropy(leaf, target)
loss.backward()

pred = ce_grad(logits, target)
assert torch.allclose(pred, leaf.grad, atol=1e-5)

# Edge case: a confident, correct prediction gives a small, negative gradient at the target.
confident_logits = torch.tensor([[10.0, 0.0, 0.0]])
confident_target = torch.tensor([0])
g = ce_grad(confident_logits, confident_target)
assert g[0, 0].item() < 0
assert abs(g[0, 0].item()) < 1e-3
```
