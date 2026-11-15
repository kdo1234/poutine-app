+++
slug = "bradley-terry"
review = "draft"
name = "Named for Ralph Bradley and Milton Terry, who modeled paired comparisons ('which of these two do you prefer?') by giving every item a single latent strength score and letting the win probability depend only on the difference between two items' scores. It's the standard way to turn a scalar 'goodness' number into a predicted preference between exactly two things — and, in this course, the equation that turns a reward model's raw scores into 'how likely is a human to prefer completion A over completion B?'"
code = ["bradley-terry"]

[paper]
title = "Rank Analysis of Incomplete Block Designs: I. The Method of Paired Comparisons"
authors = ["Ralph A. Bradley", "Milton E. Terry"]
venue = "Biometrika, vol. 39, 1952"
year = 1952
arxiv = ""
doi = "10.2307/2334029"
url = ""

[viz]
primitive = "distribution"
[viz.params]
labels = ["chosen", "rejected"]
logits = [1.2, 0.3]

[[cards]]
type = "fact"
front = "Who introduced the model that converts a pair of scores into a win probability, and when?"
back = "Ralph Bradley and Milton Terry, in 1952, for ranking items from paired comparisons."

[[cards]]
type = "name"
front = "Why call it \"Bradley-Terry\" instead of just \"sigmoid of a difference\"?"
back = "Same formula, different framing. Bradley-Terry is the *model*: it assumes every item has one latent strength score, and the probability one beats another depends only on the difference between the two strengths. Sigmoid is the tool that implements that assumption."

[[cards]]
type = "formula"
front = "P(a preferred over b) = ▢, in terms of rewards $r_a$, $r_b$"
back = "$\\sigma(r_a - r_b) = \\dfrac{1}{1+e^{-(r_a-r_b)}}$"

[[cards]]
type = "formula"
front = "Given a (chosen, rejected) pair, the Bradley-Terry negative log-likelihood loss is: ▢"
back = "$-\\log \\sigma(r_{\\text{chosen}} - r_{\\text{rejected}})$, averaged over a batch of pairs."

[[cards]]
type = "predict"
front = "If you add the constant 100 to both $r_a$ and $r_b$, what happens to P(a preferred over b)?"
back = "Nothing: $(r_a+100)-(r_b+100) = r_a-r_b$. Sigmoid of a difference depends only on the difference, never on the rewards' absolute scale or offset."

[[cards]]
type = "code"
front = "Implement the Bradley-Terry win probability and its training loss."
exercise = "bradley-terry-loss"
back = "P(chosen wins) = sigmoid(r_chosen - r_rejected); loss = -log of that probability, averaged over the batch. Minimizing it pushes chosen rewards above rejected ones."
+++

## Explain

You already know sigmoid squashes a real number into (0, 1) and equals two-outcome softmax applied to a score difference. Bradley-Terry is that same equation wearing a specific hat: given two items, each with some real-valued "strength" or reward score $r$, the probability that a human prefers item $a$ over item $b$ is $\sigma(r_a - r_b)$.

This matters because it's how preference data actually gets collected. Asking a person "rate this completion from 0 to 10" is noisy and hard to calibrate across raters. Asking "which of these two completions is better?" is much easier to answer consistently — and Bradley-Terry is the equation that connects those easy A-vs-B judgments back to an underlying numeric reward score, which is what a network can be trained to predict.

Two consequences fall straight out of the formula. First, only the *difference* $r_a - r_b$ matters — adding the same constant to every reward changes nothing (proof below), so a reward score by itself means nothing; only comparisons between two rewards mean anything. Second, because $\sigma(-x) = 1-\sigma(x)$ (previous concept), $P(b \text{ preferred over } a) = 1 - P(a \text{ preferred over } b)$ automatically — the two probabilities always add to 1, exactly matching "exactly one of the two was preferred."

Training uses this the same way logistic regression does: given a dataset of (chosen, rejected) pairs from real human choices, maximize the probability the model assigns to the choices actually observed. That's equivalent to minimizing the negative log-likelihood, $-\log\sigma(r_{\text{chosen}}-r_{\text{rejected}})$ — a loss that shrinks toward 0 exactly when the chosen item's predicted reward is comfortably higher than the rejected one's. You'll plug rewards from an actual trained network into this same formula next.

## Math

