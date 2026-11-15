+++
slug = "ai-compilers"
tier = "core"
review = "checked"
code = ["ai-compilers"]

why = "The same PyTorch model runs fast on Nvidia GPUs, TPUs and Trainium because a compiler rewrites it for each chip."
key_points = ["Tracing records the model's operations as a graph", "Seeing the whole graph lets the compiler fuse and tile", "Each chip has a backend: Triton for GPUs, XLA for TPUs"]

[pretest]
question = "A function multiplies by a matrix, adds a bias, then applies GELU. After fusing the elementwise steps, how many kernels are left?"
answer = "Two: the matrix multiply, then one kernel doing add and GELU."

[mistake]
wrong = "A compiler speeds up a model by making each operation faster on its own."
right = "The big win is seeing operations together: it fuses them into fewer kernels, so data makes fewer trips to memory."

[paper]
title = "PyTorch 2: Faster Machine Learning Through Dynamic Python Bytecode Transformation and Graph Compilation"
authors = ["Jason Ansel", "Edward Yang", "Horace He", "Natalia Gimelshein", "Animesh Jain", "et al."]
venue = "ASPLOS 2024 (29th ACM International Conference on Architectural Support for Programming Languages and Operating Systems)"
year = 2024
arxiv = ""
doi = "10.1145/3620665.3640366"
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [{ id = "x", label = "x (1024 × 768)" }, { id = "w", label = "W (768 × 3072)" }, { id = "mm", label = "matmul: kernel 1" }, { id = "b", label = "bias b" }, { id = "add", label = "add: kernel 2" }, { id = "gelu", label = "GELU: kernel 2" }, { id = "out", label = "output (1024 × 3072)" }]
edges = [{ from = "x", to = "mm" }, { from = "w", to = "mm" }, { from = "mm", to = "add", op = "via HBM" }, { from = "b", to = "add" }, { from = "add", to = "gelu", op = "fused: stays on chip" }, { from = "gelu", to = "out", op = "via HBM" }]

[[cards]]
id = "name-torch-compile-s-torchdynamo"
type = "name"
front = "What does torch.compile's TorchDynamo do?"
back = "Captures the PyTorch operations a Python function runs as a graph."

[[cards]]
id = "predict-unfused-matmul-add-gelu"
type = "predict"
front = "Unfused, matmul → add → GELU writes and reads the big result 5 times. How many after fusing add and GELU?"
back = "3: the matmul writes it, the fused kernel reads it and writes the output."

[[cards]]
id = "code-write-fuse-ops-group"
type = "code"
front = "Write `fuse(ops)`: group runs of elementwise operations into one kernel; anything else starts its own."
exercise = "fuse"
back = "Append to the last kernel when both it and the op are elementwise; otherwise start a new kernel."

[[explainers]]
title = "Introduction to torch.compile"
by = "PyTorch"
url = "https://docs.pytorch.org/tutorials/intermediate/torch_compile_tutorial.html"
kind = "docs"
note = "Shows the traced graphs, a measured speed-up, and how graph breaks split a function."

[[explainers]]
title = "Getting Started (torch.compiler)"
by = "PyTorch"
url = "https://docs.pytorch.org/docs/stable/user_guide/torch_compiler/torch.compiler_get_started.html"
kind = "docs"
note = "Prints the Triton kernel TorchInductor writes, with cos and sin fused into one pass."

[[explainers]]
title = "Just-in-time compilation"
by = "JAX"
url = "https://docs.jax.dev/en/latest/jit-compilation.html"
kind = "docs"
note = "How jax.jit traces a function into a jaxpr for XLA, and what tracing can't see."
+++

## In one sentence
An AI compiler captures a model's operations as a graph, fuses and tiles them, and writes kernels for the chip: GPU, TPU or Trainium.

## Picture it
A courier planning the whole day's route at once instead of driving each parcel out as it arrives. Breaks down where: if a stop depends on news that arrives mid-route, the plan splits there.

