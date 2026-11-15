+++
slug = "model-parallelism"
tier = "core"
review = "checked"
code = ["model-parallelism"]

why = "When one layer is too big or too slow for one GPU, the layer itself must be split."
key_points = ["Tensor parallelism splits each matrix; Megatron's MLP needs one all-reduce", "Pipeline parallelism gives GPUs layers; micro-batches shrink the idle bubble", "Expert parallelism puts MoE experts on different GPUs, joined by all-to-all"]

[pretest]
question = "Four GPUs each hold a quarter of the layers and pass work along. Are all four busy all the time?"
answer = "No: the first starts alone and the last finishes alone."

[mistake]
wrong = "With 4 pipeline stages on 4 GPUs, all 4 GPUs are busy all the time."
right = "The first stage starts alone and the last finishes alone: with 4 micro-batches each GPU idles 3 of 7 ticks."

[paper]
title = "Megatron-LM: Training Multi-Billion Parameter Language Models Using Model Parallelism"
authors = ["Mohammad Shoeybi", "Mostofa Patwary", "Raul Puri", "Patrick LeGresley", "Jared Casper", "Bryan Catanzaro"]
venue = "arXiv preprint"
year = 2019
arxiv = "1909.08053"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[1, 2, 3, 4, 0, 0, 0], [0, 1, 2, 3, 4, 0, 0], [0, 0, 1, 2, 3, 4, 0], [0, 0, 0, 1, 2, 3, 4]]
rowLabels = ["GPU 1: layers 1–3", "GPU 2: layers 4–6", "GPU 3: layers 7–9", "GPU 4: layers 10–12"]
colLabels = ["t1", "t2", "t3", "t4", "t5", "t6", "t7"]
caption = "GPT-2 small's 12 layers as a 4-stage pipeline, forward pass: the micro-batch each GPU works on at each tick. 0 is idle: the bubble."

[[cards]]
id = "name-megatron-s-mlp-split"
type = "name"
front = "Megatron's MLP split: which matrix is cut by columns, and which by rows?"
back = "The first by columns, the second by rows; one all-reduce adds the results."

[[cards]]
id = "predict-4-stage-pipeline-bubble"
type = "predict"
front = "A 4-stage pipeline: what is the bubble with 4 micro-batches, and with 16?"
back = "3/7 ≈ 43%, then 3/19 ≈ 16%: more micro-batches, smaller bubble."

[[cards]]
id = "code-write-bubble-fraction-n"
type = "code"
front = "Write `bubble_fraction(n_stages, n_micro)`: the share of time a pipeline stage sits idle."
exercise = "bubble"
back = "`(n_stages - 1) / (n_micro + n_stages - 1)`"

[[explainers]]
title = "How to Train Really Large Models on Many GPUs? (Pipeline parallelism)"
by = "Lilian Weng"
url = "https://lilianweng.github.io/posts/2021-09-25-train-large/#pipeline-parallelism"
kind = "article"
note = "Pipeline schedules and their bubbles drawn side by side, then tensor parallelism and mixture-of-experts."

[[explainers]]
title = "How to Parallelize a Transformer for Training (Tensor Parallelism)"
by = "Jacob Austin et al., Google DeepMind (How To Scale Your Model)"
url = "https://jax-ml.github.io/scaling-book/training/#tensor-parallelism"
kind = "article"
note = "Megatron-style splits of the MLP as sharded matrix multiplies, with when each split pays off."

[[explainers]]
title = "The Ultra-Scale Playbook: Training LLMs on GPU Clusters"
by = "Hugging Face (nanotron)"
url = "https://huggingface.co/spaces/nanotron/ultrascale-playbook"
kind = "course"
note = "Interactive long read covering data, tensor, pipeline and expert parallelism, with memory calculators."
+++

## In one sentence
Model parallelism splits the model itself across GPUs: each matrix (tensor parallelism), runs of layers (pipeline) or experts (expert parallelism).

## Picture it
Tensor parallelism: two painters each paint half of every wall. Pipeline: an assembly line. Breaks down where: painters must meet after every wall (an all-reduce), and the line's end waits while it fills.

## How it works
**Tensor parallelism**: Megatron-LM cuts the MLP's first matrix by columns, the second by rows. On 2 GPUs each computes (1024 × 768) @ (768 × 1536), applies GELU, and multiplies by its 1536 rows of the second matrix. One all-reduce adds the partial results. It talks every layer, so it stays within one NVLink server.

**Pipeline parallelism** gives each GPU a run of layers. Micro-batches overlap the stages; with P stages and m micro-batches, the idle share (the bubble) is (P − 1) ÷ (m + P − 1).

