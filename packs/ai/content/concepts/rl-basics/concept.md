+++
slug = "rl-basics"
tier = "core"
review = "draft"
code = ["rl-basics"]

# Deeper roots: Bellman's dynamic programming (1957) gives the equation; Watkins' 1989 PhD thesis,
# "Learning from Delayed Rewards", introduced Q-learning; the 1992 paper below proves it converges.
why = "Games, robots and RLHF all learn from rewards; values let an agent plan for rewards that come later."
key_points = ["Return: future rewards added up, each step discounted by γ", "Bellman: worth = best reward now + γ × next state's worth", "Q-learning learns action values from tries; ε-greedy keeps it exploring"]

[pretest]
question = "Your third move earns 1; the first two earn 0. With a discount of 0.9 per step, what is that worth now?"
answer = "0.81: the third reward is discounted twice, 0.9 × 0.9."

[mistake]
wrong = "A state's value is the reward you get for being there."
right = "Value is all the discounted reward still to come, acting well. The square beside the goal pays nothing itself, yet is worth 1."

[paper]
title = "Q-learning"
authors = ["Christopher J. C. H. Watkins", "Peter Dayan"]
venue = "Machine Learning, vol. 8"
year = 1992
arxiv = ""
doi = "10.1007/BF00992698"
url = ""

[viz]
primitive = "matrix"
[viz.params]
rowLabels = ["row 1", "row 2", "row 3"]
colLabels = ["col 1", "col 2", "col 3", "col 4"]
data = [
  [0.81, 0.9, 1.0, 0.0],
  [0.729, 0.81, 0.9, 0.0],
  [0.656, 0.729, 0.81, 0.729],
]
showValues = true
caption = "Value iteration on a 3 × 4 grid, γ = 0.9. Top right is the goal (+1 to step in), below it a pit (−1); both end the game, so they show 0. Each square is worth 0.9 × its best neighbour."

[[cards]]
id = "predict-0-9-goal-paying"
type = "predict"
front = "γ = 0.9 and the goal, paying 1, is 3 moves away. What is the start square worth?"
back = "0.81: the reward arrives on the third move, discounted twice (0.9 × 0.9)."

[[cards]]
id = "why-q-learning-need-greedy"
type = "why"
front = "Why does Q-learning need ε-greedy exploration?"
back = "Always taking the best-looking move never tries the others, so it never learns they're better."

[[cards]]
id = "code-write-discounted-return-rewards"
type = "code"
front = "Write `discounted_return(rewards, gamma)`: each reward times gamma to the power of its step, added up."
exercise = "discounted-return"
back = "`sum(r * gamma ** t for t, r in enumerate(rewards))`"

[[explainers]]
title = "Part 1: Key Concepts in RL"
by = "OpenAI Spinning Up"
url = "https://spinningup.openai.com/en/latest/spinningup/rl_intro.html#bellman-equations"
kind = "course"
note = "Agent, environment, return, V and Q defined cleanly, then the Bellman equations."

[[explainers]]
title = "RL Course by David Silver - Lecture 3: Planning by Dynamic Programming"
by = "David Silver (Google DeepMind, UCL)"
url = "https://www.youtube.com/watch?v=Nd1-UUMVfz4"
kind = "video"
note = "Value iteration worked on small gridworlds, sweep by sweep, from the classic UCL course."

[[explainers]]
title = "A (Long) Peek into Reinforcement Learning"
by = "Lilian Weng"
url = "https://lilianweng.github.io/posts/2018-02-19-rl-overview/"
kind = "article"
note = "One-page map of RL: MDPs, Bellman equations, Q-learning, exploration, policy gradient, AlphaGo Zero."
+++

## In one sentence
Reinforcement learning trains an agent by trial and reward; value methods learn each state's worth in future reward.

## Picture it
Hikers in fog: once one reaches the hut, the spot before it feels "good", then the one before that. Breaks down where: hikers remember trails; here, worth spreads one square per sweep.

## How it works
An **agent** sees a **state** and takes an **action**; the **environment** returns a **reward** and the next state. The **return** adds up the rewards to come, each step further discounted by γ. A state's **value** V(s) is the return it promises, acting well; Q(s, a) is that, starting with action a.

