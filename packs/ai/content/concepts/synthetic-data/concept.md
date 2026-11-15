+++
slug = "synthetic-data"
tier = "core"
review = "draft"
code = ["synthetic-data"]

why = "Labs now train on model-written data; this is when it helps and when it slowly ruins models."
key_points = ["Filtered or verified model output makes good training data", "Training on unfiltered own output, round after round, erases rare cases", "Keeping the real data in the pile stops the collapse"]

[pretest]
question = "Each model trains only on the previous model's writing, ten times over. What is lost first?"
answer = "The rare cases: the tails of the original data."

[mistake]
wrong = "Model collapse means the model's output quickly turns into gibberish."
right = "It starts quietly: rare cases vanish first while typical output still looks fine. The garbled stage comes much later."

[paper]
title = "The Curse of Recursion: Training on Generated Data Makes Models Forget"
authors = ["Ilia Shumailov", "Zakhar Shumaylov", "Yiren Zhao", "Yarin Gal", "Nicolas Papernot", "Ross Anderson"]
venue = "arXiv preprint; published in Nature 2024 as \"AI models collapse when trained on recursively generated data\""
year = 2023
arxiv = "2305.17493"
doi = ""       # the Nature version (doi 10.1038/s41586-024-07566-y) has a different title, so it is named in venue only
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "generation", y = "fitted spread (real data: 1)" }
series = [
  { label = "replace: each model trains only on the last one's samples", x = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 38, 40], y = [1.06, 0.79, 1.14, 0.76, 0.6, 0.81, 0.73, 0.55, 0.32, 0.12, 0.12, 0.11, 0.09, 0.07, 0.06, 0.05, 0.02, 0.02, 0.02, 0.01, 0.01] },
  { label = "accumulate: the real data stays in the pile", x = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 38, 40], y = [1.06, 0.98, 1.08, 1.03, 1.01, 1.06, 1.06, 1.05, 1.04, 1.01, 1.02, 1.04, 1.03, 1.04, 1.04, 1.04, 1.02, 1.02, 1.03, 1.02, 1.02] },
]
points = [
  { x = 20, y = 0.12, label = "20 generations: almost nothing beyond ±2 left" },
]

[[cards]]
id = "predict-each-refit-keeps-9"
type = "predict"
front = "Each refit keeps 9/10 of the variance on average. What share is left after 10 generations?"
back = "About 0.35: 0.9 to the tenth power."

[[cards]]
id = "why-tails-data-vanish-before"
type = "why"
front = "Why do the tails of the data vanish before the typical values?"
back = "Rare values are seldom sampled, so each new model sees fewer of them."

[[cards]]
id = "code-write-refit-spreads-real"
type = "code"
front = "Write `refit_spreads(real, generations, keep_real)`: refit a bell curve to its own samples each generation; return the spreads."
exercise = "refit-spreads"
back = "Loop: sample from (mean, spread), replace or extend the pile, `fit` it again."

[[explainers]]
title = "Model collapse"
by = "Wikipedia"
url = "https://en.wikipedia.org/wiki/Model_collapse"
kind = "article"
note = "Early and late collapse, why it happens, and the accumulate-real-data counterargument."

[[explainers]]
title = "Cosmopedia: how to create large-scale synthetic data for pre-training"
by = "Hugging Face (Loubna Ben Allal, Anton Lozhkov, Daniel van Strien)"
url = "https://huggingface.co/blog/cosmopedia"
kind = "article"
note = "The practical side: prompting a model for billions of tokens of varied textbooks, then filtering them."
+++

## In one sentence
Synthetic data is training data a model wrote: filtered, it teaches well; used unfiltered, model after model, quality collapses, rare cases first.

## Picture it
A photocopy of a photocopy: each copy loses faint detail until only bold strokes remain. Breaks down where: a model's copy can be checked and filtered, so it can come out better.

## How it works
Model-written data works when something filters it. Distillation copies a stronger teacher; rejection sampling keeps only replies a scorer picks. phi-1 (Gunasekar et al. 2023), a 1.3-billion-parameter coding model, trained on filtered web code plus textbooks and exercises GPT-3.5 wrote.

