+++
slug = "camera-projection"
tier = "core"
review = "checked"
code = ["camera-projection"]

why = "A 3D scene becomes a picture only once every point knows which pixel it lands on."
key_points = ["A point at (x, y, z) lands at (f·x/z, f·y/z)", "Dividing by depth makes far things look small", "Every point on one ray lands on the same pixel"]

[pretest]
question = "Why do railway tracks seem to meet in the distance?"
answer = "Their gap is divided by a growing depth, so it shrinks toward zero."

[mistake]
wrong = "Far things shrink by a fixed amount for every extra metre away."
right = "Size is divided by depth: 1 m to 2 m halves it, but 10 m to 11 m barely changes it."

[paper]
title = "Multiple View Geometry in Computer Vision"
authors = ["Richard Hartley", "Andrew Zisserman"]
venue = "Cambridge University Press (2nd edition)"
year = 2004
arxiv = ""
doi = "10.1017/CBO9780511811685"
url = ""

[viz]
primitive = "line"
[viz.params]
equalAspect = true
axes = { x = "depth z (ahead)", y = "height y (up)" }
points = [
  { x = 0, y = 0, label = "pinhole" },
  { x = 4, y = 1, label = "post top, 4 m away" },
  { x = 8, y = 1, label = "same post, 8 m away" },
  { x = 1, y = 0.25, label = "v = 0.25" },
  { x = 1, y = 0.125, label = "v = 0.125" },
]
arrows = [
  { from = [0, 0], to = [4, 1], label = "ray" },
  { from = [0, 0], to = [8, 1], label = "ray", dashed = true },
  { from = [1, 0], to = [1, 0.25], label = "v" },
  { from = [4, 0], to = [4, 1], label = "y = 1" },
  { from = [0, 0], to = [4, 0], label = "z = 4", dashed = true },
  { from = [1, -0.25], to = [1, 1.25], label = "image, f = 1 from the pinhole", dashed = true },
]

[[cards]]
id = "predict-post-moves-4-m"
type = "predict"
front = "A post moves from 4 m to 8 m away from the camera. How tall does it look?"
back = "Half as tall: its size on the image is divided by depth."

[[cards]]
id = "name-called-pinhole-camera"
type = "name"
front = "Why is it called a pinhole camera?"
back = "All light passes through one point, so each 3D point hits exactly one spot."

[[cards]]
id = "code-write-project-points-f"
type = "code"
front = "Write `project(points, f)`: an (N, 3) tensor of points to (N, 2) image positions."
exercise = "project-points"
back = "`x, y, z = points[:, 0], points[:, 1], points[:, 2]`, then `torch.stack([f * x / z, f * y / z]).T`."

[[explainers]]
title = "Cameras and Lenses"
by = "Bartosz Ciechanowski"
url = "https://ciechanow.ski/cameras-and-lenses/"
kind = "interactive"
note = "Drag a pinhole camera's hole and sensor in 3D; watch the image form, flip and shrink."

[[explainers]]
title = "Mathematics of Computing the 2D Coordinates of a 3D Point"
by = "Scratchapixel"
url = "https://www.scratchapixel.com/lessons/3d-basic-rendering/computing-pixel-coordinates-of-3d-point/mathematics-computing-2d-coordinates-of-3d-points.html"
kind = "article"
note = "Derives the divide-by-depth rule from similar triangles, with clear side-view figures."

[[explainers]]
title = "Dissecting the Camera Matrix, Part 3: The Intrinsic Matrix"
by = "Kyle Simek"
url = "https://ksimek.github.io/2013/08/13/intrinsic/"
kind = "interactive"
note = "Interactive demo shows focal length as a plain 2D scaling of the projected image."
+++

## In one sentence
A pinhole camera turns a 3D point into a spot on the image by dividing its sideways and up positions by its depth.

## Picture it
Trace the scene on a window, one eye shut: each point lands where its line to your eye crosses the glass. Breaks down where: real lenses blur things out of focus and bend lines slightly.

## How it works
Put the camera at (0, 0, 0), looking ahead. A point in 3D (three dimensions) has x (right), y (up) and z (depth: how far ahead). It lands on the image at (u, v), across and up from the centre:

$$u = \frac{f \cdot x}{z}, \qquad v = \frac{f \cdot y}{z}$$

In words: divide by depth, then scale by f, the focal length: how far the image (the window) sits from the pinhole. The triangle out to the point (depth z, height y) and the one to the image (depth f, height v) have the same shape, so v / f = y / z. Points along one ray (a line out of the camera) share a spot, so photos lose depth.

## Worked example
A post's top at x = 2, y = 1, depth z = 4 m, with f = 100 pixels:
u = 100 × 2 / 4 = 50, v = 100 × 1 / 4 = 25.
Same-shaped triangles: v / f = 25 / 100 = 0.25, and y / z = 1 / 4 = 0.25.
Move it to z = 8: u = 100 × 2 / 8 = 25, v = 100 × 1 / 8 = 12.5.
Twice as far, half as far from the centre: the post looks half as tall.

```python check
import scenes3d as s3
uv = s3.project(torch.tensor([[2.0, 1.0, 4.0], [2.0, 1.0, 8.0]]), f=100.0)
assert torch.allclose(uv, torch.tensor([[50.0, 25.0], [25.0, 12.5]]))
assert 25 / 100 == 1 / 4 == 0.25
assert 100 * 2 / 4 == 50 and 100 * 1 / 4 == 25 and 100 * 2 / 8 == 25 and 100 * 1 / 8 == 12.5
```

## The name
- **projection**: casting 3D onto a flat picture, like a shadow; depth is lost.

## Try it
```python
import scenes3d as s3
posts = torch.tensor([[1.0, 1.0, z] for z in [1.0, 2.0, 4.0, 8.0]])   # post tops 1 m right, 1 m up
print(s3.project(posts, f=100.0))        # (u, v) in pixels from the image centre
print(s3.project(posts * 3, f=100.0))    # every point 3 times further along its own ray
# Change: f=200.0 (zoom in). Predict the first row.
# Change: add a point at z = 0.1, just in front of the pinhole. Predict.
```

## Break it
- Put a point at depth z = 0, level with the pinhole: predict what dividing by zero gives, and why renderers skip such points.
- Give a point a negative depth (behind the camera): predict where it lands, and why it looks flipped.

## Exercises
### project-points
Write `project(points, f)`: `points` is an (N, 3) tensor of (x, y, z); return the (N, 2) tensor of (u, v).

```python
def project(points, f):
    # points: (N, 3) as (x, y, z), z = depth. Return (N, 2) as (u, v).
    ...
```
```python solution
def project(points, f):
    x, y, z = points[:, 0], points[:, 1], points[:, 2]
    return torch.stack([f * x / z, f * y / z]).T
```
```python test
pts = torch.tensor([[2.0, 1.0, 4.0], [2.0, 1.0, 8.0], [0.0, 0.0, 5.0], [-3.0, 6.0, 3.0]])
out = project(pts, 100.0)
assert out is not None and tuple(out.shape) == (4, 2), "return one (u, v) row per point"
want = torch.tensor([[50.0, 25.0], [25.0, 12.5], [0.0, 0.0], [-100.0, 200.0]])
assert torch.allclose(out, want), f"divide x and y by the depth z, then multiply by f: got {out.tolist()}"
assert torch.allclose(project(pts * 2, 100.0), out), "a point twice as far along the same ray lands on the same spot"
assert torch.allclose(project(pts, 200.0), 2 * out), "doubling f doubles every position"
```
