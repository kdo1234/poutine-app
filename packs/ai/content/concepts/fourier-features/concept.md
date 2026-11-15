+++
slug = "fourier-features"
tier = "core"
review = "checked"
code = ["fourier-features"]

why = "A network fed a raw position draws blur; fed waves of that position, it can draw a sharp fence."
key_points = ["Replace a coordinate with sines and cosines of it", "Speeds 1, 2, 4, 8: fast waves tell close points apart", "Then even a small model can draw sharp detail"]

[pretest]
question = "A network sees only a pixel's position. Why might two neighbouring pixels come out almost the same color?"
answer = "Their inputs barely differ, and networks favour smooth answers."

[mistake]
wrong = "Fed raw coordinates, a network learns any sharp detail if you just train it long enough."
right = "It learns smooth shapes first and fine detail extremely slowly, so pictures stay blurry; Fourier features make sharp detail easy from the start."

[paper]
title = "Fourier Features Let Networks Learn High Frequency Functions in Low Dimensional Domains"
authors = ["Matthew Tancik", "Pratul P. Srinivasan", "Ben Mildenhall", "Sara Fridovich-Keil", "Nithin Raghavan", "Utkarsh Singhal", "Ravi Ramamoorthi", "Jonathan T. Barron", "Ren Ng"]
venue = "NeurIPS 2020"
year = 2020
arxiv = "2006.10739"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "pixel", y = "brightness" }
[[viz.params.series]]
label = "photo: a striped row (0, 0, 1, 1, ...)"
x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]
y = [0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1]
[[viz.params.series]]
label = "fit from raw x: a straight line, loss 0.24"
x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]
y = [0.32, 0.35, 0.37, 0.39, 0.42, 0.44, 0.46, 0.49, 0.51, 0.54, 0.56, 0.58, 0.61, 0.63, 0.65, 0.68]
[[viz.params.series]]
label = "fit from Fourier features (speeds 1, 2, 4, 8): loss about 0"
x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]
y = [-0.01, 0.0, 1.0, 1.0, 0.0, -0.01, 1.0, 1.01, 0.01, 0.0, 0.99, 1.0, 0.0, 0.0, 1.0, 0.99]

[[cards]]
id = "name-they-called-fourier-features"
type = "name"
front = "Why are they called \"Fourier\" features?"
back = "Fourier showed patterns are sums of sine and cosine waves; these are waves of x."

[[cards]]
id = "predict-drop-fastest-pair-speed"
type = "predict"
front = "You drop the fastest pair (speed 8) before fitting the 4-pixel stripes. Do the stripes appear?"
back = "No: nothing left repeats every 4 pixels, so the fit stays blurry."

[[cards]]
id = "code-write-features-x-n"
type = "code"
front = "Write `features(x, n_freqs)`: a sine and a cosine of each coordinate at speeds 1, 2, 4, ... times π."
exercise = "wave-features"
back = "For each v and k: `math.sin(2 ** k * math.pi * v)`, then the same with `math.cos`."

[[explainers]]
title = "Fourier Feature Networks"
by = "Tancik, Srinivasan, Mildenhall et al."
url = "https://bmild.github.io/fourfeat/"
kind = "article"
note = "Official page: side-by-side images fitted with and without Fourier features, plus a Colab notebook."

[[explainers]]
title = "Fourier Features Let Networks Learn High Frequency Functions in Low Dimensional Domains"
by = "Matthew Tancik"
url = "https://www.youtube.com/watch?v=nVA6K6Sn2S4"
kind = "video"
note = "Three-minute talk: blurry coordinate networks become sharp once inputs pass through sines and cosines."
+++

## In one sentence
Fourier features turn a coordinate into sines and cosines at several speeds, so a small network can draw sharp detail instead of blur.

## Picture it
Telling two moments a second apart: the hour hand barely moves, but the second hand swings clearly. Breaks down where: each speed has two hands, a sine and a cosine, and a network reads them.

## How it works
A NeRF (neural radiance field, next page) is a network that turns a position into a color. Fed a raw position, a network learns smooth shapes first and fine detail extremely slowly, so pictures come out blurry. First swap each coordinate v for waves of it, speeds 1, 2, 4, 8 (2 to the power k); π (pi, about 3.14) makes speed 1 repeat every 2 units:

```python
for v in point:                                      # each coordinate (x, or x, y, z)
    for k in range(n_freqs):                         # waves 1, 2, 4, 8 times as fast
        row += [math.sin(2 ** k * math.pi * v), math.cos(2 ** k * math.pi * v)]
```

