+++
slug = "unified-memory"
tier = "core"
review = "draft"
code = ["unified-memory"]

why = "A 128 GB Mac holds a 4-bit 70B model that no 32 GB gaming GPU can."
key_points = ["CPU, GPU and Neural Engine read one memory pool, without copies", "Decoding ceiling: bandwidth ÷ bytes of weights read per token", "M5 GPU cores add Neural Accelerators; the Neural Engine is separate"]

[pretest]
question = "A 70B-parameter model at 4 bits takes about 39 GB. Does it fit a 32 GB gaming GPU, or a 128 GB Mac?"
answer = "Only the Mac: the GPU can use just its own 32 GB."

[mistake]
wrong = "The Neural Engine is what makes LLMs run fast on a Mac."
right = "Decoding is limited by memory bandwidth, shared by every unit; MLX and Apple's Core ML Llama demo run LLMs on the GPU."

[source]
title = "Exploring LLMs with MLX and the Neural Accelerators in the M5 GPU"
by = "Apple Machine Learning Research"
url = "https://machinelearning.apple.com/research/exploring-llms-mlx-m5"
year = 2025

[viz]
primitive = "line"
[viz.params]
series = [{ label = "iPad Pro M5: 153 GB/s, 16 GB", x = [4, 4.5, 8, 12, 16], y = [38.2, 34.0, 19.1, 12.8, 9.6] }, { label = "MacBook Pro M5 Max: 614 GB/s, 128 GB", x = [4, 4.5, 8, 16, 32, 39.4, 64, 128], y = [153.5, 136.4, 76.8, 38.4, 19.2, 15.6, 9.6, 4.8] }]
points = [{ x = 4.5, y = 34.0, label = "8B, 4-bit, iPad: 34" }, { x = 4.5, y = 136.4, label = "8B, 4-bit, M5 Max: 136" }, { x = 39.4, y = 15.6, label = "70B, 4-bit, M5 Max: 15.6" }]
axes = { x = "GB of weights read per token", y = "tokens per second, at most" }

[[cards]]
id = "predict-m5-max-614-gb"
type = "predict"
front = "An M5 Max (614 GB/s) decodes a 4.5 GB model at batch 1. About how many tokens per second at most?"
back = "About 136: 614 ÷ 4.5."

[[cards]]
id = "why-m5-s-neural-accelerators"
type = "why"
front = "Why did M5's Neural Accelerators speed up the first token about 4× but later tokens only about 1.2×?"
back = "Reading the prompt is compute-bound; each later token is bound by memory bandwidth."

[[cards]]
id = "name-unified-mean-apple-s"
type = "name"
front = "What does \"unified\" mean in Apple's unified memory?"
back = "One memory pool every processor reads directly, with no copies between them."

[[explainers]]
title = "Deploying Transformers on the Apple Neural Engine"
by = "Apple Machine Learning Research"
url = "https://machinelearning.apple.com/research/neural-engine-transformers"
kind = "article"
note = "What the Neural Engine likes: channels-first layouts, and why short sequences leave it bandwidth-bound."

[[explainers]]
title = "On Device Llama 3.1 with Core ML"
by = "Apple Machine Learning Research"
url = "https://machinelearning.apple.com/research/core-ml-on-device-llama"
kind = "article"
note = "Runs an 8B model with 4-bit weights on a Mac's GPU, step by step."
+++

## In one sentence
Apple silicon's CPU, GPU and Neural Engine share one memory pool, so a Mac or iPad holds big quantized models without copies.

## Picture it
Three cooks share one pantry, instead of a second kitchen (a GPU's own memory) restocked by truck over PCIe. Breaks down where: the pantry's one door limits all three.

## How it works
A gaming GPU computes on its own memory: 32 GB on an RTX 5090. Apple packages memory with the chip. As of October 2026: iPad Pro M5, 16 GB at 153 GB/s; M5 Max, 128 GB at 614 GB/s; M5 Ultra, 512 GB at 1.2 TB/s.

Each decoded token reads every weight, so tokens/s ≤ bandwidth ÷ weight bytes. M4 to M5: 28% more bandwidth, 19–27% faster decoding. New matmul units in each GPU core sped up the compute-bound first token up to 4×.

The Neural Engine, a low-power block, is reached through Core ML, Apple's model runner. Apple's 8B Core ML demo used the GPU.

## Worked example
GPT-2 small at 4 bits, plus one 16-bit scale per 32 weights: 124M × 4.5 bits ≈ 70 MB.
On an iPad Pro M5: 153 GB/s ÷ 70 MB ≈ 2,190 tokens/s at most.
An 8B model: 4.5 GB. iPad: 153 ÷ 4.5 = 34 tokens/s; M5 Max: 614 ÷ 4.5 ≈ 136.
A 70B model: 39.4 GB, over an RTX 5090's 32 GB; an M5 Max holds it: 614 ÷ 39.4 ≈ 15.6 tokens/s.
Real speeds land lower: stored attention keys and values are read too, and no chip hits peak bandwidth.

```python check
import on_device as od
assert abs(od.quantized_gb(124e6) - 0.06975) < 1e-12 and round(od.quantized_gb(124e6) * 1000) == 70
assert round(od.decode_ceiling(od.quantized_gb(124e6), 153), -1) == 2190
assert od.quantized_gb(8e9) == 4.5 and od.decode_ceiling(4.5, 153) == 34 and round(od.decode_ceiling(4.5, 614)) == 136
assert round(od.quantized_gb(70e9), 1) == 39.4 and not od.fits(od.quantized_gb(70e9), od.RTX_5090_GB)
assert od.fits(od.quantized_gb(70e9), 128) and round(od.decode_ceiling(od.quantized_gb(70e9), 614), 1) == 15.6
assert round(od.M5_GB_S / od.M4_GB_S, 3) == 1.275
```

## The name
- **unified memory**: one memory that every processor on the chip reads directly.
- **Neural Engine / Neural Accelerators**: beside the GPU / inside each M5 GPU core.

## Try it
```python
import on_device as od
for n in (od.GPT2_SMALL_PARAMS, 3e9, 8e9, 70e9):          # 4-bit weights, with scales
    gb = od.quantized_gb(n)
    for name, spec in od.APPLE.items():
        ok = od.fits(gb, spec["mem_gb"])
        speed = f"{od.decode_ceiling(gb, spec['gb_s']):8.1f} tokens/s at most" if ok else "does not fit"
        print(f"{n / 1e9:6.2f}B {gb:6.2f} GB  {name:20} {speed}")
print("70B fits a 32 GB RTX 5090:", od.fits(od.quantized_gb(70e9), od.RTX_5090_GB))
# Change: bits=8. Predict the iPad's tokens/s for 8B, and whether it still fits.
```

## Break it
- Use 16-bit weights, `od.quantized_gb(n, bits=16, scale_bits=0)`: predict which models still fit the iPad's 16 GB.
