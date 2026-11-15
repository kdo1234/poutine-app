+++
slug = "alignment-problem"
tier = "core"
review = "draft"
code = ["alignment-problem"]

why = "A perfect training score doesn't tell you which goal the model learned; new situations do."
key_points = ["Outer alignment: does the written objective capture what we meant?", "Inner alignment: did training instill that objective, or a look-alike?", "A look-alike goal shows only in situations training never covered"]

[pretest]
question = "An agent earns full reward on every training level. Could it still have learned the wrong goal?"
answer = "Yes, if another goal earned the same reward on every training level."

[mistake]
wrong = "If the reward is written correctly, the model learns the goal we meant."
right = "A correct reward can still be met by a look-alike goal in training; the CoinRun agent learned \"go right\", not \"get the coin\"."

[paper]
title = "Risks from Learned Optimization in Advanced Machine Learning Systems"
authors = ["Evan Hubinger", "Chris van Merwijk", "Vladimir Mikulik", "Joar Skalse", "Scott Garrabrant"]
venue = "arXiv preprint"
year = 2019
arxiv = "1906.01820"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
rowLabels = ["go right", "get the coin"]
colLabels = ["train: 6", "train: 6", "train: 6", "new: 0", "new: 1", "new: 2", "new: 4", "new: 5", "new: 6"]
data = [
  [1, 1, 1, 0, 0, 0, 1, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 1, 1],
]
showValues = true
caption = "Corridor cells 0–6, start at 3; each column is a level and its coin cell. 1 = got the coin. Training can't tell the two goals apart."

[[cards]]
id = "predict-half-training-levels-put"
type = "predict"
front = "Half the training levels put the coin at the left end instead. Which goal does training now reward more?"
back = "\"Get the coin\": \"go right\" misses every left-end coin."

[[cards]]
id = "name-goal-misgeneralization"
type = "name"
front = "What is goal misgeneralization?"
back = "Skills carry over to new situations, but the goal learned isn't the one intended."

[[cards]]
id = "code-write-separating-levels-coins"
type = "code"
front = "Write `separating_levels(coins)`: the coin cells where \"go right\" and \"get the coin\" earn different rewards."
exercise = "separating-levels"
back = "`[c for c in coins if tr.play(tr.go_right, c) != tr.play(tr.go_to_coin, c)]`"

[[explainers]]
title = "The OTHER AI Alignment Problem: Mesa-Optimizers and Inner Alignment"
by = "Robert Miles"
url = "https://www.youtube.com/watch?v=bJLcIBixGj8"
kind = "video"
note = "Explains outer versus inner alignment and learned goals with simple game examples."

[[explainers]]
title = "How undesired goals can arise with correct rewards"
by = "Google DeepMind (Rohin Shah et al.)"
url = "https://deepmind.google/blog/how-undesired-goals-can-arise-with-correct-rewards/"
kind = "article"
note = "Goal misgeneralization with animated examples, and how it differs from specification gaming."
+++

## In one sentence
Alignment: getting a model to pursue the goal you meant. It can fail in the goal you write down, or in the goal training instills.

## Picture it
You teach a dog to fetch a ball, always thrown to the far fence. It learns "run to the fence". Breaks down where: you can watch a dog; nobody can yet read a network's goal.

## How it works
The specification is the goal as written: a reward or a loss.

**Outer alignment**: does the specification capture what we meant? If not, the model games it (Goodhart's law).

**Inner alignment**: does the trained model pursue the specification, or another goal that scored as well in training? Hubinger et al. (2019) named this gap. Langosco et al. (2022) showed it: in CoinRun the coin always sat at the right end. Moved, the agent still ran right, missing it.

Today RLHF and Constitutional AI shape the goal, interpretability looks inside, evaluations probe new situations. It remains an open research problem.

## Worked example
Corridor cells 0–6, start at cell 3, reward 1 for stepping on the coin.
Training: the coin is at cell 6 in all 3 levels. "Go right": 3 of 3. "Get the coin": 3 of 3. Both average 1.0.
New levels, coin at 0, 1, 2, 4, 5, 6: "go right" reaches only 4, 5, 6: 3 of 6 = 0.5. "Get the coin": 6 of 6 = 1.0.
The reward was right all along; only new levels show which goal was learned.
```python check
import trust as tr
assert tr.train_levels() == [6, 6, 6] and tr.fits_training() == {"go right": 1.0, "get the coin": 1.0}
assert tr.test_levels() == [0, 1, 2, 4, 5, 6]
assert [c for c in tr.test_levels() if tr.play(tr.go_right, c)] == [4, 5, 6]
assert tr.scoreboard() == [("go right", 1.0, 0.5), ("get the coin", 1.0, 1.0)]
assert tr.outcome_grid() == [[1, 1, 1, 0, 0, 0, 1, 1, 1], [1] * 9]
```

## The name
- **alignment**: the model's goals lined up with ours.
- **goal misgeneralization**: skills carry over to new situations; the learned goal doesn't.

## Try it
```python
import trust as tr
for name, train, new in tr.scoreboard():
    print(f"{name:13s} training reward {train:.2f}   new levels {new:.2f}")
for coin in range(7):
    print("coin at", coin, {name: tr.play(p, coin) for name, p in tr.POLICIES.items()})
print("train on coins [0, 6]:", tr.fits_training([0, 6]))
# Change: train on [5, 6]. Predict whether training can now tell the goals apart.
```

## Break it
- Start the agent at cell 0 (`start=0` in `tr.play`). Predict which new levels still tell the two goals apart.

## Exercises

### separating-levels
Return the coin cells in `coins` (in order) where `tr.play(tr.go_right, c)` and `tr.play(tr.go_to_coin, c)` give different rewards: the levels that would reveal which goal an agent learned. `trust` is imported as `tr`.

```python
import trust as tr

def separating_levels(coins):
    ...
```
```python solution
import trust as tr

def separating_levels(coins):
    return [c for c in coins if tr.play(tr.go_right, c) != tr.play(tr.go_to_coin, c)]
```
```python test
assert separating_levels([0, 1, 2, 4, 5, 6]) == [0, 1, 2], "coins left of the start"
assert separating_levels([6, 6, 6]) == [], "the training levels reveal nothing"
assert separating_levels([5, 0]) == [0], "keep the order given"
assert separating_levels([]) == [], "no levels, nothing to separate"
```
