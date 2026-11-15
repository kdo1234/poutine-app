"""
parallelism.py -- Hardware course, steps 108-111: training one model on many chips, the chips
other than Nvidia's (Google's TPUs, Amazon's Trainium), and the compilers that bring a PyTorch
program to all of them.

Nothing here touches a GPU, a TPU or a network. Each "GPU" is a Python list and each collective
(all-reduce and friends) is a loop over those lists, so every number can be checked by hand. The
model being trained is one weight, w, fitting y = w * x; it stands in for GPT-2 small's 124 million.
The systolic array and the NeuronCore engines are cycle-by-cycle simulations of the idea, not of
any real chip's timing, and the "compiler" traces a Python function into a list of operations and
fuses the elementwise ones, the way torch.compile and XLA do on real graphs. Plain Python only (no
torch), so it runs the same under real PyTorch and under minitorch (the numpy torch used in the
app). Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

  Part 1  Data parallelism     split the batch, average the gradients, same step everywhere;
                               gradient accumulation (several small batches, one step)
  Part 2  Sharded training     bytes per parameter under ZeRO stages 1-3; shard and all-gather
  Part 3  Model parallelism    Megatron's MLP split (columns, then rows, one all-reduce);
                               a pipeline schedule and its bubble; which GPU owns which expert
  Part 4  TPU                  a weight-stationary systolic array multiplying, one clock tick at a time
  Part 5  Trainium             a NeuronCore's engines working on different tiles at the same time
  Part 6  AI compilers         trace a function into a graph; fuse the elementwise operations

    python packs/ai/python/parallelism.py

Shapes: N GPUs (or chips), B examples in a batch, M rows streamed through the array, K x N the
array (one weight per cell), P pipeline stages, m micro-batches.
"""

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)


# =====================================================================================
# Part 1 -- Data parallelism: every GPU has the whole model and a slice of the batch
# =====================================================================================

def grad_mse(w, batch):
    """d/dw of the mean squared error of y = w * x over (x, y) pairs: mean of 2 (w x - y) x."""
    return sum(2 * (w * x - y) * x for x, y in batch) / len(batch)


def split_batch(batch, n):
    """n equal, consecutive slices (the batch must divide evenly, as DDP's samplers arrange)."""
    if len(batch) % n:
        raise ValueError(f"a batch of {len(batch)} does not split into {n} equal slices")
    size = len(batch) // n
    return [batch[i * size:(i + 1) * size] for i in range(n)]


def all_reduce_mean(values):
    """Every GPU ends with the average of everyone's value (a ring all-reduce, then / N)."""
    avg = sum(values) / len(values)
    return [avg for _ in values]


# <concept:data-parallelism>
def data_parallel_grad(w, batch, n_gpus):
    local = [grad_mse(w, s) for s in split_batch(batch, n_gpus)]  # all GPUs at once
    return all_reduce_mean(local)          # every GPU now holds the same average

def accumulate_grad(w, batch, n_micro):
    grads = [grad_mse(w, s) for s in split_batch(batch, n_micro)]  # one after another
    return sum(grads) / n_micro            # then ONE optimizer step
# </concept:data-parallelism>


def sgd_step(w, g, lr):
    return w - lr * g


def train_data_parallel(w, batch, n_gpus, lr=0.05, steps=3):
    """Each GPU keeps its own copy of w; they start equal and stay equal, step after step."""
    copies = [w] * n_gpus
    for _ in range(steps):
        grads = all_reduce_mean([grad_mse(c, s) for c, s in zip(copies, split_batch(batch, n_gpus))])
        copies = [sgd_step(c, g, lr) for c, g in zip(copies, grads)]
    return copies


# =====================================================================================
# Part 2 -- Sharded training: ZeRO stages 1, 2, 3 (stage 3 is what PyTorch FSDP does)
# =====================================================================================

# <concept:sharded-training>
def zero_bytes_per_param(stage, n_gpus):
    weights, grads, adam = 2, 2, 12   # 16-bit weights and grads; fp32 copy + 2 moments
    if stage >= 1: adam /= n_gpus     # ZeRO-1: each GPU keeps 1/N of the optimizer state
    if stage >= 2: grads /= n_gpus    # ZeRO-2: ... and 1/N of the gradients
    if stage >= 3: weights /= n_gpus  # ZeRO-3 / FSDP: ... and 1/N of the weights
    return weights + grads + adam
# </concept:sharded-training>


def gb_per_gpu(n_params, stage, n_gpus):
    """Model state (not activations) per GPU in GB (1e9 bytes)."""
    return n_params * zero_bytes_per_param(stage, n_gpus) / 1e9


def shard(values, n):
    """Cut a flat list of parameters into n equal pieces; GPU i keeps piece i."""
    return split_batch(values, n)


def all_gather(shards):
    """Every GPU receives every piece and joins them: the full list, for one layer's use."""
    full = [v for piece in shards for v in piece]
    return [list(full) for _ in shards]


