"""
scenes3d.py -- Phase 5, step 38 "Scenes in 3D": how a computer turns a 3D scene into pixels, and how
it can learn a scene back from photos. Each idea is a few readable lines on hand-sized tensors.

Nothing here is trained at scale and no model is loaded. The one learned thing (a blob fitted to a
row of pixels) is two numbers moved by gradient descent. NeRF's scene network is replaced by a
hand-written "fog ball" with the same inputs and outputs, and an untrained `TinyField` shows the real
network's shapes. Every function runs in well under a second under real PyTorch and under minitorch
(the numpy torch used in the app). Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the
slices a concept page shows.

  Part 1  Camera projection         (x, y, z) -> (f*x/z, f*y/z): divide by depth, far things look small
  Part 2  Alpha compositing         stack see-through layers front to back
  Part 3  Differentiable rendering  fit a soft blob's centre and brightness to a target row of pixels
  Part 3b Fourier features          feed sin/cos of a coordinate at 1, 2, 4, 8x speed, so a small
                                    model can draw sharp detail (Tancik et al. 2020)
  Part 4  NeRF                      march along a camera ray, ask the scene, composite the answers
  Part 5  Gaussian splatting        project soft blobs, sort by depth, composite; densify and prune

    python packs/ai/python/scenes3d.py               # real torch
    python packs/ai/python/scenes3d.py --minitorch   # the numpy torch used in the app

Coordinates: the camera sits at (0, 0, 0) looking along +z. x points right, y points up, z is the
depth in front of the camera. On the image, u points right and v up, both measured from the centre;
a pixel grid has `col` to the right and `row` downward. Shapes: N points or layers, S samples along a
ray, H = W = the image side in pixels.
"""

import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()

import torch  # noqa: E402
import torch.nn as nn  # noqa: E402
from torch.nn import functional as F  # noqa: E402


# =====================================================================================
# Part 1 -- Camera projection: a pinhole camera divides by depth
# =====================================================================================

def project(points, f=1.0):
    """(N, 3) camera-space points -> (N, 2) image positions (u, v), f = focal length.
    Twice as far lands twice as close to the centre, so things look half as big."""
    # <concept:camera-projection>
    x, y, z = points[:, 0], points[:, 1], points[:, 2]
    u = f * x / z                            # divide by depth:
    v = f * y / z                            # far things land near the centre, small
    # </concept:camera-projection>
    return torch.stack([u, v]).T


def to_pixels(uv, size):
    """Image positions (centre 0, v up) -> (col, row) coordinates on a size x size pixel grid."""
    mid = (size - 1) / 2
    return torch.stack([uv[:, 0] + mid, mid - uv[:, 1]]).T


def ray_direction(col, row, size, f):
    """Projection run backwards: the direction (x, y, z) of the ray from the camera through pixel
    (col, row). Every 3D point along it projects onto that same pixel."""
    mid = (size - 1) / 2
    return torch.tensor([(col - mid) / f, (mid - row) / f, 1.0])


# =====================================================================================
# Part 2 -- Alpha compositing: see-through layers, front to back
# =====================================================================================

def composite(colors, alphas):
    """Front-to-back "over": colors (N, C) and opacities alphas (N,), nearest first.
    Returns the pixel's (C,) color and the light left over (1 = nothing blocked it)."""
    pixel, light = torch.zeros(colors.shape[-1]), 1.0
    # <concept:alpha-compositing>
    for color, a in zip(colors, alphas):
        pixel = pixel + light * a * color    # this layer's share of the pixel
        light = light * (1 - a)              # what still gets through to the layers behind
    # </concept:alpha-compositing>
    return pixel, light


def shares(alphas):
    """How much of the final pixel each layer supplies: its opacity times the light reaching it."""
    out, light = [], 1.0
    for a in alphas.tolist():
        out.append(light * a)
        light = light * (1 - a)
    return torch.tensor(out)


# =====================================================================================
# Part 3 -- Differentiable rendering: fix the scene by gradient descent on the picture
# =====================================================================================

