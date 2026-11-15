"""Tests for rl_basics.py (Phase 10, learning by acting): each function's key claim.

rl_basics.py is plain Python (no torch), so one run covers both backends; `test_imports_under_minitorch`
checks it also loads with minitorch installed as `torch`, as in the app.

Run:  python -m pytest packs/ai/python/tests/test_rl_basics.py
"""

import contextlib
import importlib
import os
import random
import re
import sys

import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

import rl_basics as rl  # noqa: E402

GAMMA = 0.9


def test_imports_under_minitorch():
    saved = sys.modules.pop("rl_basics", None)
    try:
        with minitorch.as_torch():
            mod = importlib.import_module("rl_basics")
            assert mod.nim_value(4) == -1
            assert round(mod.value_iteration(mod.corridor(), GAMMA, 3)[(0, 0)], 3) == 0.81
    finally:
        sys.modules.pop("rl_basics", None)
        if saved is not None:
            sys.modules["rl_basics"] = saved


# ================================================================== part 1: RL basics

def test_discounted_return():
    assert abs(rl.discounted_return([0, 0, 1], GAMMA) - 0.81) < 1e-12
    assert abs(rl.discounted_return([1, 1, 1], 0.5) - 1.75) < 1e-12
    assert rl.discounted_return([5, 100], 0.0) == 5
    assert rl.discounted_return([], GAMMA) == 0


def test_grid_step_rules():
    g = rl.example_grid()
    assert g.step((0, 2), "right") == ((0, 3), 1.0)          # into the goal
    assert g.step((2, 3), "up") == ((1, 3), -1.0)            # into the pit
    assert g.step((0, 0), "up") == ((0, 0), 0.0)             # bump the edge: stay put
    assert g.is_end((0, 3)) and g.is_end((1, 3)) and g.actions((0, 3)) == []
    walled = rl.Grid(1, 3, goal=(0, 2), walls=[(0, 1)])
    assert walled.step((0, 0), "right") == ((0, 0), 0.0) and (0, 1) not in walled.states


def test_value_iteration_spreads_one_square_per_sweep():
    g = rl.corridor()
    A, B, C = (0, 0), (0, 1), (0, 2)
    v1, v2, v3 = (rl.value_iteration(g, GAMMA, n) for n in (1, 2, 3))
    assert (v1[C], v1[B], v1[A]) == (1.0, 0.0, 0.0)
    assert abs(v2[B] - 0.9) < 1e-12 and v2[A] == 0.0
    assert abs(v3[A] - 0.81) < 1e-12
    # converged: the value equals the discounted return of the best path
    assert abs(rl.value_iteration(g, GAMMA, 20)[A] - rl.discounted_return([0, 0, 1], GAMMA)) < 1e-12


def test_bellman_fixed_point_and_example_table():
    g = rl.example_grid()
    V = rl.value_iteration(g, GAMMA, 20)
    for s in g.states:
        if not g.is_end(s):
            assert abs(rl.bellman_backup(g, V, s, GAMMA) - V[s]) < 1e-12
    assert rl.value_table(g, V) == [[0.81, 0.9, 1.0, 0.0], [0.729, 0.81, 0.9, 0.0], [0.656, 0.729, 0.81, 0.729]]
    assert rl.show_policy(g, rl.policy_from_v(g, V, GAMMA)) == ">>>G\n^^^X\n^^^<"
    assert "G" in rl.show_values(g, V) and "X" in rl.show_values(g, V)


def test_q_from_v_and_greedy_policy():
    g = rl.corridor()
    V = rl.value_iteration(g, GAMMA, 10)
    q = rl.q_from_v(g, V, (0, 1), GAMMA)
    assert abs(q["left"] - 0.729) < 1e-12 and abs(q["right"] - 0.9) < 1e-12
    assert rl.policy_from_v(g, V, GAMMA)[(0, 1)] == "right"


def test_gamma_one_makes_every_square_equal():
    g = rl.example_grid()
    V = rl.value_iteration(g, 1.0, 20)
    assert all(abs(V[s] - 1.0) < 1e-12 for s in g.states if not g.is_end(s))


def test_q_update_moves_halfway_to_target():
    Q = {s: {a: 0.0 for a in rl.MOVES} for s in rl.corridor().states}
    rl.q_update(Q, (0, 2), "right", 1.0, (0, 3), 0.5, GAMMA, end=True)
    assert Q[(0, 2)]["right"] == 0.5
    rl.q_update(Q, (0, 2), "right", 1.0, (0, 3), 0.5, GAMMA, end=True)
    assert Q[(0, 2)]["right"] == 0.75
    # not an end: the target bootstraps from the best Q next
    rl.q_update(Q, (0, 1), "right", 0.0, (0, 2), 1.0, GAMMA, end=False)
    assert abs(Q[(0, 1)]["right"] - GAMMA * 0.75) < 1e-12


