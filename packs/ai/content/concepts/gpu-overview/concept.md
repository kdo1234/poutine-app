+++
slug = "gpu-overview"
tier = "core"
review = "checked"
code = ["gpu-overview"]

why = "GPT-2 reading \"the cat sat on the\" is billions of multiply-adds; a GPU does thousands at once."
key_points = ["A CPU has few strong cores; a GPU, thousands of simple ones", "A matrix multiply splits into millions of independent dot products", "Fast, wide memory keeps all those cores fed"]

[pretest]
question = "Each GPU core is slower than a CPU core. How can a GPU still multiply matrices far faster?"
answer = "It has thousands of cores working on independent pieces at once."

[mistake]
wrong = "A GPU is faster because each of its cores is faster than a CPU's cores."
right = "Each GPU core is simpler and slower. The GPU wins by running thousands at once, on work that splits into independent pieces."

[paper]
title = "The GPU Computing Era"
authors = ["John Nickolls", "William J. Dally"]
venue = "IEEE Micro 30(2)"
year = 2010
arxiv = ""
doi = "10.1109/MM.2010.41"
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [{ id = "n0", label = "one GPU" }, { id = "n1", label = "kernels and threads" }, { id = "n2", label = "memory" }, { id = "n3", label = "tiles, tensor cores" }, { id = "n4", label = "number formats" }, { id = "n5", label = "Nvidia's line-up" }, { id = "n6", label = "many GPUs" }, { id = "n7", label = "TPUs, Trainium" }, { id = "n8", label = "compilers" }]
edges = [{ from = "n0", to = "n1" }, { from = "n1", to = "n2" }, { from = "n2", to = "n3" }, { from = "n3", to = "n4" }, { from = "n4", to = "n5" }, { from = "n5", to = "n6" }, { from = "n6", to = "n7" }, { from = "n7", to = "n8" }]

[[cards]]
id = "name-gpu-stand-graphics"
type = "name"
front = "What does GPU stand for, and why \"graphics\"?"
back = "Graphics processing unit: built to colour millions of pixels independently, which suits matrix math."

[[cards]]
id = "predict-1024-768-768-3072"
type = "predict"
front = "(1024 × 768) @ (768 × 3072): how many independent dot products?"
back = "1024 × 3072 = 3,145,728, each 768 multiply-adds long."

[[cards]]
id = "why-matrix-multiply-suit-gpu"
type = "why"
front = "Why does a matrix multiply suit a GPU better than a CPU?"
back = "Its dot products are independent, so thousands of simple cores can work at once."

[[explainers]]
title = "How do Graphics Cards Work? Exploring GPU Architecture"
by = "Branch Education"
url = "https://www.youtube.com/watch?v=h9Z4oGN89MU"
kind = "video"
note = "Animated tour of a real graphics chip: its thousands of cores, its memory, and CPU versus GPU."

[[explainers]]
title = "GPU Glossary"
by = "Modal"
url = "https://modal.com/gpu-glossary"
kind = "docs"
note = "Short, linked entries on GPU hardware, CUDA software and performance terms."
+++

## In one sentence
A GPU (graphics processing unit) runs thousands of simple calculations at once, fed by fast memory: a match for a model's matrix multiplies.

## Picture it
A CPU (central processing unit) is a few master chefs; a GPU is a stadium of helpers who can only chop. For ten thousand onions, the stadium wins. Breaks down where: one tricky dish, done step after step, still needs the chef.

## How it works
A CPU has a few strong cores (processors), each quick at one task. A GPU has thousands of simpler cores: NVIDIA's H100 SXM has 16,896.

That pays only if work splits into pieces that don't wait on each other. A matrix multiply does: each output is its own dot product. GPT-2's MLP (multilayer perceptron) multiply for 1024 tokens, (1024 × 768) @ (768 × 3072), is 3,145,728 of them.

To feed them, a GPU sits on HBM (high-bandwidth memory): 3.35 trillion bytes per second on that chip.

Below: this course's map.

## Worked example
GPT-2's MLP multiply: 1024 × 3072 = 3,145,728 outputs, each a dot product of 768 multiply-adds.
FLOPs (floating-point operations: one multiply or one add of decimal numbers): 2 × 1024 × 768 × 3072 ≈ 4.8 billion.
Toy: 3000 jobs for 8 fast workers at 1 minute each: 3000 ÷ 8 = 375 minutes.
1000 slow workers at 4 minutes each: 3000 ÷ 1000 = 3 rounds × 4 = 12 minutes.

```python check
import gpu_basics as gb
assert gb.matmul_work(1024, 768, 3072) == (3_145_728, 768, 4_831_838_208)
assert round(4_831_838_208 / 1e9, 1) == 4.8 and 132 * 128 == 16_896
assert gb.finish_time(3000, 8, 1) == 375 and 3000 / 8 == 375
assert gb.finish_time(3000, 1000, 4) == 12 == 3 * 4
```

## The name
- **GPU**: built to colour millions of screen pixels independently; other math came later.
- **core**: here one small arithmetic unit, far simpler than a CPU core.

## Try it
```python
import gpu_basics as gb
outputs, per_output, flops = gb.matmul_work(1024, 768, 3072)   # GPT-2's MLP multiply
print(outputs, "dot products of", per_output, "multiply-adds;", flops, "FLOPs")
for jobs in [1, 32, 3000]:
    cpu = gb.finish_time(jobs, workers=8, minutes_per_job=1)
    gpu = gb.finish_time(jobs, workers=1000, minutes_per_job=4)
    print(jobs, "jobs: CPU-like", cpu, "min, GPU-like", gpu, "min")
# Change: 100,000 jobs. Predict how many times faster the GPU-like team is.
```

## Break it
- Make every job need the previous job's answer, so only one worker can work at a time: predict which team wins now.
