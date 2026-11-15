+++
slug = "world-models"
tier = "core"
review = "checked"
code = ["world-models"]

why = "Agents that can imagine the result of an action before taking it can plan instead of guessing."
key_points = ["Learn to predict the next state from the state and an action", "Plan by trying action sequences inside the model", "Small errors grow over long imagined rollouts"]

[pretest]
question = "A world model is slightly wrong at every step. What happens over 100 imagined steps?"
answer = "The errors compound, drifting away from reality."

[mistake]
wrong = "A world model is a physics engine someone programmed with the rules."
right = "Nobody writes rules. It only counts or learns what followed each action, like \"right from A reached B 2 times in 3\"."

[paper]
title = "World Models"
authors = ["David Ha", "Jürgen Schmidhuber"]
venue = "arXiv preprint (NeurIPS 2018 version: Recurrent World Models Facilitate Policy Evolution)"
year = 2018
arxiv = "1803.10122"
doi = ""
url = ""

[viz]
bespoke = "gridworld"
[viz.params]
mode = "imagine"
slipAt = 1

[[cards]]
id = "predict-world-model-slightly-wrong"
type = "predict"
front = "A world model is slightly wrong at every step. What happens over 100 imagined steps?"
back = "The errors compound, so long imaginations drift away from reality."

[[cards]]
id = "predict-move-worked-2-times"
type = "predict"
front = "A move worked 2 times out of 3 in the examples. What probability does the counted model give it?"
back = "2/3."

[[cards]]
id = "name-planning-imagination-mean"
type = "name"
front = "What does \"planning by imagination\" mean?"
back = "Trying action sequences inside the world model instead of the real world."

[[explainers]]
title = "World Models (Recurrent World Models Facilitate Policy Evolution)"
by = "David Ha and Jürgen Schmidhuber"
url = "https://worldmodels.github.io/"
kind = "interactive"
note = "Interactive demos: explore the learned latent space and watch an agent trained inside its own dream."

[[explainers]]
title = "Introducing Dreamer: Scalable Reinforcement Learning Using World Models"
by = "Google Research blog (Danijar Hafner)"
url = "https://research.google/blog/introducing-dreamer-scalable-reinforcement-learning-using-world-models/"
kind = "article"
note = "Side-by-side real versus imagined futures; clear diagram of learn model, learn in imagination, act."
+++

## In one sentence
A world model predicts what happens next if the agent takes an action, so the agent can plan by imagining outcomes before acting.

## Picture it
A chess player thinking "if I move here, they move there" before touching a piece. Breaks down where: the imagined board is only as good as the model, and its mistakes compound over long lookaheads.

## How it works
Record examples of (state, action, next state): where the agent was, what it did, where it ended up. Learn to predict the next state. In a tiny world, counting is enough: an outcome's probability is the fraction of times it followed:

```python
counts = torch.zeros(n_states, n_actions, n_states)
for s, a, s_next in moves:
    counts[s, a, s_next] += 1          # tally what happened
```

To plan, roll the model forward on each candidate action sequence, in imagination, and pick the one that ends best. Agents can even learn entirely inside the model (Dreamer does), but may exploit its mistakes: Ha and Schmidhuber's game agent found moves that stopped its imagined monsters firing. A noisier dream fixed it.

## Worked example
From cell A, "right" was tried 3 times: it reached B twice and slipped once, staying on A.
The model: "right" from A reaches B with probability 2/3 and stays on A with 1/3.
If B → C works 2 times in 3 as well, two imagined "right"s reach C with 2/3 × 2/3 = 4/9 ≈ 0.44.

```python check
import multimodal as mm
P = mm.count_world_model([(0, 1, 1), (0, 1, 1), (0, 1, 0), (1, 1, 2), (1, 1, 2), (1, 1, 1)], 3, 2)
assert abs(P[0, 1, 1].item() - 2 / 3) < 1e-6 and abs(P[0, 1, 0].item() - 1 / 3) < 1e-6
assert abs(mm.imagine(P, 0, [1, 1])[2].item() - 4 / 9) < 1e-6
```

## The name
- **world model**: a learned simulator of one environment, not a model of the whole world.
- **imagination**: running that simulator forward with no real actions; some papers say "dreaming".

## Try it
```python
import multimodal as mm
moves = mm.corridor_moves(slip_at=1)           # (cell, action, next cell) examples
P = mm.count_world_model(moves, n_states=5, n_actions=2)
print("right from cell 1:", P[1, 1])           # slipped once in two tries
print("imagine right x2 from 0:", mm.imagine(P, 0, [1, 1]))
print("best plan to cell 4:", mm.plan(P, start=0, goal=4, horizon=5))
# Change: horizon 3. Predict the plan's chance of success.
```

## Break it
- Drop every "left" example (`[m for m in moves if m[1] == 1]`): predict what the model imagines for "left", since unseen moves stay put.
