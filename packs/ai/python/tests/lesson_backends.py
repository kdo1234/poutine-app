"""Shared helpers for the lesson-file tests: each is imported afresh with `torch` = real torch
and again with `torch` = minitorch (the numpy torch the app uses), and every test that
takes the `B` fixture runs under both."""

import contextlib
import importlib
import os
import sys
import tomllib
from types import SimpleNamespace

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
LEARN = os.path.dirname(HERE)                      # this pack's python/ folder: the teaching modules
PACK = os.path.dirname(LEARN)                      # packs/<pack id>/
REPO = os.path.abspath(os.path.join(PACK, "..", ".."))
RUNTIME = os.path.join(REPO, "python", "learn")    # minitorch, lab: shared by every pack
CURRICULUM = os.path.join(PACK, "content", "curriculum.toml")
for path in (RUNTIME, LEARN):
    if path not in sys.path:
        sys.path.insert(0, path)

import minitorch  # noqa: E402

MODULES = ["gpt2_reference", "sft", "preference", "modern_swaps", "modern_llms"]
_LOADED = {}

# The v8 pages (docs/learn/archive/PLAN.md §12.3). Accepted as marker ids even before this branch's
# curriculum.toml lists them.
V8_NEW_IDS = {"gpt-overview", "reading-formulas", "post-training", "fine-tuning", "lora",
              "reasoning", "distillation", "mixture-of-experts", "latent-attention",
              "sparse-attention", "linear-attention", "multi-token-prediction",
              "speculative-decoding", "muon"}


def load(backend):
    """Import the lesson files afresh with `torch` = real torch or minitorch. The modules
    keep a reference to whichever torch they imported, so both sets coexist."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = {n: sys.modules.pop(n) for n in MODULES if n in sys.modules}
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            F = importlib.import_module("torch.nn.functional")
            mods = {n: importlib.import_module(n) for n in MODULES}
    finally:
        for n in MODULES:
            sys.modules.pop(n, None)
        sys.modules.update(saved)
    ns = SimpleNamespace(torch=lib, F=F, nn=lib.nn, ref=mods["gpt2_reference"], sft=mods["sft"],
                         pf=mods["preference"], ms=mods["modern_swaps"], ml=mods["modern_llms"],
                         name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def B(request):
    return load(request.param)


def close(a, b, tol=1e-5):
    return abs(a - b) <= tol * max(1.0, abs(a), abs(b))


def known_concept_ids():
    """Every id and alias in curriculum.toml, plus the v8 page ids."""
    with open(CURRICULUM, "rb") as f:
        concepts = tomllib.load(f)["concept"]
    ids = {c["id"] for c in concepts}
    for c in concepts:
        ids.update(c.get("aliases", []))
    return ids | V8_NEW_IDS
