"""Generates `lab-spec-fixtures.generated.json`: the VizSpec dicts `lab.py`
emits for one fixed call of each helper (RULE-2: a generated file has a
header and a check).

    python3 python/learn/lab_spec_fixtures.py           # rewrite the fixture
    python3 python/learn/lab_spec_fixtures.py --check   # fail if it is stale

`npm run learn:lab-fixtures:generate` / `learn:lab-fixtures:check`
(scripts/check-lab-spec-fixtures.mjs, part of `generated:check`) run this with
a Python that has numpy, and validate the fixture against `src/learn/viz/spec.ts`
without Python. Needs numpy only (no torch, no pytest).
"""

import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lab  # noqa: E402

FIXTURE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "lab-spec-fixtures.generated.json")


class _Value:
    """A minimal micrograd/minitorch-shaped autograd node (`_prev`/`_op`/`data`/`grad`)."""

    def __init__(self, data, _children=(), _op="", label=""):
        self.data = data
        self.grad = 0.0
        self._prev = tuple(dict.fromkeys(_children))
        self._op = _op
        self.label = label

    def __mul__(self, other):
        return _Value(self.data * other.data, (self, other), "*")


class _HfLikeTokenizer:
    def convert_ids_to_tokens(self, ids):
        return [f"tok{i}" for i in ids]


def build_fixture_specs():
    """The specs lab.py emits for the fixture calls (lab's capture buffer is left empty)."""
    lab.set_emit(None)
    lab.clear_captured()
    lab.show(np.arange(12).reshape(3, 4), name="w")
    lab.show(np.arange(5), name="x")
    lab.plot([1.0, 2.0, 4.0], xs=[0.0, 1.0, 2.0], label="loss")
    lab.attn(np.array([[1.0, 0.0], [0.5, 0.5]]), ["the", "cat"])
    a = _Value(2.0, label="a")
    b = _Value(3.0, label="b")
    c = a * b
    c.label = "c"
    lab.graph(c)
    lab.tokens([1, 2, 3], _HfLikeTokenizer())
    specs = list(lab.captured)
    lab.clear_captured()
    return specs


def fixture_text(specs):
    return json.dumps(specs, indent=2) + "\n"


def main(argv):
    text = fixture_text(build_fixture_specs())
    relative = os.path.relpath(FIXTURE_PATH)
    if "--check" in argv:
        existing = ""
        if os.path.exists(FIXTURE_PATH):
            with open(FIXTURE_PATH, encoding="utf-8") as f:
                existing = f.read()
        if existing != text:
            print(
                f"{relative} is out of date (RULE-2: generated code is never hand-edited). "
                "Run npm run learn:lab-fixtures:generate.",
                file=sys.stderr,
            )
            return 1
        print(f"{relative} is up to date.")
        return 0
    if os.path.exists(FIXTURE_PATH):
        with open(FIXTURE_PATH, encoding="utf-8", newline="") as f:
            if f.read() == text:
                print(f"Unchanged {relative}")
                return 0
    with open(FIXTURE_PATH, "w", encoding="utf-8") as f:
        f.write(text)
    print(f"Wrote {relative}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