**Expert parallelism** puts MoE (mixture-of-experts) experts on different GPUs; an all-to-all sends each token to its expert.

Tensor, pipeline and data parallelism together: "3D parallelism".

## Worked example
Toy MLP, ReLU (negatives become 0) standing in for GELU: x = [1, 2], A = [[1, 0, 1, −1], [0, 1, 1, 0]], B = [[1, 0], [0, 1], [1, 1], [1, 0]].
One GPU: x @ A = [1, 2, 3, −1], ReLU gives [1, 2, 3, 0], then @ B gives [4, 5].
GPU 0 holds A's first 2 columns and B's first 2 rows: [1, 2], ReLU [1, 2], then [1, 2].
GPU 1 holds the rest: [3, −1], ReLU [3, 0], then [3, 3]. One all-reduce: [1, 2] + [3, 3] = [4, 5].
Pipeline, 4 stages and 4 micro-batches: 7 ticks, idle 3 ÷ 7 ≈ 43%; with 16 micro-batches, 3 ÷ 19 ≈ 16%.

```python check
import parallelism as par
x, A, B = [[1, 2]], [[1, 0, 1, -1], [0, 1, 1, 0]], [[1, 0], [0, 1], [1, 1], [1, 0]]
assert par.matmul(x, A) == [[1, 2, 3, -1]] and par.relu([[1, 2, 3, -1]]) == [[1, 2, 3, 0]]
assert par.mlp(x, A, B) == [[4, 5]] == par.tensor_parallel_mlp(x, A, B, 2)
A0, A1 = par.split_cols(A, 2); B0, B1 = par.split_rows(B, 2)
assert par.mlp(x, A0, B0) == [[1, 2]] and par.matmul(x, A1) == [[3, -1]] and par.mlp(x, A1, B1) == [[3, 3]]
assert len(par.pipeline_schedule(4, 4)[0]) == 7 and round(par.bubble_fraction(4, 4), 2) == 0.43
assert round(par.bubble_fraction(4, 16), 2) == 0.16 == round(3 / 19, 2)
```

## The name
- **tensor parallelism**: each weight tensor (matrix) is split.
- **bubble**: the idle time while a pipeline fills and drains.

## Real code
PyTorch's tensor parallelism API, from the official docs (as of September 2026): Megatron's MLP split in one call, `w1` by columns and `w2` by rows, over 8 GPUs. Not run here.

```python
from torch.distributed.device_mesh import init_device_mesh
from torch.distributed.tensor.parallel import parallelize_module, ColwiseParallel, RowwiseParallel

m = Model(...)
tp_mesh = init_device_mesh("cuda", (8,))
m = parallelize_module(m, tp_mesh, {"w1": ColwiseParallel(), "w2": RowwiseParallel()})
```

## Try it
```python
import parallelism as par
x, A, B = [[1, 2]], [[1, 0, 1, -1], [0, 1, 1, 0]], [[1, 0], [0, 1], [1, 1], [1, 0]]
print("one GPU:", par.mlp(x, A, B), "| 2 GPUs:", par.tensor_parallel_mlp(x, A, B, 2))
for row in par.pipeline_schedule(4, 4):
    print(row)                                   # micro-batch per tick; 0 = idle
for m in (4, 16, 64):
    print(m, "micro-batches: bubble", round(par.bubble_fraction(4, m), 2))
print("tokens per GPU after all-to-all:", par.all_to_all_counts([0, 1, 5, 7, 7, 2], 2, 4))
# Change: 8 stages. Predict the bubble with 4 micro-batches.
```

## Break it
- Split A by rows instead, so each GPU applies ReLU to a partial sum: predict whether the pieces still add up to [4, 5].
- Run 4 stages with one micro-batch: predict what share of the time each GPU works.

## Exercises
### bubble
Write `bubble_fraction(n_stages, n_micro)`: the share of stage-ticks spent idle in a fill-and-drain pipeline, `(P - 1) / (m + P - 1)`.

```python
def bubble_fraction(n_stages, n_micro):
    ...
```
```python solution
def bubble_fraction(n_stages, n_micro):
    return (n_stages - 1) / (n_micro + n_stages - 1)
```
```python test
import parallelism as par
assert abs(bubble_fraction(4, 4) - 3 / 7) < 1e-9
assert abs(bubble_fraction(4, 16) - par.bubble_fraction(4, 16)) < 1e-9
assert bubble_fraction(1, 8) == 0                      # edge case: one stage never waits
assert bubble_fraction(4, 1) == 0.75                   # one micro-batch: 3 of 4 ticks idle
```