Two close pixels get nearly equal slow waves but very different fast ones, so they can get different colors.

## Worked example
16 pixels at x = 0, 1/16, …, 15/16, striped: 0, 0, 1, 1, 0, 0, 1, 1, …
From raw x, a weight and a bias, w × x + b, draw a straight line: the best climbs from 0.32 to 0.68, missing every stripe; loss 0.24.
Speed 8 repeats every 4 pixels: its sine gives 0, 1, 0, −1 and its cosine 1, 0, −1, 0.
A weighted sum of those waves, 0.5 − 0.5 × sine − 0.5 × cosine: 0.5 − 0 − 0.5 = 0, 0.5 − 0.5 − 0 = 0, 0.5 − 0 + 0.5 = 1, 0.5 + 0.5 − 0 = 1.
The stripes exactly: loss 0.

```python check
import scenes3d as s3
x, stripes = s3.stripes()
feats = s3.fourier_features(x)                                   # (16, 8); speed 8 is the last pair
assert tuple(feats.shape) == (16, 8)
assert torch.allclose(feats[:4, 6], torch.tensor([0.0, 1.0, 0.0, -1.0]), atol=1e-6)
assert torch.allclose(feats[:4, 7], torch.tensor([1.0, 0.0, -1.0, 0.0]), atol=1e-6)
assert torch.allclose(0.5 - 0.5 * feats[:, 6] - 0.5 * feats[:, 7], stripes, atol=1e-6)
line, loss = s3.fit_row(x.view(-1, 1), stripes)
assert round(line[0].item(), 2) == 0.32 and round(line[15].item(), 2) == 0.68 and round(loss, 2) == 0.24
assert s3.fit_row(feats, stripes)[1] < 1e-3
```

## The name
- **Fourier**: Joseph Fourier showed that repeating patterns are sums of sine and cosine waves, as on the spectrogram page.
- **features**: the numbers a model is fed.
- **positional encoding**: NeRF's name for the same trick.

## Try it
```python
import scenes3d as s3
x, stripes = s3.stripes()                        # 16 pixels: 0, 0, 1, 1, 0, 0, 1, 1, ...
print("pixel 1 as waves:", [round(v, 2) for v in s3.fourier_features(x)[1].tolist()])
for n_freqs in [0, 1, 2, 3, 4]:                  # 0 = the raw x, no waves
    feats = s3.fourier_features(x, n_freqs) if n_freqs else x.view(-1, 1)
    fit, loss = s3.fit_row(feats, stripes)
    print(n_freqs, "speeds: loss", round(loss, 3), [round(v, 1) for v in fit.tolist()[:8]])
# Change: stripes = torch.tensor([0.0] * 4 + [1.0] * 4 + [0.0] * 4 + [1.0] * 4). Predict the loss with 4 speeds.
```

## Break it
- Shift the stripes one pixel, `torch.tensor([0.0, 1.0, 1.0, 0.0] * 4)`: predict whether speed 8 can still fit them, and why each speed has both a sine and a cosine.

## Exercises
### wave-features
Write `features(x, n_freqs)`: for each coordinate v in the 1-D tensor `x`, the list sin(2^k π v), cos(2^k π v) for k = 0 … n_freqs − 1, as an (N, 2 × n_freqs) tensor.

```python
import math

def features(x, n_freqs):
    ...
```
```python solution
import math

def features(x, n_freqs):
    rows = []
    for v in x.tolist():
        row = []
        for k in range(n_freqs):
            row += [math.sin(2 ** k * math.pi * v), math.cos(2 ** k * math.pi * v)]
        rows.append(row)
    return torch.tensor(rows)
```
```python test
x = torch.tensor([0.0, 0.5, 0.25])
out = features(x, 3)
assert out is not None and tuple(out.shape) == (3, 6), "one row per coordinate, a sine and a cosine per speed"
assert torch.allclose(out[0], torch.tensor([0.0, 1.0, 0.0, 1.0, 0.0, 1.0]), atol=1e-6), "at x = 0 every sine is 0 and every cosine 1; sine first"
assert torch.allclose(out[1], torch.tensor([1.0, 0.0, 0.0, -1.0, 0.0, 1.0]), atol=1e-6), "speeds 1, 2, 4 times pi: at x = 0.5, sin(pi/2) = 1"
# Edge case: one speed only.
assert tuple(features(torch.tensor([0.25]), 1).shape) == (1, 2)
```
