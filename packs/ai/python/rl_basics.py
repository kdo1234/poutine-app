"""
rl_basics.py -- Phase 10, "Learning by acting": reinforcement learning (RL) with tables small
enough to check by hand, then self-play and tree search on a tiny game.

Plain Python: no torch, no model, nothing loaded. It runs the same under real torch and under
minitorch because it imports neither. Regions fenced `# <concept:ID>` ... `# </concept:ID>` are
the slices a concept page shows.

  Part 1  RL basics      a deterministic gridworld; the discounted return; the Bellman backup
                         and value iteration; greedy moves from values; one-line Q-learning
                         with epsilon-greedy exploration
  Part 2  Self-play      Nim (take 1-3 stones, whoever takes the last stone wins); exhaustive
                         search; Monte Carlo tree search (MCTS) with the PUCT selection rule;
                         self-play that moves a prior table and a value table (stand-ins for
                         AlphaZero's policy and value networks) toward the search's choices
                         and the game results

    python packs/ai/python/rl_basics.py

Values are always from the view of the player (or agent) about to move.
"""

import math
import random

# =====================================================================================
# Part 1 -- RL basics: states, actions, rewards, values
# =====================================================================================
# A state is a square (row, col). An action is a move. Moving into the goal pays +1, into the
# pit -1; both end the episode. Every other move pays 0; bumping an edge or a wall stays put.

MOVES = {"up": (-1, 0), "down": (1, 0), "left": (0, -1), "right": (0, 1)}
ARROWS = {"up": "^", "down": "v", "left": "<", "right": ">"}


class Grid:
    """A deterministic gridworld: rows x cols squares, a goal, an optional pit, optional walls."""

    def __init__(self, rows, cols, goal, pit=None, walls=()):
        self.rows, self.cols, self.goal, self.pit = rows, cols, goal, pit
        self.walls = set(walls)
        self.states = [(r, c) for r in range(rows) for c in range(cols) if (r, c) not in self.walls]

    def is_end(self, s):
        return s == self.goal or s == self.pit

    def actions(self, s):
        return [] if self.is_end(s) else list(MOVES)

    def step(self, s, a):
        """(next state, reward) for taking action `a` in state `s`."""
        dr, dc = MOVES[a]
        s2 = (s[0] + dr, s[1] + dc)
        if not (0 <= s2[0] < self.rows and 0 <= s2[1] < self.cols) or s2 in self.walls:
            s2 = s
        reward = 1.0 if s2 == self.goal else -1.0 if s2 == self.pit else 0.0
        return s2, reward


def corridor():
    """The worked example: four squares in a row, A B C G; reaching G (the goal) pays +1."""
    return Grid(1, 4, goal=(0, 3))


def example_grid():
    """The page's picture: 3 x 4 squares, the goal top right, a pit just below it."""
    return Grid(3, 4, goal=(0, 3), pit=(1, 3))


# <concept:rl-basics>
def discounted_return(rewards, gamma):      # reward now + gamma x next + gamma^2 x the one after ...
    return sum(r * gamma ** t for t, r in enumerate(rewards))
def bellman_backup(grid, V, s, gamma):      # the best move's reward now + discounted value next
    return max(r + gamma * V[s2] for s2, r in (grid.step(s, a) for a in grid.actions(s)))
# </concept:rl-basics>
def value_iteration(grid, gamma, sweeps):   # repeat the backup on every square; values spread
    V = {s: 0.0 for s in grid.states}       # back from the goal one square per sweep
    for _ in range(sweeps):
        V = {s: 0.0 if grid.is_end(s) else bellman_backup(grid, V, s, gamma) for s in grid.states}
    return V


def q_from_v(grid, V, s, gamma):
    """Q(s, a) for every action: its reward now plus the discounted value of where it lands."""
    return {a: r + gamma * V[s2] for a in grid.actions(s) for s2, r in [grid.step(s, a)]}


def policy_from_v(grid, V, gamma):
    """The greedy policy: in each square, the action with the highest Q."""
    out = {}
    for s in grid.states:
        if not grid.is_end(s):
            q = q_from_v(grid, V, s, gamma)
            out[s] = max(q, key=q.get)
    return out


