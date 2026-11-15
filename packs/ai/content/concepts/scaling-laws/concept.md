+++
slug = "scaling-laws"
tier = "core"
review = "checked"
code = ["scaling-laws"]

why = "They explain why models got so big, and what a bigger model or more text actually buys."
key_points = ["Loss falls smoothly and predictably as parameters and data grow", "Training costs about 6 × parameters × tokens operations", "For a fixed budget, grow both: about 20 tokens per parameter"]

[pretest]
question = "With ten times the compute, should you make the model ten times bigger, or split it between model and data?"
answer = "Split it: grow both, about 20 training tokens per parameter."

[mistake]
wrong = "Doubling a model's size halves its loss."
right = "Each doubling helps a bit less, and loss never drops below the floor E = 1.69: 100 times the compute took 2.18 only to 1.94."

[paper]
title = "Training Compute-Optimal Large Language Models"
authors = ["Jordan Hoffmann", "Sebastian Borgeaud", "Arthur Mensch", "et al."]
venue = "NeurIPS 2022"
year = 2022
arxiv = "2203.15556"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "0.1B parameters", x = [18, 18.5, 19, 19.5, 20, 20.5, 21, 21.5, 22, 22.5, 23, 23.5, 24], y = [3.54, 3.24, 3.03, 2.87, 2.76, 2.68, 2.62, 2.58, 2.55, 2.52, 2.51, 2.5, 2.49] },
  { label = "1B parameters", x = [18.5, 19, 19.5, 20, 20.5, 21, 21.5, 22, 22.5, 23, 23.5, 24], y = [3.53, 3.12, 2.82, 2.61, 2.45, 2.34, 2.26, 2.2, 2.16, 2.13, 2.1, 2.09] },
  { label = "10B parameters", x = [19.5, 20, 20.5, 21, 21.5, 22, 22.5, 23, 23.5, 24], y = [3.34, 2.93, 2.63, 2.42, 2.26, 2.15, 2.07, 2.01, 1.96, 1.93] },
  { label = "compute-optimal frontier: the best any size can do", x = [18, 18.5, 19, 19.5, 20, 20.5, 21, 21.5, 22, 22.5, 23, 23.5, 24], y = [3.54, 3.24, 2.99, 2.78, 2.6, 2.45, 2.33, 2.23, 2.14, 2.07, 2.01, 1.95, 1.91] },
]
points = [
  { x = 18.2, y = 3.41, label = "0.1B is best here" },
  { x = 20.41, y = 2.48, label = "1B is best here" },
  { x = 22.62, y = 2.05, label = "10B is best here" },
]
axes = { x = "training compute, 10^x operations", y = "predicted loss" }
yFromZero = false

[[cards]]
id = "predict-70-billion-parameter-model"
type = "predict"
front = "A 70-billion-parameter model is trained compute-optimally. About how many tokens does it see?"
back = "About 1.4 trillion: 20 tokens per parameter."

[[cards]]
id = "why-loss-keep-falling-models"
type = "why"
front = "Why does loss keep falling as models grow, but never reach zero?"
back = "Each doubling helps less, and text has irreducible unpredictability, the floor E."

[[cards]]
id = "fact-about-many-operations-training"
type = "fact"
front = "About how many operations does training take, for N parameters and D tokens?"
back = "About 6 × N × D: two forward, four backward per parameter per token."

[[explainers]]
title = "AI can't cross this line and we don't know why."
by = "Welch Labs"
url = "https://www.youtube.com/watch?v=5eqRuVp65eY"
kind = "video"
note = "Animated log-log training curves showing the compute-optimal frontier no model crosses."

[[explainers]]
title = "An empirical analysis of compute-optimal large language model training"
by = "Google DeepMind"
url = "https://deepmind.google/blog/an-empirical-analysis-of-compute-optimal-large-language-model-training/"
kind = "article"
note = "The Chinchilla authors' own short summary: grow parameters and tokens equally."
+++

