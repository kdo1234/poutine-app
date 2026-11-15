+++
slug = "entropy"
tier = "core"
review = "draft"
code = ["entropy"]

why = "Loss, perplexity and the RLHF leash all measure surprise; entropy says how low the loss could ever go."
key_points = ["Entropy is the average surprise when outcomes come from p", "Cross-entropy = entropy + KL, and KL is never negative", "Perplexity = e^loss: how many equally likely words the model is torn between"]

[pretest]
question = "You flip a fair coin. On average, how many bits of surprise does one flip give?"
answer = "Exactly 1 bit."

[mistake]
wrong = "KL divergence is the distance between two distributions, the same whichever way round you measure it."
right = "It's the extra surprise from expecting q when p is true; swap p and q and the number changes."

[paper]
title = "A Mathematical Theory of Communication"
authors = ["Claude E. Shannon"]
venue = "The Bell System Technical Journal, vol. 27"
year = 1948
arxiv = ""
doi = "10.1002/j.1538-7305.1948.tb01338.x"
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "probability of heads", y = "entropy (bits)" }
series = [
  { label = "entropy of a coin", x = [0, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 1], y = [0, 0.286, 0.469, 0.722, 0.881, 0.971, 1.0, 0.971, 0.881, 0.722, 0.469, 0.286, 0] },
]
points = [
  { x = 0.5, y = 1.0, label = "fair coin: 1 bit" },
  { x = 0.9, y = 0.469, label = "90% heads: 0.47 bits" },
  { x = 1, y = 0, label = "always heads: 0" },
]

[[cards]]
id = "predict-model-torn-evenly-between"
type = "predict"
front = "A model is torn evenly between 4 words. What's its entropy in bits, and its perplexity?"
back = "2 bits, and perplexity 4: a fair pick among 4."

[[cards]]
id = "name-kl-called-divergence-not"
type = "name"
front = "Why is KL called a \"divergence\", not a distance?"
back = "It isn't symmetric: KL(p, q) and KL(q, p) usually differ."

[[cards]]
id = "code-write-entropy-p-nats"
type = "code"
front = "Write `entropy(p)` in nats, where outcomes with probability 0 add nothing."
back = "Keep `p = p[p > 0]`, then return `-(p * torch.log(p)).sum()`."
exercise = "entropy-by-hand"

[[explainers]]
title = "Visual Information Theory"
by = "Christopher Olah"
url = "https://colah.github.io/posts/2015-09-Visual-Information/#calculating-entropy"
kind = "article"
note = "Draws entropy as the area of an optimal code, then cross-entropy and KL as the waste."

[[explainers]]
title = "A Short Introduction to Entropy, Cross-Entropy and KL-Divergence"
by = "Aurélien Géron"
url = "https://www.youtube.com/watch?v=ErfnhcEV1O8"
kind = "video"
note = "Ten minutes, weather-forecast example, shows cross-entropy = entropy + KL exactly."

[[explainers]]
title = "Solving Wordle using information theory"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=v68zYyaEmEA"
kind = "video"
note = "Entropy as expected information in bits, built up from a game you can play."
+++

## In one sentence
Entropy is a distribution's average surprise; KL divergence is the extra surprise from expecting the wrong one; perplexity counts choices.

## Picture it
A weather forecast: in a desert, "sunny" surprises nobody (low entropy); in spring, anything goes. Use the desert forecast in spring: the extra surprise is KL. Breaks down where: this surprise is exact, in nats or bits.

## How it works
Surprise is −log p, as in the loss. Entropy averages it over what really happens:

$$H(p) = -\sum_i p_i \log p_i$$

In words: each outcome's probability times its surprise, summed. A sure thing scores 0; a fair pick among N, log N (the most). Natural log counts nats; log base 2 counts bits (a fair coin: 1 bit).

Cross-entropy, the loss, weights by the truth but uses the model's surprises. Its gap above entropy is the KL (Kullback-Leibler) divergence: never negative, 0 only when they match, and KL(p, q) ≠ KL(q, p). Perplexity, e^loss, is a fair pick among that many.

## Worked example
After "the cat sat on the" the model says mat 0.66, rug 0.24, moon 0.10. Say people write mat half the time, rug half.
Entropy of the truth: −(0.5 log 0.5 + 0.5 log 0.5) = 0.69 nats (1 bit): no model can average less.
Cross-entropy: 0.5 × 0.416 + 0.5 × 1.427 = 0.92 (the costs −log 0.66 and −log 0.24). KL = 0.92 − 0.69 = 0.23.
Perplexity: e^0.92 ≈ 2.5 words, against the best possible e^0.69 = 2.
```python check
import math
import before_transformers as bt
people, guess = [0.5, 0.5, 0.0], [0.66, 0.24, 0.10]
assert round(bt.entropy(people).item(), 2) == 0.69 and abs(bt.bits(bt.entropy(people)) - 1) < 1e-6
assert round(-math.log(0.66), 3) == 0.416 and round(-math.log(0.24), 3) == 1.427
ce = bt.cross_entropy(people, guess).item()
assert round(ce, 2) == 0.92 and round(0.5 * 0.416 + 0.5 * 1.427, 2) == 0.92
assert round(bt.kl(people, guess).item(), 2) == 0.23 and round(0.92 - 0.69, 2) == 0.23
assert round(bt.perplexity(ce), 1) == 2.5 and round(math.exp(math.log(2)), 6) == 2
```

## The name
- **entropy**: Shannon took the physicists' word for disorder: same formula shape.
- **divergence**: not a distance: it isn't symmetric.
- **perplexity**: the equally likely words the model seems torn between.

## Try it
```python
import before_transformers as bt
people = torch.tensor([0.5, 0.5, 0.0])                   # mat, rug, moon
for guess in ([0.66, 0.24, 0.10], [0.5, 0.5, 0.0], [0.1, 0.1, 0.8]):
    q = torch.tensor(guess)
    ce = bt.cross_entropy(people, q)
    print(guess, "loss", round(ce.item(), 3), "KL", round(bt.kl(people, q).item(), 3),
          "perplexity", round(bt.perplexity(ce), 2))
print("entropy of the truth:", round(bt.bits(bt.entropy(people)), 3), "bit")
# Change: swap the arguments, bt.kl(q, people). Predict: the same number?
```

## Break it
- Give moon probability 0 in the guess while people sometimes write moon: predict the loss, and why models never say exactly 0.

## Exercises
### entropy-by-hand
Write `entropy(p)`: the entropy of a 1-D probability tensor, in nats. Outcomes with probability 0 add nothing (0 × log 0 counts as 0).

```python
def entropy(p):
    ...
```
```python solution
def entropy(p):
    p = p[p > 0]
    return -(p * torch.log(p)).sum()
```
```python test
import math
out = entropy(torch.tensor([0.5, 0.5]))
assert out is not None and abs(out.item() - math.log(2)) < 1e-5, "a fair coin: log 2 nats"
assert abs(entropy(torch.tensor([0.25] * 4)).item() - math.log(4)) < 1e-5, "a fair pick among 4: log 4"
sure = entropy(torch.tensor([1.0, 0.0, 0.0])).item()
assert sure == sure and abs(sure) < 1e-6, "a sure thing has entropy 0, not nan: skip the zeros"
assert abs(entropy(torch.tensor([0.66, 0.24, 0.10])).item() - 0.847) < 1e-3
```
