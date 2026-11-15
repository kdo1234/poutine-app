+++
slug = "linear-representations"
tier = "core"
review = "draft"
code = ["linear-representations"]

why = "If a concept is a direction, find it from examples, read it with a dot product, and add it."
key_points = ["Find a concept's direction as one group's mean minus the other's", "Read it with a dot product; change it by adding the direction", "Not every feature is a line: weekdays sit on a circle"]

[pretest]
question = "You have activations for many singular words and their plurals. How could you find one \"plural\" direction?"
answer = "Average each group and subtract: the plural mean minus the singular mean."

[mistake]
wrong = "If a probe can read a concept from the activations, the model must be using that direction."
right = "A probe can read things the model ignores. Add or remove the direction and watch the output: only that shows use."

[paper]
title = "The Linear Representation Hypothesis and the Geometry of Large Language Models"
authors = ["Kiho Park", "Yo Joong Choe", "Victor Veitch"]
venue = "ICML 2024"
year = 2023
arxiv = "2311.03658"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
equalAspect = true
[[viz.params.series]]
label = "days of the week on a circle"
x = [1.0, 0.623, -0.223, -0.901, -0.901, -0.223, 0.623, 1.0]
y = [0.0, 0.782, 0.975, 0.434, -0.434, -0.975, -0.782, 0.0]
points = [
  { x = 1.0, y = 0.0, label = "Mon" },
  { x = 0.623, y = 0.782, label = "Tue" },
  { x = -0.223, y = 0.975, label = "Wed" },
  { x = -0.901, y = 0.434, label = "Thu" },
  { x = -0.901, y = -0.434, label = "Fri" },
  { x = -0.223, y = -0.975, label = "Sat" },
  { x = 0.623, y = -0.782, label = "Sun" },
]
[[viz.params.arrows]]
from = [1.0, 0.0]
to = [0.623, 0.782]
label = "Mon to Tue"
[[viz.params.arrows]]
from = [-0.901, -0.434]
to = [-1.277, 0.348]
label = "Fri + the same arrow: nearest is Thu"
dashed = true

[[cards]]
id = "predict-mat-reads-0-8"
type = "predict"
front = "\"mat\" reads 0.8 along the plural direction d, and d · d = 4. You add d twice. What does it read now?"
back = "8.8: 0.8 + 2 × 4. Adding is linear."

[[cards]]
id = "why-can-t-added-arrow"
type = "why"
front = "Why can't one added arrow move every day of the week to the next day?"
back = "The days sit on a circle; \"next day\" is a turn, different at each day."

[[cards]]
id = "code-write-classify-h-pos"
type = "code"
front = "Write `classify(h, pos, neg)`: True if h reads above the halfway cut along the difference of means."
exercise = "plural-direction"
back = "`d = pos.mean(dim=0) - neg.mean(dim=0)`; compare `h @ d` with the two groups' average readings' midpoint."

[[explainers]]
title = "Refusal in LLMs is mediated by a single direction"
by = "Andy Arditi, Oscar Obeso, Aaquib Syed, Wes Gurnee, Neel Nanda and others"
url = "https://www.lesswrong.com/posts/jGuXSZgv6qfdhMCuJ/refusal-in-llms-is-mediated-by-a-single-direction"
kind = "article"
note = "A difference of means finds refusal's direction; removing it or adding it switches refusal off or on."

[[explainers]]
title = "Not All Language Model Features Are One-Dimensionally Linear"
by = "Engels, Michaud, Liao, Gurnee and Tegmark"
url = "https://arxiv.org/abs/2405.14860"
kind = "article"
note = "Days of the week and months found on circles in GPT-2 and Mistral 7B, used for date arithmetic."
+++

## In one sentence
The linear representation hypothesis: a model stores a high-level concept, like singular versus plural, as one direction in its activations.

## Picture it
A compass bearing: "north" is one direction, and how far north you are is one reading. Breaks down where: some concepts go round in circles, like days of the week.

## How it works
Find a direction from contrasting examples: average the activations of "cats, dogs, …" and subtract the average of "cat, dog, …".

```python
def mean_diff(pos, neg):         # pos: (N, d), neg: (M, d) activations -> (d,) the direction
    return pos.mean(dim=0) - neg.mean(dim=0)
def read(h, d):                  # how far h points along d: one dot product per row
    return h @ d
```

A dot product then reads the concept from any activation; adding the direction changes it. Park, Choe and Veitch (2023) made this precise: one direction serves both jobs. Arditi et al. (2024) found refusal was one such direction in 13 chat models: remove it, and they stopped refusing. The failure: Engels et al. (2024) found days of the week and months on circles in GPT-2 and Mistral 7B, so "next day" is a turn, not an addition.

