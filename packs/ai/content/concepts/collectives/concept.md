+++
slug = "collectives"
tier = "core"
review = "checked"
code = ["collectives"]

why = "After each training step, every GPU needs the sum of all GPUs' gradients; all-reduce delivers it."
key_points = ["Broadcast, reduce, all-gather and reduce-scatter move data in set patterns", "All-reduce sums everyone's data and gives everyone the sum", "Ring all-reduce: each GPU sends under twice its data, whatever N"]

[pretest]
question = "8 GPUs each hold 248 MB of gradients. In a ring all-reduce, about how much does each GPU send?"
answer = "About 434 MB: 2 × 7/8 × 248 MB."

[mistake]
wrong = "With more GPUs, all-reduce makes each GPU send more and more data."
right = "In a ring each GPU sends 2(N − 1)/N of its data: 1.5× for 4 GPUs, never quite 2×."

[paper]
title = "Bandwidth optimal all-reduce algorithms for clusters of workstations"
authors = ["Pitch Patarasuk", "Xin Yuan"]
venue = "Journal of Parallel and Distributed Computing 69(2)"
year = 2009
arxiv = ""
doi = "10.1016/j.jpdc.2008.09.002"
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[1, 4, 3, 2], [2, 1, 4, 3], [3, 2, 1, 4], [4, 3, 2, 1]]
rowLabels = ["GPU 0", "GPU 1", "GPU 2", "GPU 3"]
colLabels = ["chunk 0", "chunk 1", "chunk 2", "chunk 3"]
caption = "After reduce-scatter on 4 GPUs: how many GPUs' numbers each copy of a chunk holds. Each GPU finished one chunk (4); all-gather passes those round."

[[cards]]
id = "predict-ring-all-reduce-4"
type = "predict"
front = "Ring all-reduce on 4 GPUs, 8 numbers each: how many numbers does each GPU send?"
back = "12: 2 × 3 steps × chunks of 2."

[[cards]]
id = "order-order-ring-all-reduce"
type = "order"
front = "In what order do ring all-reduce's two phases run?"
items = ["reduce-scatter", "all-gather"]
back = "Reduce-scatter leaves each GPU one fully summed chunk; all-gather shares those chunks."

[[cards]]
id = "code-write-reduce-scatter-data"
type = "code"
front = "Write reduce_scatter(data): GPU g gets the elementwise sum of everyone's chunk g."
exercise = "reduce-scatter"
back = "Sum the lists column by column, then cut the total into N equal chunks."

[[explainers]]
title = "Bringing HPC Techniques to Deep Learning"
by = "Andrew Gibiansky"
url = "https://andrew.gibiansky.com/blog/machine-learning/baidu-allreduce/"
kind = "article"
note = "The classic step-by-step picture of ring all-reduce: scatter-reduce, then all-gather, with the bandwidth argument."

[[explainers]]
title = "Collective Operations"
by = "NCCL documentation (NVIDIA)"
url = "https://docs.nvidia.com/deeplearning/nccl/user-guide/docs/usage/collectives.html"
kind = "docs"
note = "One small diagram per collective: broadcast, reduce, all-gather, reduce-scatter, all-reduce."

[[explainers]]
title = "The Ultra-Scale Playbook: Training LLMs on GPU Clusters"
by = "Hugging Face (nanotron)"
url = "https://huggingface.co/spaces/nanotron/ultrascale-playbook"
kind = "course"
note = "Its parallel-programming appendix animates each collective and ring all-reduce."
+++

## In one sentence
Collectives move data among GPUs in set patterns; all-reduce, giving every GPU the sum of everyone's numbers, is training's workhorse.

## Picture it
Four friends split a bill: each totals one part, then everyone learns every total. Breaks down where: GPUs pass notes only to their right-hand neighbour, in a ring.

## How it works
N GPUs each hold a list of numbers (say, gradients).
- **broadcast**: one GPU's list is copied to all.
- **reduce**: the sum, position by position, lands on one GPU.
- **all-reduce**: every GPU gets the sum.
- **all-gather**: every GPU gets every GPU's piece, joined.
- **reduce-scatter**: the sum is cut up, one piece per GPU.

