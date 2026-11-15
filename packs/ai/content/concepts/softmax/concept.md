+++
slug = "softmax"
tier = "core"
review = "checked"
code = ["softmax"]

why = "It turns scores like mat 2, rug 1, moon 0.1 into probabilities that sum to 1."
key_points = ["Exponentiate each score, then divide by the total", "Every entry gets a positive share; the largest gets most", "A score of minus infinity gets exactly zero weight"]

[pretest]
question = "If you add 100 to every score, do softmax's probabilities change?"
answer = "No; adding one constant to every score cancels out."

[mistake]
wrong = "A score twice as big gets twice the probability."
right = "Shares follow e to the score: mat's 2 is twice rug's 1, yet mat gets 0.66 to rug's 0.24, about 2.7 times."

[paper]
title = "Probabilistic Interpretation of Feedforward Classification Network Outputs, with Relationships to Statistical Pattern Recognition"
authors = ["John S. Bridle"]
venue = "Neurocomputing: Algorithms, Architectures and Applications, NATO ASI Series F68, Springer, 1990"
year = 1990
arxiv = ""
doi = "10.1007/978-3-642-76153-9_28"
url = ""

[viz]
primitive = "distribution"
[viz.params]
labels = ["mat", "rug", "moon"]
logits = [2.0, 1.0, 0.1]
controls = ["temperature"]

[[cards]]
id = "name-soft-max-instead-just"
type = "name"
front = "Why \"soft\" max instead of just \"max\"?"
back = "Hard max keeps one winner; softmax gives everyone a share, the biggest most."

[[cards]]
id = "bug-fix-softmax-z-so"
type = "bug"
front = "Fix `softmax(z)` so it doesn't overflow on large scores."
exercise = "stable-softmax"
back = "Subtract the row's max before exponentiating — shift-invariant, so the result is unchanged."

[[cards]]
id = "predict-scores-1-2-3"
type = "predict"
front = "Scores [1, 2, 3] and [101, 102, 103]: same softmax output, or different?"
back = "Same: adding one constant to every score cancels in the division."

[[explainers]]
title = "Transformers, the tech behind LLMs | Deep Learning Chapter 5 (Softmax with temperature)"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=wjZofJX0v4M&t=1342s"
kind = "video"
note = "Animated bars show scores becoming probabilities and temperature sharpening or flattening them."

[[explainers]]
title = "Neural Networks Part 5: ArgMax and SoftMax"
by = "StatQuest with Josh Starmer"
url = "https://www.youtube.com/watch?v=KpKog-L9veg&t=261s"
kind = "video"
note = "Slow, step-by-step arithmetic on three raw outputs; notes order is kept and outputs sum to 1."

[[explainers]]
title = "Transformer Explainer: LLM Transformer Model Visually Explained"
by = "Polo Club of Data Science, Georgia Tech"
url = "https://poloclub.github.io/transformer-explainer/"
kind = "interactive"
note = "Temperature slider on a real GPT-2 shows the next-token distribution reshaping live."
+++

## In one sentence
Turns scores into probabilities: raise e (about 2.718) to each score, then divide by the total so they sum to 1.

## Picture it
Judges' scores becoming shares of a pie, where the leader gets an outsized slice. Breaks down where: a real pie can't hold a slice for −∞ — softmax gives that entry a share of exactly 0.

## How it works
$$\mathrm{softmax}(z)_i = \frac{e^{z_i}}{\sum_j e^{z_j}}$$
In words: raise `e` to each score. The result is always positive, and it stretches gaps. Then divide each by the sum, so they add to 1. In code, first subtract the row's biggest score from every score: one shared shift cancels in the division, and the biggest becomes `e⁰ = 1`, so nothing overflows (grows too big to store). Very negative scores give nearly 0, and −∞ (minus infinity) gives exactly 0: zero weight, which the causal mask (two pages on) needs. The slider below first divides every score by a temperature: under 1 sharpens the shares, over 1 flattens them.

## Worked example
Scores for the word after "the cat sat on the": mat 2, rug 1, moon 0.1.
`e² ≈ 7.39`, `e¹ ≈ 2.72`, `e^0.1 ≈ 1.11`; sum ≈ 11.2
`7.39 / 11.2 ≈ 0.66`, `2.72 / 11.2 ≈ 0.24`, `1.11 / 11.2 ≈ 0.10` (sums to 1)
```python check
import math
z = [2, 1, 0.1]
e = [math.exp(v) for v in z]
sm = [v / sum(e) for v in e]
assert abs(sum(sm) - 1) < 1e-6
assert [round(v, 2) for v in e] == [7.39, 2.72, 1.11] and round(sum(e), 1) == 11.2
assert [round(v / 11.2, 2) for v in [7.39, 2.72, 1.11]] == [0.66, 0.24, 0.1]
assert [round(v, 2) for v in sm] == [0.66, 0.24, 0.1]
```

## The name
- **soft** means "a smooth version of," not "gentle." Hard max picks one winner; softmax gives every entry a share, the biggest most.
- **exp(x)**: how code writes e^x.

## Try it
```python
scores = torch.tensor([2.0, 1.0, 0.1, -1.0])
weights = torch.softmax(scores, dim=-1)
print(weights, "sums to", weights.sum().item())
masked = torch.tensor([2.0, 1.0, float("-inf")])
print(torch.softmax(masked, dim=-1))
```

## Break it
- Divide `scores` by 0.1 first (making gaps 10 times wider) and predict: does one weight go to ~1?

## Exercises
### stable-softmax
Fix `softmax(z)`, which overflows for large scores because it exponentiates before shifting.

```python
def softmax(z):
    e = torch.exp(z)                       # bug: no shift, overflows for large z
    return e / e.sum(dim=-1, keepdim=True)
```
```python solution
def softmax(z):
    z_max = z.max(dim=-1, keepdim=True).values
    shifted = z - z_max
    e = torch.exp(shifted)
    return e / e.sum(dim=-1, keepdim=True)
```
```python test
# Large values that overflow float32 if you exponentiate before shifting.
z = torch.tensor([[1000.0, 1001.0]])
out = softmax(z)
assert torch.allclose(out, torch.tensor([[0.2689, 0.7311]]), atol=1e-4)
assert not torch.isnan(out).any() and not torch.isinf(out).any()

# A row with a masked (-inf) entry, like a causally-masked attention score.
z2 = torch.tensor([[1.0, 2.0, float("-inf")]])
out2 = softmax(z2)
assert torch.allclose(out2, torch.tensor([[0.2689, 0.7311, 0.0]]), atol=1e-4)
assert not torch.isnan(out2).any()
```