Unfiltered recursion fails. Shumailov et al. (2023) trained each model on the previous one's output. Rare cases get sampled less, so the next model learns them less: the tails vanish first, then quality collapses.

Gerstgrasser et al. (2024): keep the real data and add each generation's output to it, not in its place, and error stays bounded.

## Worked example
The real data: a bell curve, mean 0, spread 1; 4.6% of it lies beyond ±2.
Each model fits a mean and a spread to 10 samples of the last model's output. A refit keeps 9/10 of the variance on average.
After 10 generations: 0.9¹⁰ ≈ 0.35 of the variance, a spread of about √0.35 ≈ 0.59.
The spread fell 41%, but the share beyond ±2 fell from 4.6% to 0.07%: the tails go first.
Try it's seeded run: spread 1.06, then 0.81 after 10 generations and 0.12 after 20. Keeping the real data: 1.02 after 40.
```python check
import self_improvement as si
assert round(si.tail_share(1.0), 3) == 0.046 and round(0.9 ** 10, 2) == 0.35
assert round(si.expected_variance(10), 2) == 0.35 and round(si.expected_variance(10) ** 0.5, 2) == 0.59
assert round(1 - 0.59, 2) == 0.41 and round(si.tail_share(0.59), 4) == 0.0007 and round(si.tail_share(0.35 ** 0.5), 4) == 0.0007
replace, keep = si.collapse(40), si.collapse(40, keep_real=True)
assert [round(replace[g], 2) for g in (0, 10, 20)] == [1.06, 0.81, 0.12] and round(keep[40], 2) == 1.02
```

## The name
- **synthetic data**: training data a model wrote, not people.
- **model collapse**: models getting worse from training on models' output, round after round.
- **tails**: a distribution's rare, far-out values.

## Try it
```python
import self_improvement as si
replace = si.collapse(40)                    # each model trains only on the last one's samples
keep = si.collapse(40, keep_real=True)       # the real data stays in the pile
for g in [0, 5, 10, 20, 40]:
    print(f"gen {g:2d}: replace spread {replace[g]:.2f} (beyond ±2: {si.tail_share(replace[g]):.2%})"
          f"   keep real {keep[g]:.2f} ({si.tail_share(keep[g]):.2%})")
print("average variance left after 10 refits:", round(si.expected_variance(10), 3))
# Change: 100 samples per generation, si.collapse(40, n=100). Predict how fast it shrinks now.
```

## Break it
- Refit on 2 samples per generation instead of 10 (`si.collapse(40, n=2)`). Predict how many generations the spread survives.

## Exercises

### refit-spreads
Write `refit_spreads(real, generations, keep_real, seed=0)`. Fit `si.fit(pile)` to the list `real`. Then each generation, with `rng = random.Random(seed)`, draw `len(real)` samples `rng.gauss(mean, spread)`, make them the new pile (or add them to it when `keep_real`), and refit. Return every fitted spread, the real data's first.

```python
import random
import self_improvement as si

def refit_spreads(real, generations, keep_real, seed=0):
    ...
```
```python solution
def refit_spreads(real, generations, keep_real, seed=0):
    rng, pile = random.Random(seed), list(real)
    mean, spread = si.fit(pile)
    spreads = [spread]
    for _ in range(generations):
        samples = [rng.gauss(mean, spread) for _ in real]
        pile = pile + samples if keep_real else samples
        mean, spread = si.fit(pile)
        spreads.append(spread)
    return spreads
```
```python test
import random
import self_improvement as si
real = si.real_data(10, seed=2)
replace = refit_spreads(real, 60, keep_real=False)
keep = refit_spreads(real, 60, keep_real=True)
assert len(replace) == 61 and abs(replace[0] - si.fit(real)[1]) < 1e-12, "the first spread is the real data's"
assert replace[-1] < 0.1 * replace[0], "replacing: the spread collapses"
assert keep[-1] > 0.7 * keep[0], "accumulating: the spread holds"
assert refit_spreads(real, 0, keep_real=False) == [si.fit(real)[1]], "edge case: no generations"
assert refit_spreads([5.0, 5.0], 3, keep_real=False) == [0.0] * 4, "edge case: no spread stays no spread"
```