$$V(s) = \max_a \big[\, r(s, a) + \gamma \, V(s') \,\big]$$

In words: a state is worth its best move's reward now plus γ times the value where it lands (the Bellman equation). **Value iteration** repeats this everywhere until values settle. Q-learning learns Q from tries instead:
```
Q[s][a] += alpha * (r + gamma * max(Q[s2].values()) - Q[s][a])
```
Policy gradient learns the policy itself; value methods learn worth, then act greedily.

## Worked example
Squares A B C G in a row; stepping into G pays 1, other moves 0; γ = 0.9. Walking right from A: return = 0 + 0.9 × 0 + 0.9² × 1 = 0.81.
Value iteration, all values 0 at first. Sweep 1: V(C) = 1 + 0.9 × 0 = 1. Sweep 2: V(B) = 0 + 0.9 × 1 = 0.9. Sweep 3: V(A) = 0.9 × 0.9 = 0.81, the same as the return.
From B: Q(B, left) = 0 + 0.9 × V(A) = 0.729, below Q(B, right) = 0.9, so the greedy move is right.
Q-learning with α = 0.5 and Q(C, right) = 0: one try gives 0 + 0.5 × (1 − 0) = 0.5; a second, 0.75.
```python check
import rl_basics as rl
g = rl.corridor()
A, B, C = (0, 0), (0, 1), (0, 2)
assert abs(rl.discounted_return([0, 0, 1], 0.9) - 0.81) < 1e-12
assert [round(rl.value_iteration(g, 0.9, n)[s], 3) for n, s in [(1, C), (1, B), (2, B), (2, A), (3, A)]] == [1.0, 0.0, 0.9, 0.0, 0.81]
V = rl.value_iteration(g, 0.9, 10)
q = rl.q_from_v(g, V, B, 0.9)
assert round(q["left"], 3) == 0.729 and round(q["right"], 3) == 0.9 and rl.policy_from_v(g, V, 0.9)[B] == "right"
Q = {s: {a: 0.0 for a in rl.MOVES} for s in g.states}
rl.q_update(Q, C, "right", 1.0, (0, 3), 0.5, 0.9, end=True)
assert Q[C]["right"] == 0.5
rl.q_update(Q, C, "right", 1.0, (0, 3), 0.5, 0.9, end=True)
assert Q[C]["right"] == 0.75
assert rl.value_table(rl.example_grid(), rl.value_iteration(rl.example_grid(), 0.9, 10)) == [[0.81, 0.9, 1.0, 0.0], [0.729, 0.81, 0.9, 0.0], [0.656, 0.729, 0.81, 0.729]]
```

## The name
- **MDP** (Markov decision process): this loop, when the next state depends only on the current state and action.
- **Q**: an action's value ("quality").
- **ε-greedy**: usually the best move, sometimes random.

## Try it
```python
import rl_basics as rl
grid = rl.example_grid()                  # 3 x 4 squares: G = goal (+1), X = pit (-1)
for sweeps in [1, 2, 3, 6]:
    V = rl.value_iteration(grid, gamma=0.9, sweeps=sweeps)
    print(f"after {sweeps} sweeps:\n{rl.show_values(grid, V)}")
print("greedy moves from the values:\n" + rl.show_policy(grid, rl.policy_from_v(grid, V, 0.9)))
Q = rl.q_learning(grid, episodes=200, alpha=0.5, gamma=0.9, epsilon=0.2)   # learns from tries alone
print("Q-learning's greedy moves:\n" + rl.show_policy(grid, rl.policy_from_q(grid, Q)))
# Change: gamma=0.5 in both. Predict the bottom-left value, then check.
```

## Break it
- Set `gamma=1.0`. Every square is now worth 1. Why does the greedy policy walk into a wall forever?
- Set `epsilon=0` in `q_learning`. With every Q starting at 0, why does it never find the goal?

## Exercises
### discounted-return
Write `discounted_return(rewards, gamma)`: the reward at step t (counting from 0) is multiplied by gamma to the power t, and all are added up.

```python
def discounted_return(rewards, gamma):
    ...
```
```python solution
def discounted_return(rewards, gamma):
    return sum(r * gamma ** t for t, r in enumerate(rewards))
```
```python test
result = discounted_return([0, 0, 1], 0.9)
assert result is not None and abs(result - 0.81) < 1e-9, "the reward on step 2 is discounted twice"
assert abs(discounted_return([1, 1, 1], 0.5) - 1.75) < 1e-9
assert abs(discounted_return([5, 100, 100], 0.0) - 5) < 1e-9, "gamma = 0: only the reward now counts"
assert abs(discounted_return([1, 1, 1, 1], 1.0) - 4) < 1e-9, "gamma = 1: no discount"
# Edge case: an episode with no rewards is worth 0.
assert discounted_return([], 0.9) == 0
```
