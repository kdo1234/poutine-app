"""Tests for serving.py (beam search, attention sinks, long context, continuous batching,
PagedAttention): each function's key claim, under real PyTorch and under minitorch (the `M`
fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_serving.py
"""

import contextlib
import importlib
import itertools
import math
import os
import re
import sys
from types import SimpleNamespace

import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

_LOADED = {}


def _load(backend):
    """Import serving.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("serving", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            sv = importlib.import_module("serving")
    finally:
        sys.modules.pop("serving", None)
        if saved is not None:
            sys.modules["serving"] = saved
    ns = SimpleNamespace(torch=lib, sv=sv, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== beam search

def test_beam_finds_the_likelier_pair_greedy_misses(M):
    sv = M.sv
    model = sv.table_model(sv.BEAM_TABLE, sv.BEAM_VOCAB)
    toks, lp = sv.greedy(model, 2)
    assert sv.words(toks) == "mat ." and abs(math.exp(lp) - 0.66 * 0.30) < 1e-6
    beams = sv.beam_search(model, 2, 2)
    assert [sv.words(t) for t, _ in beams] == ["rug .", "mat ."]
    assert abs(math.exp(beams[0][1]) - 0.24 * 0.90) < 1e-6


def test_beam_total_is_a_sum_of_logs_and_matches_brute_force(M):
    sv = M.sv
    model = sv.table_model(sv.BEAM_TABLE, sv.BEAM_VOCAB)
    V = len(sv.BEAM_VOCAB)
    best = max(itertools.product(range(V), repeat=2),
               key=lambda s: model(())[s[0]].item() + model((s[0],))[s[1]].item())
    # With k = V the beam never drops anything, so it finds the true best 2-token draft.
    assert sv.beam_search(model, V, 2)[0][0] == best
    t, lp = sv.beam_search(model, 3, 1)[0]
    assert t == (0,) and abs(lp - math.log(0.66)) < 1e-6


def test_beam_width_one_is_greedy_and_zero_probability_never_kept(M):
    sv = M.sv
    model = sv.table_model(sv.BEAM_TABLE, sv.BEAM_VOCAB)
    assert sv.beam_search(model, 1, 3)[0] == sv.greedy(model, 3)
    for toks, lp in sv.beam_search(model, 4, 2):
        assert lp > float("-inf")                      # "the cat sat on the ." has probability 0


# ================================================================== attention sinks

def test_kept_positions():
    sv = _load("torch").sv
    assert sv.kept_positions(5, 3) == [2, 3, 4]
    assert sv.kept_positions(5, 3, n_sink=1) == [0, 2, 3, 4]
    assert sv.kept_positions(3, 3, n_sink=1) == [0, 1, 2]        # short text: nothing dropped, no repeats
    assert sv.kept_positions(10, 4, n_sink=4) == [0, 1, 2, 3, 6, 7, 8, 9]


def test_dropping_the_sink_shifts_the_output(M):
    torch, sv = M.torch, M.sv
    scores = torch.tensor([3.0, 0.0, 0.0, 0.0, 0.0])
    values = torch.tensor([[0.0], [5.0], [1.0], [2.0], [3.0]])
    out, w = sv.streaming_attend(scores, values, window=3)
    assert [round(x, 2) for x in w.tolist()] == [0.0, 0.0, 0.33, 0.33, 0.33]
    assert abs(out.item() - 2.0) < 1e-5
    out, w = sv.streaming_attend(scores, values, window=3, n_sink=1)
    e3 = math.exp(3)
    assert abs(w[0].item() - e3 / (e3 + 3)) < 1e-5 and round(w[0].item(), 2) == 0.87
    assert w[1].item() == 0.0 and abs(out.item() - 6 / (e3 + 3)) < 1e-5 and round(out.item(), 2) == 0.26
    full_out, full_w = sv.streaming_attend(scores, values, window=5)
    assert abs(full_w.sum().item() - 1) < 1e-6 and round(full_w[0].item(), 2) == 0.83


# ================================================================== long context

def test_interpolation_maps_long_positions_onto_trained_angles(M):
    torch, sv = M.torch, M.sv
    speeds = torch.tensor([90.0, 0.04])
    slow = sv.interpolate(speeds, 4)
    assert torch.allclose(slow, torch.tensor([22.5, 0.01]))
    assert abs(sv.max_angle(0.04, 2048) - 81.92) < 1e-9
    assert abs(sv.max_angle(0.04, 8192) - 327.68) < 1e-9
    assert abs(sv.max_angle(slow[1].item(), 8192) - 81.92) < 1e-4


def test_yarn_leaves_fast_pairs_and_slows_slow_ones(M):
    torch, sv = M.torch, M.sv
    speeds = sv.rope_speeds(8)
    assert abs(speeds[0].item() - math.degrees(1.0)) < 1e-4 and speeds[0] > speeds[1] > speeds[2] > speeds[3]
    y, pi = sv.yarn(speeds, 2048, 4), sv.interpolate(speeds, 4)
    assert torch.allclose(y[:2], speeds[:2])          # dozens of full turns in training: untouched
    assert abs(y[3].item() - pi[3].item()) < 1e-6     # under one turn: slowed like interpolation
    assert pi[2].item() < y[2].item() < speeds[2].item()   # in between: a blend


# ================================================================== continuous batching

def test_continuous_batching_worked_example():
    sv = _load("torch").sv
    steps, done, tl = sv.static_batching([2, 6, 3, 2], 2)
    assert steps == 9 and done[2] == 9 and round(sv.busy_fraction(tl), 2) == 0.72
    assert [row[0] for row in tl] == [1, 1, 0, 0, 0, 0, 3, 3, 3]
    steps, done, tl = sv.continuous_batching([2, 6, 3, 2], 2)
    assert steps == 7 and done == {0: 2, 2: 5, 1: 6, 3: 7} and round(sv.busy_fraction(tl), 2) == 0.93
    assert [row[0] for row in tl] == [1, 1, 3, 3, 3, 4, 4] and [row[1] for row in tl] == [2] * 6 + [0]


def test_continuous_never_slower_and_edge_cases():
    sv = _load("torch").sv
    for lengths in ([5], [1, 1, 1], [3, 1, 4, 1, 5, 9, 2, 6], [7, 7, 7, 7]):
        for slots in (1, 2, 3):
            s_steps, s_done, _ = sv.static_batching(lengths, slots)
            c_steps, c_done, tl = sv.continuous_batching(lengths, slots)
            assert c_steps <= s_steps and sorted(c_done) == list(range(len(lengths)))
            assert sum(1 for row in tl for c in row if c) == sum(lengths)   # every token made once
    assert sv.continuous_batching([], 2)[0] == 0


# ================================================================== PagedAttention

def test_paged_cache_round_trip_and_blocks_taken_only_when_needed(M):
    torch, sv = M.torch, M.sv
    cache = sv.PagedKVCache(n_blocks=6, block_size=4, d=2)
    for t in range(6):                                  # interleave two replies
        cache.append("A", torch.tensor([float(t), 1.0]), torch.tensor([1.0, float(t)]))
        if t < 5:
            cache.append("B", torch.tensor([10.0 + t, 0.0]), torch.tensor([0.0, 10.0 + t]))
    assert cache.tables["A"] == [0, 2] and cache.tables["B"] == [1, 3]   # not side by side in memory
    k, v = cache.gather("A")
    assert k.tolist() == [[float(t), 1.0] for t in range(6)] and v.tolist() == [[1.0, float(t)] for t in range(6)]
    assert cache.gather("B")[0][:, 0].tolist() == [10.0, 11.0, 12.0, 13.0, 14.0]
    assert cache.free == [4, 5]
    cache.release("A")
    assert cache.free == [4, 5, 0, 2]


def test_paged_fork_shares_then_copies_on_write(M):
    torch, sv = M.torch, M.sv
    cache = sv.PagedKVCache(n_blocks=5, block_size=4, d=1)
    for t in range(6):                                  # a 6-token prompt: blocks 0 (full) and 1 (half)
        cache.append("prompt", torch.tensor([float(t)]), torch.tensor([float(t)]))
    cache.fork("prompt", "reply2")
    assert cache.tables["reply2"] == [0, 1] and cache.refs[:2] == [2, 2] and cache.free == [2, 3, 4]
    cache.append("reply2", torch.tensor([99.0]), torch.tensor([99.0]))
    assert cache.tables["reply2"] == [0, 2] and cache.refs[:3] == [2, 1, 1]   # full block still shared
    assert cache.gather("reply2")[0].flatten().tolist() == [0.0, 1.0, 2.0, 3.0, 4.0, 5.0, 99.0]
    assert cache.gather("prompt")[0].flatten().tolist() == [0.0, 1.0, 2.0, 3.0, 4.0, 5.0]
    cache.release("reply2")
    assert cache.free == [3, 4, 2] and cache.refs[0] == 1


def test_waste():
    sv = _load("torch").sv
    assert sv.reserved_waste([6], 16) == 10 and sv.paged_waste([6], 4) == 2
    assert sv.paged_waste([8, 4, 1], 4) == 3 and sv.paged_waste([], 4) == 0


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
PAGES = {"beam-search", "attention-sinks", "long-context", "continuous-batching", "paged-attention"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "serving.py"), encoding="utf-8") as f:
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
                assert cid not in [s[0] for s in stack], f"line {n}: {cid} nested in itself"
                stack.append((cid, n))
                seen.add(cid)
    assert not stack, f"unclosed: {stack}"
    assert seen == PAGES


def test_marker_regions_are_short():
    """A page shows each region; keep them readable (<= 8 lines each)."""
    with open(os.path.join(LEARN, "serving.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at = {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                assert n - open_at[m.group(2)] - 1 <= 8, f"{m.group(2)} region at line {n} too long"
            else:
                open_at[m.group(2)] = n
