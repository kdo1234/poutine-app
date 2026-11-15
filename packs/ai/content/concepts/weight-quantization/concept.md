+++
slug = "weight-quantization"
tier = "core"
review = "checked"
code = ["weight-quantization"]

why = "It is how a 27-billion-parameter model fits on a laptop: 4-bit numbers instead of 32-bit ones."
key_points = ["Store each weight as a small integer times a shared scale", "One scale per block of weights: the block's largest value sets it", "Fewer bits save memory; rounding adds a small error"]

[pretest]
question = "Weights stored in 4 bits instead of 32: about how much less memory?"
answer = "About eight times less, plus a little for the scales."

[mistake]
wrong = "With only 4 bits a weight has just 16 possible values, so the model loses most of its skill."
right = "Each small block gets its own scale, so its codes fit closely: 0.62 comes back as 0.6. Quality usually drops only slightly."

[paper]
title = "LLM.int8(): 8-bit Matrix Multiplication for Transformers at Scale"
authors = ["Tim Dettmers", "Mike Lewis", "Younes Belkada", "Luke Zettlemoyer"]
venue = "NeurIPS 2022"
year = 2022
arxiv = "2208.07339"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[0.25, -1.4, 0.62, 0.13], [1.0, -7.0, 3.0, 1.0], [0.2, -1.4, 0.6, 0.2], [0.0, -1.0, 1.0, 0.0]]
rowLabels = ["weights (32-bit)", "stored codes (4-bit)", "rebuilt: code × 0.2", "one scale for the whole matrix (1.0)"]
colLabels = ["w0", "w1", "w2", "w3"]
diverging = true
caption = "One block of four weights: the largest, −1.4, sets the scale 1.4 / 7 = 0.2. Bottom row: one scale for the whole matrix, set by an outlier 7.0 elsewhere, is 1.0, and the small weights round to 0 or 1."

[[cards]]
id = "predict-block-s-weights-0"
type = "predict"
front = "A block's weights are 0.25, −1.4, 0.62, 0.13, stored in 4 bits (codes −7..7). What is the scale?"
back = "0.2: the largest magnitude, 1.4, divided by 7."

[[cards]]
id = "why-keep-scale-per-small"
type = "why"
front = "Why keep one scale per small block instead of one for the whole matrix?"
back = "One large weight would otherwise stretch the scale, crushing every small weight to zero."

[[cards]]
id = "fact-about-much-memory-27"
type = "fact"
front = "About how much memory do 27 billion weights need at 4 bits?"
back = "About 15 GB (13.5 for the codes, plus the scales), versus 108 GB at 32 bits."

[[explainers]]
title = "A Visual Guide to Quantization"
by = "Maarten Grootendorst"
url = "https://newsletter.maartengrootendorst.com/p/a-visual-guide-to-quantization"
kind = "article"
note = "Drawn number lines for FP16/BF16/INT8, absmax and zero-point, outliers, GPTQ, GGUF, BitNet."

[[explainers]]
title = "A Gentle Introduction to 8-bit Matrix Multiplication for transformers at scale using transformers, accelerate and bitsandbytes"
by = "Hugging Face (Belkada, Dettmers)"
url = "https://huggingface.co/blog/hf-bitsandbytes-integration"
kind = "article"
note = "LLM.int8() authors show why outlier features break naive 8-bit and how they fix it."
+++

## In one sentence
Weight quantization stores each weight as a small integer times a shared scale, so a model takes a fraction of the memory.

## Picture it
Measuring every plank with a ruler marked only in whole units, chosen so the longest plank fits exactly. Breaks down where: a plank between two marks is rounded, so every stored length is slightly off.

## How it works
A bit is one 0-or-1 digit; a float32 weight takes 32 of them. Cut the weights into small blocks. In each block, the biggest weight, ignoring its sign, sets the scale: 4 bits allow codes −7 to 7, so scale = biggest ÷ 7. Each weight becomes round(w ÷ scale), a small integer; to use it, multiply: code × scale. Memory drops from 32 bits per weight to 4, plus one scale per block. Rounding errs by at most half a step; per-block scales stop one outlier from blurring the rest. QLoRA (quantized LoRA) fine-tunes LoRA adapters on top of a 4-bit model.

## Worked example
Block: 0.25, −1.4, 0.62, 0.13. Biggest ignoring sign: 1.4, so scale = 1.4 ÷ 7 = 0.2.
Codes: round(0.25 ÷ 0.2) = round(1.25) = 1, −7, round(3.1) = 3, round(0.65) = 1.
Rebuilt: 0.2, −1.4, 0.6, 0.2. Largest error 0.07, under half a step (0.1).
One scale for the whole matrix instead: an outlier 7.0 elsewhere sets it to 7 ÷ 7 = 1.0, and this block rebuilds as 0, −1, 1, 0.
27 billion weights × 32 bits = 108 GB (gigabytes: billions of bytes; 8 bits make a byte).
At 4 bits: 13.5 GB, plus about 1.7 GB for one 16-bit scale per 32 weights ≈ 15 GB.
```python check
w = [0.25, -1.4, 0.62, 0.13]
scale = max(abs(x) for x in w) / 7
q = [round(x / scale) for x in w]
back = [c * scale for c in q]
assert abs(scale - 0.2) < 1e-12 and q == [1, -7, 3, 1]
assert max(abs(a - b) for a, b in zip(back, w)) < 0.1
assert [round(x / (7.0 / 7)) * (7.0 / 7) for x in w] == [0, -1, 1, 0]
assert 27e9 * 4 / 1e9 == 108.0
assert 27e9 * 4 / 8 / 1e9 == 13.5 and round(27e9 / 32 * 2 / 1e9, 1) == 1.7
assert abs((27e9 * 4 / 8 + 27e9 / 32 * 2) / 1e9 - 15.19) < 0.01
```

## The name
- **quantize**: round to one of a few allowed values. You'll meet it again in image tokens.
- **int8**: 8-bit integer codes, −127 to 127.

## Try it
```python
import modern_llms as ml
w = torch.tensor([0.25, -1.4, 0.62, 0.13])
q, scales = ml.quantize_blockwise(w, bits=4, block=4)
print("codes:", q.tolist(), " scale:", round(scales.item(), 3))
print("rebuilt:", [round(v, 3) for v in ml.dequantize_blockwise(q, scales, 4).tolist()])
print(f"27B weights at 4 bits: {ml.quantized_bytes(27e9) / 1e9:.1f} GB")
# Change: bits=8. Predict the codes and the error.
```

## Break it
- Replace 0.13 with an outlier, 50.0: predict what happens to the other three weights' codes, and why smaller blocks help.
