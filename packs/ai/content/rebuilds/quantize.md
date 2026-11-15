+++
id = "quantize"
phase = 4
title = "Quantize a block of weights"
pages = ["weight-quantization"]
hints = [
  "With 4 bits, codes run from −7 to 7: `levels = 2 ** (bits - 1) - 1`.",
  "The scale maps the block's largest size to the top code: `scale = max |w| / levels`.",
  "Codes are `w / scale`, rounded and clamped to ±levels. Dequantize by multiplying back by the scale.",
]
+++

From memory, write `quantize(w, bits=4)`, returning `(codes, scale)` for a block of weights `w`, shape (N,): small whole numbers and one shared scale. Then write `dequantize(codes, scale)`, which turns them back into approximate weights.

```python
def quantize(w, bits=4):
    # w: (N,). Return (codes, scale): codes are whole numbers, scale is one number.
    pass

def dequantize(codes, scale):
    pass
```
```python solution
def quantize(w, bits=4):
    levels = 2 ** (bits - 1) - 1
    scale = w.abs().max() / levels
    codes = (w / scale).round().clamp(min=-levels, max=levels)
    return codes, scale

def dequantize(codes, scale):
    return codes * scale
```
```python test
w = torch.tensor([0.25, -1.4, 0.62, 0.13])
result = quantize(w)
assert result is not None, "return (codes, scale)"
codes, scale = result
assert abs(float(scale) - 0.2) < 1e-6, f"scale should be 1.4 / 7 = 0.2, got {float(scale)}"
assert codes.tolist() == [1.0, -7.0, 3.0, 1.0], f"codes should be [1, -7, 3, 1], got {codes.tolist()}"
back = dequantize(codes, scale)
assert back is not None and torch.allclose(back, torch.tensor([0.2, -1.4, 0.6, 0.2]), atol=1e-6)
torch.manual_seed(0)
w8 = torch.randn(32)
c8, s8 = quantize(w8, bits=8)
assert float(c8.abs().max()) == 127.0, "with 8 bits the largest weight gets code ±127"
assert float((dequantize(c8, s8) - w8).abs().max()) <= float(s8) / 2 + 1e-6, "each weight is off by at most half a step"
```
