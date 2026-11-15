+++
slug = "number-formats"
tier = "core"
review = "checked"
code = ["number-formats"]

why = "Fewer bits per number: GPT-2 small's 124M weights shrink from 496 MB in fp32 to 62 MB in fp4."
key_points = ["Sign, exponent (range) and mantissa (precision) share the bits", "bf16 keeps fp32's range but has far coarser steps", "fp8 and fp4 need scales so real values fit their tiny range"]

[pretest]
question = "fp16 and bf16 both use 16 bits. Can both store the number 100,000?"
answer = "No: fp16 tops out at 65,504; bf16 reaches about 3 × 10^38."

[mistake]
wrong = "fp16 and bf16 are the same thing: two names for a 16-bit number."
right = "Same size, different split: fp16 has finer steps but overflows past 65,504; bf16 keeps fp32's huge range with coarser steps."

[paper]
title = "FP8 Formats for Deep Learning"
authors = ["Paulius Micikevicius", "Dusan Stosic", "Neil Burgess", "Marius Cornea", "Pradeep Dubey", "et al."]
venue = "arXiv preprint"
year = 2022
arxiv = "2209.05433"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[1, 8, 23], [1, 8, 10], [1, 8, 7], [1, 5, 10], [1, 5, 2], [1, 4, 3], [1, 2, 1]]
rowLabels = ["fp32", "TF32", "bf16", "fp16", "fp8 E5M2", "fp8 E4M3", "fp4 E2M1"]
colLabels = ["sign", "exponent (range)", "mantissa (precision)"]
caption = "Bits per part in each format. More exponent bits: bigger and smaller numbers. More mantissa bits: finer steps."

[[cards]]
id = "predict-store-70-000-fp16"
type = "predict"
front = "You store 70,000 in fp16, and in bf16. What comes back from each?"
back = "fp16 gives infinity (its top is 65,504); bf16 gives 70,144."

[[cards]]
id = "name-fp8-e4m3-e4-m3"
type = "name"
front = "In fp8 E4M3, what do E4 and M3 mean?"
back = "4 exponent bits and 3 mantissa bits, plus 1 sign bit."

[[cards]]
id = "code-write-step-near-x"
type = "code"
front = "Write step_near(x, m): the gap between neighbouring numbers near x with m mantissa bits."
exercise = "step-near"
back = "Find the power of 2 at or below x, then divide it by 2 ** m."

[[explainers]]
title = "A Visual Guide to Quantization"
by = "Maarten Grootendorst"
url = "https://newsletter.maartengrootendorst.com/p/a-visual-guide-to-quantization"
kind = "article"
note = "Colour-coded bit diagrams of fp32, fp16 and bf16, showing range versus precision."

[[explainers]]
title = "Float Toy"
by = "Evan Wallace"
url = "https://evanw.github.io/float-toy/"
kind = "interactive"
note = "Click individual bits of a 16- or 32-bit float and watch the value change."

[[explainers]]
title = "Introducing NVFP4 for Efficient and Accurate Low-Precision Inference"
by = "NVIDIA Technical Blog"
url = "https://developer.nvidia.com/blog/introducing-nvfp4-for-efficient-and-accurate-low-precision-inference/"
kind = "article"
note = "How fp4 blocks share a scale: MXFP4's 32 values versus NVFP4's 16, with diagrams."
+++

## In one sentence
A number format splits a number's bits between range and precision; fewer bits mean more numbers per second.

## Picture it
Scientific notation with few digits: 1.23 × 10^5. Digits are precision; the power is range. Breaks down where: computers use powers of 2, with a tiny digit budget.

## How it works
A floating-point number stores a sign, an exponent and a mantissa: ± 1.mantissa × 2^exponent, in binary. Exponent bits set the range; mantissa bits split each gap between powers of 2 into equal steps.

fp32 (32-bit floating point) splits 1 + 8 + 23 bits. bf16 (brain floating point, from Google Brain) keeps the 8 exponent bits but only 7 mantissa bits. fp16 splits 5 + 10: finer steps, top 65,504. Tensor cores can run fp32 math as TF32 (TensorFloat-32): 8 + 10.

