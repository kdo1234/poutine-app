+++
id = "answer-set"
phase = 6
title = "Conformal answer sets"
pages = ["calibration", "conformal-prediction"]
hints = [
  "A held-out score is how surprised the model was by the truth: 1 − p. Sort them, smallest first.",
  "Take the one at place ceil((n + 1) × coverage), counting from 1. Past the end: infinity.",
  "Keep every option whose score 1 − p is at most the threshold.",
]
+++

From memory, write `threshold(true_probs, coverage=0.9)`: `true_probs` holds the probability the model gave the true answer on n held-out questions. Return the conformal threshold q as a plain number (infinity when there are too few questions). Then write `answer_set(probs, options, q)`: the options, in order, whose score is within q.

```python
import math

def threshold(true_probs, coverage=0.9):
    # true_probs: (n,) tensor. Return a float.
    pass

def answer_set(probs, options, q):
    # probs: (len(options),) tensor. Return a list of options.
    pass
```
```python solution
import math

def threshold(true_probs, coverage=0.9):
    scores = sorted((1 - true_probs).tolist())
    k = math.ceil((len(scores) + 1) * coverage)
    return scores[k - 1] if k <= len(scores) else math.inf

def answer_set(probs, options, q):
    return [o for o, p in zip(options, probs.tolist()) if 1 - p <= q]
```
```python test
import math
import decisions as dm
q = threshold(dm.held_out_probs())
assert q is not None and abs(q - 0.6) < 1e-6, f"9 questions: place (9 + 1) x 0.9 = 9, the largest score, 0.6; got {q}"
opts, qs = ["mat", "rug", "moon"], dm.where_questions()
assert answer_set(qs["the cat sat on the"], opts, q) == ["mat"], "sure: only mat"
assert answer_set(qs["the cat slept on the"], opts, q) == ["mat", "rug"], "torn: mat and rug"
assert answer_set(qs["the cat ate the"], opts, q) == [], "nothing fits: an empty set"
# 10 questions: place 11 x 0.9 = 9.9 rounds UP to 10, the largest score.
ten = torch.cat([dm.held_out_probs(), torch.tensor([0.25])])
assert abs(threshold(ten) - 0.75) < 1e-6, "round the place up (ceil), not down"
assert threshold(torch.tensor([0.9, 0.8, 0.7, 0.6, 0.5])) == math.inf, "5 questions can't promise 90%: 6 x 0.9 = 5.4 -> place 6"
q_half = threshold(torch.tensor([1.0, 0.75, 0.5, 0.5, 0.25]), coverage=0.5)
assert q_half == 0.5, f"scores 0, 0.25, 0.5, 0.5, 0.75: place 3 is 0.5; got {q_half}"
assert answer_set(torch.tensor([0.5, 0.25]), ["a", "b"], 0.5) == ["a"], "a score equal to q is kept"
```
