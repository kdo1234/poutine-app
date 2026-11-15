+++
slug = "differentiable-rendering"
tier = "core"
review = "checked"
code = ["differentiable-rendering"]

why = "With slopes through the drawing step, gradient descent can recover a scene from its photos."
key_points = ["Build every drawing step from smooth arithmetic", "The loss compares the render with the target photo", "Backpropagation gives each scene number a slope; gradient descent fixes it"]

[pretest]
question = "A drawn blob sits two pixels left of where the photo shows it. Can a gradient say which way to move it?"
answer = "Yes, if the two blobs overlap; with no overlap the slope is zero."

[mistake]
wrong = "Differentiable rendering needs a neural network to learn the scene."
right = "No network needed: the scene's own numbers, like a blob's position, size and color, are the knobs gradient descent turns."

[paper]
title = "Neural 3D Mesh Renderer"
authors = ["Hiroharu Kato", "Yoshitaka Ushiku", "Tatsuya Harada"]
venue = "CVPR 2018"
year = 2018
arxiv = "1711.07566"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "photo (target)", x = [0, 1, 2, 3, 4, 5, 6, 7], y = [0.0, 0.0, 0.01, 0.14, 0.61, 1.0, 0.61, 0.14] },
  { label = "start: centre 3, brightness 0.5", x = [0, 1, 2, 3, 4, 5, 6, 7], y = [0.01, 0.07, 0.3, 0.5, 0.3, 0.07, 0.01, 0.0] },
  { label = "after 5 steps", x = [0, 1, 2, 3, 4, 5, 6, 7], y = [0.0, 0.02, 0.14, 0.44, 0.51, 0.22, 0.03, 0.0] },
  { label = "after 10 steps", x = [0, 1, 2, 3, 4, 5, 6, 7], y = [0.0, 0.0, 0.04, 0.27, 0.76, 0.78, 0.3, 0.04] },
]

[[cards]]
id = "predict-drawn-blob-photo-s"
type = "predict"
front = "The drawn blob and the photo's blob don't overlap at all. Does gradient descent move it over?"
back = "No: with no overlap the position's slope is zero, so it never moves."

[[cards]]
id = "why-must-every-step-differentiable"
type = "why"
front = "Why must every step of a differentiable renderer be smooth arithmetic?"
back = "Backpropagation needs slopes; a hard edge has slope zero, so nothing would move."

[[cards]]
id = "name-differentiable-rendering-gradient-descent"
type = "name"
front = "In differentiable rendering, what does gradient descent change?"
back = "The scene's own numbers: positions, sizes and colors."

[[explainers]]
title = "Adventures with Differentiable Mesh Rendering"
by = "Andrew Chan"
url = "https://andrewkchan.dev/posts/diff-render.html"
kind = "article"
note = "Shows a naive hard-edged renderer failing to fit, then soft rasterization succeeding, with animations and code."

[[explainers]]
title = "Fit a Mesh with Texture via Rendering"
by = "PyTorch3D (Meta)"
url = "https://pytorch3d.org/tutorials/fit_textured_mesh"
kind = "code"
note = "Runnable tutorial: a sphere's vertices move until its soft silhouette matches the target images."
+++

## In one sentence
Differentiable rendering draws a picture from a scene using only smooth arithmetic, so backpropagation can say how to change the scene to match a photo.

## Picture it
Turning a slide projector's knobs until its picture matches a photo. Breaks down where: you'd twiddle and eyeball; backpropagation gives the exact direction for every knob at once.

## How it works
A renderer turns scene numbers (a blob's position, size, color) into pixels. Build it from smooth arithmetic only, like a soft blob that fades out gradually: no hard edges, no if-statements. Then the usual training steps work on the scene itself:

```python
image = render_blob(scene[0], scene[1])   # draw: centre, brightness
loss = ((image - target) ** 2).sum()      # compare with the photo
opt.zero_grad()
loss.backward()                           # a slope for each scene number
opt.step()                                # nudge them downhill
```

A hard edge would give slope 0, so nothing would move; that's why renderers built for learning soften their edges. Alpha compositing is smooth too, so layers work the same way. The loop fits shape as well: PyTorch3D, Meta's 3D library, starts from a ball of small triangles and nudges every corner until its soft outline matches the photos.

## Worked example
A pixel at a blob's soft edge gets half its brightness: pixel = 0.5 × brightness. Brightness 0.2 draws 0.1; the photo says 0.4.
Loss (0.1 − 0.4)² = 0.09; a square's slope is twice what's inside: 2 × (0.1 − 0.4) = −0.6 per unit of pixel.
Chain rule through the drawing step (× 0.5): slope in brightness = −0.6 × 0.5 = −0.3.
One step, learning rate 2: brightness 0.2 − 2 × (−0.3) = 0.8, which draws 0.4. Fixed.

```python check
b = torch.tensor([0.2], requires_grad=True)
loss = ((0.5 * b - 0.4) ** 2).sum()
loss.backward()
assert abs(loss.item() - 0.09) < 1e-6 and abs(b.grad.item() + 0.3) < 1e-6
new_b = (b - 2 * b.grad).item()
assert abs(new_b - 0.8) < 1e-6 and abs(0.5 * new_b - 0.4) < 1e-6
```

## The name
- **rendering**: drawing a picture from a description of a scene.
- **differentiable**: every step has a slope (a derivative), so backpropagation can pass through it.

## Try it
```python
import scenes3d as s3
target = s3.render_blob(5.0, 1.0)                     # the "photo": a blob at pixel 5
print("photo:", target)
print("start:", s3.render_blob(3.0, 0.5))             # our guess: wrong place, too dim
for steps in [1, 5, 10, 30]:
    scene, losses = s3.fit_blob(target, center=3.0, brightness=0.5, steps=steps)
    print(steps, "steps: centre, brightness =", scene, " last loss", round(losses[-1], 4))
# Change: center=0.0. Predict: does the blob slide over, or fade?
```

## Break it
- Start the blob at `center=0.0`, too far to overlap the photo: predict whether it slides over or just fades, and why.
- Swap the soft blob for a hard box, `((x - center).abs() < 1).float()` with `x` the pixel positions: predict the centre's slope.