def test_epsilon_greedy():
    row = {"up": 0.1, "down": 0.7, "left": 0.2, "right": 0.0}
    rng = random.Random(0)
    assert all(rl.epsilon_greedy(row, 0.0, rng) == "down" for _ in range(20))
    picks = {rl.epsilon_greedy(row, 1.0, rng) for _ in range(200)}
    assert picks == set(row)


def test_q_learning_finds_the_value_iteration_policy():
    g = rl.example_grid()
    Q = rl.q_learning(g, episodes=200, alpha=0.5, gamma=GAMMA, epsilon=0.2)
    V = rl.value_iteration(g, GAMMA, 20)
    assert rl.policy_from_q(g, Q) == rl.policy_from_v(g, V, GAMMA)
    assert abs(max(Q[(0, 0)].values()) - 0.81) < 1e-3


def test_q_learning_without_exploration_is_stuck():
    g = rl.example_grid()
    Q = rl.q_learning(g, episodes=200, alpha=0.5, gamma=GAMMA, epsilon=0.0)
    # ties go to "up", so it bumps edges (or falls in the pit) and never once reaches the goal
    assert all(v <= 0.0 for s in g.states for v in Q[s].values())
    assert rl.policy_from_q(g, Q)[(0, 2)] == "up"


# ================================================================== part 2: self-play

def test_nim_exhaustive_search():
    assert [rl.nim_value(n) for n in range(0, 10)] == [-1, 1, 1, 1, -1, 1, 1, 1, -1, 1]
    assert rl.nim_moves(2) == [1, 2]


def test_random_rollout_sign():
    rng = random.Random(0)
    assert rl.random_rollout(0, rng) == -1          # the opponent already took the last stone
    assert all(rl.random_rollout(1, rng) == 1 for _ in range(5))
    # from 2, the mover wins by taking 2 and loses by taking 1 then watching the opponent take 1
    assert {rl.random_rollout(2, rng) for _ in range(50)} == {-1, 1}


def test_puct():
    assert abs(rl.puct(0.5, 0.6, 16, 3) - 1.1) < 1e-12
    assert abs(rl.puct(0.8, 0.1, 16, 7) - 0.85) < 1e-12
    assert rl.puct(0.3, 0.9, 0, 0) == 0.3
    assert rl.puct(0.0, 0.5, 16, 0) > rl.puct(0.0, 0.5, 16, 10)   # the bonus shrinks with tries


def test_mcts_finds_the_winning_move():
    for n, best in [(5, 1), (6, 2), (7, 3)]:
        shares = rl.mcts_policy(n, 256)
        assert max(shares, key=shares.get) == best, (n, shares)
    assert rl.mcts_policy(5, 64) == {1: 0.9, 2: 0.06, 3: 0.03}      # the page's picture


def test_visit_shares_fallback_and_sum():
    tree = rl.mcts(5, 1)
    assert rl.visit_shares(tree, 5) == rl.uniform_prior(5)
    assert abs(sum(rl.visit_shares(rl.mcts(9, 40), 9).values()) - 1) < 1e-12


def test_self_play_learns_lost_piles_and_winning_moves():
    net = rl.self_play_train(games=30, sims=24)
    assert net.value[4] < -0.9 and net.value[8] < -0.5
    assert all(net.value[n] > 0.5 for n in (2, 5, 6, 7))
    assert max(net.prior[5], key=net.prior[5].get) == 1
    assert max(net.prior[7], key=net.prior[7].get) == 3
    assert rl.self_play_train(games=30, sims=1).prior_at(5) == {1: 0.33, 2: 0.33, 3: 0.33}


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
TRAIL = {"rl-basics", "self-play"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "rl_basics.py"), encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            if not re.match(r"\s*#\s*</?concept:", line):
                continue
            m = MARKER.search(line)
            assert m and line.strip() == m.group(0), f"line {n}: {line!r}"
            closing, cid = m.group(1) == "/", m.group(2)
            assert cid in ids, f"line {n}: unknown concept id {cid!r}"
            if closing:
                assert stack and stack[-1][0] == cid, f"line {n}: unbalanced close {cid}"
                assert n - stack[-1][1] > 1, f"line {n}: empty region {cid}"
                stack.pop()
            else:
                assert not stack, f"line {n}: nested region {cid}"
                stack.append((cid, n))
                seen.add(cid)
    assert not stack, f"unclosed region(s): {stack}"
    assert seen == TRAIL


def test_marker_regions_are_short():
    """A page shows each region; keep them readable (<= 10 lines each)."""
    with open(os.path.join(LEARN, "rl_basics.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at = {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                assert n - open_at[m.group(2)] - 1 <= 10, f"{m.group(2)} region at line {n} too long"
            else:
                open_at[m.group(2)] = n
