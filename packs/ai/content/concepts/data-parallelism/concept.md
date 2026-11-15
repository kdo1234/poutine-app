+++
slug = "data-parallelism"
tier = "core"
review = "checked"
code = ["data-parallelism"]

why = "Training GPT-2 on one GPU is slow; eight GPUs, each taking an eighth of every batch, finish each step sooner."
key_points = ["Every GPU holds the whole model and a slice of the batch", "All-reduce averages the gradients, so every copy takes the same step", "Gradient accumulation adds several small batches' gradients before one step"]

[pretest]
question = "Two GPUs each average the gradient over half a batch, then average those two numbers. Same as one GPU on the whole batch?"
answer = "Yes, as long as the two halves are the same size."

[mistake]
wrong = "Each GPU trains its own copy of the model, and the copies are averaged at the end."
right = "Gradients are averaged every step, before anyone updates, so all copies take identical steps and stay identical throughout."

[paper]
title = "Accurate, Large Minibatch SGD: Training ImageNet in 1 Hour"
authors = ["Priya Goyal", "Piotr Dollár", "Ross Girshick", "Pieter Noordhuis", "Lukasz Wesolowski", "Aapo Kyrola", "Andrew Tulloch", "Yangqing Jia", "Kaiming He"]
venue = "arXiv preprint (Facebook AI Research technical report)"
year = 2017
arxiv = "1706.02677"
doi = ""
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [{ id = "batch", label = "batch: x = 1, 2, 3, 4" }, { id = "g0", label = "GPU 0 gradient", value = -5 }, { id = "g1", label = "GPU 1 gradient", value = -25 }, { id = "avg", label = "average on both GPUs", value = -15 }, { id = "w0", label = "GPU 0: same step" }, { id = "w1", label = "GPU 1: same step" }]
edges = [{ from = "batch", to = "g0", op = "x = 1, 2" }, { from = "batch", to = "g1", op = "x = 3, 4" }, { from = "g0", to = "avg", op = "all-reduce" }, { from = "g1", to = "avg", op = "all-reduce" }, { from = "avg", to = "w0", op = "update" }, { from = "avg", to = "w1", op = "update" }]

[[cards]]
id = "name-data-parallelism-split-between"
type = "name"
front = "In data parallelism, what is split between the GPUs and what is copied?"
back = "The batch is split; the whole model is copied onto every GPU."

[[cards]]
id = "predict-gpus-get-gradients-5"
type = "predict"
front = "Two GPUs get gradients −5 and −25 from equal halves of a batch. What gradient does each GPU step with?"
back = "−15, their average: the same as one GPU on the whole batch."

[[cards]]
id = "code-write-accumulate-grad-w"
type = "code"
front = "Write `accumulate_grad(w, batch, n_micro)`: the gradient of several micro-batches, for one step."
exercise = "accumulate"
back = "Average `grad_mse` over `split_batch(batch, n_micro)`."

[[explainers]]
title = "How to Train Really Large Models on Many GPUs? (Data parallelism)"
by = "Lilian Weng"
url = "https://lilianweng.github.io/posts/2021-09-25-train-large/#data-parallelism"
kind = "article"
note = "Clear overview of data parallelism, when to synchronise gradients, and how it combines with other splits."

[[explainers]]
title = "How to Parallelize a Transformer for Training (Data Parallelism)"
by = "Jacob Austin et al., Google DeepMind (How To Scale Your Model)"
url = "https://jax-ml.github.io/scaling-book/training/#data-parallelism"
kind = "article"
note = "Diagrams and arithmetic for when the all-reduce of gradients stops hiding behind the computation."

[[explainers]]
title = "Getting Started with Distributed Data Parallel"
by = "PyTorch"
url = "https://docs.pytorch.org/tutorials/intermediate/ddp_tutorial.html"
kind = "docs"
note = "The official DDP walkthrough: one process per GPU, launched with torchrun."
+++

## In one sentence
Data parallelism copies the whole model onto every GPU (graphics processing unit), splits each batch between them, and averages their gradients before every step.

## Picture it
Four examiners each mark a quarter of the papers, pool notes into one change to the shared marking guide, and all adopt it. Breaks down where: each GPU must hold the whole model, so too-big models won't fit.

## How it works
Each step, every GPU:

1. runs forward and backward on its slice (8 GPUs, 32 sequences: 4 each);
2. joins an all-reduce that averages the gradients;
3. takes the same optimizer step with that average.

