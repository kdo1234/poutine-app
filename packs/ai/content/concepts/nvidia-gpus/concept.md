+++
slug = "nvidia-gpus"
tier = "core"
review = "checked"
code = ["nvidia-gpus"]

why = "GPT-2 small's bf16 weights stream through a V100 in 0.28 ms, a B200 in 0.03 ms."
key_points = ["Each generation added bandwidth, tensor-core speed and smaller formats", "Volta fp16, Ampere TF32 and bf16, Hopper fp8, Blackwell fp4", "Spec sheets often quote sparse speeds, twice the dense ones"]

[pretest]
question = "From the V100 (2017) to the B300 (2025), how much did memory bandwidth grow: about 2×, 9× or 100×?"
answer = "About 9×: from 0.9 TB/s to 8 TB/s."

[mistake]
wrong = "A new GPU's headline speed is what every model will run at."
right = "It's the peak in the smallest format, often with sparsity; bf16 runs slower, and memory-bound work follows bandwidth instead."

[paper]
title = "NVIDIA Hopper H100 GPU: Scaling Performance"
authors = ["Jack Choquette"]
venue = "IEEE Micro 43(3)"
year = 2023
arxiv = ""
doi = "10.1109/MM.2023.3256796"
url = ""

[viz]
primitive = "line"
[viz.params]
series = [{ label = "memory bandwidth (TB/s)", x = [2017, 2020, 2022, 2024, 2024, 2025], y = [0.9, 2.0, 3.35, 4.8, 8.0, 8.0] }]
points = [
  { x = 2017, y = 0.9, label = "V100" },
  { x = 2020, y = 2.0, label = "A100" },
  { x = 2022, y = 3.35, label = "H100" },
  { x = 2024, y = 4.8, label = "H200" },
  { x = 2024, y = 8.0, label = "B200" },
  { x = 2025, y = 8.0, label = "B300" },
]
axes = { x = "year", y = "memory bandwidth per GPU (TB/s)" }

[[cards]]
id = "predict-h100-s-spec-sheet"
type = "predict"
front = "The H100's spec sheet lists 3,958 TFLOPS of fp8 \"with sparsity\". What is the dense figure?"
back = "Half: 1,979 TFLOPS."

[[cards]]
id = "fact-nvidia-generation-first-added"
type = "fact"
front = "Which Nvidia generation first added fp8 to its tensor cores?"
back = "Hopper: the H100, 2022."

[[cards]]
id = "why-decoding-token-time-follow"
type = "why"
front = "Why does decoding one token at a time follow memory bandwidth, not PFLOPS?"
back = "Each token reads every weight once but does little math per byte."

[[explainers]]
title = "NVIDIA Hopper Architecture In-Depth"
by = "NVIDIA Technical Blog"
url = "https://developer.nvidia.com/blog/nvidia-hopper-architecture-in-depth/"
kind = "article"
note = "The H100 piece by piece: fp8 tensor cores, Transformer Engine, HBM3 and NVLink 4."

[[explainers]]
title = "Inside NVIDIA Blackwell Ultra: The Chip Powering the AI Factory Era"
by = "NVIDIA Technical Blog"
url = "https://developer.nvidia.com/blog/inside-nvidia-blackwell-ultra-the-chip-powering-the-ai-factory-era/"
kind = "article"
note = "Blackwell Ultra's two dies, NVFP4 and 288 GB of HBM3e, compared with Hopper."
+++

## In one sentence
Each generation of Nvidia's data-center GPUs added memory bandwidth, faster tensor cores and smaller formats.

## Picture it
Camera generations: each adds megapixels, a faster card and a smaller file format. Breaks down where: the headline speed assumes the smallest format, which not every model can use.

## How it works
One GPU each, as of September 2026; PFLOPS (10^15 floating-point operations per second) are dense, in the smallest format:

| GPU, year | Memory | Bandwidth (TB/s) | PFLOPS | New formats | NVLink gen (GB/s) |
|---|---|---|---|---|---|
| V100, 2017 | 32 GB HBM2 | 0.9 | 0.125 fp16 | fp16 | 2 (300) |
| A100, 2020 | 80 GB HBM2e | 2.0 | 0.31 bf16 | TF32, bf16 | 3 (600) |
| H100 / H200, 2022 / 2024 | 80 GB HBM3 / 141 GB HBM3e | 3.35 / 4.8 | 2 fp8 | fp8 | 4 (900) |
| B200 / B300, 2024 / 2025 | 180–186 / 288 GB HBM3e | 8 | 10 / 15 fp4 | fp4, fp6, NVFP4 | 5 (1,800) |
| Rubin, 2026 | 288 GB HBM4 | — | 50 fp4 | — | 6 |

Rubin is announced and in production; 50 is NVIDIA's inference figure. AMD's Instinct MI300X and MI355X compete.

## Worked example
Decoding one token at batch size 1 reads every weight once, so it is memory-bound.
GPT-2 small in bf16: 124M × 2 bytes = 248 MB.
V100: 248 MB ÷ 0.9 TB/s ≈ 0.28 ms (milliseconds). H100: ÷ 3.35 ≈ 0.074 ms. B200: ÷ 8 = 0.031 ms.
The MLP's (1024 × 768) @ (768 × 3072) multiply: 2 × 1024 × 768 × 3072 ≈ 4.8 billion operations.
V100 at 0.125 PFLOPS: about 39 µs. H100 in bf16 (0.99 PFLOPS dense): about 4.9 µs.

```python check
import gpu_speed as gs
assert 124e6 * 2 / 1e6 == 248
assert [round(gs.weight_read_ms(124e6, 2, t), 3) for t in (0.9, 3.35, 8.0)] == [0.276, 0.074, 0.031]
assert round(2 * 1024 * 768 * 3072 / 1e9, 1) == 4.8 and gs.gpu("B300")["mem_gb"] == 288
assert round(gs.matmul_ms(1024, 768, 3072, 0.125) * 1e3) == 39 and round(gs.matmul_ms(1024, 768, 3072, 0.989) * 1e3, 1) == 4.9
assert round(8.0 / 0.9, 1) == 8.9 and gs.gpu("H100")["pflops"] * 2 == 3.958
```

## The name
- **Volta, Ampere, Hopper, Blackwell, Rubin**: code names, each after a scientist.
- **sparse**: figures assuming half the weights are zero; twice the dense ones.

## Try it
```python
import gpu_speed as gs   # NVIDIA's published numbers, as of September 2026
for g in gs.GPUS:
    print(g["name"], g["year"], g["mem_gb"], "GB", g["mem"], g["tb_s"], "TB/s", g["pflops"], "PFLOPS", g["fmt"])
for name in ("V100", "H100", "B300"):
    ms = gs.weight_read_ms(124e6, 2, gs.gpu(name)["tb_s"])
    print(f"{name}: read GPT-2 small's bf16 weights in {ms:.3f} ms")
# AMD Instinct MI300X: 192 GB HBM3, 5.3 TB/s; MI355X: 288 GB HBM3e, 8 TB/s.
# Change: a 7B-parameter model in fp4 (0.5 bytes each). Predict the B300's time.
```

## Break it
- Read a 70B-parameter model in bf16 (140 GB) on an H100: predict what goes wrong before any timing, using its memory size.
