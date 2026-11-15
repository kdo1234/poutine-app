+++
slug = "perplexity"
review = "draft"
name = "Perplexity is cross-entropy loss translated back out of log-space: exp(loss). Where loss is an abstract number in nats, perplexity reads as 'the model is about as unsure as picking uniformly among this many tokens' -- a count you can compare against the vocabulary size."
roots = "Perplexity originates in speech recognition, where researchers wanted a single number to compare how hard different language models found the same task, before it became the standard way to report language-model quality more broadly."
code = ["perplexity"]

[paper]
title = "Perplexity—a measure of the difficulty of speech recognition tasks"
authors = ["Fred Jelinek", "Robert L. Mercer", "Lalit R. Bahl", "James K. Baker"]
venue = "Journal of the Acoustical Society of America, vol. 62, S1, p. S63"
year = 1977
arxiv = ""
doi = "10.1121/1.2016299"
url = ""

[viz]
primitive = "line"
[viz.params]
fn = "exp"
xRange = [0, 7]

[[cards]]
type = "fact"
front = "Which field did perplexity come from, and roughly when?"
back = "Speech recognition, in 1977 (Jelinek, Mercer, Bahl, and Baker) — a single number to compare how hard different language models found the same recognition task."

[[cards]]
type = "name"
front = "Why report exp(loss) instead of just the loss itself?"
back = "Loss (in nats) doesn't have an intuitive scale -- \"2.9\" isn't obviously good or bad. exp(loss) undoes the log, giving \"the model is as unsure as choosing uniformly among this many tokens\" -- a count anyone can compare to the vocabulary size."

[[cards]]
type = "formula"
front = "perplexity(loss) = ▢, and equivalently, in terms of the per-token probabilities $p_1, \\dots, p_N$ the model assigned: perplexity $= ▢$"
back = "$e^{\\text{loss}}$. Equivalently, the geometric mean of $1/p_i$: $\\left(\\prod_i 1/p_i\\right)^{1/N}$ -- both come from the same identity, worked out in Math."

[[cards]]
type = "predict"
front = "Predict: what happens to perplexity as loss -> 0? What is perplexity right at initialization, for this bundled model (vocab_size = 512)?"
back = "As loss -> 0, perplexity -> e^0 = 1 -- a perfectly confident model is \"as unsure as choosing among 1 token\", i.e. not unsure at all. At initialization, loss ~ ln(512) ~ 6.238, so perplexity ~ e^6.238 ~ 512 -- as unsure as a uniform guess over the whole vocabulary."

[[cards]]
type = "code"
front = "Complete `perplexity(loss)`, matching the reference model's definition."
exercise = "perplexity-from-loss"
back = "`math.exp(loss)` -- perplexity just undoes the natural log that cross-entropy loss applied."
+++

## Explain

Cross-entropy loss is a perfectly good number for training (smaller is better, and it's differentiable), but it's a hard number to build intuition around. Is a loss of 2.9 good? It depends entirely on the vocabulary size and the task -- there's no fixed scale. Perplexity fixes that by undoing the logarithm: `perplexity = exp(loss)`. Since loss is an average of $-\ln(p_i)$ terms, exponentiating it converts the number back out of "log-space" into something with a direct, human-sized meaning.

That meaning is exactly what the reference model's comment says: perplexity tells you how many roughly-equally-likely choices the model is effectively choosing among. A model with perplexity 1 is completely certain every time -- no other option ever looked plausible. A model with perplexity equal to the vocabulary size is no better than picking a token uniformly at random; it's learned nothing about which tokens are more likely than others. Every real trained model lands somewhere between those two extremes, and perplexity tells you exactly where, in units anyone can picture: "about as unsure as choosing among 19 options," rather than "loss 2.94."

That's not a made-up example. The bundled model's `config.json` reports `final_val_perplexity: 18.83`, computed from its final validation loss of `2.9354` via `exp(2.9354) ~ 18.83`. Compare that to its very first perplexity, right after initialization: loss started at `~ ln(512) ~ 6.238` (cross-entropy-loss's fact about untrained models), so perplexity started at `exp(6.238) ~ 512` -- the full vocabulary size, exactly as uncertain as a coin flip generalizes to 512 equally-likely outcomes. Training took the model from "as confused as a uniform guess over all 512 tokens" down to "as confused as choosing among about 19."

Because `exp` is strictly increasing, perplexity and loss always agree on which model is better -- a lower loss always means a lower perplexity, so nothing about comparing models is lost by reporting one instead of the other; perplexity is purely a friendlier way to read the same number, and you'll see both reported side by side once training and validation loss are on the table.

## Math

**Definition.** Given average cross-entropy loss $\ell$ (in nats, using $\ln$):

$$\text{PP} = e^{\ell}$$

**Geometric-mean form.** Writing $\ell = -\frac{1}{N}\sum_{i=1}^N \ln(p_i)$ for per-token probabilities $p_1, \dots, p_N$ assigned to what actually happened:

$$\text{PP} = e^{\ell} = \exp\left(-\frac{1}{N}\sum_{i=1}^N \ln(p_i)\right) = \prod_{i=1}^N e^{-\frac{1}{N}\ln(p_i)} = \prod_{i=1}^N p_i^{-1/N} = \left(\prod_{i=1}^N \frac{1}{p_i}\right)^{1/N}$$

using the exponential's product rule to split the sum in the exponent into a product, then the power rule $e^{c \ln x} = x^c$. So perplexity is exactly the **geometric mean of $1/p_i$** across every prediction -- an average, in the multiplicative sense, of "how many options this single prediction was as uncertain as."

**Boundary.** As $\ell \to 0^+$ (every prediction nearly certain), $\text{PP} \to e^0 = 1$. As $\ell \to \ln(V)$ (predictions no better than uniform over $V$ outcomes), $\text{PP} \to V$ -- matching the reference code's comment that "a fresh model with V tokens has perplexity ~ V."

**Monotonicity.** Since $e^x$ is strictly increasing, $\text{PP}$ is a strictly increasing function of $\ell$: comparing perplexities always gives the same ranking as comparing losses directly.

## Try it

```python
import math
import lab

# Sweep from an untrained model's loss (~ln(512)) down toward a confident model's.
losses = [6.238, 4.0, 2.9354, 1.0, 0.1]
ppls = [math.exp(l) for l in losses]
for l, p in zip(losses, ppls):
    print(f"loss={l:>6} -> perplexity={p:8.2f}")
lab.plot(ppls, xs=losses, label="perplexity")
```

## Exercises

### perplexity-from-loss
Complete `perplexity(loss)`, matching the reference model's definition: perplexity undoes the natural log in cross-entropy loss.

```python
import math

def perplexity(loss):
    ...  # your code
```
```python solution
import math

def perplexity(loss):
    return math.exp(loss)
```
```python test
import math

# Boundary case: zero loss (perfect prediction) means perplexity 1 -- no uncertainty at all.
assert abs(perplexity(0.0) - 1.0) < 1e-9

# A loss of ln(512) (this model's untrained loss) gives perplexity ~ 512, the vocab size.
vocab_size = 512
loss_at_init = math.log(vocab_size)
assert abs(perplexity(loss_at_init) - vocab_size) < 1e-6

# The model's actual final validation loss and perplexity from config.json should match.
assert abs(perplexity(2.9354) - 18.83) < 0.01
```
