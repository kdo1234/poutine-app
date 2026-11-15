+++
slug = "kl-divergence"
review = "draft"
name = "KL divergence measures how different one probability distribution is from another, in the same nats used by entropy and cross-entropy -- in fact it's just their difference: KL(p||q) = cross-entropy(p,q) - entropy(p), the 'extra' surprise from using q's log-probabilities to score outcomes that actually came from p. It's called a divergence, not a distance, because it isn't symmetric: KL(p||q) != KL(q||p) in general."
roots = "The same 1951 paper that gives cross-entropy loss its citation: Kullback and Leibler called this exact quantity 'the mean information for discrimination', generalizing Shannon's single-distribution entropy to a comparison between two."
code = ["kl-divergence"]

[paper]
title = "On Information and Sufficiency"
authors = ["Solomon Kullback", "Richard A. Leibler"]
venue = "Annals of Mathematical Statistics, vol. 22, no. 1"
year = 1951
arxiv = ""
doi = "10.1214/aoms/1177729694"
url = ""

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "KL(p || 0.5)", x = [0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95], y = [0.4946, 0.3681, 0.1927, 0.0823, 0.0201, 0.0, 0.0201, 0.0823, 0.1927, 0.3681, 0.4946] },
  { label = "KL(0.5 || p)", x = [0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95], y = [0.8304, 0.5108, 0.2231, 0.0872, 0.0204, 0.0, 0.0204, 0.0872, 0.2231, 0.5108, 0.8304] },
]

[[cards]]
type = "fact"
front = "Who introduced KL divergence, and in what paper?"
back = "Solomon Kullback and Richard Leibler, in a 1951 paper -- the same one that gives cross-entropy loss its citation, since KL divergence and cross-entropy are two views of the same underlying quantity."

[[cards]]
type = "name"
front = "Why is it a \"divergence\" and not a \"distance\"?"
back = "A distance has to be symmetric (distance(a,b) = distance(b,a)) and satisfy the triangle inequality. KL divergence is neither: KL(p||q) generally does not equal KL(q||p), as the two curves above show for the exact same pair of distributions."

[[cards]]
type = "formula"
front = "For distributions $p$ and $q$ over the same outcomes: $\\mathrm{KL}(p \\Vert q) = ▢$"
back = "$\\sum_i p_i \\big(\\log p_i - \\log q_i\\big)$ -- p-weighted, since it measures surprise for outcomes as they actually occur under $p$."

[[cards]]
type = "shape"
front = "`logp` and `logq` both have shape `(B, L, V)` -- log-probabilities over a vocabulary of size `V`, for `B` sequences of `L` positions each. What shape does `kl_divergence(logp, logq)` return?"
back = "`(B, L)` -- the sum over the vocabulary axis (`dim=-1`) collapses `V`, leaving one KL value per position, per sequence, exactly like `cross_entropy(..., reduction=\"none\")` leaves one loss per position."

[[cards]]
type = "predict"
front = "Can `kl_divergence(logp, logq)` ever come out negative? What has to be true for it to be exactly 0?"
back = "Never negative -- KL divergence is always $\\geq 0$ (Gibbs' inequality), and it equals exactly 0 only when $p$ and $q$ are the identical distribution. This is also why $\\mathrm{KL}(p\\Vert q) = \\text{cross-entropy}(p,q) - H(p) \\geq 0$: cross-entropy can never score $p$'s own outcomes better than $p$'s own entropy already does."

[[cards]]
type = "code"
front = "Implement `kl_divergence(logp, logq)` given log-probabilities over the last dimension."
exercise = "kl-divergence"
back = "`(logp.exp() * (logp - logq)).sum(dim=-1)` -- convert back to probabilities just to weight the sum, but keep everything else in log-space."
+++

## Explain

Cross-entropy loss scores how well a model's predicted distribution $q$ matches the single correct outcome. KL divergence asks a related but broader question: given the *full* true distribution $p$ (not just one correct answer) and a model's distribution $q$, how much does using $q$'s log-probabilities cost you, compared to using $p$'s own?

The formula makes this precise: $\mathrm{KL}(p \Vert q) = \sum_i p_i(\log p_i - \log q_i)$. Regroup the two sums and you get $\mathrm{KL}(p\Vert q) = \big(-\sum_i p_i \log q_i\big) - \big(-\sum_i p_i \log p_i\big) = \text{cross-entropy}(p,q) - H(p)$: cross-entropy minus entropy. Entropy is the *best possible* average surprise for outcomes drawn from $p$ -- the minimum any distribution could achieve, achieved by $p$ itself. Cross-entropy, using $q$ instead of $p$'s own log-probabilities, can only do as well or worse. KL divergence is exactly that gap: the *extra*, avoidable surprise from using the wrong distribution to score $p$'s outcomes.

