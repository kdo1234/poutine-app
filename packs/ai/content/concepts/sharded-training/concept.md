+++
slug = "sharded-training"
tier = "core"
review = "checked"
code = ["sharded-training"]

why = "Training a 7-billion-parameter model with Adam needs 112 GB of state: more than one GPU holds, unless you split it."
key_points = ["Adam training keeps about 16 bytes per parameter", "ZeRO shards optimizer state, then gradients, then weights", "Sharded weights are gathered just before each layer runs"]

[pretest]
question = "Training with Adam in mixed precision: about how many bytes of GPU memory does each parameter need, before activations?"
answer = "About 16: weights 2, gradients 2, Adam's 32-bit state 12."

[mistake]
wrong = "With fully sharded training, each GPU only runs its own part of the model."
right = "Every GPU still runs every layer on its own slice of data; it borrows each layer's missing weights just before use, then drops them."

[paper]
title = "ZeRO: Memory Optimizations Toward Training Trillion Parameter Models"
authors = ["Samyam Rajbhandari", "Jeff Rasley", "Olatunji Ruwase", "Yuxiong He"]
venue = "SC20: International Conference for High Performance Computing, Networking, Storage and Analysis (arXiv 2019)"
year = 2019
arxiv = "1910.02054"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "GPUs", y = "GB per GPU (7B model, Adam)" }
series = [
  { label = "plain data parallel", x = [1, 2, 3, 4, 5, 6, 7, 8], y = [112, 112, 112, 112, 112, 112, 112, 112] },
  { label = "ZeRO-1", x = [1, 2, 3, 4, 5, 6, 7, 8], y = [112, 70, 56, 49, 44.8, 42, 40, 38.5] },
  { label = "ZeRO-2", x = [1, 2, 3, 4, 5, 6, 7, 8], y = [112, 63, 46.7, 38.5, 33.6, 30.3, 28, 26.25] },
  { label = "ZeRO-3 / FSDP", x = [1, 2, 3, 4, 5, 6, 7, 8], y = [112, 56, 37.3, 28, 22.4, 18.7, 16, 14] },
]

[[cards]]
id = "name-zero-3-split-across"
type = "name"
front = "What does ZeRO-3 split across GPUs that ZeRO-2 doesn't?"
back = "The weights themselves; each layer's are gathered just before it runs."

[[cards]]
id = "predict-7b-model-16-bytes"
type = "predict"
front = "A 7B model at 16 bytes per parameter, fully sharded (ZeRO-3) over 8 GPUs: how many GB per GPU?"
back = "14 GB: 112 GB ÷ 8, before activations."

[[cards]]
id = "code-write-zero-bytes-per"
type = "code"
front = "Write `zero_bytes_per_param(stage, n_gpus)` for mixed-precision Adam under ZeRO stages 0–3."
exercise = "zero-bytes"
back = "Start from 2 + 2 + 12; divide Adam's 12, then the gradients' 2, then the weights' 2 by N."

[[explainers]]
title = "Zero Redundancy Optimizer"
by = "DeepSpeed (Microsoft)"
url = "https://www.deepspeed.ai/tutorials/zero/"
kind = "docs"
note = "The ZeRO authors' tutorial: what each stage partitions, and the one config key that turns it on."

[[explainers]]
title = "How to Parallelize a Transformer for Training (Fully-Sharded Data Parallelism)"
by = "Jacob Austin et al., Google DeepMind (How To Scale Your Model)"
url = "https://jax-ml.github.io/scaling-book/training/#fully-sharded-data-parallelism-fsdp"
kind = "article"
note = "Shows FSDP as data parallelism plus all-gathers and reduce-scatters, with the communication arithmetic."

[[explainers]]
title = "Getting Started with Fully Sharded Data Parallel (FSDP2)"
by = "PyTorch"
url = "https://docs.pytorch.org/tutorials/intermediate/FSDP_tutorial.html"
kind = "docs"
note = "The official FSDP2 walkthrough: sharding a transformer layer by layer with fully_shard."
+++

## In one sentence
Sharded training splits optimizer state, gradients and even weights across data-parallel GPUs, so each stores a slice, not a full copy.

## Picture it
A book club with one huge novel: each member keeps a few chapters and lends them out when they're discussed. Breaks down where: lending costs trips; GPUs pay for sharding with extra network traffic every step.

