+++
slug = "gaussian-splatting"
tier = "core"
review = "checked"
code = ["gaussian-splatting"]

why = "It draws photo-real scenes learned from photos in real time, far faster than NeRF."
key_points = ["The scene is millions of soft 3D blobs, no network", "Project each blob, sort by depth, alpha-composite", "Fit blobs to photos; split where detail is missing, prune faint ones"]

[pretest]
question = "NeRF asks a network hundreds of questions per pixel. How could a renderer skip the network entirely?"
answer = "Store the scene as blobs and draw each one directly."

[mistake]
wrong = "Gaussian splatting is a faster kind of NeRF network."
right = "There's no network: the scene is a list of blobs, each drawn directly by projecting, sorting and compositing."

[paper]
title = "3D Gaussian Splatting for Real-Time Radiance Field Rendering"
authors = ["Bernhard Kerbl", "Georgios Kopanas", "Thomas Leimkühler", "George Drettakis"]
venue = "SIGGRAPH 2023 (ACM Transactions on Graphics 42(4))"
year = 2023
arxiv = "2308.04079"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [
  [0.0, 0.01, 0.02, 0.02, 0.01, 0.0, 0.0, 0.0],
  [0.01, 0.05, 0.17, 0.2, 0.09, 0.02, 0.01, 0.07],
  [0.02, 0.17, 0.55, 0.67, 0.31, 0.11, 0.28, 0.35],
  [0.02, 0.2, 0.67, 0.83, 0.5, 0.68, 0.6, 0.16],
  [0.01, 0.09, 0.34, 0.61, 0.9, 0.6, 0.12, 0.01],
  [0.01, 0.08, 0.43, 0.69, 0.34, 0.05, 0.0, 0.0],
  [0.06, 0.23, 0.29, 0.1, 0.01, 0.0, 0.0, 0.0],
  [0.08, 0.07, 0.02, 0.0, 0.0, 0.0, 0.0, 0.0],
]
caption = "An 8 × 8 render of two blobs, showing how much each pixel is covered: a round one in front (upper left), a long tilted one behind it."

[[cards]]
id = "predict-overlapping-blobs-swap-nearer"
type = "predict"
front = "Two overlapping blobs swap which one is nearer the camera. Does the pixel where they overlap change?"
back = "Yes: compositing depends on order, so the nearer blob now dominates."

[[cards]]
id = "name-called-splatting"
type = "name"
front = "Why is it called splatting?"
back = "Each blob is thrown onto the image like a splat of paint, then blended."

[[cards]]
id = "why-can-gaussian-splatting-draw"
type = "why"
front = "Why can Gaussian splatting draw in real time when NeRF can't?"
back = "No network: each blob is projected once, not queried hundreds of times per pixel."

[[explainers]]
title = "Introduction to 3D Gaussian Splatting"
by = "Dylan Ebert (Hugging Face)"
url = "https://huggingface.co/blog/gaussian-splatting"
kind = "article"
note = "Plain-language walk-through: SfM start, project, sort by depth, blend, then densify and prune."

[[explainers]]
title = "3D Gaussian Splatting for Real-Time Radiance Field Rendering"
by = "Kerbl, Kopanas, Leimkühler, Drettakis (Inria)"
url = "https://repo-sam.inria.fr/fungraph/3d-gaussian-splatting/"
kind = "article"
note = "Official project page with the overview video and real-time comparisons against NeRF-style methods."
+++

## In one sentence
Gaussian splatting stores a scene as millions of soft, colored 3D blobs, drawn by projecting, sorting by depth and compositing: no network.

## Picture it
A picture made of soft paint dabs on stacked glass sheets. Breaks down where: the dabs float in 3D, so every new viewpoint re-sorts them by distance before blending.

## How it works
Each blob has a centre (x, y, z), a size and tilt (a round dot, or a thin streak at an angle), a color that can change with the viewing angle (so shiny things look right), and an opacity. To draw, project each centre and size with the camera formula, sort nearest first, and alpha-composite on every pixel:

```python
for s in sorted(splats, key=depth):          # nearest first
    a = splat_alpha(s, pixels, f)            # its opacity on each pixel
    image = image + (light * a).view(pixels, pixels, 1) * s["color"]
    light = light * (1 - a)                  # as in alpha compositing
```

No network, so it runs in real time. Training is differentiable rendering on photos, splitting blobs where detail is missing (densify) and deleting faint ones (prune). The first blobs come from SfM (structure from motion), which finds 3D points by matching spots across the photos.

## Worked example
A blob of size 0.5 at depth 4, with f = 8: 8 × 0.5 / 4 = 1 pixel on the image; at depth 8, half a pixel.
A pixel where a red blob's soft edge is at half strength: 0.5 × its opacity 0.8 = 0.4, so red adds 0.4; light left 0.6.
A solid blue blob behind adds 0.6 × blue. Pixel: 0.4 red + 0.6 blue.

```python check
import scenes3d as s3
assert 8 * 0.5 / 4 == 1 and 8 * 0.5 / 8 == 0.5 and 0.5 * 0.8 == 0.4
pixel, light = s3.composite(torch.tensor([[1.0, 0, 0], [0, 0, 1.0]]), torch.tensor([0.4, 1.0]))
assert torch.allclose(pixel, torch.tensor([0.4, 0, 0.6])) and float(light) == 0.0
```

## The name
- **Gaussian**: the bell-curve shape of each blob, strongest at its centre and fading smoothly out.
- **splat**: a blob thrown onto the image like paint.

## Try it
```python
import scenes3d as s3
splats = s3.demo_splats()                  # a round red blob in front, a long tilted blue one behind
image, light = s3.render_splats(splats)    # (8, 8, 3) image
lab.show(image[:, :, 0], "red")
lab.show(image[:, :, 2], "blue")
faint = s3.splat((0.0, 0.0, 5.0), (1.0, 1.0), 0.0, (0.0, 1.0, 0.0), 0.01)
print(len(s3.prune(splats + [faint])), "blobs after pruning")
print("split centres:", [s["center"] for s in s3.split(splats[1])])
# Change: splats[0]["center"] = torch.tensor([-0.4, 0.4, 8.0]). Predict the blue channel.
```

## Break it
- Draw the blobs in list order without sorting, farthest first: predict which blob wins where they overlap.
- Give every blob opacity 0.01: predict the image, and what pruning would then do to the scene.
