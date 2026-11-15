+++
slug = "roofline"
tier = "core"
review = "checked"
code = ["roofline"]

why = "One division tells you whether GPT-2's MLP multiply or its LayerNorm is waiting on math or on memory."
key_points = ["Arithmetic intensity: FLOPs done per byte moved", "Ridge point: peak FLOP/s divided by memory bandwidth", "Below the ridge memory limits speed; above it, math does"]

[pretest]
question = "LayerNorm does about 2 FLOPs per byte it moves. Can it reach an H100's peak FLOP/s?"
answer = "No: peak needs about 295 FLOPs per byte, so memory limits it."

[mistake]
wrong = "A GPU with more FLOP/s makes every kernel faster."
right = "Only kernels above the ridge point. LayerNorm, at about 2 FLOPs per byte, runs at memory speed whatever the peak FLOP/s."

[paper]
title = "Roofline: An Insightful Visual Performance Model for Multicore Architectures"
authors = ["Samuel Williams", "Andrew Waterman", "David Patterson"]
venue = "Communications of the ACM 52(4)"
year = 2009
arxiv = ""
doi = "10.1145/1498765.1498785"
url = ""

[viz]
primitive = "line"
[viz.params]
series = [{ label = "H100 SXM roof, 16-bit, dense", x = [0, 100, 200, 295, 400, 500], y = [0, 335, 670, 989, 989, 989] }]
points = [{ x = 2, y = 6.7, label = "LayerNorm (2)" }, { x = 295, y = 989, label = "ridge (295)" }, { x = 384, y = 989, label = "GPT-2 MLP multiply (384)" }]
axes = { x = "FLOPs per byte", y = "trillion FLOP/s" }

[[cards]]
id = "formula-ridge-point-blank-memory"
type = "formula"
front = "Ridge point = ▢ ÷ memory bandwidth"
back = "Peak FLOP/s: the intensity where memory stops being the limit."

[[cards]]
id = "predict-kernel-doing-100-flops"
type = "predict"
front = "A kernel doing 100 FLOPs per byte on an H100: memory-bound or compute-bound?"
back = "Memory-bound: 100 is below the ridge of about 295."

[[cards]]
id = "name-called-roofline"
type = "name"
front = "Why is it called a \"roofline\"?"
back = "Drawn out, the two limits make a roof: a rising slope, then a flat top."

[[explainers]]
title = "Making Deep Learning Go Brrrr From First Principles"
by = "Horace He"
url = "https://horace.io/brrr_intro.html"
kind = "article"
note = "Sorts GPU time into compute, memory and overhead, with the factory analogy and real numbers."

[[explainers]]
title = "All About Rooflines"
by = "How To Scale Your Model (Google DeepMind)"
url = "https://jax-ml.github.io/scaling-book/roofline/"
kind = "article"
note = "Works matmul intensity out on real chips, including when a batch becomes compute-bound."
+++

## In one sentence
The roofline gives a kernel's top speed: the chip's peak math rate, or what memory can feed it, whichever is lower.

## Picture it
A bakery with fast ovens and one delivery van. Bread needing little baking per sack of flour waits on the van; slow bakes keep ovens busy. Breaks down where: a bakery can buy another van; a chip's bandwidth is fixed.

## How it works
Every kernel moves bytes to and from HBM and does FLOPs. Arithmetic intensity is FLOPs ÷ bytes moved. Memory can feed at most bandwidth (bytes per second) × intensity FLOP/s (floating-point operations per second), and the chip can't beat its peak:
$$\text{attainable FLOP/s} = \min(\text{peak},\ \text{bandwidth} \times \text{intensity})$$
In words: you get whichever limit is lower. They meet at the ridge point, peak ÷ bandwidth. Below it a kernel is memory-bound; above it, compute-bound.

On an H100 SXM, with 16-bit numbers (2 bytes each) on its fastest units (tensor cores, two pages on): 989 trillion FLOP/s ÷ 3.35 trillion bytes/s ≈ 295 FLOPs per byte.

## Worked example
MLP multiply (1024 × 768) @ (768 × 3072), 2 bytes a number: 4.83 billion FLOPs.
Bytes, each input read once, output written once: (786,432 + 2,359,296 + 3,145,728) × 2 ≈ 12.6 million.
Intensity: 4.83 billion ÷ 12.6 million ≈ 384 FLOPs per byte, above 295: compute-bound.
LayerNorm: about 8 FLOPs per number, 4 bytes (read 2, write 2): 2 FLOPs per byte.
Memory feeds 2 × 3.35 = 6.7 trillion FLOP/s: under 1% of 989.

```python check
import gpu_basics as gb
assert 2 * 1024 * 768 * 3072 == 4_831_838_208
assert (786_432 + 2_359_296 + 3_145_728) * 2 == 12_582_912
assert round(gb.matmul_intensity(1024, 768, 3072)) == 384 and round(989 / 3.35) == 295
assert gb.layernorm_intensity() == 2.0 and gb.attainable(2.0, 989e12, 3.35e12) == 6.7e12
assert 6.7 / 989 < 0.01 and gb.attainable(384, 989e12, 3.35e12) == 989e12
```

## The name
- **arithmetic intensity**: how much math per byte, like work per trip; nothing to do with difficulty.
- **memory-bound, compute-bound**: which of the two limits the kernel hits.

## Try it
```python
import gpu_basics as gb
peak, bw = gb.H100["bf16_dense_flops"], gb.H100["hbm_bytes_per_s"]   # bf16: brain floating point, 16 bits
print("ridge:", round(gb.ridge_point(peak, bw)), "FLOPs per byte")
for name, ai in [("LayerNorm", gb.layernorm_intensity()),
                 ("MLP multiply, 1024 tokens", gb.matmul_intensity(1024, 768, 3072)),
                 ("MLP multiply, 1 token", gb.matmul_intensity(1, 768, 3072))]:
    speed = gb.attainable(ai, peak, bw) / 1e12
    print(f"{name:26} {ai:6.1f} FLOPs/byte -> {speed:6.1f} trillion FLOP/s")
# Change: 16 tokens instead of 1. Predict: still memory-bound?
```

## Break it
- Double the bandwidth to `6.7e12`: predict the new ridge point, and which kernel gets faster.
