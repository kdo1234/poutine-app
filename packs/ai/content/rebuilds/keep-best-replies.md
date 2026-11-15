+++
id = "keep-best-replies"
phase = 3
title = "Rejection sampling"
pages = ["reward-model", "rejection-sampling"]
hints = [
  "Take the highest score along each prompt's row of replies, and remember which reply it was.",
  "Skip a prompt when its best score is below `min_score`; keep it when the score equals it.",
  "One sample is bad with chance 1 − p; all n are bad with chance (1 − p) to the power n.",
]
+++

From memory, write `keep_best(prompts, replies, scores, min_score=None)`: `scores` is (P, n), the reward model's score for each of prompt i's n `replies[i]`. Return the kept SFT data: one `(prompt, best reply)` pair per prompt, dropping prompts whose best score is below `min_score`. Then write `chance_of_a_good_reply(p, n)`: the chance at least one of n samples is good, if each is with chance p.

```python
def keep_best(prompts, replies, scores, min_score=None):
    # Return a list of (prompt, reply) pairs.
    pass

def chance_of_a_good_reply(p, n):
    pass
```
```python solution
def keep_best(prompts, replies, scores, min_score=None):
    top = scores.max(dim=-1)
    keep = []
    for p, r, b, s in zip(prompts, replies, top.indices.tolist(), top.values.tolist()):
        if min_score is None or s >= min_score:
            keep.append((p, r[b]))
    return keep

def chance_of_a_good_reply(p, n):
    return 1 - (1 - p) ** n
```
```python test
import data_align as da
prompts, replies, scores = da.toy_rollouts()
got = keep_best(prompts, replies, scores)
assert got is not None, "return a list of (prompt, reply) pairs"
assert got == [("finish: the cat sat on the", "mat ."), ("who is juliet ?", "a capulet .")], \
    f"keep each prompt's highest-scoring reply (mat 0.9, capulet 0.7); got {got}"
assert keep_best(prompts, replies, scores, min_score=0.8) == [("finish: the cat sat on the", "mat .")], \
    "the juliet prompt's best is 0.7, below 0.8: drop it"
assert keep_best(["a ?"], [["x", "y"]], torch.tensor([[0.5, 0.25]]), min_score=0.5) == [("a ?", "x")], \
    "a best score equal to min_score is kept"
assert keep_best(["a ?"], [["x", "y"]], torch.tensor([[-0.5, -0.2]])) == [("a ?", "y")], "the best of negative scores still wins"
chance = chance_of_a_good_reply(0.3, 4)
assert chance is not None and round(chance, 2) == 0.76, "1 - 0.7^4 = 0.76"
assert round(chance_of_a_good_reply(0.3, 16), 3) == 0.997 and abs(chance_of_a_good_reply(0.3, 1) - 0.3) < 1e-9
```
