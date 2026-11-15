+++
slug = "expectation"
review = "draft"
name = "Expected value is the probability-weighted average of a random quantity: multiply every possible outcome by how likely it is, and add the results up. Every algorithm in the rest of this step tries to maximize one particular expected value — E[reward], the average reward the model's own samples would earn — even though nothing can sum over every possible sample, only estimate it from a batch."
roots = "The Fermat-Pascal correspondence of 1654, on the 'problem of points' (how to split a stake in an interrupted game), already computed weighted averages over outcomes in essence -- three years before Huygens' treatise gave the idea its first formal, general write-up."
code = ["expectation"]

[paper]
title = "De Ratiociniis in Ludo Aleae"
authors = ["Christiaan Huygens"]
venue = "Appendix to Frans van Schooten's Exercitationum Mathematicarum (Latin translation)"    # VERIFY: exact original venue/edition details not confirmed from a primary source here; the original Dutch tract predates this 1657 Latin translation.
year = 1657
arxiv = ""
doi = ""
url = ""

[viz]
primitive = "distribution"
[viz.params]
labels = ["no target word", "target word (\" my\")"]
probs = [0.9, 0.1]

[[cards]]
type = "fact"
front = "Who gave expected value its first formal treatment, and when?"
back = "Christiaan Huygens, in a 1657 treatise on reasoning in games of chance. The Fermat-Pascal letters of 1654 on the 'problem of points' already used the same weighted-average idea three years earlier, without writing it up as a general theory."

[[cards]]
type = "name"
front = "If you flip a fair coin for $1 vs $0, E[payout] = $0.50 -- an amount you can never actually win on one flip. Why call it 'expected' value at all?"
back = "It's not a prediction of any single outcome -- it's the long-run average you'd see if you repeated the random draw many times, each outcome weighted by how often it occurs. One flip either pays $0 or $1; a million flips average very close to $0.50."

[[cards]]
type = "formula"
front = "For a random variable $X$ taking values $x_1, \\ldots, x_n$ with probabilities $p_1, \\ldots, p_n$: $E[X] = ▢$"
back = "$\\sum_i p_i x_i$ -- each outcome's value, weighted by its own probability."

[[cards]]
type = "shape"
front = "`probs` and `values` are both `(n,)`: one probability and one payoff per outcome. What shape is `(probs * values).sum()`?"
back = "A scalar (0-d tensor). Elementwise multiply keeps shape `(n,)`; summing over that single dimension collapses it to one number -- there's no batch dimension here, just one distribution."

[[cards]]
type = "predict"
front = "RL can't sum over every possible completion the model could sample -- there are far too many. What does it do instead, and what happens to the result as the sample count grows?"
back = "It samples a batch of completions and averages their rewards -- a Monte Carlo estimate of E[reward]. As the number of samples grows, that average converges to the true expected value (the law of large numbers); with only a handful of samples it's noisy, which is exactly why the next concept trains on batches, not single samples."

[[cards]]
type = "code"
front = "Implement `expected_value(probs, values)`: the probability-weighted average of a finite set of outcomes."
exercise = "expected-value"
back = "`(probs * values).sum()` -- multiply elementwise, then sum. Same formula as $\\sum_i p_i x_i$, one tensor op each."
+++

## Explain

Every method in the rest of this step is trying to push up one specific number: the expected reward of the model's own samples, $E[\text{reward}]$. Expected value is the general idea behind that: given a set of possible outcomes and how likely each one is, it's the probability-weighted average of whatever quantity you care about.

Concretely, take a fair six-sided die, values $1$ through $6$, each with probability $1/6$. Its expected value is $\frac{1}{6}(1+2+3+4+5+6) = 3.5$ -- not a number the die can ever actually show, but the average you'd see rolling it many times. The die's outcomes were also its values; that's not required. The reward setup coming up next uses a simpler distribution: did the model's sampled completion contain the target word or not? That's a two-outcome distribution -- probability $0.9$ of reward $0$, probability $0.1$ of reward $1$ (the base model's roughly-1-in-10 hit rate) -- and its expected value is $0.9 \times 0 + 0.1 \times 1 = 0.1$. Training tries to raise exactly this number.