That framing also explains why it's a **divergence**, not a distance: it's not symmetric. $\mathrm{KL}(p\Vert q)$ asks "how surprised is $p$-flavored data, scored by $q$"; $\mathrm{KL}(q\Vert p)$ asks the reverse question, weighting by a completely different distribution, and there's no reason those two costs should match. The line chart above computes both directions for the same pair of distributions (one fixed at $0.5$, the other varying) -- the two curves are visibly different everywhere except where the distributions coincide, at $p=0.5$, where both are exactly 0.

Because KL divergence needs two full distributions rather than one correct answer, it shows up wherever you want to measure how far a whole distribution has drifted from another -- not "was this one answer right," but "how different are these two ways of assigning probability." One place that matters a lot, coming up next: keeping a model's behavior from drifting too far from a trusted reference model while it's being optimized for something else.

## Math

**Definition.** For distributions $p, q$ over the same outcomes (both $\geq 0$, summing to 1):

$$\mathrm{KL}(p \Vert q) = \sum_i p_i \log\frac{p_i}{q_i} = \sum_i p_i\big(\log p_i - \log q_i\big)$$

**Relation to cross-entropy and entropy.** Splitting the sum:

$$\mathrm{KL}(p\Vert q) = \underbrace{\Big(-\sum_i p_i \log q_i\Big)}_{\text{cross-entropy}(p,q)} - \underbrace{\Big(-\sum_i p_i \log p_i\Big)}_{H(p)}$$

**Worked example.** $p = (0.7, 0.2, 0.1)$, $q = (0.4, 0.4, 0.2)$:

$$\mathrm{KL}(p\Vert q) = 0.7\ln\tfrac{0.7}{0.4} + 0.2\ln\tfrac{0.2}{0.4} + 0.1\ln\tfrac{0.1}{0.2} \approx 0.1838$$

Swapping the roles, $\mathrm{KL}(q\Vert p) = 0.4\ln\tfrac{0.4}{0.7} + 0.4\ln\tfrac{0.4}{0.2} + 0.2\ln\tfrac{0.2}{0.1} \approx 0.1920$ -- close, but not equal, confirming the asymmetry directly.

**Non-negativity (Gibbs' inequality), sketch.** Using $\ln x \leq x - 1$ (equality only at $x=1$) with $x = q_i/p_i$:

$$-\mathrm{KL}(p\Vert q) = \sum_i p_i \ln\frac{q_i}{p_i} \leq \sum_i p_i\Big(\frac{q_i}{p_i} - 1\Big) = \sum_i q_i - \sum_i p_i = 1 - 1 = 0$$

so $\mathrm{KL}(p\Vert q) \geq 0$, with equality exactly when $q_i/p_i = 1$ everywhere, i.e. $p = q$.

**Shapes.** `logp, logq: (B, L, V)`, log-probabilities over a size-`V` vocabulary. `logp.exp() * (logp - logq)`: elementwise, `(B, L, V)`. `.sum(dim=-1)`: reduces the vocabulary axis, leaving `(B, L)` -- one KL value per token position, per sequence in the batch.

## Try it

```python
# Same p as the worked example; slide q's mass around to sweep both directions.
import preference as pref
p = torch.log(torch.tensor([[[0.7, 0.2, 0.1]]]))
for q2 in (0.6, 0.4, 0.2, 0.1):
    q = torch.log(torch.tensor([[[1 - q2 - 0.1, q2, 0.1]]]))
    print(f"q2={q2:.2f}  KL(p||q)={pref.kl_divergence(p, q).item():.4f}  "
          f"KL(q||p)={pref.kl_divergence(q, p).item():.4f}")
```

## Exercises

### kl-divergence
Implement `kl_divergence(logp, logq)`: KL(p||q) between two distributions given as log-probabilities over the last dimension.

```python
def kl_divergence(logp, logq):
    ...  # your code
```
```python solution
def kl_divergence(logp, logq):
    return (logp.exp() * (logp - logq)).sum(dim=-1)
```
```python test
p = torch.log(torch.tensor([[[0.7, 0.2, 0.1]]]))   # (B=1, L=1, V=3)
q = torch.log(torch.tensor([[[0.4, 0.4, 0.2]]]))

kl_pq = kl_divergence(p, q)
kl_qp = kl_divergence(q, p)
assert kl_pq.shape == (1, 1)
assert torch.allclose(kl_pq, torch.tensor([[0.1838]]), atol=1e-3)
assert torch.allclose(kl_qp, torch.tensor([[0.1920]]), atol=1e-3)

# Asymmetry: the two directions give different numbers for the same pair of distributions.
assert not torch.allclose(kl_pq, kl_qp)

# Edge case: KL of a distribution with itself is exactly 0.
assert torch.allclose(kl_divergence(p, p), torch.tensor([[0.0]]), atol=1e-6)
```
