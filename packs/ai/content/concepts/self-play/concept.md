+++
slug = "self-play"
tier = "core"
review = "draft"
code = ["self-play"]

# Lineage: AlphaGo (Nature 2016) learned first from human games, then self-play, and beat Lee Sedol
# 4–1 in Seoul in March 2016. AlphaGo Zero (Silver et al. 2017, Nature 550, "Mastering the game of Go
# without human knowledge") learned from self-play alone. AlphaZero (Silver et al. 2018, Science 362,
# doi 10.1126/science.aar6404) used one algorithm for chess, shogi and Go.
why = "AlphaGo beat Lee Sedol 4–1 in 2016; AlphaZero then mastered chess, shogi and Go from the rules alone."
key_points = ["Tree search, guided by a policy and a value network, picks moves", "PUCT: try moves that score well, or are liked but untried", "Train the networks toward the search's visit shares and who won"]

[pretest]
question = "Nim: take 1, 2 or 3 stones; whoever takes the last stone wins. With 5 stones, what do you take?"
answer = "1: it leaves 4, and every move from 4 lets you take the rest."

[mistake]
wrong = "AlphaGo won by searching every possible move to the end of the game."
right = "Go has far too many games to search. The policy network narrows which moves to try; the value network judges positions without playing on."

[paper]
title = "Mastering the game of Go with deep neural networks and tree search"
authors = ["David Silver", "Aja Huang", "Chris J. Maddison", "Arthur Guez", "Laurent Sifre", "et al."]
venue = "Nature, vol. 529"
year = 2016
arxiv = ""
doi = "10.1038/nature16961"
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [
  { id = "p", label = "5 stones, you move" },
  { id = "a", label = "4 left ✓ (they lose)" },
  { id = "b", label = "3 left ✗ (they take 3)" },
  { id = "c", label = "2 left ✗ (they take 2)" },
  { id = "a1", label = "3 left: you take all" },
  { id = "a2", label = "2 left: you take all" },
  { id = "a3", label = "1 left: you take it" },
]
edges = [
  { from = "p", to = "a", op = "take 1: 90% of visits" },
  { from = "p", to = "b", op = "take 2: 6%" },
  { from = "p", to = "c", op = "take 3: 3%" },
  { from = "a", to = "a1", op = "they take 1" },
  { from = "a", to = "a2", op = "they take 2" },
  { from = "a", to = "a3", op = "they take 3" },
]

[[cards]]
id = "predict-after-16-visits-move"
type = "predict"
front = "After 16 visits, move x averages 0.5 with prior 0.6 (tried 3 times); y averages 0.8 with prior 0.1 (tried 7). Which does PUCT try next (c = 1)?"
back = "x: 0.5 + 0.6 × 4 ÷ 4 = 1.1 beats y's 0.8 + 0.1 × 4 ÷ 8 = 0.85."

[[cards]]
id = "fact-unlike-alphago-2016-alphago"
type = "fact"
front = "Unlike AlphaGo (2016), what did AlphaGo Zero (2017) learn from?"
back = "Only games against itself, from the rules: no human games. It beat the Lee Sedol version 100–0."

[[cards]]
id = "code-write-puct-q-prior"
type = "code"
front = "Write `puct(q, prior, n_parent, n_child, c=1.0)`: a move's average result plus its exploration bonus."
exercise = "puct-score"
back = "`q + c * prior * math.sqrt(n_parent) / (1 + n_child)`"

[[explainers]]
title = "AlphaGo - The Movie | Full award-winning documentary"
by = "Google DeepMind"
url = "https://www.youtube.com/watch?v=WXuK6gekU1Y"
kind = "video"
note = "The Lee Sedol match from inside the team, including move 37 and Lee's move 78."

[[explainers]]
title = "AlphaZero: Shedding new light on chess, shogi, and Go"
by = "Google DeepMind"
url = "https://deepmind.google/blog/alphazero-shedding-new-light-on-chess-shogi-and-go/"
kind = "article"
note = "How one self-play algorithm learned three games from the rules alone, with sample games."

[[explainers]]
title = "Simple Alpha Zero"
by = "Surag Nair"
url = "https://suragnair.github.io/posts/alphazero.html"
kind = "code"
note = "The AlphaGo Zero loop in plain steps: MCTS with the PUCT bonus, visit counts as targets, code."
+++

## In one sentence
Self-play trains a game player against itself: tree search finds better moves than its networks, which then learn to match it.

