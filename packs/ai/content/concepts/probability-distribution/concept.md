+++
slug = "probability-distribution"
review = "draft"
name = "A probability distribution assigns a non-negative weight to every possible outcome such that the weights sum to exactly 1 — the two axioms Kolmogorov used to put probability on rigorous mathematical footing in 1933. Nothing about *how* those weights get computed is part of the definition: softmax (a later concept) is just one way to produce numbers that satisfy it."
roots = "Probability as a discipline dates to Pascal and Fermat's correspondence on games of chance (1654); Kolmogorov's 1933 axioms are what gives 'non-negative and sums to 1' its rigorous footing."
code = ["probability-distribution"]

[paper]
title = "Grundbegriffe der Wahrscheinlichkeitsrechnung (Foundations of the Theory of Probability)"
authors = ["Andrey Kolmogorov"]
venue = "Springer, Ergebnisse der Mathematik und ihrer Grenzgebiete (1933); English translation: Chelsea Publishing, 1950"
year = 1933
arxiv = ""
doi = ""
url = ""

[viz]
primitive = "distribution"
[viz.params]
labels = ["sunny", "rainy", "cloudy", "snowy"]
probs = [0.5, 0.3, 0.15, 0.05]

[[cards]]
type = "fact"
front = "Whose 1933 monograph gave probability its modern axiomatic definition — non-negative weights summing to 1?"
back = "Andrey Kolmogorov, in Grundbegriffe der Wahrscheinlichkeitsrechnung (1933)."

[[cards]]
type = "formula"
front = "A probability distribution over outcomes $1, \\dots, n$ must satisfy: $p_i$ ▢ 0 for every $i$, and $\\sum_i p_i =$ ▢"
back = "$p_i \\geq 0$ for every $i$; $\\sum_i p_i = 1$"

[[cards]]
type = "shape"
front = "In the reference model, `probs = F.softmax(logits, dim=-1)` has shape `(B, V)`. What must be true of each row?"
back = "Each row (fixed batch index, all V entries) is non-negative and sums to exactly 1 — it's a valid probability distribution over the vocabulary."

[[cards]]
type = "code"
front = "Complete `is_distribution` so it checks whether a 1-D tensor is a valid probability distribution."
exercise = "is-distribution"
back = "Check both axioms: every entry non-negative, and the entries sum to 1 (within floating-point tolerance)."
+++

## Explain

A probability distribution is a set of weights, one per possible outcome, that satisfy exactly two rules: every weight is non-negative, and all the weights add up to 1. That's the whole definition — nothing here says where the weights come from or what the outcomes represent.

Those two rules earn the name "probability" its usual meaning: a weight of 0 means "never happens," a weight of 1 means "always happens," and everything in between is a share of certainty split across the possibilities. Because the weights sum to 1, they can be read as percentages: a weight of 0.3 means "30% of the time."

The definition says nothing about *computing* the weights — that's a separate problem for every situation. A weather forecast, a die roll, and a language model's next-word guess are all probability distributions over completely different sets of outcomes, produced by completely different processes, but every one of them has to obey the same two rules to count as valid.

In the reference model, a row of `probs` — the output of turning raw scores into weights (softmax, a later concept) — is exactly this: a tensor where every entry is non-negative and the entries in each row sum to 1. Checking that those two properties hold is a good way to sanity-check any code that's supposed to produce a distribution, whether or not you trust the computation that produced it.

It's also worth being precise about what "outcome" means here: the labels themselves (heads/tails, sunny/rainy, or a vocabulary word) aren't part of the math at all. The distribution only cares about how many outcomes there are and what weight each one gets — the labels are just how a human reads the result back.

## Math

For a finite set of $n$ outcomes with weights $p_1, \dots, p_n$, being a probability distribution means:

$$p_i \geq 0 \quad \text{for every } i, \qquad \sum_{i=1}^n p_i = 1$$

Both conditions matter independently. Weights that are all non-negative but sum to $1.3$ aren't a distribution — they overcount certainty. Weights that sum to $1$ but include a negative entry (say $p_1 = -0.1$) aren't a distribution either, even though the sum checks out — "negative confidence" isn't a meaningful outcome weight.

A convenient consequence: since every $p_i \leq \sum_j p_j = 1$ (nothing negative can be subtracted off to let another term exceed the total), every individual weight is also bounded above by 1. So $0 \leq p_i \leq 1$ for every outcome — the familiar "probabilities are between 0 and 1" statement falls directly out of the two axioms, rather than being a separate rule.

## Try it

```python
def is_distribution(p):
    values = p.tolist()
    return all(v >= 0 for v in values) and abs(sum(values) - 1.0) < 1e-5

samples = [torch.tensor([0.5, 0.3, 0.2]), torch.tensor([0.5, -0.5, 1.0]), F.softmax(torch.randn(5), dim=-1)]
for p in samples:
    print(p.tolist(), "-> valid distribution:", is_distribution(p))
```

## Exercises

### is-distribution
Check whether a 1-D tensor of weights is a valid probability distribution: every entry non-negative, and the entries sum to 1.

```python
def is_distribution(p):
    ...  # return True or False
```
```python solution
def is_distribution(p):
    values = p.tolist()
    nonneg = all(v >= 0 for v in values)
    total = sum(values)
    return nonneg and abs(total - 1.0) < 1e-5
```
```python test
valid = torch.tensor([0.5, 0.3, 0.2])
assert is_distribution(valid) is True

too_big = torch.tensor([0.5, 0.3, 0.3])  # sums to 1.1
assert is_distribution(too_big) is False

has_negative = torch.tensor([0.5, -0.5, 1.0])  # sums to 1.0, but a negative entry
assert is_distribution(has_negative) is False

# Edge case: an empty tensor sums to 0, not 1 — not a valid distribution.
assert is_distribution(torch.tensor([])) is False
```