def policy_from_q(grid, Q):
    return {s: max(Q[s], key=Q[s].get) for s in grid.states if not grid.is_end(s)}


def show_values(grid, V):
    """The value table as text, one grid row per line (G = goal, X = pit, # = wall)."""
    lines = []
    for r in range(grid.rows):
        cells = []
        for c in range(grid.cols):
            s = (r, c)
            cells.append("  #  " if s in grid.walls else "  G  " if s == grid.goal else "  X  " if s == grid.pit else f"{V[s]:5.2f}")
        lines.append(" ".join(cells))
    return "\n".join(lines)


def show_policy(grid, policy):
    lines = []
    for r in range(grid.rows):
        row = ""
        for c in range(grid.cols):
            s = (r, c)
            row += "#" if s in grid.walls else "G" if s == grid.goal else "X" if s == grid.pit else ARROWS[policy[s]]
        lines.append(row)
    return "\n".join(lines)


def value_table(grid, V):
    """Rows of numbers for the page's matrix picture (end squares and walls show 0)."""
    return [[round(V.get((r, c), 0.0), 3) for c in range(grid.cols)] for r in range(grid.rows)]


# Q-learning (Watkins 1989) learns Q(s, a) from experience alone: no model of `grid.step`
# is used to plan, only the transitions the agent actually lives through.

def q_update(Q, s, a, r, s2, alpha, gamma, end):   # nudge Q(s, a) toward r + gamma x best Q next
    # <concept:rl-basics>
    target = r + (0.0 if end else gamma * max(Q[s2].values()))
    Q[s][a] += alpha * (target - Q[s][a])
    # </concept:rl-basics>
def epsilon_greedy(q_row, epsilon, rng):           # explore with chance epsilon, else exploit
    return rng.choice(list(q_row)) if rng.random() < epsilon else max(q_row, key=q_row.get)


def q_learning(grid, episodes, alpha, gamma, epsilon, seed=0, start=None, max_steps=50):
    """Tabular Q-learning: each episode starts at `start`, or a random square if None."""
    rng = random.Random(seed)
    starts = [start] if start is not None else [s for s in grid.states if not grid.is_end(s)]
    Q = {s: {a: 0.0 for a in MOVES} for s in grid.states}
    for _ in range(episodes):
        s = rng.choice(starts)
        for _ in range(max_steps):
            a = epsilon_greedy(Q[s], epsilon, rng)
            s2, r = grid.step(s, a)
            q_update(Q, s, a, r, s2, alpha, gamma, grid.is_end(s2))
            s = s2
            if grid.is_end(s):
                break
    return Q


# =====================================================================================
# Part 2 -- Self-play and tree search on Nim
# =====================================================================================
# Nim here: a pile of stones; each turn take 1, 2 or 3; whoever takes the last stone wins.
# A state is the number of stones left, seen by the player about to move. Value +1 = that
# player wins with best play, -1 = loses. A pile of 0 means the previous player just won.

TAKE = (1, 2, 3)


def nim_moves(stones):
    return [t for t in TAKE if t <= stones]


def nim_value(stones, _memo={}):
    """Exhaustive search (negamax): +1 if the player to move can force a win, else -1."""
    if stones == 0:
        return -1
    if stones not in _memo:
        _memo[stones] = max(-nim_value(stones - t) for t in nim_moves(stones))
    return _memo[stones]


# <concept:self-play>
def puct(q, prior, n_parent, n_child, c=1.0):   # how good so far + a bonus for promising,
    return q + c * prior * math.sqrt(n_parent) / (1 + n_child)   # rarely tried moves
# </concept:self-play>


def uniform_prior(stones):
    moves = nim_moves(stones)
    return {t: 1 / len(moves) for t in moves}


def random_rollout(stones, rng):
    """Classic MCTS leaf value: play random moves to the end. +1 if the player to move wins."""
    sign = 1
    while stones > 0:
        stones -= rng.choice(nim_moves(stones))
        sign = -sign
    return -sign  # the player who took the last stone is the one before `sign` flipped