Equal slices' averages average to the whole batch's average, so the step matches one giant GPU and the copies never drift apart. Goyal et al. ran 8,192 images per step on 256 GPUs, growing the learning rate with the batch.

**Gradient accumulation** saves memory: it runs several small micro-batches one after another, averages their gradients, then steps once.

## Worked example
Toy model y = w × x, with w = 1 and a batch x = 1, 2, 3, 4 whose targets are y = 2x.
Each example's gradient (the slope of its squared error) is 2 × (w × x − y) × x: −2, −8, −18, −32; mean −15.
GPU 0 takes x = 1, 2: mean −5. GPU 1 takes x = 3, 4: mean −25.
All-reduce: (−5 + −25) ÷ 2 = −15, the same as one GPU on the whole batch.
Accumulating 4 micro-batches of one example: (−2 − 8 − 18 − 32) ÷ 4 = −15 too.

```python check
import parallelism as par
batch = [(1, 2), (2, 4), (3, 6), (4, 8)]
assert [2 * (1 * x - y) * x for x, y in batch] == [-2, -8, -18, -32]
assert par.grad_mse(1.0, batch) == -15 == (-2 - 8 - 18 - 32) / 4
assert par.grad_mse(1.0, batch[:2]) == -5 and par.grad_mse(1.0, batch[2:]) == -25
assert par.data_parallel_grad(1.0, batch, 2) == [-15, -15] == [(-5 + -25) / 2] * 2
assert par.accumulate_grad(1.0, batch, 4) == -15
```

## The name
- **data parallelism**: split the data, copy the model.
- **DDP**: DistributedDataParallel, PyTorch's wrapper that runs the all-reduce.
- **effective batch**: GPUs × micro-batches × examples in each.

## Real code
PyTorch's DDP, from the official tutorial and API docs (as of September 2026), launched by `torchrun` with one process per GPU. Inside `no_sync()`, gradients accumulate without an all-reduce. Not run here.

```python
import os
import torch
import torch.distributed as dist
from torch.nn.parallel import DistributedDataParallel as DDP

torch.accelerator.set_device_index(int(os.environ["LOCAL_RANK"]))
acc = torch.accelerator.current_accelerator()
backend = torch.distributed.get_default_backend_for_device(acc)
dist.init_process_group(backend)
rank = dist.get_rank()
device_id = rank % torch.accelerator.device_count()
model = ToyModel().to(device_id)
ddp_model = DDP(model, device_ids=[device_id])

with ddp_model.no_sync():
    for input in inputs:
        ddp_model(input).backward()  # no synchronization, accumulate grads
ddp_model(another_input).backward()  # synchronize grads
```

## Try it
```python
import parallelism as par
batch = [(1, 2), (2, 4), (3, 6), (4, 8)]     # (x, y) pairs; the true w is 2
print("one GPU:", par.grad_mse(1.0, batch))
for n in (2, 4):
    print(n, "GPUs:", par.data_parallel_grad(1.0, batch, n))
print("4 micro-batches:", par.accumulate_grad(1.0, batch, 4))
print("two copies after 3 steps:", par.train_data_parallel(1.0, batch, 2))
# Change: 3 GPUs. Predict what happens to a batch of 4, and why.
```

## Break it
- Give GPU 0 one example and GPU 1 three, then average their two means: predict whether you still get −15.
- Skip the all-reduce, so GPU 0 steps with −5 and GPU 1 with −25: predict whether the copies stay one model.

## Exercises
### accumulate
Write `accumulate_grad(w, batch, n_micro)`: split the batch into `n_micro` equal micro-batches with `par.split_batch`, take each one's `par.grad_mse`, and return their average (the gradient for one step).

```python
import parallelism as par

def accumulate_grad(w, batch, n_micro):
    ...
```
```python solution
import parallelism as par

def accumulate_grad(w, batch, n_micro):
    grads = [par.grad_mse(w, m) for m in par.split_batch(batch, n_micro)]
    return sum(grads) / n_micro
```
```python test
batch = [(1, 2), (2, 4), (3, 6), (4, 8)]
assert accumulate_grad(1.0, batch, 4) == -15
assert accumulate_grad(1.0, batch, 2) == par.grad_mse(1.0, batch)
assert accumulate_grad(2.0, batch, 1) == 0          # edge case: already right, one micro-batch
assert abs(accumulate_grad(0.5, batch, 4) - par.grad_mse(0.5, batch)) < 1e-9
```
