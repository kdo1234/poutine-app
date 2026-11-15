+++
slug = "critical-batch-size"
tier = "core"
review = "draft"
code = ["critical-batch-size"]

why = "It decides how many chips a training run can usefully keep busy at once, and when more just burn money."
key_points = ["Below the critical batch size, doubling the batch nearly halves the steps", "Above it, steps barely fall and the extra examples are wasted", "It grows as the loss falls, so labs ramp the batch up"]

[pretest]
question = "You double the batch size. Does training now need half as many steps to reach the same loss?"
answer = "Only below the critical batch size; far above it, barely fewer."

[mistake]
wrong = "A bigger batch always trains faster, so use the biggest batch that fits."
right = "Past the critical batch size, doubling the batch barely cuts the steps, and you process far more examples for the same loss."

[paper]
title = "An Empirical Model of Large-Batch Training"
authors = ["Sam McCandlish", "Jared Kaplan", "Dario Amodei", "OpenAI Dota Team"]
venue = "arXiv preprint"
year = 2018
arxiv = "1812.06162"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "batch size, 10^x examples (critical batch size 1,000)", y = "times the minimum needed" }
series = [
  { label = "steps needed ÷ fewest possible", x = [2.0, 2.25, 2.5, 2.75, 3.0, 3.25, 3.5, 3.75, 4.0], y = [11.0, 6.62, 4.16, 2.78, 2.0, 1.56, 1.32, 1.18, 1.1] },
  { label = "examples needed ÷ fewest possible", x = [2.0, 2.25, 2.5, 2.75, 3.0, 3.25, 3.5, 3.75, 4.0], y = [1.1, 1.18, 1.32, 1.56, 2.0, 2.78, 4.16, 6.62, 11.0] },
]
points = [
  { x = 3.0, y = 2.0, label = "critical batch size: twice the fewest steps and twice the fewest examples" },
]

[[cards]]
id = "predict-critical-batch-size-1"
type = "predict"
front = "Critical batch size 1,000; the fewest possible steps is 10,000. How many steps at batch size 1,000?"
back = "20,000: twice the fewest, and twice the fewest examples too."

[[cards]]
id = "why-critical-batch-size-grow"
type = "why"
front = "Why does the critical batch size grow as training goes on?"
back = "The average gradient shrinks while examples keep disagreeing, so batches must grow to average it."

[[cards]]
id = "code-write-noise-scale-grads"
type = "code"
front = "Write `noise_scale(grads)`: per-example gradients in, the simple gradient noise scale out."
back = "Variance per parameter across examples, summed, divided by the average gradient's sum of squares."
exercise = "noise-scale"

[[explainers]]
title = "Revisiting critical batch size for large-batch OLMo pretraining"
by = "Will Merrill (Ai2)"
url = "https://allenai.org/blog/critical-batch-size"
kind = "article"
note = "Measures the critical batch size directly during training, questions the noise scale, and ramps the batch up."
+++

## In one sentence
The critical batch size is where bigger batches stop cutting training steps and start wasting compute.

## Picture it
Polling people to guess the beans in a jar: 10 guesses beat 1 by a lot; 10,000 beat 1,000 by almost nothing. Breaks down where: the useful poll size grows as training goes on.

## How it works
$$\left(\frac{S}{S_{\min}} - 1\right)\left(\frac{E}{E_{\min}} - 1\right) = 1$$
In words: a run needs S steps and E examples to reach a target loss; the minimums are the fewest possible. Tiny batches waste steps, huge ones examples. The critical batch size, $E_{\min} / S_{\min}$, costs twice both minimums. Below it, doubling the batch nearly halves the steps; above it, it barely helps.

The gradient noise scale estimates it: how much single examples' gradients disagree, over the average gradient's size squared. As the loss falls, the average shrinks but the disagreement doesn't, so it grows, often tenfold. So labs ramp the batch up: GPT-3's grew from 32 thousand tokens to millions.

