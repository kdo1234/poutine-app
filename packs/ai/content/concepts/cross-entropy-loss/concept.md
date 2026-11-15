+++
slug = "cross-entropy-loss"
tier = "core"
review = "checked"
code = ["cross-entropy-loss"]

why = "Training needs one number for how wrong the guess was: after 'the cat sat on the', how surprised by 'mat'?"
key_points = ["Loss is minus the log of the probability of the real token", "A confident right guess costs almost nothing", "A confident wrong guess costs a lot"]

[pretest]
question = "The model gave the real next word probability 0.01. Is the loss small or large?"
answer = "Large: about 4.6, a confident miss costs a lot."

[mistake]
wrong = "If the top guess is the right word, the loss is zero."
right = "Mat was the top guess at 0.66 and still costs −log 0.66 ≈ 0.42. Only probability 1 costs zero."

[paper]
title = "On Information and Sufficiency"
authors = ["Solomon Kullback", "Richard A. Leibler"]
venue = "Annals of Mathematical Statistics, vol. 22, no. 1, pp. 79-86"
year = 1951
arxiv = ""
doi = "10.1214/aoms/1177729694"
url = ""

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "loss = −log p, for p from 0.01 to 1", x = [0.01, 0.02, 0.03, 0.04, 0.05, 0.07, 0.1, 0.13, 0.17, 0.24, 0.3, 0.4, 0.5, 0.66, 0.8, 0.9, 1], y = [4.61, 3.91, 3.51, 3.22, 3, 2.66, 2.3, 2.04, 1.77, 1.43, 1.2, 0.92, 0.69, 0.42, 0.22, 0.11, 0] },
  { label = "mat: p 0.66, loss 0.42", x = [0.66, 0.66], y = [0, 0.42] },
  { label = "rug: p 0.24, loss 1.42", x = [0.24, 0.24], y = [0, 1.42] },
  { label = "moon: p 0.10, loss 2.30", x = [0.1, 0.1], y = [0, 2.3] },
]

[[cards]]
id = "predict-model-gives-true-next"
type = "predict"
front = "The model gives the true next token a probability of 0.01. About what's the loss?"
back = "About 4.6 (−log 0.01) — a big bill for a confident miss."

[[cards]]
id = "name-call-cross-entropy-instead"
type = "name"
front = "Why call it \"cross\"-entropy instead of just \"entropy\"?"
back = "It compares two distributions — the true answer and the model's guess."

[[cards]]
id = "code-write-loss-probs-probs"
type = "code"
front = "Write `loss_from_probs(probs, targets)`: the mean cross-entropy from already-softmaxed probabilities."
back = "Pick each row's true-token probability, `probs[torch.arange(N), targets]`, then `(-torch.log(p)).mean()`."
exercise = "loss-from-probs"

[[explainers]]
title = "Visual Information Theory"
by = "Christopher Olah"
url = "https://colah.github.io/posts/2015-09-Visual-Information/#cross-entropy"
kind = "article"
note = "Drawn code-length diagrams show cross-entropy as the extra cost of using the wrong distribution."

[[explainers]]
title = "Neural Networks Part 6: Cross Entropy"
by = "StatQuest (Josh Starmer)"
url = "https://www.youtube.com/watch?v=6ArSys5qHAU"
kind = "video"
note = "Slow, friendly walk-through plotting −log(p) so you see confident misses cost far more."
+++

## In one sentence
Cross-entropy loss is one number for how surprised the model was by the real next token: −log of the probability it gave it.

## Picture it
A bill for being surprised: a confident right answer costs almost nothing, a confident wrong one costs a lot. Breaks down where: real bills have a cap; this one grows without limit as the probability nears 0.

## How it works
Look up the probability $p$ the model gave the token that really came next, and turn it into a cost $\ell$ (the loss):

$$\ell = -\log(p)$$

In words: take the log of p, then flip its sign. Log undoes $e^x$: $\log p$ asks "e to what power gives p?" For p below 1 the answer is negative ($e^{-0.42} \approx 0.66$), so the minus sign makes the cost positive. $p=1$ costs $0$; $p=0.1$ about $2.3$; $p=0.01$ about $4.6$. Training reports this cost averaged over every position in a batch.

## Worked example
After "the cat sat on the", the model gave mat 0.66, rug 0.24, moon 0.10.
Real word mat: loss = −log 0.66 ≈ 0.42 (a small bill).
Had it been rug: −log 0.24 ≈ 1.42. Moon: −log 0.10 ≈ 2.30 (a big surprise).
```python check
import math
assert abs(-math.log(0.66) - 0.42) < 0.01
assert abs(-math.log(0.24) - 1.42) < 0.01
assert abs(-math.log(0.10) - 2.30) < 0.01
```

## The name
- **cross-entropy**: compares two distributions (true vs. predicted) — plain "entropy" would be just one.
- **log loss / negative log-likelihood**: the same number as cross-entropy here, under other names.

## Try it
```python
logits = torch.tensor([[2.0, 1.0, 0.1], [0.5, 0.5, 0.5]])
for target in (torch.tensor([0, 2]), torch.tensor([2, 0])):
    loss = F.cross_entropy(logits, target)
    print("target", target.tolist(), "-> loss", loss.item())
# Change: make the first logit much bigger. Predict: does the loss go up or down?
```

## Break it
- Set the true token's logit very negative — predict: does the loss shoot up or down, and why?
- Make all three logits equal — predict the loss. Hint: what probability does each token get?

## Exercises
### loss-from-probs
Given already-softmaxed probabilities and target indices, compute the mean cross-entropy loss directly: `-log(p_target)`, averaged over the batch.

```python
def loss_from_probs(probs, targets):
    ...  # probs: (N, V) probabilities, targets: (N,) int64 -> return a scalar mean loss
```
```python solution
def loss_from_probs(probs, targets):
    n = torch.arange(probs.shape[0])
    p_correct = probs[n, targets]
    return (-torch.log(p_correct)).mean()
```
```python test
import math

probs = torch.tensor([[0.7, 0.2, 0.1], [0.1, 0.1, 0.8]])
targets = torch.tensor([0, 2])
out = loss_from_probs(probs, targets)
expected = -(math.log(0.7) + math.log(0.8)) / 2
assert abs(out.item() - expected) < 1e-4

# Edge case: a near-zero probability on the correct class gives a large loss, not a crash.
probs2 = torch.tensor([[0.0001, 0.9998, 0.0001]])
targets2 = torch.tensor([0])
out2 = loss_from_probs(probs2, targets2)
assert out2.item() > 5.0
```
