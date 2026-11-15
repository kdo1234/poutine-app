+++
slug = "diffusion-transformer"
tier = "core"
review = "checked"
code = ["diffusion-transformer"]

why = "Today's best image and video models use transformers as the denoiser and straight noise-to-image paths."
key_points = ["A transformer denoises latent patches, with no causal mask", "The noise level and prompt steer each block's normalization", "Flow matching trains along straight lines from data to noise"]

[pretest]
question = "With a straight path from noise to one data point, how many sampling steps reach it exactly?"
answer = "One."

[mistake]
wrong = "It draws the image patch by patch, left to right, the way GPT writes words."
right = "There is no causal mask: all 256 patches are denoised together, each seeing every other, a little at every step."

[paper]
title = "Scalable Diffusion Models with Transformers"
authors = ["William Peebles", "Saining Xie"]
venue = "ICCV 2023"
year = 2022
arxiv = "2212.09748"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
equalAspect = true
series = [
  { label = "flow matching: straight path", color = 0, x = [-2.0, -1.8, -1.6, -1.4, -1.2, -1.0, -0.8, -0.6, -0.4, -0.2, 0.0, 0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.4, 1.6, 1.8, 2.0], y = [1.0, 1.05, 1.1, 1.15, 1.2, 1.25, 1.3, 1.35, 1.4, 1.45, 1.5, 1.55, 1.6, 1.65, 1.7, 1.75, 1.8, 1.85, 1.9, 1.95, 2.0] },
  { label = "older diffusion: curved path", color = 1, x = [-2.0, -1.837, -1.663, -1.478, -1.284, -1.082, -0.874, -0.66, -0.442, -0.222, -0.0, 0.222, 0.442, 0.66, 0.874, 1.082, 1.284, 1.478, 1.663, 1.837, 2.0], y = [1.0, 1.154, 1.301, 1.439, 1.569, 1.689, 1.799, 1.898, 1.985, 2.059, 2.121, 2.17, 2.206, 2.228, 2.236, 2.23, 2.211, 2.178, 2.132, 2.072, 2.0] },
  { label = "flow matching: straight path", color = 0, x = [1.5, 1.375, 1.25, 1.125, 1.0, 0.875, 0.75, 0.625, 0.5, 0.375, 0.25, 0.125, 0.0, -0.125, -0.25, -0.375, -0.5, -0.625, -0.75, -0.875, -1.0], y = [-1.5, -1.525, -1.55, -1.575, -1.6, -1.625, -1.65, -1.675, -1.7, -1.725, -1.75, -1.775, -1.8, -1.825, -1.85, -1.875, -1.9, -1.925, -1.95, -1.975, -2.0] },
  { label = "older diffusion: curved path", color = 1, x = [1.5, 1.417, 1.325, 1.225, 1.118, 1.003, 0.883, 0.756, 0.626, 0.491, 0.354, 0.214, 0.073, -0.069, -0.21, -0.35, -0.488, -0.622, -0.753, -0.879, -1.0], y = [-1.5, -1.652, -1.794, -1.925, -2.045, -2.151, -2.244, -2.324, -2.389, -2.44, -2.475, -2.495, -2.5, -2.489, -2.463, -2.422, -2.366, -2.295, -2.21, -2.112, -2.0] },
]
points = [{ x = -2.0, y = 1.0, label = "data" }, { x = -1.0, y = 1.25 }, { x = -1.082, y = 1.689 }, { x = 0.0, y = 1.5 }, { x = -0.0, y = 2.121 }, { x = 1.0, y = 1.75 }, { x = 1.082, y = 2.23 }, { x = 2.0, y = 2.0, label = "noise" }, { x = 1.5, y = -1.5, label = "data" }, { x = 0.875, y = -1.625 }, { x = 1.003, y = -2.151 }, { x = 0.25, y = -1.75 }, { x = 0.354, y = -2.475 }, { x = -0.375, y = -1.875 }, { x = -0.35, y = -2.422 }, { x = -1.0, y = -2.0, label = "noise" }]

