+++
slug = "lottery-ticket"
tier = "core"
review = "draft"
code = ["lottery-ticket"]

why = "It suggests big networks train well partly because they hold many lucky small ones, which is one reason size helps."
key_points = ["Train, prune the smallest weights, rewind survivors to their start", "The small subnetwork then trains as well as the full one", "Fresh random starting values on the same mask do worse"]

[pretest]
question = "After training, you keep only the biggest 20% of weights and restart them from their original values. Can that small network train as well?"
answer = "Often yes, on small image networks: that's a winning ticket."

[mistake]
wrong = "The winning ticket works because of which connections it keeps, so any starting values will do."
right = "The same connections with fresh random starting values learn slower and end worse; the original starting values matter too."

[paper]
title = "The Lottery Ticket Hypothesis: Finding Sparse, Trainable Neural Networks"
authors = ["Jonathan Frankle", "Michael Carbin"]
venue = "ICLR 2019"
year = 2018
arxiv = "1803.03635"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "pruning rounds, 20% of the survivors each", y = "share of the weights left" }
[[viz.params.series]]
label = "weights left: 0.8 to the power of the rounds"
x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]
y = [1.0, 0.8, 0.64, 0.512, 0.41, 0.328, 0.262, 0.21, 0.168, 0.134, 0.107, 0.086, 0.069, 0.055, 0.044, 0.035]
points = [
  { x = 7, y = 0.21, label = "21%: learned 38% faster than the full network" },
  { x = 15, y = 0.035, label = "about 3.5%: back to the full network's level" },
]

[[cards]]
id = "predict-each-round-prunes-20"
type = "predict"
front = "Each round prunes 20% of the surviving weights. What share is left after 3 rounds?"
back = "About 51%: 0.8 × 0.8 × 0.8 = 0.512."

[[cards]]
id = "why-winning-ticket-rewind-survivors"
type = "why"
front = "Why does the winning ticket rewind its survivors instead of starting them fresh?"
back = "Fresh random values on the same mask learn slower; the original starting values matter."

[[cards]]
id = "code-write-prune-mask-weights"
type = "code"
front = "Write `prune_mask(weights, keep)`: 1 for the `keep` largest weights by size, 0 for the rest."
exercise = "prune-mask"
back = "Sort indices by `abs(weights[i])`, largest first; mark the first `keep` of them 1."

[[explainers]]
title = "Smarter training of neural networks"
by = "MIT News"
url = "https://news.mit.edu/2019/smarter-training-neural-networks-0506"
kind = "article"
note = "Frankle and Carbin's lottery analogy, the pruning method, and why smaller networks would save training."

[[explainers]]
title = "Lottery ticket hypothesis"
by = "Wikipedia"
url = "https://en.wikipedia.org/wiki/Lottery_ticket_hypothesis"
kind = "article"
note = "The hypothesis, the prune-and-rewind recipe, and the follow-up work on bigger networks."
+++

## In one sentence
The lottery ticket hypothesis: a big network holds a small subnetwork that, restarted from its original starting weights, trains as well on its own.

## Picture it
Buying thousands of lottery tickets: among so many random starting weights, some small group starts out lucky. Breaks down where: you only find the winning ticket by training the whole network first.

## How it works
Frankle and Carbin (2018):
1. Start from random weights, and save them.
2. Train the network.
3. Prune: set the smallest trained weights (by size) to 0, say 20% of them. A mask of 0s and 1s records the survivors.
4. Rewind: reset each survivor to its saved starting value, and retrain.

Repeating steps 2–4 finds smaller tickets. The winning ticket, 10–20% of the weights or less, matches the full network. Give the same mask fresh random starting values and it learns slower and ends worse. Bigger networks need rewinding to early in training instead (Frankle et al. 2020).

## Worked example
8 weights. Start: [0.9, −0.2, 0.5, −1.1, 0.1, 0.7, −0.4, 0.3]. Trained: [1.6, −0.1, 0.9, −2.0, 0.05, 1.2, −0.3, 0.2].
Keep the largest half by trained size, 2.0, 1.6, 1.2 and 0.9: mask [1, 0, 1, 1, 0, 1, 0, 0].
Ticket = mask × start = [0.9, 0, 0.5, −1.1, 0, 0.7, 0, 0]: starting values, not trained ones.
In the paper, a handwritten-digit network with 266,000 weights, 20% pruned per round: 7 rounds leave 0.8⁷ ≈ 21%, about 56,000.
That ticket learned 38% faster than the full network; randomly restarted, it learned slower.

```python check
import big_ideas as bi
init, trained = torch.tensor(bi.INIT), torch.tensor(bi.TRAINED)
ticket, mask = bi.winning_ticket(init, trained, 0.5)
assert mask.tolist() == [1.0, 0.0, 1.0, 1.0, 0.0, 1.0, 0.0, 0.0]
assert sorted([abs(w) for w in bi.TRAINED], reverse=True)[:4] == [2.0, 1.6, 1.2, 0.9]
assert [round(v, 6) for v in ticket.tolist()] == [0.9, 0.0, 0.5, -1.1, 0.0, 0.7, 0.0, 0.0]
assert bi.LENET_WEIGHTS == 266_000 and bi.PRUNE_RATE == 0.2
assert round(bi.fraction_left(7), 2) == 0.21 and round(bi.fraction_left(7) * bi.LENET_WEIGHTS, -3) == 56_000
assert round(bi.fraction_left(3), 3) == 0.512 and round(bi.fraction_left(15), 3) == 0.035   # a card, the chart
```

## The name
- **winning ticket**: the lucky subnetwork, with its original starting values.
- **pruning**: cutting weights to 0, like trimming branches.
- **rewind**: reset survivors to their starting values, not to 0.

## Try it
```python
import big_ideas as bi
init, trained = torch.tensor(bi.INIT), torch.tensor(bi.TRAINED)
for keep in [0.5, 0.25]:
    ticket, mask = bi.winning_ticket(init, trained, keep)
    print(f"keep {keep}: mask {mask.tolist()}")
    print("  winning ticket:", [round(v, 2) for v in ticket.tolist()])
    print("  random restart:", [round(v, 2) for v in bi.random_reinit(mask).tolist()])
for rounds in [1, 3, 7, 15]:
    print(f"{rounds:2d} rounds of 20%: {bi.fraction_left(rounds):.3f} of the weights left")
# Change: keep to 0.125. Predict the one weight that survives.
```

## Break it
- Build the ticket from the trained values instead of the starting ones: predict which step of the recipe that skips.

## Exercises
### prune-mask
Write `prune_mask(weights, keep)`: `weights` is a list of numbers, `keep` how many survive. Return a list of 1s and 0s: 1 for the `keep` weights with the largest size (ignore the sign), 0 for the rest.

```python
def prune_mask(weights, keep):
    ...
```
```python solution
def prune_mask(weights, keep):
    order = sorted(range(len(weights)), key=lambda i: abs(weights[i]), reverse=True)
    survivors = set(order[:keep])
    return [1 if i in survivors else 0 for i in range(len(weights))]
```
```python test
trained = [1.6, -0.1, 0.9, -2.0, 0.05, 1.2, -0.3, 0.2]
assert prune_mask(trained, 4) == [1, 0, 1, 1, 0, 1, 0, 0], "the worked example"
assert prune_mask(trained, 1) == [0, 0, 0, 1, 0, 0, 0, 0], "-2.0 is the biggest by size"
assert prune_mask(trained, 0) == [0] * 8, "keep none"
assert prune_mask(trained, 8) == [1] * 8, "keep all"
assert prune_mask([-3.0, 2.0], 1) == [1, 0], "size, not sign"
```