## Worked example
Activations: cat [1, 0, 2], dog [0, 1, 1]; cats [1.2, 2, 2], dogs [−0.2, 3, 1].
Means: plural [0.5, 2.5, 1.5], singular [0.5, 0.5, 1.5]; d = [0, 2, 0]. The noise cancels.
Readings h · d: singular 0 and 2, plural 4 and 6. The cut, halfway between their averages 1 and 5: 3.
Unseen words: mat [2, 0.4, 0] reads 0.8, singular; mats [2, 2.3, 0] reads 4.6, plural.
Add d to mat: [2, 2.4, 0] reads 4.8, plural now; the other numbers didn't move.
Days on a circle: adding the Mon → Tue arrow gets 3 of 7 days right; turning a seventh of the circle gets all 7.

```python check
import interp_more as im
s, p, d = im.plural_toy()
assert p.mean(dim=0).tolist() == [0.5, 2.5, 1.5] and s.mean(dim=0).tolist() == [0.5, 0.5, 1.5] and d.tolist() == [0.0, 2.0, 0.0]
assert [round(v, 4) for v in im.read(s, d).tolist()] == [0.0, 2.0] and [round(v, 4) for v in im.read(p, d).tolist()] == [4.0, 6.0]
assert abs(im.threshold(p, s, d) - 3.0) < 1e-6
mat, mats = torch.tensor(im.MAT), torch.tensor(im.MATS)
assert round(im.read(mat, d).item(), 4) == 0.8 and round(im.read(mats, d).item(), 4) == 4.6 and not im.is_plural(mat, p, s, d)
assert [round(v, 4) for v in (mat + d).tolist()] == [2.0, 2.4, 0.0] and round(im.read(mat + d, d).item(), 4) == 4.8
assert sum(im.add_one_day(k) == (k + 1) % 7 for k in range(7)) == 3 and [im.rotate_one_day(k) for k in range(7)] == [1, 2, 3, 4, 5, 6, 0]
assert round(im.read(mat + 2 * d, d).item(), 4) == 8.8 and (d @ d).item() == 4.0     # the predict card
```

## The name
- **linear**: read with a dot product, changed by adding; no curves.
- **representation**: how a concept is stored in the numbers.
- **difference of means**: one group's average minus the other's.

## Try it
```python
import interp_more as im
s, p, d = im.plural_toy()                       # cat, dog | cats, dogs: 3 numbers each
print("plural direction:", d.tolist(), "cut:", im.threshold(p, s, d))
for word, h in [("mat", torch.tensor(im.MAT)), ("mats", torch.tensor(im.MATS))]:
    print(word, round(im.read(h, d).item(), 2), "plural?", im.is_plural(h, p, s, d), "| plus d:", im.is_plural(h + d, p, s, d))
for n in (2, 20, 200):                          # noisy pairs in 16 numbers
    print(n, "pairs: cosine with the planted direction", round(im.found_vs_planted(n), 2))
print("add Mon->Tue:", [im.DAYS[im.add_one_day(k)] for k in range(7)])
print("rotate:      ", [im.DAYS[im.rotate_one_day(k)] for k in range(7)])
# Change: noise=0.3 in found_vs_planted. Predict how many pairs you now need.
```

## Break it
- Use a single pair, `im.found_vs_planted(1)`: predict the cosine, and why one pair's noise can swamp the direction.

## Exercises
### plural-direction
Write `classify(h, pos, neg)`: find the direction as the mean of `pos` minus the mean of `neg`, put the cut halfway between the two groups' average readings, and return `True` if `h` reads above it.

```python
def classify(h, pos, neg):
    ...
```
```python solution
def classify(h, pos, neg):
    d = pos.mean(dim=0) - neg.mean(dim=0)                  # the direction
    cut = ((pos @ d).mean() + (neg @ d).mean()) / 2        # halfway between the groups
    return (h @ d).item() > cut.item()
```
```python test
import interp_more as im
s, p, d = im.plural_toy()
mat, mats = torch.tensor(im.MAT), torch.tensor(im.MATS)
assert classify(mat, p, s) is not None
assert classify(mat, p, s) is False and classify(mats, p, s) is True, "mat reads 0.8, mats 4.6; the cut is 3"
assert classify(mat + d, p, s) is True, "adding the direction makes it plural"
pos, neg = torch.tensor([[0.0, 1.0], [0.0, 3.0]]), torch.tensor([[0.0, -1.0]])
assert classify(torch.tensor([5.0, 0.4]), pos, neg) is False, "only the direction counts: 1.2 < 1.5"
assert classify(torch.tensor([-5.0, 0.6]), pos, neg) is True, "1.8 > 1.5, whatever the other number"
```