def render_blob(center, brightness, width=1.0, n_pixels=8):
    """A soft 1-D blob drawn on a row of pixels: `brightness` at `center`, fading smoothly to 0.
    Only smooth arithmetic, so backpropagation can find the slope for every input."""
    x = torch.arange(0, n_pixels).float()               # pixel positions 0, 1, ..., n - 1
    return brightness * torch.exp(-0.5 * ((x - center) / width) ** 2)


def fit_blob(target, center=3.0, brightness=0.5, width=1.0, steps=30, lr=0.2):
    """Gradient descent on the scene (the blob's centre and brightness) so that its render matches
    `target`. Returns the fitted (center, brightness) and the loss before each step."""
    scene = torch.tensor([center, brightness], requires_grad=True)
    opt = torch.optim.SGD([scene], lr=lr)
    losses = []
    # <concept:differentiable-rendering>
    for _ in range(steps):
        image = render_blob(scene[0], scene[1], width)   # draw the scene
        loss = ((image - target) ** 2).sum()             # how far from the photo
        opt.zero_grad()
        loss.backward()                                  # slope for centre and brightness
        opt.step()                                       # nudge both downhill
        # </concept:differentiable-rendering>
        losses.append(loss.item())
    return scene.detach(), losses


# =====================================================================================
# Part 3b -- Fourier features: waves of the coordinate, so sharp detail is easy to draw
# =====================================================================================
# A network fed a raw coordinate x learns smooth shapes first and sharp detail very slowly
# ("spectral bias"). Feeding it sin and cos of x at speeds 1, 2, 4, 8, ... instead lets even a
# weighted sum draw fast changes (Tancik et al. 2020; NeRF's "positional encoding").
# Built with Python's math.sin / math.cos, since the inputs are fixed numbers and need no gradient.

def fourier_features(x, n_freqs=4):
    """(N,) or (N, d) coordinates -> (N, d * 2 * n_freqs): for each coordinate v and each
    k = 0 .. n_freqs - 1, the pair sin(2^k * pi * v), cos(2^k * pi * v). Wave k repeats every
    2 / 2^k units: every 2 units, then 1, then 0.5, then 0.25."""
    rows = []
    for point in x.view(x.shape[0], -1).tolist():            # one point at a time
        row = []
        # <concept:fourier-features>
        for v in point:                                      # each coordinate (x, or x, y, z)
            for k in range(n_freqs):                         # waves 1, 2, 4, 8 times as fast
                row += [math.sin(2 ** k * math.pi * v), math.cos(2 ** k * math.pi * v)]
        # </concept:fourier-features>
        rows.append(row)
    return torch.tensor(rows)


