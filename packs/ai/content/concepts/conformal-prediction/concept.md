+++
slug = "conformal-prediction"
tier = "core"
review = "checked"
code = ["conformal-prediction"]

why = "Before software acts on \"mat\", it should know whether the model is sure; conformal sets say when to abstain."
key_points = ["Score held-out questions: 1 minus the true answer's probability", "The threshold keeps the truth in the set 90% of the time", "One answer: act; empty or several: not sure, so abstain"]

[pretest]
question = "A model may act on a wrong answer at most 1 time in 10. What could it do when unsure?"
answer = "Return a set of possible answers, and abstain unless the set has one."

[mistake]
wrong = "The 90% promise only holds if the model's probabilities are well calibrated."
right = "Any model works: a worse one gets bigger sets, which still hold the truth 90% of the time, if new questions resemble the held-out ones."

[paper]
title = "A Gentle Introduction to Conformal Prediction and Distribution-Free Uncertainty Quantification"
authors = ["Anastasios N. Angelopoulos", "Stephen Bates"]
venue = "arXiv preprint"
year = 2021
arxiv = "2107.07511"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[0.66, 0.24, 0.10], [0.45, 0.45, 0.10], [0.35, 0.35, 0.30]]
rowLabels = ["the cat sat on the", "the cat slept on the", "the cat ate the"]
colLabels = ["mat", "rug", "moon"]
caption = "Held-out questions set the threshold: keep an answer if its probability is at least 0.4. Row 1 keeps {mat}: act. Row 2 keeps {mat, rug}: not sure. Row 3 keeps nothing: a strange input. Rows 2 and 3 abstain."

[[cards]]
id = "name-called-conformal-prediction"
type = "name"
front = "Why is it called \"conformal\" prediction?"
back = "A new question must conform to the held-out ones: come from the same source."

[[cards]]
id = "predict-worse-model-gets-threshold"
type = "predict"
front = "A worse model gets its threshold from the same kind of held-out questions. What happens to its answer sets?"
back = "They get bigger, but still hold the truth about 90% of the time."

[[cards]]
id = "code-write-threshold-true-probs"
type = "code"
front = "Write `threshold(true_probs, coverage)`: the conformal threshold from the held-out probabilities of the true answers."
exercise = "conformal-threshold"
back = "Sort the scores `1 - p`; take place `ceil((n + 1) * coverage)`, or infinity if that's past n."

[[explainers]]
title = "A Tutorial on Conformal Prediction"
by = "Anastasios Angelopoulos and Stephen Bates"
url = "https://www.youtube.com/watch?v=nql000Lu_iE"
kind = "video"
note = "The paper's authors build prediction sets step by step, from held-out scores to the 90% guarantee."

[[explainers]]
title = "Conformal prediction example notebooks"
by = "Anastasios Angelopoulos"
url = "https://github.com/aangelopoulos/conformal-prediction"
kind = "code"
note = "Runnable Colab notebooks: ImageNet answer sets with 90% coverage, and abstaining when unsure."
+++

## In one sentence
Conformal prediction turns a model's probabilities into answer sets that hold the truth 90% of the time, using held-out examples.

## Picture it
A forecast of "18 to 24 degrees", sized so that on past days such ranges held the real temperature 9 times in 10; a wide range admits doubt. Breaks down where: it assumes tomorrow is like those days.

## How it works
Take n held-out questions, never used in training. Score each by the model's surprise at the true answer, 1 minus its probability. A new question's score is equally likely to land in any of the n + 1 gaps around them, so it lands at or below the score at place (n + 1) × 0.9, rounded up, at least 90% of the time. Keep every answer scored at or below that score, the threshold:

```python
scores = sorted((1 - true_probs).tolist())         # surprise at the truth, smallest first
k = math.ceil((len(scores) + 1) * coverage)        # 9 held-out, 90%: k = 9, the largest
q = scores[k - 1]                                  # the threshold
kept = [o for o, p in zip(options, probs.tolist()) if 1 - p <= q]
```