def reduce_scatter(per_gpu, n):
    """Sum the GPUs' full-length lists, then GPU i keeps only piece i of the sum."""
    total = [sum(col) for col in zip(*per_gpu)]
    return shard(total, n)


# =====================================================================================
# Part 3 -- Model parallelism: split the model itself
# =====================================================================================

def matmul(a, b):
    """(n, k) @ (k, m) on nested lists."""
    return [[sum(a[i][t] * b[t][j] for t in range(len(b))) for j in range(len(b[0]))] for i in range(len(a))]


def relu(a):
    """GPT-2 uses GELU; ReLU (keep positives, zero the rest) keeps the toy's numbers whole.
    Either works here because both act on each number alone."""
    return [[max(0, v) for v in row] for row in a]


def split_cols(m, n):
    k = len(m[0]) // n
    return [[row[i * k:(i + 1) * k] for row in m] for i in range(n)]


def split_rows(m, n):
    k = len(m) // n
    return [m[i * k:(i + 1) * k] for i in range(n)]


def all_reduce_sum(parts):
    """Add the GPUs' same-shaped results elementwise; everyone gets the total."""
    return [[sum(p[i][j] for p in parts) for j in range(len(parts[0][0]))] for i in range(len(parts[0]))]


def mlp(x, A, B):
    """The whole MLP on one GPU: relu(x @ A) @ B."""
    return matmul(relu(matmul(x, A)), B)


# <concept:model-parallelism>
def tensor_parallel_mlp(x, A, B, n_gpus):
    A_parts = split_cols(A, n_gpus)       # GPU i: some columns of A ...
    B_parts = split_rows(B, n_gpus)       # ... and the matching rows of B
    partial = [matmul(relu(matmul(x, Ai)), Bi)   # no talking needed until here
               for Ai, Bi in zip(A_parts, B_parts)]
    return all_reduce_sum(partial)        # one all-reduce adds the pieces
# </concept:model-parallelism>


def pipeline_schedule(n_stages, n_micro):
    """Forward pass only, fill and drain (GPipe): grid[stage][tick] = micro-batch number
    (1-based) that stage works on at that tick, or 0 when it waits (the bubble)."""
    ticks = n_micro + n_stages - 1
    return [[t - s + 1 if 0 <= t - s < n_micro else 0 for t in range(ticks)] for s in range(n_stages)]


def bubble_fraction(n_stages, n_micro):
    """Share of stage-ticks spent waiting: (P - 1) / (m + P - 1)."""
    grid = pipeline_schedule(n_stages, n_micro)
    cells = [v for row in grid for v in row]
    return cells.count(0) / len(cells)


def expert_gpu(expert, experts_per_gpu):
    """Expert parallelism: experts 0..E-1 laid out in order, experts_per_gpu to a GPU."""
    return expert // experts_per_gpu


def all_to_all_counts(expert_ids, experts_per_gpu, n_gpus):
    """How many tokens go to each GPU once the router has picked each token's expert."""
    counts = [0] * n_gpus
    for e in expert_ids:
        counts[expert_gpu(e, experts_per_gpu)] += 1
    return counts


# =====================================================================================
# Part 4 -- TPU: a weight-stationary systolic array, one clock tick at a time
# =====================================================================================

def feed(X, m, k):
    """The input entering row k from the left: X[m][k], or nothing before and after the rows."""
    return X[m][k] if 0 <= m < len(X) else None


def systolic_matmul(X, W, log=None):
    """C = X @ W on a K x N grid of cells; cell (k, n) holds W[k][n] and never lets go.
    Each tick, every input moves one cell right and every partial sum one cell down. Row k's
    inputs start k ticks late (the skew), so the right input meets the right sum.
    Returns (C, ticks). If `log` is a list, (tick, n_busy_cells) is appended each tick."""
    M, K, N = len(X), len(W), len(W[0])
    xs = [[None] * N for _ in range(K)]      # the input each cell holds this tick
    sums = [[None] * N for _ in range(K)]    # the partial sum each cell passes down
    C = [[None] * N for _ in range(M)]
    for t in range(M + K + N - 2):
        # <concept:tpu>
        for k in reversed(range(K)):          # update from the far corner back, so each
            for n in reversed(range(N)):      # cell reads its neighbours' last-tick values
                x = xs[k][n - 1] if n else feed(X, t - k, k)  # input from the left
                s = sums[k - 1][n] if k else 0                # partial sum from above
                xs[k][n] = x
                sums[k][n] = None if x is None else s + x * W[k][n]  # one multiply-add
        # </concept:tpu>
        for n in range(N):                    # finished sums leave the bottom row
            if sums[K - 1][n] is not None:
                C[t - (K - 1) - n][n] = sums[K - 1][n]
        if log is not None:
            log.append((t + 1, sum(v is not None for row in xs for v in row)))
    return C, M + K + N - 2


