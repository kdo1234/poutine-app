"""Tests for decisions.py (Phase 6, fast decisions): each function's key claim, under real
PyTorch and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_decisions.py
"""

import contextlib
import importlib
import math
import os
import re
import sys
from types import SimpleNamespace

import numpy as np
import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

_LOADED = {}


def _load(backend):
    """Import decisions.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("decisions", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            F = importlib.import_module("torch.nn.functional")
            dm = importlib.import_module("decisions")
    finally:
        sys.modules.pop("decisions", None)
        if saved is not None:
            sys.modules["decisions"] = saved
    ns = SimpleNamespace(torch=lib, F=F, dm=dm, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== classification heads

def test_heads_give_the_pages_numbers(M):
    dm = M.dm
    h, w = dm.example_state(), dm.example_heads()
    assert abs(dm.yes_no(h, w["animal"]).item() - 1 / (1 + math.exp(-1))) < 1e-6       # 0.73
    probs = dm.pick_one(h, w["where"]).tolist()
    assert [round(p, 2) for p in probs] == [0.66, 0.24, 0.1] and abs(sum(probs) - 1) < 1e-6
    assert abs(dm.score(h, w["calm"], 0.0, 10.0).item() - 5.0) < 1e-6


def test_answers_never_leave_the_menu(M):
    torch, dm = M.torch, M.dm
    torch.manual_seed(0)
    for _ in range(20):
        h = torch.randn(4) * 50                                    # wild states
        assert 0.0 <= dm.yes_no(h, torch.randn(4)).item() <= 1.0
        p = dm.pick_one(h, torch.randn(3, 4))
        assert tuple(p.shape) == (3,) and abs(p.sum().item() - 1) < 1e-5
        assert 2.0 <= dm.score(h, torch.randn(4), 2.0, 7.0).item() <= 7.0


# ================================================================== calibration

def test_reliability_and_ece(M):
    dm = M.dm
    conf, correct = dm.overconfident_answers()
    rows = dm.reliability(conf, correct)
    assert [(round(c, 2), round(a, 2), n) for c, a, n in rows] == [(0.6, 0.5, 10), (0.9, 0.7, 10)]
    # gaps 0.1 and 0.2, each bin half the answers
    assert abs(dm.expected_calibration_error(conf, correct) - 0.15) < 1e-6


def test_perfectly_calibrated_has_zero_ece(M):
    torch, dm = M.torch, M.dm
    conf = torch.tensor([0.8] * 10)
    correct = torch.tensor([1.0] * 8 + [0.0] * 2)
    assert dm.expected_calibration_error(conf, correct) < 1e-6
    # a confidence of exactly 1.0 lands in the top bin, not off the end
    assert dm.reliability(torch.tensor([1.0]), torch.tensor([1.0]))[0][2] == 1


def test_accurate_is_not_calibrated(M):
    torch, dm = M.torch, M.dm
    correct = torch.tensor([1.0] * 9 + [0.0])                     # 90% accurate
    honest, overconfident = torch.tensor([0.9] * 10), torch.tensor([0.999] * 10)
    assert dm.expected_calibration_error(honest, correct) < 1e-6
    assert abs(dm.expected_calibration_error(overconfident, correct) - 0.099) < 1e-4
    # both proper scores prefer the honest one
    assert dm.brier_score(honest, correct).item() < dm.brier_score(overconfident, correct).item()
    assert dm.log_loss(honest, correct).item() < dm.log_loss(overconfident, correct).item()


def test_brier_and_log_loss_values(M):
    torch, dm = M.torch, M.dm
    p = torch.tensor([0.8, 0.8])
    assert abs(dm.brier_score(p, torch.tensor([1.0, 0.0])).item() - (0.04 + 0.64) / 2) < 1e-6
    assert abs(dm.log_loss(torch.tensor([0.8]), torch.tensor([1.0])).item() + math.log(0.8)) < 1e-6
    assert abs(dm.log_loss(torch.tensor([0.8]), torch.tensor([0.0])).item() + math.log(0.2)) < 1e-5


def test_temperature_scaling(M):
    torch, F, dm = M.torch, M.F, M.dm
    logits, labels = dm.overconfident_logits()
    T = dm.fit_temperature(logits, labels)
    assert abs(T - 3 / math.log(7 / 3)) < 0.05                    # softmax(3/T, 0) = 0.7, 0.3
    before = F.softmax(logits, dim=-1)[0, 0].item()
    after = F.softmax(logits / T, dim=-1)[0, 0].item()
    assert before > 0.95 and abs(after - 0.7) < 0.01
    # the top pick never changes, so accuracy is untouched
    assert torch.equal(logits.argmax(dim=-1), (logits / T).argmax(dim=-1))
    # an already-honest model keeps temperature 1
    honest = torch.tensor([[math.log(7 / 3), 0.0]] * 10)
    assert abs(dm.fit_temperature(honest, labels) - 1.0) < 0.05


def test_temperature_scaling_on_the_reliability_example(M):
    """The calibration page's chart: T = 2.7 moves 0.9 -> 0.69 and 0.6 -> 0.54, and the page's
    worked line: logits [2, 0] give 0.88; divided by 2, 0.73."""
    torch, F, dm = M.torch, M.F, M.dm
    conf, correct = dm.overconfident_answers()
    logits, labels = dm.answers_as_logits(conf, correct)
    assert torch.allclose(F.softmax(logits, dim=-1)[:, 0], conf, atol=1e-6)
    T = dm.fit_temperature(logits, labels)
    assert abs(T - 2.7) < 1e-6
    after = dm.scale_confidence(torch.tensor([0.9, 0.6]), T).tolist()
    assert [round(c, 2) for c in after] == [0.69, 0.54]
    scaled = dm.scale_confidence(conf, T)
    assert dm.expected_calibration_error(scaled, correct) < dm.expected_calibration_error(conf, correct) / 4
    two = torch.tensor([2.0, 0.0])
    assert round(F.softmax(two, dim=-1)[0].item(), 2) == 0.88 and round(F.softmax(two / 2, dim=-1)[0].item(), 2) == 0.73


# ================================================================== conformal prediction

def test_conformal_threshold_worked_example(M):
    torch, dm = M.torch, M.dm
    held = dm.held_out_probs()
    assert abs(dm.conformal_threshold(held) - 0.6) < 1e-6              # place 9 of 9
    assert abs(dm.conformal_threshold(held, 0.8) - 0.5) < 1e-6         # place 8 of 9
    assert dm.conformal_threshold(held[:3]) == math.inf                # too few to promise 90%
    shuffled = held[torch.tensor([8, 0, 6, 1, 7, 3, 2, 5, 4])]
    assert abs(dm.conformal_threshold(shuffled) - 0.6) < 1e-6          # order doesn't matter


def test_answer_sets_act_or_abstain(M):
    dm = M.dm
    q, opts, qs = dm.conformal_threshold(dm.held_out_probs()), ["mat", "rug", "moon"], dm.where_questions()
    assert dm.answer_set(qs["the cat sat on the"], opts, q) == ["mat"]
    assert dm.answer_set(qs["the cat slept on the"], opts, q) == ["mat", "rug"]
    assert dm.answer_set(qs["the cat ate the"], opts, q) == []
    assert [dm.act_or_abstain(p, opts, q) for p in qs.values()] == ["mat", "abstain", "abstain"]
    # a lower coverage means a smaller threshold and smaller sets
    q80 = dm.conformal_threshold(dm.held_out_probs(), 0.8)
    assert dm.answer_set(qs["the cat slept on the"], opts, q80) == []
    # infinity keeps everything
    assert dm.answer_set(qs["the cat ate the"], opts, math.inf) == opts


def test_conformal_coverage_holds_for_any_model(M):
    """On questions from one source, the set holds the truth at least ~90% of the time, whether
    the model's probabilities are honest or badly overconfident; the bad model's sets are bigger."""
    torch, dm = M.torch, M.dm
    rng = np.random.default_rng(0)
    for skill in (0.9, 0.5):                                  # a good model, then a poor one
        # the probability each model gives the true answer, over 400 questions
        good = rng.random(400) < skill
        p_true = np.where(good, rng.uniform(0.5, 0.99, 400), rng.uniform(0.01, 0.5, 400))
        rate = dm.coverage_rate(torch.tensor(p_true.tolist()))
        assert 0.88 <= rate <= 0.94, (skill, rate)
    good_q = dm.conformal_threshold(torch.tensor(rng.uniform(0.6, 0.99, 99).tolist()))
    poor_q = dm.conformal_threshold(torch.tensor(rng.uniform(0.05, 0.99, 99).tolist()))
    assert poor_q > good_q                                    # the poor model keeps more answers


# ================================================================== parallel decoding

def test_parallel_pairs_mix_translations(M):
    torch, dm = M.torch, M.dm
    joint = dm.translator_joint()
    assert torch.allclose(dm.parallel_pair_probs(joint), torch.full((2, 2), 0.25))
    assert abs(dm.mixed_chance(joint) - 0.5) < 1e-6              # half the outputs mix
    assert torch.allclose(dm.autoregressive_pair_probs(joint), joint)


def test_parallel_is_exact_when_independent(M):
    torch, dm = M.torch, M.dm
    p1, p2 = torch.tensor([0.3, 0.7]), torch.tensor([0.6, 0.4])
    joint = p1.view(-1, 1) * p2.view(1, -1)                      # two unrelated questions
    assert torch.allclose(dm.parallel_pair_probs(joint), joint, atol=1e-6)


def test_model_runs():
    import decisions as dm
    assert dm.model_runs(20, parallel=False) == 20 and dm.model_runs(20, parallel=True) == 1


# ================================================================== decision models

def test_decide_answers_every_type(M):
    dm = M.dm
    out = dm.decide(dm.example_state(), dm.example_questions())
    assert set(out) == {"animal mentioned?", "where is the cat?", "how calm, 0-10?"}
    assert abs(out["animal mentioned?"] - 0.731) < 1e-3
    assert list(out["where is the cat?"]) == ["mat", "rug", "moon"]
    assert abs(sum(out["where is the cat?"].values()) - 1) < 1e-6
    assert abs(out["how calm, 0-10?"] - 5.0) < 1e-6


def test_answers_do_not_depend_on_each_other(M):
    dm = M.dm
    h, qs = dm.example_state(), dm.example_questions()
    alone = dm.decide(h, {"how calm, 0-10?": qs["how calm, 0-10?"]})
    assert alone["how calm, 0-10?"] == dm.decide(h, qs)["how calm, 0-10?"]


def test_log_score_reward_values():
    import decisions as dm
    assert abs(dm.log_score_reward(0.8, True) - math.log(0.8)) < 1e-12        # -0.22
    assert abs(dm.log_score_reward(0.8, False) - math.log(0.2)) < 1e-12       # -1.61
    assert dm.log_score_reward(0.99, False) < dm.log_score_reward(0.6, False)  # confident + wrong


def test_proper_scoring_rules_reward_honesty():
    import decisions as dm
    for truth in (0.2, 0.5, 0.7, 0.9):
        assert abs(dm.best_report(truth) - truth) < 1e-9
        assert abs(dm.best_report(truth, dm.brier_reward) - truth) < 1e-9
    # right-or-wrong is not proper: 0.51 and 0.99 earn the same when the truth is 0.7
    a = dm.expected_reward(0.51, 0.7, dm.right_or_wrong_reward)
    b = dm.expected_reward(0.99, 0.7, dm.right_or_wrong_reward)
    assert abs(a - b) < 1e-12 and abs(a - 0.7) < 1e-12
    # the log score does tell them apart, and prefers the honest 0.7 to both
    honest = dm.expected_reward(0.7, 0.7)
    assert honest > dm.expected_reward(0.99, 0.7) and honest > dm.expected_reward(0.51, 0.7)


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
TRAIL = {"classification-head", "calibration", "conformal-prediction", "parallel-decoding", "decision-models"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "decisions.py"), encoding="utf-8") as f:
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
    assert seen == TRAIL


def test_marker_regions_are_short():
    """A page shows each region; keep them readable (<= 8 lines each)."""
    with open(os.path.join(LEARN, "decisions.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at = {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                assert n - open_at[m.group(2)] - 1 <= 8, f"{m.group(2)} region at line {n} too long"
            else:
                open_at[m.group(2)] = n
