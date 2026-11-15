# minitorch performance

Measured with `python python/learn/minitorch/bench.py` on an Apple M5 Max (CPython 3.12,
single process; the machine was shared with other jobs, so expect ±15 %). Best of 3 runs.
`bench.py`'s own `load_reference` still looks for `python/learn/gpt2_reference.py`, which now lives
at `packs/ai/python/gpt2_reference.py`, so running the script directly fails until that path is
updated; `minitorch/tests/test_bench.py` times the same two workloads through the test
`conftest.py`, which has the new path.

The course ships no trained model and runs no training, so `bench.py` now times a randomly
initialised GPT with the retired tiny model's shape (0.9 M params; weights do not affect speed):

| Workload | numpy 2.5.3 with BLAS (desktop) |
|---|---|
| One forward + backward pass, batch 4 x 64 tokens | **0.010 s** |
| 100 new tokens with KV cache (temperature 0.8, top-k 40) | **0.056 s** |

Earlier measurements (kept for the kernel notes below) also timed a 200-step toy training
run: 190 steps/s with BLAS, 69 steps/s without BLAS using einsum kernels, 22 steps/s with
plain `@`, and 121 steps/s in real torch 2.14. Generation took 0.067 s without BLAS.

- **Kernels.** Why the "without BLAS" column matters: Pyodide's numpy is built without
  a BLAS library, and numpy's fallback `@` loop is 3-8x slower than `np.einsum` for these
  shapes (see `kernels.py`). minitorch detects that (`np.show_config`) and switches its matrix
  products to einsum with the summed index last, which gives 69 steps/s. At an assumed
  2-4x Pyodide slowdown that is 17-35 steps/s, so the 200-step toy run should take about
  6-12 s in the browser. With `@` it would be 22 steps/s natively, i.e. up to 36 s in the
  browser. Both kernels pass the full parity suite (`MINITORCH_MATMUL=einsum|blas`).
- **Generation.** 100 tokens take 0.06-0.07 s natively, so they should take well under
  0.3 s in Pyodide. Under `no_grad` no graph is recorded, and each new token costs one
  1-token forward pass through the KV cache (about 150 small numpy calls).
- **What bounds it.** With BLAS, a step is mostly Python overhead: about 140 tensors in the graph
  forward and backward, at 5-10 us each, plus about 40 AdamW updates. There is no
  per-element Python loop anywhere; the only Python loop over data is `multinomial`'s
  loop over batch rows. Without BLAS, ~70 % of the time is the matrix products, and the
  `lm_head` (`(B·T, 128) @ (128, 512)`, so 256 x 128 x 512 for the 4 x 64 batch, forward and
  backward) is as large as any of them (each block's `c_fc` and `c_proj` are the same size).
- **Topological sort.** The graph is rebuilt every step (as in PyTorch), so there is no
  sort to reuse across steps. The iterative DFS is O(nodes) and takes about 2-3 % of a step.
- **OpenBLAS caveat (desktop only).** The PyPI numpy 1.26 wheel (OpenBLAS) on this 18-core
  machine ran at 2.8 steps/s: OpenBLAS threads fight over tiny matrices. Setting
  `OPENBLAS_NUM_THREADS=1` gives 143 steps/s. This does not affect Pyodide, which is
  single-threaded and has no BLAS.

Reproduce the Pyodide-like numpy locally:

    uv venv noblas && uv pip install -p noblas/bin/python numpy==1.26.4 --no-binary numpy \
        -C setup-args=-Dblas=none -C setup-args=-Dlapack=none -C setup-args=-Dallow-noblas=true
    noblas/bin/python python/learn/minitorch/bench.py