There's a catch specific to this setting: computing $E[\text{reward}]$ exactly would mean summing over every possible completion the model could generate -- astronomically many, for even a short sequence. Nothing can do that sum directly. What every algorithm from here on does instead is **estimate** it: sample a batch of completions from the model, compute each one's reward, and average. That average is a Monte Carlo estimate of the true expectation -- noisy with a small batch, but it converges to the real $E[\text{reward}]$ as the batch grows, by the law of large numbers. You already have every piece needed for this: `categorical-sampling` draws the completions, and this concept's formula scores them.

## Math

**Definition.** For a discrete random variable $X$ taking values $x_1, \ldots, x_n$ with probabilities $p_1, \ldots, p_n$ (so $p_i \geq 0$, $\sum_i p_i = 1$):

$$E[X] = \sum_{i=1}^n p_i \, x_i$$

**Worked example (reward).** Two outcomes: reward $0$ with probability $0.9$, reward $1$ with probability $0.1$.

$$E[\text{reward}] = 0.9 \times 0 + 0.1 \times 1 = 0.1$$

**Monte Carlo estimate.** Given $n$ independent samples $y_1, \ldots, y_n$ drawn from the same distribution (here: $n$ sampled completions, each scored $0$ or $1$), the sample average

$$\hat{E} = \frac{1}{n}\sum_{i=1}^n y_i$$

is itself a random quantity, but $E[\hat{E}] = E[X]$ (it's correct "on average"), and its spread around $E[X]$ shrinks as $n$ grows -- averaging more samples always gets you closer to the true expectation, never systematically further away.

**Shapes.** `probs: (n,)` and `values: (n,)`, one entry per outcome. `(probs * values)` broadcasts elementwise to `(n,)`; `.sum(dim=-1)` (or the equivalent `.sum()` on a 1-D tensor) reduces it to a single scalar (0-d tensor) -- the expected value has no shape of its own, since it's already an average over every outcome.

## Try it

```python
# Same two-outcome reward distribution as the worked example above.
import preference as pref
probs = torch.tensor([0.9, 0.1])
values = torch.tensor([0.0, 1.0])
exact = pref.expected_value(probs, values).item()
print("exact E[reward] =", exact)
for n in (10, 100, 1000, 10000):
    est = pref.monte_carlo_estimate(probs, values, n)
    print(f"  n={n:>5d} estimate={est:.3f}  error={abs(est - exact):.3f}")
```

## Exercises

### expected-value
Implement `expected_value(probs, values)`: the probability-weighted average of a finite set of outcomes.

```python
def expected_value(probs, values):
    ...  # your code
```
```python solution
def expected_value(probs, values):
    return (probs * values).sum()
```
```python test
# Fair six-sided die.
probs = torch.full((6,), 1.0 / 6.0)
values = torch.tensor([1.0, 2.0, 3.0, 4.0, 5.0, 6.0])
assert torch.allclose(expected_value(probs, values), torch.tensor(3.5), atol=1e-5)

# The reward example: P(reward=0)=0.9, P(reward=1)=0.1.
reward_probs = torch.tensor([0.9, 0.1])
reward_values = torch.tensor([0.0, 1.0])
assert torch.allclose(expected_value(reward_probs, reward_values), torch.tensor(0.1), atol=1e-5)

# Edge case: a one-hot (deterministic) distribution just returns that one value exactly,
# no matter what the other (zero-probability) values are.
certain_probs = torch.tensor([0.0, 1.0, 0.0])
certain_values = torch.tensor([100.0, 7.0, -50.0])
assert torch.allclose(expected_value(certain_probs, certain_values), torch.tensor(7.0), atol=1e-5)
```
