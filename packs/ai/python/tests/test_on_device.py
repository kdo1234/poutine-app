"""Tests for on_device.py (hardware step 113: unified memory, MLX, inference chips): each
function's key claim, under real PyTorch and under minitorch (the `M` fixture runs every test
twice; the module is plain Python, so both must agree).

Run:  python -m pytest packs/ai/python/tests/test_on_device.py
"""

import contextlib
import importlib
import os
import re
import sys
from types import SimpleNamespace

import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

_LOADED = {}


def _load(backend):
    """Import on_device.py afresh with `torch` = real torch or minitorch installed."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("on_device", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            od = importlib.import_module("on_device")
    finally:
        sys.modules.pop("on_device", None)
        if saved is not None:
            sys.modules["on_device"] = saved
    ns = SimpleNamespace(torch=lib, od=od, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== unified memory

def test_quantized_sizes(M):
    od = M.od
    assert abs(od.quantized_gb(od.GPT2_SMALL_PARAMS) - 0.06975) < 1e-12
    assert od.quantized_gb(8e9) == 4.5 and od.quantized_gb(70e9) == 39.375
    assert od.quantized_gb(8e9, bits=16, scale_bits=0) == 16.0     # bf16, no scales


def test_decode_ceiling_and_fit(M):
    od = M.od
    assert od.decode_ceiling(4.5, 153) == 34.0
    assert round(od.decode_ceiling(4.5, 614)) == 136 and round(od.decode_ceiling(39.375, 614), 1) == 15.6
    assert not od.fits(39.375, od.RTX_5090_GB) and od.fits(39.375, od.APPLE["MacBook Pro M5 Max"]["mem_gb"])
    assert not od.fits(39.375, od.APPLE["iPad Pro M5"]["mem_gb"])
    assert round(od.M5_GB_S / od.M4_GB_S - 1, 2) == 0.27    # Apple rounds 153 / 120 to "28%"


def test_apple_table_marks_what_does_not_fit(M):
    rows = M.od.apple_table([8e9, 70e9])
    assert len(rows) == 6
    ipad_70b = [r for r in rows if r[0] == "iPad Pro M5" and r[1] == 70e9][0]
    assert ipad_70b[3] is False and ipad_70b[4] is None
    ultra = [r for r in rows if r[0] == "Mac Studio M5 Ultra"]
    assert all(r[3] for r in ultra) and ultra[0][4] > ultra[1][4]


# ================================================================== MLX lazy evaluation

def test_nothing_runs_until_evaluate(M):
    od = M.od
    x = od.leaf("x", [1, 2, 3])
    a = x * 2
    b = a * a
    c = a + 1
    assert a.value is None and b.value is None and c.value is None
    done = []
    assert od.evaluate(c, done) == [3.0, 5.0, 7.0]
    assert done == ["(x*2)", "((x*2)+1)"] and b.value is None     # b was never asked for


def test_evaluate_reuses_computed_nodes(M):
    od = M.od
    x = od.leaf("x", [1, 2])
    a = x * 3
    first, second = [], []
    od.evaluate(a + 1, first)
    assert od.evaluate(a * a, second) == [9.0, 36.0]
    assert first == ["(x*3)", "((x*3)+1)"] and second == ["((x*3)*(x*3))"]   # a not recomputed
    assert od.evaluate(x, []) == [1.0, 2.0]                                  # a leaf: nothing to run


def test_lazy_loading_halves_peak_memory(M):
    od = M.od
    assert od.eager_peak_mb(od.GPT2_SMALL_PARAMS) == 496.0
    assert od.lazy_peak_mb(od.GPT2_SMALL_PARAMS) == 248.0


# ================================================================== inference chips

def test_chips_needed(M):
    od = M.od
    assert od.chips_for(140, 0.5) == 280 and od.chips_for(140, 44) == 4 and od.chips_for(140, 288) == 1
    assert od.chips_for(0.248, 0.5) == 1          # GPT-2 small in bf16 fits one LPU


def test_time_per_token(M):
    od = M.od
    assert od.ms_per_token(140, "B300") == 17.5
    assert round(od.ms_per_token(140, "Groq 3 LPU"), 3) == 0.933
    assert round(od.ms_per_token(140, "WSE-3T") * 1000, 1) == 3.2              # µs
    assert round(od.tokens_per_s(od.ms_per_token(140, "B300"))) == 57
    hop = od.ms_per_token(140, "Groq 3 LPU", hop_ms=0.001) - od.ms_per_token(140, "Groq 3 LPU")
    assert round(hop, 3) == 0.279                                             # 279 hand-overs


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([a-z0-9-]+)>")


def test_markers_are_balanced_and_known():
    ids = known_concept_ids()
    stack, found = [], set()
    with open(os.path.join(LEARN, "on_device.py"), encoding="utf-8") as f:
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
                found.add(cid)
    assert not stack, f"unclosed: {stack}"
    assert found == {"unified-memory", "mlx", "inference-chips"}