[[cards]]
id = "predict-flow-matching-single-data"
type = "predict"
front = "Flow matching with a single data point: how many sampling steps reach it exactly?"
back = "One: the path is a straight line."

[[cards]]
id = "name-diffusion-transformer-s-denoiser"
type = "name"
front = "What is a diffusion transformer's denoiser made of?"
back = "Transformer blocks over latent patches, told the noise level and the caption."

[[cards]]
id = "shape-32-32-4-latent"
type = "shape"
front = "A 32 × 32 × 4 latent is cut into 2 × 2 patches. What shape are the tokens?"
back = "(256, 16)"

[[explainers]]
title = "Scalable Diffusion Models with Transformers"
by = "William Peebles, Saining Xie"
url = "https://www.wpeebles.com/DiT"
kind = "docs"
note = "Official DiT page: patchify diagram, adaLN-Zero block, and quality improving with compute."

[[explainers]]
title = "An introduction to Flow Matching"
by = "Cambridge MLG (Tor Fjelde, Emile Mathieu, Vincent Dutordoir)"
url = "https://mlg.eng.cam.ac.uk/blog/2024/01/20/flow-matching.html"
kind = "article"
note = "Animated 2-D particles flowing from noise to data; derives the straight-line objective."

[[explainers]]
title = "Diffusion Meets Flow Matching"
by = "Google DeepMind (Ruiqi Gao, Emiel Hoogeboom, Sander Dieleman et al.)"
url = "https://diffusionflow.github.io/"
kind = "article"
note = "Shows diffusion and flow matching are the same family, with slider-driven interactive figures."
+++

## In one sentence
A diffusion transformer (DiT) denoises latent patches with transformer blocks; flow matching trains it along straight paths from noise to data.

## Picture it
Restoring a mosaic: every tile looks at every other tile, and the restorer knows how dirty the wall is. Breaks down where: the model cleans all tiles a little at a time, over dozens of passes.

## How it works
Cut the noisy latent into patches and run transformer blocks over them, with no causal mask: the whole image is made at once. The noise level and the caption set each block's LayerNorm scale and shift. Flow matching replaces diffusion's growing noise sizes with a straight line between a data point and noise:

$$x_t = (1 - t) \cdot x_0 + t \cdot \varepsilon$$

In words: at time t between 0 and 1, the point sits on the straight line from the data x_0 (t = 0) to the noise ε (t = 1).

The network learns the direction along the line; straighter paths need fewer sampling steps.

## Worked example
A 32 × 32 × 4 latent in 2 × 2 patches: 16 × 16 = 256 tokens of 2 × 2 × 4 = 16 numbers.
Straight path: data 2, noise −1, t = 0.5: 0.5 × 2 + 0.5 × (−1) = 0.5.
The direction, noise − data = −3, is the same at every t: each quarter of time moves −0.75.

```python check
import multimodal as mm
assert (32 // 2) ** 2 == 256 and 2 * 2 * 4 == 16
x0, noise = torch.tensor([2.0]), torch.tensor([-1.0])
assert mm.flow_point(x0, noise, 0.5).item() == 0.5
steps = [mm.flow_point(x0, noise, t).item() for t in (0.0, 0.25, 0.5)]
assert steps[1] - steps[0] == steps[2] - steps[1] == -0.75
```

## The name
- **flow**: points move along paths like water, and the network learns their velocity (direction and speed).
- **transformer**: the same blocks as GPT, reading patches instead of words.

## Try it
```python
import multimodal as mm
torch.manual_seed(0)
block = mm.DiTBlock(8)                              # untrained; its gates start at 0
patches = torch.randn(4, 8)                         # 4 latent patches as tokens
cond = mm.timestep_embedding(0.5, 8)                # "how noisy" as a vector
print(block(patches, cond).shape, torch.allclose(block(patches, cond), patches))  # True: 0 gates pass x through
data = torch.tensor(mm.TOY_DATA)
print(mm.flow_sample(data, n_samples=3, n_steps=5))
# Change: n_steps=1 with data[:1]. Predict the samples.
```

## Break it
- Sample all four points with `n_steps=1`: predict where every sample lands, and why one straight step isn't enough here.