def stripes(n_pixels=16):
    """A row of pixels with sharp detail: dark, dark, bright, bright, repeated (a picket fence).
    Returns (x, target): positions 0, 1/16, ..., 15/16 and brightness (n_pixels,)."""
    x = torch.arange(0, n_pixels).float() / n_pixels
    return x, torch.tensor([0.0, 0.0, 1.0, 1.0] * (n_pixels // 4))


def fit_row(features, target, steps=200, lr=0.5):
    """The smallest possible "network": one weight per input feature plus a bias, fitted by
    gradient descent (<= 9 numbers) so that features @ w + b matches `target`.
    features: (N, F). Returns the fitted row (N,) and its mean squared error."""
    X = torch.cat([features, torch.ones(features.shape[0], 1)], dim=1)   # (N, F + 1): add the bias
    w = torch.zeros(X.shape[1], requires_grad=True)
    opt = torch.optim.SGD([w], lr=lr)
    for _ in range(steps):
        loss = ((X @ w - target) ** 2).mean()
        opt.zero_grad()
        loss.backward()
        opt.step()
    out = (X @ w).detach()
    return out, ((out - target) ** 2).mean().item()


# =====================================================================================
# Part 4 -- NeRF: ask "what's here?" along every camera ray, then composite the answers
# =====================================================================================

def fog_ball(points, center=(0.0, 0.0, 4.0), radius=1.0, density=2.0, color=(1.0, 0.2, 0.2)):
    """A hand-written stand-in for NeRF's trained network, with the same job: points (S, 3) ->
    density (S,) and color (S, 3). Here: reddish fog of one density inside a ball, clear air outside."""
    inside = (((points - torch.tensor(center)) ** 2).sum(dim=-1) < radius ** 2).float()
    return density * inside, torch.ones(points.shape[0], 1) * torch.tensor(color)


class TinyField(nn.Module):
    """The real thing's shape: a small MLP (multilayer perceptron) from a 3D point to density and
    color. With n_freqs > 0 the point first becomes Fourier features (Part 3b), as in NeRF, which
    uses 10 frequencies per coordinate. Untrained (random weights), so it shows shapes, not a scene."""

    def __init__(self, hidden=16, n_freqs=0):
        super().__init__()
        self.n_freqs = n_freqs
        self.fc1 = nn.Linear(3 * 2 * n_freqs if n_freqs else 3, hidden)
        self.fc2 = nn.Linear(hidden, 4)

    def forward(self, points):                           # (S, 3)
        if self.n_freqs:
            points = fourier_features(points, self.n_freqs)   # (S, 3 * 2 * n_freqs)
        out = self.fc2(F.relu(self.fc1(points)))         # (S, 4)
        return F.relu(out[:, 0]), torch.sigmoid(out[:, 1:])   # density >= 0, color in 0..1


def ray_samples(origin, direction, near=2.0, far=6.0, n_samples=32):
    """Evenly spaced points along a ray (the middle of each step) and the step length."""
    step = (far - near) / n_samples
    t = near + step * (torch.arange(0, n_samples).float() + 0.5)   # distances along the ray
    return origin + t.view(-1, 1) * direction, step


def ray_opacities(field, origin, direction, near=2.0, far=6.0, n_samples=32):
    """Ask the field at every sample and turn density into an opacity for that step, 0..1."""
    # <concept:nerf>
    points, step = ray_samples(origin, direction, near, far, n_samples)  # (S, 3)
    density, color = field(points)                       # one question per point
    alpha = 1 - torch.exp(-density * step)               # thick fog or long step: nearly opaque
    # </concept:nerf>
    return alpha, color


def render_ray(field, origin, direction, near=2.0, far=6.0, n_samples=32):
    """One pixel: march along its ray, then alpha-composite the answers front to back."""
    alpha, color = ray_opacities(field, origin, direction, near, far, n_samples)
    return composite(color, alpha)


def render_image(field, size=8, f=8.0, n_samples=32):
    """A size x size image, one ray per pixel: size * size * n_samples questions to the field."""
    origin = torch.zeros(3)
    rows = [torch.stack([render_ray(field, origin, ray_direction(c, r, size, f), n_samples=n_samples)[0]
                         for c in range(size)]) for r in range(size)]
    return torch.stack(rows)                             # (size, size, 3)


# =====================================================================================
# Part 5 -- Gaussian splatting: the scene is a list of soft blobs, drawn without a network
# =====================================================================================

def splat(center, size, tilt, color, opacity):
    """One blob: centre (x, y, z), size (long, short) half-widths, tilt in radians (turning its long
    side counterclockwise from the x axis), color (r, g, b) and opacity 0..1."""
    return {"center": torch.tensor(center), "size": torch.tensor(size), "tilt": float(tilt),
            "color": torch.tensor(color), "opacity": torch.tensor(float(opacity))}


def footprint(u0, v0, long, short, tilt, pixels):
    """How strongly a flat, tilted blob centred at image position (u0, v0) covers each pixel:
    1 at its centre, fading smoothly to 0. Returns (pixels, pixels), rows top to bottom."""
    mid = (pixels - 1) / 2
    u = torch.arange(0, pixels).float().view(1, -1) - mid - u0      # offsets to the right
    v = mid - torch.arange(0, pixels).float().view(-1, 1) - v0      # offsets upward
    c, s = math.cos(tilt), math.sin(tilt)
    along, across = c * u + s * v, c * v - s * u                    # turn the offsets with the blob
    return torch.exp(-0.5 * ((along / long) ** 2 + (across / short) ** 2))


def depth(s):
    """How far in front of the camera a blob's centre is (its z)."""
    return s["center"][2].item()


def splat_alpha(s, pixels=8, f=8.0):
    """A blob's opacity on every pixel: project its centre and size (camera page), then spread it."""
    x, y, z = s["center"][0], s["center"][1], s["center"][2]
    # <concept:gaussian-splatting>
    u0, v0 = f * x / z, f * y / z                        # project the centre: divide by depth
    long, short = f * s["size"][0] / z, f * s["size"][1] / z   # far blobs look smaller
    # </concept:gaussian-splatting>
    return s["opacity"] * footprint(u0, v0, long, short, s["tilt"], pixels)


def render_splats(splats, pixels=8, f=8.0):
    """Draw the blobs: sort nearest first, then alpha-composite them on every pixel at once.
    Returns the (pixels, pixels, 3) image and the light left on each pixel."""
    image, light = torch.zeros(pixels, pixels, 3), torch.ones(pixels, pixels)
    # <concept:gaussian-splatting>
    for s in sorted(splats, key=depth):                  # nearest first
        a = splat_alpha(s, pixels, f)                    # (pixels, pixels)
        image = image + (light * a).view(pixels, pixels, 1) * s["color"]
        light = light * (1 - a)                          # compositing, exactly as before
    # </concept:gaussian-splatting>
    return image, light


def prune(splats, min_opacity=0.05):
    """Delete blobs too faint to matter (training does this every so often)."""
    return [s for s in splats if float(s["opacity"]) >= min_opacity]


def split(s):
    """Densify: replace one blob with two half-length blobs side by side along its long side,
    where the picture needs more detail than one big blob can give."""
    half = float(s["size"][0]) / 2
    dx, dy = half * math.cos(s["tilt"]), half * math.sin(s["tilt"])
    out = []
    for sign in (-1.0, 1.0):
        c = s["center"].tolist()
        out.append(splat((c[0] + sign * dx, c[1] + sign * dy, c[2]), (half, float(s["size"][1])),
                         s["tilt"], s["color"].tolist(), float(s["opacity"])))
    return out


def demo_splats():
    """A round red blob in front, a long tilted blue blob behind."""
    return [splat((-0.4, 0.4, 4.0), (0.5, 0.5), 0.0, (1.0, 0.0, 0.0), 0.9),
            splat((0.6, -0.3, 6.0), (1.8, 0.4), 0.6, (0.0, 0.0, 1.0), 0.9)]


# =====================================================================================

def main():
    print("== Camera projection: post tops 1 right, 1 up, at depths 2, 4, 8 (f = 100)")
    posts = torch.tensor([[1.0, 1.0, 2.0], [1.0, 1.0, 4.0], [1.0, 1.0, 8.0]])
    print("  ", project(posts, f=100.0).tolist())

    print("== Alpha compositing: red glass, green glass, blue wall")
    colors = torch.tensor([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]])
    alphas = torch.tensor([0.5, 0.5, 1.0])
    pixel, light = composite(colors, alphas)
    print("  pixel:", [round(v, 3) for v in pixel.tolist()], " shares:", shares(alphas).tolist())

    print("== Differentiable rendering: fit a blob to a target at pixel 5")
    scene, losses = fit_blob(render_blob(5.0, 1.0))
    print("  centre, brightness:", [round(v, 3) for v in scene.tolist()], " loss:", round(losses[0], 3),
          "->", round(losses[-1], 5))

    print("== Fourier features: fit a striped row of 16 pixels")
    x, target = stripes()
    print("  raw x, loss:", round(fit_row(x.view(-1, 1), target)[1], 4),
          " Fourier features, loss:", round(fit_row(fourier_features(x), target)[1], 4))

    print("== NeRF: one ray straight through the fog ball")
    color, light = render_ray(fog_ball, torch.zeros(3), torch.tensor([0.0, 0.0, 1.0]))
    print("  color:", [round(v, 3) for v in color.tolist()], " light left:", round(float(light), 3))

    print("== Gaussian splatting: how covered each pixel is")
    _, light = render_splats(demo_splats())
    for row in (1 - light).tolist():
        print("  ", " ".join(f"{v:.1f}" for v in row))


if __name__ == "__main__":
    main()