One answer: act. Several, or none (a strange input): not sure, so abstain. Decision models, later in this step, can then act only when sure.

## Worked example
9 held-out questions; the model gave the true answer 0.95, 0.9, 0.9, 0.85, 0.8, 0.7, 0.6, 0.5, 0.4.
Scores 1 − p: 0.05, 0.1, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6. Place (9 + 1) × 0.9 = 9, the largest: q = 0.6.
Keep an answer if 1 − p ≤ 0.6, that is p ≥ 0.4.
"the cat sat on the": mat 0.66, rug 0.24, moon 0.10 → {mat}: act on it.
"the cat slept on the": mat 0.45, rug 0.45 → {mat, rug}: not sure. "the cat ate the": 0.35, 0.35, 0.30 → { }: abstain.

```python check
import decisions as dm
q = dm.conformal_threshold(dm.held_out_probs())
assert abs(q - 0.6) < 1e-6 and (9 + 1) * 0.9 == 9
qs, opts = dm.where_questions(), ["mat", "rug", "moon"]
assert dm.answer_set(qs["the cat sat on the"], opts, q) == ["mat"] and dm.act_or_abstain(qs["the cat sat on the"], opts, q) == "mat"
assert dm.answer_set(qs["the cat slept on the"], opts, q) == ["mat", "rug"]
assert dm.answer_set(qs["the cat ate the"], opts, q) == [] and dm.act_or_abstain(qs["the cat ate the"], opts, q) == "abstain"
```

## The name
- **conformal**: the new question must conform to the held-out ones, coming from the same source.
- **coverage**: how often the set holds the truth, here 90%.

## Try it
```python
import decisions as dm
options = ["mat", "rug", "moon"]
q = dm.conformal_threshold(dm.held_out_probs(), coverage=0.9)    # 9 held-out questions
print("threshold q =", round(q, 2), "-> keep p >=", round(1 - q, 2))
for state, probs in dm.where_questions().items():
    print(state, "->", dm.answer_set(probs, options, q), "->", dm.act_or_abstain(probs, options, q))
# Change: coverage=0.8. Predict q, and what "the cat slept on the" keeps.
```

## Break it
- Make every held-out probability 0.99, a model always sure and right: predict q, and how often the model now abstains.
- Set the threshold from questions about cats, then ask about stock prices: predict whether the 90% still holds.

## Exercises
### conformal-threshold
Write `threshold(true_probs, coverage)`: sort the held-out scores `1 - p`, and return the one at place `ceil((n + 1) * coverage)` (counting from 1), or `math.inf` if that place is past the end.

```python
import math

def threshold(true_probs, coverage):
    ...
```
```python solution
import math

def threshold(true_probs, coverage):
    scores = sorted((1 - true_probs).tolist())
    k = math.ceil((len(scores) + 1) * coverage)
    return scores[k - 1] if k <= len(scores) else math.inf
```
```python test
held_out = torch.tensor([0.95, 0.9, 0.9, 0.85, 0.8, 0.7, 0.6, 0.5, 0.4])
q = threshold(held_out, 0.9)
assert q is not None and abs(q - 0.6) < 1e-6, "9 held-out at 90%: place 9, the largest score 1 - 0.4"
assert abs(threshold(held_out, 0.8) - 0.5) < 1e-6, "80%: place ceil(10 * 0.8) = 8"
shuffled = torch.tensor([0.4, 0.95, 0.6, 0.9, 0.5, 0.85, 0.9, 0.7, 0.8])
assert abs(threshold(shuffled, 0.8) - 0.5) < 1e-6, "sort the scores first"
# Edge case: 3 held-out questions can't promise 90% (place 4 of 3), so keep every answer.
assert threshold(torch.tensor([0.9, 0.8, 0.7]), 0.9) == math.inf
```
