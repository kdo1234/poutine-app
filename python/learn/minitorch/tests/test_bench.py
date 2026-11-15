"""minitorch speed on a random-init GPT of the retired tiny model's shape (numbers are
recorded in PERF.md by bench.py; the asserts are loose so the suite is not flaky)."""

import sys

from conftest import PACKAGE, load_reference

sys.path.insert(0, PACKAGE)
import bench  # noqa: E402


def test_forward_backward_speed():
    seconds = bench.forward_backward(load_reference("minitorch"))
    print(f"\nforward + backward: {seconds:.3f} s")
    assert seconds < 1.0


def test_generation_speed():
    seconds = bench.generation(load_reference("minitorch"))
    print(f"\n100 tokens with KV cache: {seconds:.3f} s")
    assert seconds < 2.0