## In one sentence
Scaling laws say a model's loss falls smoothly and predictably as its parameters and its training data grow.

## Picture it
Throwing darts: more practice (data) and a steadier arm (parameters) both shrink your misses, though each doubling helps less, and wind means some misses always remain. Breaks down where: the rule is fitted from experiments, not derived, so it can bend outside the measured range.

## How it works
$$L(N, D) = E + \frac{A}{N^{\alpha}} + \frac{B}{D^{\beta}}$$
In words: the loss is a floor E, plus a term that shrinks as the parameter count N grows, plus one that shrinks as the training tokens D grow. A, B, α and β are numbers fitted from training runs. Training costs about 6 × N × D operations. For a fixed budget, the best split grows N and D together: about 20 tokens per parameter (the 2022 "Chinchilla" paper). Kaplan's 2020 team first found the smooth curves but favoured bigger models on less data.

## Worked example
Chinchilla: N = 70 billion parameters, D = 1.4 trillion tokens: 20 tokens per parameter.
Training cost: 6 × 70 billion × 1.4 trillion ≈ 5.9 × 10²³ operations (59 followed by 22 zeros).
Predicted loss from the formula: about 1.94, above the floor E = 1.69.
Ten times smaller (7 billion parameters on 140 billion tokens): about 2.18, worse, but 100 times cheaper.
One budget, 10²¹ operations (the chart's x = 21): 0.1B parameters reach 2.62, 1B 2.34, 10B 2.42 (it sees just 17 billion tokens). The middle size wins.
```python check
E, A, B, a, b = 1.69, 406.4, 410.7, 0.34, 0.28
L = lambda n, d: E + A / n ** a + B / d ** b
assert 70e9 * 20 == 1.4e12
assert abs(6 * 70e9 * 1.4e12 - 5.88e23) < 1e20
assert abs(L(70e9, 1.4e12) - 1.94) < 0.01
assert abs(L(7e9, 1.4e11) - 2.18) < 0.01
assert abs((6 * 70e9 * 1.4e12) / (6 * 7e9 * 1.4e11) - 100) < 1e-6
import modern_llms as ml
assert [round(L(n, 1e21 / (6 * n)), 2) for n in (1e8, 1e9, 1e10)] == [2.62, 2.34, 2.42]
assert [round(ml.loss_at_compute(n, 1e21), 2) for n in (1e8, 1e9, 1e10)] == [2.62, 2.34, 2.42]
assert round(1e21 / (6 * 1e10) / 1e9) == 17
for n, x, y in [(1e8, 18.2, 3.41), (1e9, 20.41, 2.48), (1e10, 22.62, 2.05)]:   # the chart's dots
    assert round(ml.loss_at_compute(n, 10 ** x), 2) == y
    assert all(ml.loss_at_compute(n * f, 10 ** x) >= ml.loss_at_compute(n, 10 ** x) for f in (0.8, 1.25))
```

## The name
- **scaling law**: a rule fitted from many training runs, not a law of nature.
- **compute-optimal**: the best loss for a given training budget, not the best model at any cost; the chart's lowest curve.

## Try it
```python
import modern_llms as ml
for n in [1e8, 1e9, 1e10, 1e11]:
    d = 20 * n
    print(f"{n / 1e9:>6.1f}B params, {d / 1e9:>6.0f}B tokens: loss {ml.scaling_loss(n, d):.2f}")
for n in [1e8, 1e9, 1e10]:                  # one budget: 1e21 operations
    print(f"{n / 1e9:>4.1f}B params at 1e21 operations: loss {ml.loss_at_compute(n, 1e21):.2f}")
n, d = ml.compute_optimal(ml.training_flops(70e9, 1.4e12))
print(f"Chinchilla's budget: {n / 1e9:.0f}B parameters on {d / 1e12:.1f}T tokens")
# Change: the budget to 1e23. Predict which size wins now.
```

## Break it
- Train a 70B model on only 10B tokens: predict whether the data term or the size term now limits the loss.