fp8 is E4M3 (4 exponent bits, 3 mantissa; top 448) or E5M2. fp4 (E2M1) holds only ±0, 0.5, 1, 1.5, 2, 3, 4 and 6, so MXFP4 (microscaling) and NVFP4 give each block of 32 or 16 numbers a shared scale.

## Worked example
0.1 lies between 2^−4 = 0.0625 and 2^−3 = 0.125; m mantissa bits cut that gap into 2^m equal steps.
bf16 (7 bits): steps of 0.0625 ÷ 128; 0.1 is 204.8 steps, rounded to 205: 0.10009765625.
fp16 (10 bits): steps of 0.0625 ÷ 1024; 1638.4 rounds to 1638: 0.0999755859375.
E4M3 (3 bits): 12.8 rounds to 13 steps of 0.0078125 = 0.1015625. fp4: the smallest non-zero value is 0.5, so 0.1 becomes 0.
GPT-2 small's 124M weights: 496 MB (megabytes) in fp32, 248 MB in bf16, 124 MB in fp8, 62 MB in fp4.

```python check
import gpu_speed as gs
assert 0.0625 / 128 * 205 == 0.10009765625 == gs.round_to(0.1, "bf16") == gs.bf16(0.1)
assert round(0.1 / (0.0625 / 128), 6) == 204.8 and round(0.1 / (0.0625 / 1024), 6) == 1638.4
assert 0.0625 / 1024 * 1638 == 0.0999755859375 == gs.round_to(0.1, "fp16") == gs.fp16(0.1)
assert round(0.1 / 0.0078125, 6) == 12.8 and 13 * 0.0078125 == 0.1015625 == gs.round_to(0.1, "e4m3")
assert gs.round_to(0.1, "fp4") == 0.0 and gs.largest("fp16") == 65504 and gs.largest("e4m3") == 448
assert [124e6 * b / 1e6 for b in (4, 2, 1, 0.5)] == [496, 248, 124, 62]
```

## The name
- **floating point**: the exponent moves ("floats") the binary point.
- **mantissa**: the digits after "1."; also "significand".

## Real code
PyTorch rounds to the same values (as of PyTorch 2.14); `torch.finfo` gives each format's largest number.

```python
import torch

x = torch.tensor(0.1)
for dt in (torch.float32, torch.bfloat16, torch.float16, torch.float8_e4m3fn, torch.float8_e5m2):
    print(dt, x.to(dt).item(), torch.finfo(dt).max)
```

## Try it
```python
import gpu_speed as gs   # a plain-Python stand-in: rounds exactly as the hardware does
for fmt in gs.FORMATS:
    print(f"{fmt:>5} {gs.total_bits(fmt):>2} bits: 0.1 -> {gs.round_to(0.1, fmt)!r}, largest {gs.largest(fmt):.4g}")
print(gs.fp32_bits(0.1))                          # sign, 8 exponent bits, 23 mantissa bits
print(gs.block_fp4([0.3, -1.2, 0.05, 2.5]))        # (shared scale, fp4 codes, rebuilt values)
# Change: round 70000 instead of 0.1. Predict which formats give inf.
```

## Break it
- Round 1e-8 to fp16 and to bf16: predict which one gives 0, and which part of the format decides.
- Pass `power_of_two=False` to `block_fp4` (NVFP4's finer scale): predict whether 2.5 comes back closer.

## Exercises

### step-near
Write `step_near(x, m)`: the gap between neighbouring numbers near x (x > 0) in a format with m mantissa bits. Find the power of 2 at or below x, then cut it into 2 ** m steps.

```python
def step_near(x, m):
    ...  # your code
```
```python solution
def step_near(x, m):
    p = 1.0
    while p * 2 <= x:
        p *= 2
    while p > x:
        p /= 2
    return p / 2 ** m
```
```python test
assert step_near(0.1, 7) == 0.0625 / 128           # bf16 near 0.1
assert step_near(1.0, 7) == 1 / 128                # an exact power of 2 starts its own range
assert step_near(1000.0, 10) == 0.5                # fp16 between 512 and 1024
assert step_near(1.99, 23) == 2.0 ** -23           # fp32 just below 2
```