Ring all-reduce is reduce-scatter, then all-gather. Cut each list into N chunks. Each step, every GPU sends one chunk to its right-hand neighbour, which adds it in. After N − 1 steps each GPU holds one finished chunk; N − 1 more steps pass the finished chunks round: 2(N − 1) sends, each 1/N of the list. NCCL (NVIDIA Collective Communications Library) does this on real GPUs.

## Worked example
4 GPUs: [1, 2, 3, 4], [10, 20, 30, 40], [100, 200, 300, 400], [0, 0, 0, 1].
Reduce-scatter, 3 steps of 4 messages: GPU 0 ends with chunk 1's full sum, 2 + 20 + 200 + 0 = 222.
All-gather, 3 more steps: every GPU has [111, 222, 333, 445].
Each GPU sent 6 numbers = 2 × 3/4 × its 4; 24 messages in all.
GPT-2 small on 8 GPUs: each sends 2 × 7/8 × 248 MB = 434 MB; on 1,000 GPUs, still under 496 MB.

```python check
import gpu_speed as gs
data = [[1, 2, 3, 4], [10, 20, 30, 40], [100, 200, 300, 400], [0, 0, 0, 1]]
assert gs.ring_all_reduce(data, phases=("reduce-scatter",))[0][0][1] == 2 + 20 + 200 + 0 == 222
result, messages, sent = gs.ring_all_reduce(data)
assert all(r == [111, 222, 333, 445] for r in result) and messages == 24 and sent == 6 == 2 * 3 / 4 * 4
assert 2 * 7 / 8 * 248 == 434 and 2 * 999 / 1000 * 248 < 496
```

## The name
- **reduce**: combine many values into one, here by adding.
- **rank**: a GPU's number in the group.

## Real code
The same all-reduce with PyTorch and NCCL (PyTorch 2.14 docs), one process per GPU, launched with `torchrun`:

```python
import torch
import torch.distributed as dist

dist.init_process_group("nccl")
rank = dist.get_rank()
device = torch.device(f"cuda:{dist.get_node_local_rank()}")
grad = torch.full((4,), float(rank), device=device)
dist.all_reduce(grad, op=dist.ReduceOp.SUM)      # every GPU now holds the sum
```

## Try it
```python
import gpu_speed as gs   # Python lists stand in for GPUs; each list is one GPU's gradients
data = [[1, 2, 3, 4], [10, 20, 30, 40], [100, 200, 300, 400], [0, 0, 0, 1]]
print("broadcast:", gs.broadcast(data)[3], " reduce on GPU 0:", gs.reduce(data)[0])
print("all-gather:", gs.all_gather([[7], [8], [9], [6]])[2])
print("after reduce-scatter:", gs.ring_all_reduce(data, phases=("reduce-scatter",))[0])
result, messages, sent = gs.ring_all_reduce(data)
print("all-reduce:", result[0], "messages:", messages, "numbers sent per GPU:", sent)
# Change: 8 GPUs with 8 numbers each. Predict the numbers sent per GPU.
```

## Break it
- Send everything to GPU 0 instead: `gs.naive_all_reduce_load(8, 4)`. Predict how GPU 0's load grows with N, unlike the ring's.

## Exercises

### reduce-scatter
Write `reduce_scatter(data)`: `data` holds one list per GPU, each N × k numbers long. GPU g should end with the elementwise sum of everyone's chunk g (k numbers).

```python
def reduce_scatter(data):
    ...  # your code: return one list per GPU
```
```python solution
def reduce_scatter(data):
    N = len(data)
    size = len(data[0]) // N
    total = [sum(col) for col in zip(*data)]
    return [total[g * size:(g + 1) * size] for g in range(N)]
```
```python test
import gpu_speed as gs
data = [[1, 2, 3, 4, 5, 6], [10, 20, 30, 40, 50, 60], [100, 200, 300, 400, 500, 600]]
assert reduce_scatter(data) == [[111, 222], [333, 444], [555, 666]]
assert gs.all_gather(reduce_scatter(data))[1] == gs.ring_all_reduce(data)[0][1]   # then all-gather = all-reduce
assert reduce_scatter([[5, 7]]) == [[5, 7]]                                       # one GPU: nothing to share
```