**Definition.** Given real-valued rewards $r_a, r_b$ for two items (from any source — a hand-picked score, or a neural network's output), the probability that $a$ is preferred over $b$ ("$a \succ b$") is:

$$P(a \succ b) = \sigma(r_a - r_b) = \frac{1}{1+e^{-(r_a-r_b)}}$$

**A valid probability model.** Since $\sigma(x) \in (0,1)$ for every real $x$ (previous concept), $P(a\succ b) \in (0,1)$ for every pair of rewards. By sigmoid's symmetry identity:

$$P(b \succ a) = \sigma(r_b - r_a) = \sigma(-(r_a-r_b)) = 1 - \sigma(r_a-r_b) = 1 - P(a\succ b)$$

so the two probabilities always sum to exactly 1 — consistent with "exactly one of $a, b$ is preferred."

**Shift invariance.** For any constant $c$, $(r_a+c) - (r_b+c) = r_a - r_b$, so $P(a\succ b)$ is completely unchanged by adding $c$ to both rewards. A reward score is only ever meaningful relative to another reward score, never in absolute terms — the same shift-invariance you saw for raw scores going into softmax, here inherited through the subtraction.

**Loss: maximum likelihood.** Given $N$ labeled pairs (chosen$^{(i)}$, rejected$^{(i)}$) from real human judgments, the reward function that makes the *observed* choices most likely is found by minimizing the negative log-likelihood, averaged over the pairs:

$$\mathcal{L} = -\frac{1}{N}\sum_{i=1}^N \log \sigma\!\left(r_{\text{chosen}}^{(i)} - r_{\text{rejected}}^{(i)}\right)$$

Minimizing $\mathcal{L}$ increases $r_{\text{chosen}}-r_{\text{rejected}}$ on average across the dataset — numerically, "prefer the chosen completion" means exactly "push its reward above the rejected one's."

**Shapes.** `reward_chosen` and `reward_rejected` are each shape `(N,)` — one scalar reward per pair in a batch of $N$ examples. `bradley_terry_loss` reduces this to a single scalar: the mean loss over the batch.

## Try it

```python
import preference as pref

for ra, rb in [(2.0, 0.5), (2.0, 1.9), (2.0, -3.0)]:
    p = pref.bradley_terry_prob(torch.tensor(ra), torch.tensor(rb))
    print(f"r_a={ra:+.1f}, r_b={rb:+.1f} -> P(a preferred) = {p.item():.3f}")

loss = pref.bradley_terry_loss(torch.tensor([2.0, 2.0]), torch.tensor([0.5, -3.0]))
print("Bradley-Terry loss on these pairs:", loss.item())

shifted = pref.bradley_terry_prob(torch.tensor(105.0), torch.tensor(103.5))
print("shift invariant (+100 to both rewards):", torch.allclose(pref.bradley_terry_prob(torch.tensor(5.0), torch.tensor(3.5)), shifted))
```

## Exercises

### bradley-terry-loss
Implement the Bradley-Terry preference probability and its training loss.

```python
def bradley_terry_prob(reward_a, reward_b):
    ...  # P(a preferred over b)

def bradley_terry_loss(reward_chosen, reward_rejected):
    ...  # mean negative log-likelihood of the observed choices
```
```python solution
def bradley_terry_prob(reward_a, reward_b):
    return torch.sigmoid(reward_a - reward_b)

def bradley_terry_loss(reward_chosen, reward_rejected):
    return -torch.log(bradley_terry_prob(reward_chosen, reward_rejected)).mean()
```
```python test
# Equal rewards: a coin flip, and the loss is exactly ln(2).
ra, rb = torch.tensor([1.0, 1.0]), torch.tensor([1.0, 1.0])
assert torch.allclose(bradley_terry_prob(ra, rb), torch.tensor([0.5, 0.5]), atol=1e-5)
tied_loss = bradley_terry_loss(ra, rb)
assert torch.allclose(tied_loss, torch.tensor(0.6931), atol=1e-3)

# Shift invariance: adding the same constant to both rewards changes the probability not at all.
p1 = bradley_terry_prob(torch.tensor([2.0]), torch.tensor([0.5]))
p2 = bradley_terry_prob(torch.tensor([102.0]), torch.tensor([100.5]))
assert torch.allclose(p1, p2, atol=1e-5)

# Edge case: a strongly-correct pair (chosen reward far above rejected) has loss near 0,
# not NaN or Inf, even though sigma(20) rounds to within float precision of exactly 1.
strong_loss = bradley_terry_loss(torch.tensor([10.0]), torch.tensor([-10.0]))
assert strong_loss.item() < 1e-3
assert not torch.isnan(strong_loss) and not torch.isinf(strong_loss)
```