## How it works
1. **Capture.** Run the function on stand-ins that record each operation instead of computing it. torch.compile's TorchDynamo does this by reading Python bytecode (the low-level instructions Python runs); jax.jit uses tracers.
2. **Optimize.** Seeing the whole graph, the compiler fuses elementwise chains into one kernel and picks tile sizes that fit fast memory.
3. **Lower.** TorchInductor writes Triton kernels for GPUs; XLA (Accelerated Linear Algebra) compiles for TPUs, and PyTorch/XLA sends PyTorch there; the Neuron compiler turns graphs into Trainium programs.

Where Python branches on a tensor's value, torch.compile splits the graph: a "graph break".

## Worked example
Trace GPT-2's MLP up-projection, gelu(x @ W + b): 3 operations, matmul, add, GELU.
Unfused, 3 kernels: the (1024 × 3072) result is written, read, written, read, written: 5 trips to HBM.
Fused, 2 kernels: matmul, then add-and-GELU together: written, read, written: 3 trips.
In bf16 each trip moves 1024 × 3072 × 2 bytes ≈ 6.3 MB, so fusing saves about 12.6 MB per layer.

```python check
import parallelism as par
g = par.trace(par.mlp_up, "x", "W", "b")
assert g.ops == ["matmul", "add", "gelu"]
assert par.memory_trips([["matmul"], ["add"], ["gelu"]]) == 5
assert par.fuse(g.ops) == [["matmul"], ["add", "gelu"]] and par.memory_trips(par.fuse(g.ops)) == 3
assert round(1024 * 3072 * 2 / 1e6, 1) == 6.3 and round(2 * 1024 * 3072 * 2 / 1e6, 1) == 12.6
```

## The name
- **compile**: translate the whole program first, then run it.
- **lowering**: each step from graph down toward machine code.
- **jit**: just-in-time: compiled at first call, then reused.

## Real code
From the official PyTorch and JAX docs (as of September 2026). The first call compiles; later calls reuse the compiled code. Not run here.

```python
import torch
def fn(x):
   a = torch.cos(x)
   b = torch.sin(a)
   return b
new_fn = torch.compile(fn, backend="inductor")
```
```python
import jax
import jax.numpy as jnp

def selu(x, alpha=1.67, lambda_=1.05):
  return lambda_ * jnp.where(x > 0, x, alpha * jnp.exp(x) - alpha)

selu_jit = jax.jit(selu)
```

## Try it
```python
import parallelism as par
g = par.trace(par.mlp_up, "x", "W", "b")         # records, computes nothing
for node in g.nodes:
    print(node)                                  # (op, inputs, output)
kernels = par.fuse(g.ops)
print(kernels, "->", par.memory_trips(kernels), "trips to HBM")
ops = ["matmul", "add", "mul", "gelu", "matmul", "add"]
print(par.fuse(ops))
# Change: put "matmul" between "mul" and "gelu". Predict the kernels.
```

## Break it
- Trace `lambda x: par.gelu(x) if x > 0 else x`: predict what happens, and why (torch.compile would split the graph here).

## Exercises
### fuse
Write `fuse(ops)`: go through the operation names in order. If the op is elementwise (in `ELEMENTWISE`) and the last kernel ends in an elementwise op, add it to that kernel; otherwise start a new kernel. Return the list of kernels.

```python
ELEMENTWISE = {"add", "mul", "gelu"}

def fuse(ops):
    ...
```
```python solution
ELEMENTWISE = {"add", "mul", "gelu"}

def fuse(ops):
    kernels = []
    for op in ops:
        if op in ELEMENTWISE and kernels and kernels[-1][-1] in ELEMENTWISE:
            kernels[-1].append(op)
        else:
            kernels.append([op])
    return kernels
```
```python test
assert fuse(["matmul", "add", "gelu"]) == [["matmul"], ["add", "gelu"]]
assert fuse(["add", "mul", "matmul", "gelu"]) == [["add", "mul"], ["matmul"], ["gelu"]]
assert fuse(["matmul", "matmul"]) == [["matmul"], ["matmul"]]      # a matmul never joins another
assert fuse([]) == []                                              # edge case: nothing traced
```
