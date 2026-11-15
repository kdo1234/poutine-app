+++
slug = "nerf"
tier = "core"
review = "checked"
code = ["nerf"]

why = "It turns a few dozen photos into a scene you can view from angles nobody photographed."
key_points = ["A network maps a 3D point, as waves, to density and color", "A pixel marches along its ray and composites the answers", "Trained by differentiable rendering; hundreds of network calls per pixel"]

[pretest]
question = "To draw one pixel, how many times might NeRF ask its network a question?"
answer = "Hundreds: once for every sample point along the pixel's ray."

[mistake]
wrong = "NeRF stores a 3D model, like a mesh of triangles, and draws it."
right = "It stores only network weights; the scene exists as answers to \"what's at this point?\", asked hundreds of times per pixel."

[paper]
title = "NeRF: Representing Scenes as Neural Radiance Fields for View Synthesis"
authors = ["Ben Mildenhall", "Pratul P. Srinivasan", "Matthew Tancik", "Jonathan T. Barron", "Ravi Ramamoorthi", "Ren Ng"]
venue = "ECCV 2020"
year = 2020
arxiv = "2003.08934"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [
  [0.0, 1.0, 0.0],
  [0.0, 1.0, 0.0],
  [0.63, 1.0, 0.63],
  [0.63, 0.37, 0.23],
  [0.63, 0.14, 0.09],
  [0.63, 0.05, 0.03],
  [0.0, 0.02, 0.0],
  [0.0, 0.02, 0.0],
]
rowLabels = ["2.25 m", "2.75 m", "3.25 m", "3.75 m", "4.25 m", "4.75 m", "5.25 m", "5.75 m"]
colLabels = ["opacity", "light reaching it", "share it adds"]
caption = "One ray straight through a fog ball (from 3 m to 5 m deep), 8 samples: the first fog samples supply almost all of the pixel."

[[cards]]
id = "shape-nerf-asks-about-64"
type = "shape"
front = "NeRF asks about 64 points on one ray: points of shape (64, 3). What shapes come back?"
back = "Density (64,) and color (64, 3): one answer per point."

[[cards]]
id = "predict-halve-number-sample-points"
type = "predict"
front = "You halve the number of sample points on every ray. What happens to speed and thin details?"
back = "Twice as fast, but thin things between samples can be missed."

[[cards]]
id = "why-nerf-slow-draw-picture"
type = "why"
front = "Why is NeRF slow to draw a picture?"
back = "Every pixel needs hundreds of network calls, one per sample on its ray."

[[explainers]]
title = "NeRF: Representing Scenes as Neural Radiance Fields for View Synthesis"
by = "Mildenhall, Srinivasan, Tancik et al."
url = "https://www.matthewtancik.com/nerf"
kind = "article"
note = "Official page: pipeline figure (sample ray, query MLP, volume render) and fly-through videos of real scenes."

[[explainers]]
title = "NeRF: Representing Scenes as Neural Radiance Fields for View Synthesis (ML Research Paper Explained)"
by = "Yannic Kilcher"
url = "https://www.youtube.com/watch?v=CRlN-cYFxTk"
kind = "video"
note = "Hour-long whiteboard walk-through of the paper: rays, density, colour and volume rendering."
+++

## In one sentence
A NeRF (neural radiance field) stores a scene in a network answering "what color, and how dense, is it here?" for any 3D point.

## Picture it
Mapping a fog bank by asking an oracle how thick and what color the fog is, then adding up what each line of sight sees. Breaks down where: the oracle is only reliable near the photographed views.

## How it works
The network is a small MLP: in goes a point (x, y, z), out come a density (how much light-stopping stuff is there: 0 in empty air) and a color. The point goes in as Fourier features (previous page), 10 speeds per coordinate; without them, the pictures come out blurry. To draw a pixel, run projection backwards: follow the pixel's ray out of the camera, ask at many points along it, and alpha-composite the answers front to back:

```python
points, step = ray_samples(origin, direction)   # (S, 3): S points along the ray
density, color = field(points)                  # one question per point
alpha = 1 - torch.exp(-density * step)          # density to opacity: 0 in air, near 1 in thick stuff
```

Training is differentiable rendering: render pixels of known photos, compare, backpropagate into the weights. Beautiful but slow: hundreds of network calls per pixel.

## Worked example
One ray, 4 sample points: the answers become opacities 0, 0.5, 0.5, 0 (air, fog, fog, air), color red.
Composite: 1 × 0.5 = 0.5, then 0.5 × 0.5 = 0.25; the pixel is 0.75 of full red, light left 0.25.
Cost: a 100 × 100 image at 200 points per ray is 100 × 100 × 200 = 2,000,000 network calls.

```python check
import scenes3d as s3
pixel, light = s3.composite(torch.tensor([[1.0, 0, 0]] * 4), torch.tensor([0.0, 0.5, 0.5, 0.0]))
assert abs(pixel[0].item() - 0.75) < 1e-6 and abs(float(light) - 0.25) < 1e-6
assert 1 * 0.5 == 0.5 and 0.5 * 0.5 == 0.25 and 100 * 100 * 200 == 2_000_000
```

## The name
- **neural radiance field**: a network (neural) giving the light (radiance) at every point in space (field).

## Try it
```python
import scenes3d as s3
origin = torch.zeros(3)                                # the camera; fog_ball stands in for a trained network
for x in [0.0, 0.5, 0.9, 1.5]:                          # aim at depth 4, x to the right of the ball's centre
    color, light = s3.render_ray(s3.fog_ball, origin, torch.tensor([x / 4, 0.0, 1.0]))
    print("x =", x, " color", color, " light left", round(float(light), 3))
image = s3.render_image(s3.fog_ball, size=8)           # 8 x 8 pixels x 32 samples = 2048 questions
lab.show(image[:, :, 0], "red")
# Change: add n_samples=4 to render_ray. Predict the ray at x = 0.9.
```

## Break it
- Render with `n_samples=2`: predict whether a ray through the ball's middle still sees it, and why few samples miss thin things.
- Swap `s3.fog_ball` for an untrained `s3.TinyField()`: predict what the picture looks like.
