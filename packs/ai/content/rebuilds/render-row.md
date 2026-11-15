+++
id = "render-row"
phase = 5
title = "Draw a row of blobs"
pages = ["camera-projection", "alpha-compositing", "gaussian-splatting"]
hints = [
  "Sort the blobs nearest first: smallest depth first.",
  "For each pixel: start with color 0 and light 1. Each blob adds light × strength × brightness.",
  "After adding a blob, the light left shrinks: light × (1 − strength).",
]
+++

From memory, write `render_row(splats, n_pixels)`: draw a row of pixels from 1-D blobs. Each blob is `(center, depth, width, brightness, opacity)`, and covers pixel `x` with strength `opacity × exp(−((x − center) / width)² / 2)`. Composite the blobs front to back at each pixel, and return the row as a tensor of shape (n_pixels,).

```python
import math

def render_row(splats, n_pixels):
    # splats: list of (center, depth, width, brightness, opacity). Return (n_pixels,).
    pass
```
```python solution
import math

def render_row(splats, n_pixels):
    row = []
    for x in range(n_pixels):
        color, light = 0.0, 1.0
        for center, depth, width, brightness, opacity in sorted(splats, key=lambda s: s[1]):
            strength = opacity * math.exp(-((x - center) / width) ** 2 / 2)
            color += light * strength * brightness
            light *= 1 - strength
        row.append(color)
    return torch.tensor(row)
```
```python test
import math
far, near = (2, 5.0, 1.0, 0.2, 1.0), (2, 1.0, 1.0, 0.9, 1.0)
row = render_row([far, near], 5)
assert row is not None and tuple(row.shape) == (5,), "return one number per pixel"
assert abs(row[2].item() - 0.9) < 1e-6, f"at the center the nearer, solid blob hides the far one: expected 0.9, got {row[2].item():.3f}"
assert torch.allclose(row, render_row([near, far], 5)), "the list order must not matter: sort by depth"
assert torch.allclose(render_row([(1, 1.0, 1.0, 0.5, 0.0)], 3), torch.zeros(3)), "fully clear blobs draw nothing"
# One half-clear blob: pixel 1 is its center, pixel 0 one width away.
one = render_row([(1, 2.0, 1.0, 0.8, 0.5)], 3)
assert abs(one[1].item() - 0.4) < 1e-6 and abs(one[0].item() - 0.4 * math.exp(-0.5)) < 1e-6, f"got {one.tolist()}"
```