def systolic_ticks(M, K, N):
    """Ticks to push M rows through a K x N array and drain the last sum."""
    return M + K + N - 2


def ready_tick(m, n, K):
    """The tick (1-based) at which output C[m][n] leaves the bottom of the array."""
    return m + n + K


# =====================================================================================
# Part 5 -- Trainium: a NeuronCore's engines work on different tiles at the same time
# =====================================================================================

ENGINES = ("DMA in", "Tensor", "Scalar", "DMA out")   # load, multiply, GELU, store


# <concept:trainium>
def engine_timeline(n_tiles, engines=ENGINES):
    """(tick, engine, tile): tile i reaches engine e at tick i + e, so while
    the Tensor engine multiplies tile 1, DMA already loads tile 2."""
    return [(i + e + 1, name, i + 1) for i in range(n_tiles) for e, name in enumerate(engines)]

def total_ticks(n_tiles, n_engines, overlap=True):
    return n_tiles + n_engines - 1 if overlap else n_tiles * n_engines
# </concept:trainium>


def timeline_grid(n_tiles, engines=ENGINES):
    """grid[engine][tick-1] = the tile number that engine works on, 0 when idle."""
    ticks = total_ticks(n_tiles, len(engines))
    grid = [[0] * ticks for _ in engines]
    for tick, name, tile in engine_timeline(n_tiles, engines):
        grid[engines.index(name)][tick - 1] = tile
    return grid


# =====================================================================================
# Part 6 -- AI compilers: trace a Python function into a graph, then fuse
# =====================================================================================

ELEMENTWISE = {"add", "mul", "gelu"}


class Graph:
    """What a tracer records: one (op, inputs, output) row per operation, in the order they ran."""

    def __init__(self):
        self.nodes = []

    def record(self, op, *args):
        out = Value(self, f"v{len(self.nodes)}")
        self.nodes.append((op, [a.name if isinstance(a, Value) else repr(a) for a in args], out.name))
        return out

    @property
    def ops(self):
        return [op for op, _, _ in self.nodes]


class Value:
    """A stand-in for a tensor while tracing: doing maths on it records the operation instead
    of computing anything (torch.compile's TorchDynamo and jax.jit's tracers do the same)."""

    def __init__(self, graph, name):
        self.graph, self.name = graph, name

    def __matmul__(self, other):
        return self.graph.record("matmul", self, other)

    def __add__(self, other):
        return self.graph.record("add", self, other)

    def __mul__(self, other):
        return self.graph.record("mul", self, other)

    def __bool__(self):
        raise TypeError("can't branch on a traced value: its number isn't known yet (a graph break)")

    def __gt__(self, other):
        return self.graph.record("gt", self, other)


def gelu(v):
    return v.graph.record("gelu", v)


def trace(fn, *names):
    """Run fn once on placeholder Values; return the graph of what it did."""
    g = Graph()
    fn(*[Value(g, n) for n in names])
    return g


def fuse(ops):
    kernels = []
    # <concept:ai-compilers>
    for op in ops:                     # ops in the order the trace recorded them
        if op in ELEMENTWISE and kernels and kernels[-1][-1] in ELEMENTWISE:
            kernels[-1].append(op)     # same kernel: the value stays on chip
        else:
            kernels.append([op])       # start a new kernel
    # </concept:ai-compilers>
    return kernels


def memory_trips(kernels):
    """Trips through slow memory (HBM) for the big intermediate tensor: every kernel but the
    first reads it once, and every kernel writes its result once."""
    return 2 * len(kernels) - 1


def mlp_up(x, w, b):
    """GPT-2's MLP up-projection, as a function to trace: gelu(x @ w + b)."""
    return gelu(x @ w + b)


if __name__ == "__main__":
    batch = [(1, 2), (2, 4), (3, 6), (4, 8)]
    print("one GPU:", grad_mse(1.0, batch), " two GPUs:", data_parallel_grad(1.0, batch, 2))
    print("accumulate 4 micro-batches:", accumulate_grad(1.0, batch, 4))
    for stage in range(4):
        print(f"ZeRO-{stage}, 7B on 8 GPUs: {gb_per_gpu(7e9, stage, 8):.2f} GB")
    x, A, B = [[1, 2]], [[1, 0, 1, -1], [0, 1, 1, 0]], [[1, 0], [0, 1], [1, 1], [1, 0]]
    print("MLP:", mlp(x, A, B), "tensor parallel:", tensor_parallel_mlp(x, A, B, 2))
    print("pipeline bubble, 4 stages, 4 micro-batches:", bubble_fraction(4, 4))
    print("systolic:", systolic_matmul([[1, 2, 3], [4, 5, 6], [7, 8, 9]], [[1, 0, 0], [0, 1, 0], [0, 0, 1]]))
    print("engines:", total_ticks(8, 4), "ticks overlapped vs", total_ticks(8, 4, overlap=False))
    g = trace(mlp_up, "x", "w", "b")
    print(g.nodes, "->", fuse(g.ops))