## How it works
Mixed-precision Adam keeps per parameter: 16-bit weights (2 bytes), 16-bit gradients (2), and a 32-bit master copy plus Adam's two running averages (12). That's 16 bytes: 112 GB for a 7B (7-billion-parameter) model, more than an 80 GB GPU holds.

ZeRO (Zero Redundancy Optimizer) removes data parallelism's duplicates in stages, over N GPUs:

1. ZeRO-1: each keeps 1/N of Adam's state and updates its share of weights.
2. ZeRO-2: also 1/N of the gradients.
3. ZeRO-3: also 1/N of the weights, fetching the rest of each layer's weights just before it runs.

PyTorch's FSDP (Fully Sharded Data Parallel) is stage 3.

## Worked example
Plain data parallelism: 7 billion × 16 bytes = 112 GB on every GPU.
8 GPUs, ZeRO-1: 2 + 2 + 12 ÷ 8 = 5.5 bytes per parameter, 38.5 GB each.
ZeRO-2: 2 + (2 + 12) ÷ 8 = 3.75 bytes, 26.25 GB.
ZeRO-3: 16 ÷ 8 = 2 bytes, 14 GB each, before activations.

```python check
import parallelism as par
assert 7e9 * 16 / 1e9 == 112 == par.gb_per_gpu(7e9, 0, 8)
assert par.zero_bytes_per_param(1, 8) == 5.5 == 2 + 2 + 12 / 8
assert par.zero_bytes_per_param(2, 8) == 3.75 == 2 + (2 + 12) / 8
assert par.zero_bytes_per_param(3, 8) == 2 == 16 / 8
assert [round(par.gb_per_gpu(7e9, s, 8), 2) for s in (1, 2, 3)] == [38.5, 26.25, 14.0]
```

## The name
- **ZeRO**: "zero redundancy": no GPU stores what another already has.
- **shard**: one piece of something split across machines, a word borrowed from databases.

## Real code
PyTorch's FSDP2, from the official tutorial (as of September 2026): shard each transformer layer, then the whole model, so a layer's weights are gathered only while it runs. Not run here.

```python
from torch.distributed.fsdp import fully_shard, FSDPModule
model = Transformer()
for layer in model.layers:
    fully_shard(layer)
fully_shard(model)
```

## Try it
```python
import parallelism as par
for stage in range(4):
    gb = par.gb_per_gpu(7e9, stage, 8)
    print(f"ZeRO-{stage}:", par.zero_bytes_per_param(stage, 8), "bytes/param,", round(gb, 2), "GB/GPU")
pieces = par.shard([1, 2, 3, 4, 5, 6], 3)                  # 3 GPUs, 2 weights each
print("each GPU keeps:", pieces, "| all-gather:", par.all_gather(pieces)[0])
print("reduce-scatter:", par.reduce_scatter([[1, 1, 1, 1], [2, 2, 2, 2]], 2))
# Change: 64 GPUs. Predict ZeRO-3's GB per GPU, then ZeRO-1's.
```

## Break it
- Try GPT-2 small (124 million parameters) with no sharding on one GPU: predict whether an 80 GB GPU needs ZeRO at all.
- ZeRO-1 on 1,000 GPUs: predict the bytes per parameter, and which part now dominates.

## Exercises
### zero-bytes
Write `zero_bytes_per_param(stage, n_gpus)`: start from 2 bytes of weights, 2 of gradients and 12 of Adam's state. Stage 1 divides Adam's state by `n_gpus`; stage 2 also the gradients; stage 3 also the weights.

```python
def zero_bytes_per_param(stage, n_gpus):
    ...
```
```python solution
def zero_bytes_per_param(stage, n_gpus):
    weights, grads, adam = 2, 2, 12
    if stage >= 1: adam /= n_gpus
    if stage >= 2: grads /= n_gpus
    if stage >= 3: weights /= n_gpus
    return weights + grads + adam
```
```python test
assert zero_bytes_per_param(0, 8) == 16
assert zero_bytes_per_param(1, 8) == 5.5
assert zero_bytes_per_param(2, 8) == 3.75
assert zero_bytes_per_param(3, 8) == 2
assert all(zero_bytes_per_param(s, 1) == 16 for s in range(4))   # edge case: one GPU, nothing to split
```