class Tree:
    """Visit counts N and total values W per (state, move), for one search."""

    def __init__(self):
        self.N, self.W = {}, {}

    def q(self, s, t):
        n = self.N.get((s, t), 0)
        return self.W.get((s, t), 0.0) / n if n else 0.0

    def add(self, s, t, v):
        self.N[s, t] = self.N.get((s, t), 0) + 1
        self.W[s, t] = self.W.get((s, t), 0.0) + v

    def visits(self, s):
        return {t: self.N.get((s, t), 0) for t in nim_moves(s)}


def simulate(tree, s, prior, value, expanded):   # one walk down; returns the value for the mover
    if s == 0 or s not in expanded:              # game over (the opponent took the last stone),
        expanded.add(s)                          # or a new leaf: ask the value network
        return -1.0 if s == 0 else value(s)
    # <concept:self-play>
    n = sum(tree.visits(s).values())
    t = max(nim_moves(s), key=lambda t: puct(tree.q(s, t), prior(s)[t], n, tree.N.get((s, t), 0)))
    v = -simulate(tree, s - t, prior, value, expanded)   # the child's value is the opponent's
    tree.add(s, t, v)
    # </concept:self-play>
    return v


def mcts(stones, sims, prior=None, value=None, seed=0):
    """Run `sims` simulations from `stones`; returns the tree. Default prior: uniform; default
    leaf value: one random rollout (classic MCTS). AlphaZero swaps in its networks."""
    rng = random.Random(seed)
    prior = prior or uniform_prior
    value = value or (lambda s: random_rollout(s, rng))
    tree, expanded = Tree(), set()
    for _ in range(sims):
        simulate(tree, stones, prior, value, expanded)
    return tree


def visit_shares(tree, stones):
    """The search's improved policy: each move's share of the root's visits (uniform if the
    search was too short to visit any move: its first simulation only expands the root)."""
    v = tree.visits(stones)
    total = sum(v.values())
    return {t: n / total for t, n in v.items()} if total else uniform_prior(stones)


def mcts_policy(stones, sims, seed=0, prior=None, value=None):
    return {t: round(p, 2) for t, p in visit_shares(mcts(stones, sims, prior, value, seed), stones).items()}


class Tables:
    """Stand-ins for AlphaZero's two networks: a prior (which moves to try) and a value (who is
    winning), one table row per pile size. They start knowing nothing."""

    def __init__(self, max_stones):
        self.prior = {s: uniform_prior(s) for s in range(1, max_stones + 1)}
        self.value = {s: 0.0 for s in range(1, max_stones + 1)}

    def prior_at(self, s):
        return {t: round(p, 2) for t, p in self.prior[s].items()}


def self_play_train(games, sims, seed=0, max_stones=9, lr=0.3):
    """AlphaZero's loop, in tables: play itself with search; then move the prior toward the
    search's visit shares and the value toward the game result, from each mover's view."""
    rng = random.Random(seed)
    net = Tables(max_stones)
    for g in range(games):
        s, history = rng.randint(2, max_stones), []
        while s > 0:
            tree = mcts(s, sims, prior=lambda x: net.prior[x], value=lambda x: net.value[x], seed=seed * 1000 + g)
            pi = visit_shares(tree, s)
            history.append((s, pi))
            s -= rng.choices(list(pi), weights=list(pi.values()))[0]
        z = 1.0  # the last mover won; walking back, the result flips sign each turn
        for s, pi in reversed(history):
            net.value[s] += lr * (z - net.value[s])
            for t in pi:
                net.prior[s][t] += lr * (pi[t] - net.prior[s][t])
            z = -z
    return net


if __name__ == "__main__":
    g = example_grid()
    V = value_iteration(g, 0.9, 10)
    print(show_values(g, V))
    print(show_policy(g, policy_from_v(g, V, 0.9)))
    print({n: nim_value(n) for n in range(1, 9)})
    print(mcts_policy(5, 64))
    net = self_play_train(40, 24)
    print(net.value, net.prior_at(5))