## Picture it
A chess student analyses each position deeply, then trains their instinct to agree, so tomorrow's analysis starts better. Breaks down where: students also have teachers; AlphaGo Zero had only the rules.

## How it works
**MCTS** (Monte Carlo tree search) plays many imagined continuations, growing a tree of moves. Two networks guide it: a **policy network** (which moves to try) and a **value network** (who's winning, without playing on). Each walk down picks the top-scoring move:

$$\text{score}(a) = Q(a) + c \, P(a) \, \frac{\sqrt{N}}{1 + N(a)}$$

In words: the move's average result so far, plus a bonus, large when the policy likes it, P(a), shrinking as it's tried, N(a) of N visits.

Play the most-visited move. Train the policy toward the visit shares and the value toward who won. Unlike beam search, results flow back up the tree.

## Worked example
Nim: take 1–3 stones; taking the last wins. From 4, every move (to 3, 2 or 1) lets the opponent take the rest, so 4 loses; from 5, take 1.
PUCT, c = 1, after 16 visits (√16 = 4): move x has Q = 0.5, P = 0.6, 3 tries: 0.5 + 0.6 × 4 ÷ 4 = 1.1.
Move y has Q = 0.8, P = 0.1, 7 tries: 0.8 + 0.1 × 4 ÷ 8 = 0.85. x goes next, despite its lower average.
If the root's visits end up 12, 3, 1 of 16, the policy's target is 0.75, 0.19, 0.06; the value's is +1 or −1, who won.
```python check
import rl_basics as rl
assert rl.nim_value(4) == -1 and [rl.nim_value(n) for n in (3, 2, 1)] == [1, 1, 1]
assert rl.nim_value(5) == 1 and [-rl.nim_value(5 - t) for t in (1, 2, 3)] == [1, -1, -1]
assert abs(rl.puct(0.5, 0.6, 16, 3) - 1.1) < 1e-12 and abs(rl.puct(0.8, 0.1, 16, 7) - 0.85) < 1e-12
assert [round(v / 16, 2) for v in (12, 3, 1)] == [0.75, 0.19, 0.06]
assert rl.mcts_policy(5, 64) == {1: 0.9, 2: 0.06, 3: 0.03}
```

## The name
- **Monte Carlo**: random sampling, after the casino.
- **PUCT**: predictor + upper confidence bounds applied to trees; the policy is the predictor.
- **self-play**: the opponent is a copy of itself.

## Try it
```python
import rl_basics as rl
print("exhaustive search, +1 = the player to move wins:", {n: rl.nim_value(n) for n in range(1, 10)})
for sims in [4, 16, 64, 256]:
    print(f"MCTS from 5 stones, {sims} simulations, visit shares:", rl.mcts_policy(5, sims))
print("PUCT scores:", round(rl.puct(0.5, 0.6, 16, 3), 2), "vs", round(rl.puct(0.8, 0.1, 16, 7), 2))
net = rl.self_play_train(games=30, sims=24)       # two tables stand in for the two networks
print("value table after self-play:", {s: round(v, 2) for s, v in net.value.items()})
print("policy table at 5 and 7 stones:", net.prior_at(5), net.prior_at(7))
# Change: games=5. Predict whether 4 stones already looks lost.
```

## Break it
- Search from 8 stones, a lost pile: every move loses to best play, yet one gets most visits. Why? (Hint: rollouts play randomly.)
- Train with `sims=1`. The search never gets past the root, so what can the policy table learn?

## Exercises
### puct-score
Write `puct(q, prior, n_parent, n_child, c=1.0)`: the move's average result `q`, plus `c` times its prior times the square root of the parent's visits, divided by one more than the move's own visits.

```python
import math

def puct(q, prior, n_parent, n_child, c=1.0):
    ...
```
```python solution
import math

def puct(q, prior, n_parent, n_child, c=1.0):
    return q + c * prior * math.sqrt(n_parent) / (1 + n_child)
```
```python test
result = puct(0.5, 0.6, 16, 3)
assert result is not None and abs(result - 1.1) < 1e-9, "0.5 + 0.6 x 4 / 4"
assert abs(puct(0.8, 0.1, 16, 7) - 0.85) < 1e-9
assert puct(0.5, 0.6, 16, 3) > puct(0.8, 0.1, 16, 7), "the liked, rarely tried move goes next"
assert abs(puct(0.2, 0.5, 9, 2, c=2.0) - 1.2) < 1e-9, "c scales the bonus"
# Edge case: at a fresh node (no visits yet) the bonus is 0, so only q counts.
assert puct(0.3, 0.9, 0, 0) == 0.3
```
