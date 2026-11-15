+++
id = "patchify"
phase = 5
title = "Cut an image into patches"
pages = ["image-patches"]
hints = [
  "Walk the image in steps of p: rows 0, p, 2p … and, inside each, columns 0, p, 2p ….",
  "One patch is `img[:, i:i + p, j:j + p]`, shape (C, p, p). Flatten it with `.reshape(-1)`.",
  "Collect the flattened patches in a list and `torch.stack` them into (N, C·p·p).",
]
+++

From memory, write `patchify(img, p)`. `img` is an image of shape (C, H, W): C colour channels, H rows, W columns, with H and W multiples of `p`. Cut it into p × p squares, left to right and then top to bottom, and return one flattened row per square: shape (N, C·p·p).

```python
def patchify(img, p):
    # img: (C, H, W). Return (N, C * p * p), patches in reading order.
    pass
```
```python solution
def patchify(img, p):
    C, H, W = img.shape
    patches = []
    for i in range(0, H, p):
        for j in range(0, W, p):
            patches.append(img[:, i:i + p, j:j + p].reshape(-1))
    return torch.stack(patches)
```
```python test
img = torch.arange(16.0).reshape(1, 4, 4)
out = patchify(img, 2)
assert out is not None and tuple(out.shape) == (4, 4), "a 4 × 4 image in 2 × 2 squares gives 4 patches of 4 numbers"
assert out.tolist() == [[0, 1, 4, 5], [2, 3, 6, 7], [8, 9, 12, 13], [10, 11, 14, 15]], f"got {out.tolist()}"
rgb = torch.arange(72.0).reshape(3, 4, 6)
out3 = patchify(rgb, 2)
assert tuple(out3.shape) == (6, 12), "3 channels, 2 × 3 squares of 2 × 2: (6, 12)"
assert out3[1].tolist() == rgb[:, 0:2, 2:4].reshape(-1).tolist(), "the second patch is the next square to the right"
```
