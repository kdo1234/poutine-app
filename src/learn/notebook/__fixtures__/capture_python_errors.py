"""Captures the real error messages `errorExplainer.test.ts` runs against, from real PyTorch and
from minitorch (the in-app torch), into `pythonErrors.json` next to this file. Re-run after a
torch or minitorch change:

    .venv-torch/bin/python src/learn/notebook/__fixtures__/capture_python_errors.py
"""

import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
sys.path.insert(0, os.path.join(REPO, "python", "learn"))

import minitorch  # noqa: E402

try:
    import torch as real_torch
except ImportError:
    real_torch = None

CASES = {
    "matmul-2d": "a = torch.ones(4, 3)\nb = torch.ones(4, 3)\na @ b",
    "matmul-fn": "torch.matmul(torch.ones(2, 3), torch.ones(4, 5))",
    "matmul-linear": "torch.nn.Linear(3, 4)(torch.ones(2, 5))",
    "matmul-3d-by-2d": "torch.ones(2, 3, 4) @ torch.ones(5, 6)",
    "matmul-batched": "torch.ones(2, 3, 4) @ torch.ones(2, 5, 6)",
    "matmul-1d": "torch.ones(3) @ torch.ones(4)",
    "broadcast": "torch.ones(2, 3) + torch.ones(4)",
    "broadcast-3d": "torch.ones(2, 3, 4) * torch.ones(3, 2)",
    "view": "torch.ones(2, 3).view(4, 2)",
    "view-infer": "torch.ones(2, 3).view(-1, 4)",
    "reshape": "torch.ones(2, 3).reshape(5)",
    "index-tensor": "torch.ones(3)[5]",
    "index-tensor-dim1": "torch.ones(2, 3)[0, 7]",
    "index-list": "[1, 2, 3][5]",
    "index-embedding": "torch.nn.Embedding(5, 3)(torch.tensor([7]))",
    "dim-sum": "torch.ones(2, 3).sum(dim=2)",
    "dim-softmax": "torch.softmax(torch.ones(2, 3), dim=3)",
    "unsupported-torch": "torch.fft",
    "unsupported-tensor": "torch.ones(2).expand(4, 2)",
    "unsupported-nn": "torch.nn.Conv2d(1, 1, 3)",
    "dtype-embedding": "torch.nn.Embedding(5, 3)(torch.tensor([1.0, 2.0]))",
    "dtype-matmul": "torch.ones(2, 3) @ torch.ones(3, 2, dtype=torch.long)",
    "dtype-cross-entropy": "torch.nn.functional.cross_entropy(torch.ones(2, 3), torch.tensor([0.0, 1.0]))",
    "dtype-index": "torch.ones(3)[torch.tensor([0.0, 1.0])]",
    "cat": "torch.cat([torch.ones(2, 3), torch.ones(2, 4)], dim=0)",
    "stack": "torch.stack([torch.ones(3), torch.ones(4)])",
    "item": "torch.ones(3).item()",
    "name": "undefined_thing + 1",
    "key": "merges = {('l', 'o'): 7}\nmerges[('o', 'x')]",
    "zero-division": "1 / 0",
}


def capture(torch):
    out = {}
    for case_id, code in CASES.items():
        try:
            exec(compile(code, "<cell>", "exec"), {"torch": torch})
            out[case_id] = None
        except BaseException as e:  # noqa: BLE001
            out[case_id] = {"ename": type(e).__name__, "evalue": str(e)}
    return out


def main():
    backends = {"minitorch": capture(minitorch)}
    if real_torch is not None:
        backends["torch"] = capture(real_torch)
    cases = {}
    for case_id, code in CASES.items():
        cases[case_id] = {"code": code, **{name: result[case_id] for name, result in backends.items()}}
    meta = {"minitorch": minitorch.__version__, "torch": getattr(real_torch, "__version__", None)}
    path = os.path.join(HERE, "pythonErrors.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"captured": meta, "cases": cases}, f, indent=2, ensure_ascii=False)
        f.write("\n")
    print(f"wrote {path}")


if __name__ == "__main__":
    main()
