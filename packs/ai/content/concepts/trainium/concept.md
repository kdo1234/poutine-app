+++
slug = "trainium"
tier = "core"
review = "checked"
code = ["trainium"]

why = "Anthropic builds Claude on nearly half a million Trainium2 chips; they keep busy differently from GPUs."
key_points = ["Trainium trains and Inferentia serves; both are built from NeuronCores", "Each NeuronCore's engines work on different tiles at the same time", "The Neuron SDK compiles PyTorch; NKI writes custom kernels"]

[pretest]
question = "Each tile is loaded, multiplied, passed through GELU and stored, one tick per step. With the steps overlapping, how many ticks for 8 tiles?"
answer = "11: 8 + 4 − 1, instead of 32 one step at a time."

[mistake]
wrong = "Trainium runs CUDA, so GPU kernels run on it unchanged."
right = "There's no CUDA: PyTorch reaches Trainium through the Neuron SDK's compiler, and custom kernels are written in NKI instead."

[source]
title = "Trainium2 Architecture"
by = "AWS Neuron documentation"
url = "https://awsdocs-neuron.readthedocs-hosted.com/en/latest/about-neuron/arch/neuron-hardware/trainium2.html"
year = 2026

[viz]
primitive = "matrix"
[viz.params]
data = [[1, 2, 3, 4, 0, 0, 0], [0, 1, 2, 3, 4, 0, 0], [0, 0, 1, 2, 3, 4, 0], [0, 0, 0, 1, 2, 3, 4]]
rowLabels = ["DMA in (load)", "Tensor engine (matmul)", "Scalar engine (GELU)", "DMA out (store)"]
colLabels = ["t1", "t2", "t3", "t4", "t5", "t6", "t7"]
caption = "Four tiles through one NeuronCore, a toy with one tick per step: the tile each engine works on. 0 is idle. Overlapped: 7 ticks, not 16."

[[cards]]
id = "name-trainium-inferentia-trains-serves"
type = "name"
front = "Trainium or Inferentia: which one trains, and which one serves?"
back = "Trainium trains; Inferentia runs trained models (inference)."

[[cards]]
id = "predict-8-tiles-pass-through"
type = "predict"
front = "8 tiles pass through 4 overlapping engines, one tick per step. How many ticks?"
back = "11: 8 + 4 − 1, instead of 32."

[[cards]]
id = "why-neuroncore-run-engines-memory"
type = "why"
front = "Why does a NeuronCore run its engines and memory copies at the same time?"
back = "So loading the next tile hides behind multiplying this one."

[[explainers]]
title = "Trainium/Inferentia2 Architecture Guide for NKI"
by = "AWS Neuron documentation"
url = "https://awsdocs-neuron.readthedocs-hosted.com/en/latest/nki/guides/architecture/trainium_inferentia2_arch.html"
kind = "docs"
note = "Inside a NeuronCore: the four engines, the 128 × 128 systolic array, SBUF, PSUM and DMA."

[[explainers]]
title = "AWS's Project Rainier: the world's most powerful computer for training AI"
by = "Amazon"
url = "https://www.aboutamazon.com/news/aws/aws-project-rainier-ai-trainium-chips-compute-cluster"
kind = "article"
note = "Photos and plain words on the Trainium2 cluster built for Anthropic, from chip to data center."
+++

## In one sentence
Trainium and Inferentia are Amazon's AI chips, for training and serving, built from NeuronCores whose engines work on different tiles at once.

## Picture it
A car wash with separate soap, rinse and dry bays: while one car dries, the next is rinsed. Breaks down where: real steps take different times, so the slowest bay sets the pace.

## How it works
A NeuronCore has four engines: Tensor (a 128 × 128 systolic array), Vector (sums over many numbers), Scalar (one-number functions such as GELU) and GpSimd (small programmable processors). DMA (direct memory access) engines copy tiles between HBM and on-chip memory. All run at once, on different tiles.

As of September 2026, Trainium2 has 8 NeuronCores and 96 GiB of HBM; 64 chips joined by NeuronLink make a Trn2 UltraServer. Trainium3 (December 2025): 144 GB per chip, up to 144 chips per UltraServer. Inferentia2 serves. Project Rainier links nearly half a million Trainium2 chips for Anthropic.

The Neuron SDK (software development kit) compiles PyTorch; NKI (Neuron Kernel Interface) writes custom kernels.

## Worked example
GPT-2's MLP, (1024 × 768) @ (768 × 3072) then GELU, cut into 8 tiles of 128 rows.
Each tile takes 4 steps (load, multiply, GELU, store); say one tick each.
One engine at a time: 8 × 4 = 32 ticks.
Overlapped: 8 + 4 − 1 = 11 ticks, nearly 3 times faster.
A Trn2 UltraServer holds 64 × 96 = 6,144 GiB of HBM.

```python check
import parallelism as par
assert 1024 // 128 == 8
assert par.total_ticks(8, 4, overlap=False) == 32 == 8 * 4
assert par.total_ticks(8, 4) == 11 == 8 + 4 - 1 and round(32 / 11, 1) == 2.9
assert 64 * 96 == 6144
assert par.timeline_grid(4)[1] == [0, 1, 2, 3, 4, 0, 0]
```

## The name
- **Trainium / Inferentia**: the job is in the name: train, or infer (run a trained model).

## Real code
An NKI kernel from the Neuron quickstart (as of September 2026; checks and comments removed): copy two tiles from HBM into SBUF (state buffer, on-chip memory), add them on an engine, copy back. Not run here.

```python
import nki
import nki.language as nl
import nki.isa as nisa

@nki.jit
def nki_tensor_add_kernel(a_input, b_input):
    a_tile = nl.ndarray(shape=a_input.shape, dtype=a_input.dtype, buffer=nl.sbuf)
    nisa.dma_copy(dst=a_tile, src=a_input)
    b_tile = nl.ndarray(shape=b_input.shape, dtype=b_input.dtype, buffer=nl.sbuf)
    nisa.dma_copy(dst=b_tile, src=b_input)
    c_tile = nl.ndarray(shape=a_input.shape, dtype=a_input.dtype, buffer=nl.sbuf)
    nisa.tensor_tensor(dst=c_tile, data1=a_tile, data2=b_tile, op=nl.add)
    c_output = nl.ndarray(dtype=a_input.dtype, shape=a_input.shape, buffer=nl.shared_hbm)
    nisa.dma_copy(dst=c_output, src=c_tile)
    return c_output
```

## Try it
```python
import parallelism as par
for n in (1, 4, 8, 64):
    print(n, "tiles:", par.total_ticks(n, 4, overlap=False), "ticks one step at a time,",
          par.total_ticks(n, 4), "overlapped")
for engine, row in zip(par.ENGINES, par.timeline_grid(4)):
    print(f"{engine:8}", row)                    # tile number per tick; 0 = idle
print("Trn2 UltraServer HBM:", 64 * 96, "GiB")
# Change: a fifth engine. Predict the overlapped ticks for 8 tiles.
```

## Break it
- Send just 1 tile: predict how much overlapping helps.
- Suppose the multiply took 3 ticks and every other step 1: predict which engine all the others wait for.