## Worked example
Say the critical batch size is 1,000, with at least 10,000 steps and 10 million examples.
Batch 100: 10,000 × (1 + 1,000/100) = 110,000 steps, 11 million examples. Batch 200: 60,000 steps, nearly half.
Batch 1,000: 20,000 steps and 20 million examples, twice both minimums: (2 − 1) × (2 − 1) = 1.
Batch 10,000: ten times bigger, yet 11,000 steps (45% fewer) for 110 million examples (5.5 times more).
The toy line fit's noise scale: 1.1 at the start, 4.9 at 90% of the way to the best fit, 416 at 99%.
GPT-3 ramped its batch from 32 thousand to 3.2 million tokens (100 times) over its first 4–12 billion tokens.
```python check
import scaling_training as st
S = lambda b: st.steps_needed(b, 10_000, 1000)
E = lambda b: st.examples_needed(b, 10_000_000, 1000)
assert (S(100), E(100)) == (110_000, 11_000_000) and S(200) == 60_000 and S(200) / S(100) < 0.55
assert (S(1000), E(1000)) == (20_000, 20_000_000) and st.tradeoff(S(1000), 10_000, E(1000), 10_000_000) == 1
assert (S(10_000), E(10_000)) == (11_000, 110_000_000)
assert round(1 - S(10_000) / S(1000), 2) == 0.45 and E(10_000) / E(1000) == 5.5
assert all(abs(st.tradeoff(S(b), 10_000, E(b), 10_000_000) - 1) < 1e-9 for b in (100, 200, 10_000))
X, y = st.toy_data()
ns = [st.noise_scale(st.per_example_grads(w, X, y)) for w in st.path_to_fit(X, y, (0.0, 0.9, 0.99))]
assert [round(ns[0], 1), round(ns[1], 1), round(ns[2])] == [1.1, 4.9, 416]
assert st.GPT3_BATCH_START == 32_000 and st.GPT3_BATCH_FULL == 3_200_000 and st.GPT3_BATCH_FULL / st.GPT3_BATCH_START == 100
assert st.GPT3_RAMP_TOKENS == (4e9, 12e9)
for x, s_y, e_y in [(2.0, 11.0, 1.1), (2.5, 4.16, 1.32), (3.0, 2.0, 2.0), (3.5, 1.32, 4.16), (4.0, 1.1, 11.0)]:   # the chart
    assert round(st.steps_needed(10 ** x, 1, 1000), 2) == s_y and round(st.examples_needed(10 ** x, 1, 1000), 2) == e_y
```

## The name
- **critical**: the turning point; nothing breaks there.
- **noise scale**: a batch size, in examples: about where a batch's gradient stops being mostly noise.
- **batch-size warmup**: growing the batch during training.

## Try it
```python
import scaling_training as st
for B in [100, 200, 1000, 5000, 10000]:     # critical batch size 1,000
    S, E = st.steps_needed(B, 10_000, 1000), st.examples_needed(B, 10_000_000, 1000)
    print(f"batch {B:>6}: {S:>8,.0f} steps, {E / 1e6:>6.1f} million examples")
X, y = st.toy_data()                        # a line fit on 8 points
for w in st.path_to_fit(X, y):              # from w = 0 toward the best fit
    grads = st.per_example_grads(w, X, y)   # (8, 2): one gradient per example
    print(f"loss {st.loss(w, X, y):.3f}   noise scale {st.noise_scale(grads):.1f}")
# Change: the critical batch size to 100. Predict the steps at batch 1,000.
```

## Break it
- Measure the noise scale exactly at the best fit: predict what dividing by an average gradient of zero gives.

## Exercises
### noise-scale
Write `noise_scale(grads)`: `grads` is an `(N, P)` tensor, one gradient per example. Take the average gradient `G` over the `N` examples. For each parameter, take the variance across examples (dividing by `N`), and add those up. Return that sum divided by the sum of `G`'s squared entries, as a Python float.

```python
def noise_scale(grads):
    ...
```
```python solution
def noise_scale(grads):
    G = grads.mean(dim=0)
    spread = ((grads - G) ** 2).mean(dim=0).sum()
    return (spread / (G ** 2).sum()).item()
```
```python test
g = torch.tensor([[3.0, 0.0], [1.0, 2.0]])     # G = [2, 1]; variances 1 and 1
assert abs(noise_scale(g) - 2 / 5) < 1e-6
agree = torch.tensor([[1.0, 2.0], [1.0, 2.0], [1.0, 2.0]])
assert abs(noise_scale(agree)) < 1e-9, "examples that agree: no noise"
noisy = torch.tensor([[5.0, 0.0], [-3.0, 0.0]])  # G = [1, 0], variance 16
assert abs(noise_scale(noisy) - 16.0) < 1e-5, "variance divides by N, not N - 1"
```
