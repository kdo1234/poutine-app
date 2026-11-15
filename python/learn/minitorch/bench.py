"""
Benchmarks recorded in PERF.md (numpy only, no torch needed):

    python python/learn/minitorch/bench.py

The course ships no trained model and runs no training, so both workloads use a randomly
initialised GPT (speed does not depend on what the weights are):

1. Forward + backward: one pass of the retired tiny model's shape (0.9 M params,
   batch 4 x 64 tokens), the cost of a single gradient computation.
2. Generation: 100 new tokens with the KV cache from the same-shaped random model.
"""

import importlib.util
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
LEARN = os.path.dirname(HERE)

sys.path.insert(0, LEARN)
import minitorch  # noqa: E402

# The shape of the retired tiny model (0.9 M parameters).
SHAPE = {"block_size": 128, "vocab_size": 512, "n_layer": 4, "n_head": 4, "n_embd": 128}


def load_reference():
    """gpt2_reference.py with `import torch` resolving to minitorch."""
    minitorch.install()
    spec = importlib.util.spec_from_file_location("gpt2_reference_bench",
                                                  os.path.join(LEARN, "gpt2_reference.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def random_model(ref, seed=0):
    minitorch.manual_seed(seed)
    return ref.GPT(ref.GPTConfig(**SHAPE, dropout=0.0))


def forward_backward(ref, batch_size=4, T=64):
    """Seconds for one forward + backward pass (no optimizer step)."""
    model = random_model(ref)
    x = minitorch.randint(SHAPE["vocab_size"], (batch_size, T))
    y = minitorch.randint(SHAPE["vocab_size"], (batch_size, T))
    t0 = time.perf_counter()
    _, loss = model(x, y)
    loss.backward()
    return time.perf_counter() - t0


def generation(ref, n_tokens=100):
    """Seconds to generate n_tokens with the KV cache from a random model."""
    model = random_model(ref)
    idx = minitorch.tensor([[0, 1, 2, 3]], dtype=minitorch.long)
    ref.generate(model, idx, 5, greedy=True)                  # warm-up
    minitorch.manual_seed(0)
    t0 = time.perf_counter()
    out = ref.generate(model, idx, n_tokens, temperature=0.8, top_k=40)
    seconds = time.perf_counter() - t0
    assert out.size(1) == idx.size(1) + n_tokens
    return seconds


def main():
    import platform

    import numpy as np
    ref = load_reference()
    fb = min(forward_backward(ref) for _ in range(3))
    print(f"forward + backward (4 x 64 tokens, 0.9 M params): {fb:.3f} s")
    gen = min(generation(ref) for _ in range(3))
    print(f"generation: 100 tokens (KV cache) in {gen:.3f} s")
    print(f"python {platform.python_version()}, numpy {np.__version__}, {platform.machine()}")


if __name__ == "__main__":
    main()
