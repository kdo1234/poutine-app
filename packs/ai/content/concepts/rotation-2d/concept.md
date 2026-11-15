+++
slug = "rotation-2d"
review = "draft"
name = "Turning a point (x, y) around the origin by an angle θ, using cos and sin: x' = x cos θ − y sin θ, y' = x sin θ + y cos θ. Rotation keeps every length exactly the same — it only changes direction, never size. The next concept, RoPE (rotary position embedding), applies exactly this operation to pairs of numbers inside a query or key vector."
code = ["rotation-2d"]

[paper]
title = "Introductio in analysin infinitorum"
authors = ["Leonhard Euler"]
venue = "Lausanne, 1748"       # VERIFY: exact publisher/imprint details not confirmed from a primary source; the book itself, and its treatment of sin/cos via the exponential, is well established.
year = 1748
arxiv = ""
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "cos(θ), fast pair", x = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24], y = [1.0, -0.416, -0.654, 0.96, -0.146, -0.839, 0.844, 0.137, -0.958, 0.66, 0.408, -1.0, 0.424] },
  { label = "cos(θ), slow pair", x = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24], y = [1.0, 0.98, 0.921, 0.825, 0.697, 0.54, 0.362, 0.17, -0.029, -0.227, -0.416, -0.589, -0.737] },
]

[[cards]]
type = "fact"
front = "Rotating a point using cos and sin, and connecting rotation to the exponential function, traces back to whom, and roughly when?"
back = "Leonhard Euler, in his 1748 book *Introductio in analysin infinitorum* — the same book that ties rotation to $e^{i\\theta} = \\cos\\theta + i\\sin\\theta$."

[[cards]]
type = "name"
front = "Why does rotating (x, y) never change its length?"
back = "Because $x'^2 + y'^2 = x^2 + y^2$ always (proof in Math, using $\\cos^2\\theta + \\sin^2\\theta = 1$) — rotation only changes a point's *direction* around the origin, never its distance from it."

[[cards]]
type = "formula"
front = "Rotating (x, y) by angle θ: (x', y') = ▢"
back = "$(x\\cos\\theta - y\\sin\\theta,\\ x\\sin\\theta + y\\cos\\theta)$"

[[cards]]
type = "predict"
front = "Rotate vector a by angle α and vector b by angle β (independently). Does a' · b' depend on α and β individually, or only on β − α?"
back = "Only on β − α (proof in Math). Rotating both vectors by the *same* angle (α = β) leaves the dot product exactly unchanged; rotating them by different amounts changes it, but only through the gap between the two angles — never through either angle alone."

[[cards]]
type = "code"
front = "Implement `rotate_2d(x, y, theta)`, rotating the point (x, y) by angle theta (radians)."
exercise = "rotate-2d"
back = "`x * cos(theta) - y * sin(theta), x * sin(theta) + y * cos(theta)` — the definition, applied directly."
+++

## Explain

You already know the dot product measures how much two vectors point the same way. Rotation is the natural partner operation: it turns a vector to point somewhere *else*, without changing how long it is.

Rotating a 2-D point $(x, y)$ by an angle $\theta$ (radians, counterclockwise) has a fixed formula: $x' = x\cos\theta - y\sin\theta$ and $y' = x\sin\theta + y\cos\theta$. Plug in $\theta = 0$ and you get $x'=x,\ y'=y$ back — no rotation at all, as expected. Plug in $\theta = \pi/2$ (90°) and $(1, 0)$ swings around to $(0, 1)$.

Two facts about rotation matter far more than the formula itself. First: it preserves length exactly — a rotated point is exactly as far from the origin as it started, just facing a different direction (proved below). Second, and this is the one that matters most for what's coming: if you rotate *two* vectors $a$ and $b$ by two *different* angles $\alpha$ and $\beta$, their dot product $a' \cdot b'$ doesn't depend on $\alpha$ and $\beta$ separately — it depends only on the gap between them, $\beta - \alpha$. Rotate both vectors by the exact same angle, and their dot product doesn't move at all.

That single fact is the entire engine behind the next concept, RoPE: a position-dependent rotation applied to attention's query and key vectors turns "how much do these two positions relate" into a question that only cares about *how far apart* the two positions are, never where either one sits in the sequence absolutely. Nothing about attention itself needs to change for this to happen — just the numbers going into it.

In `gpt2_reference`-adjacent code, `rotate_2d(x, y, theta)` is exactly this formula on two plain Python floats — no tensors yet, no batching. The next concept applies it many times at once, to pairs of numbers packed inside a tensor.

## Math

**Definition.** For $(x, y) \in \mathbb{R}^2$ and angle $\theta$:

$$x' = x\cos\theta - y\sin\theta \qquad y' = x\sin\theta + y\cos\theta$$

**Length is preserved.**

$$x'^2 + y'^2 = (x\cos\theta - y\sin\theta)^2 + (x\sin\theta + y\cos\theta)^2$$

Expanding both squares and collecting terms, every cross term ($-2xy\cos\theta\sin\theta$ and $+2xy\sin\theta\cos\theta$) cancels, leaving:

$$x^2(\cos^2\theta + \sin^2\theta) + y^2(\cos^2\theta + \sin^2\theta) = x^2 + y^2$$

using $\cos^2\theta + \sin^2\theta = 1$. So $(x', y')$ sits exactly as far from the origin as $(x, y)$ did.

**Rotating two vectors by different angles.** Let $a = (a_1, a_2)$ rotate by $\alpha$ to $a'$, and $b = (b_1, b_2)$ rotate by $\beta$ to $b'$. Expanding $a' \cdot b' = a_1' b_1' + a_2' b_2'$ directly from the definition above and regrouping terms with the angle-difference identities $\cos\alpha\cos\beta + \sin\alpha\sin\beta = \cos(\beta - \alpha)$ and $\sin\alpha\cos\beta - \cos\alpha\sin\beta = -\sin(\beta-\alpha)$ gives:

$$a' \cdot b' = (a_1 b_1 + a_2 b_2)\cos(\beta - \alpha) + (a_2 b_1 - a_1 b_2)\sin(\beta - \alpha)$$

Both $a_1b_1 + a_2b_2$ (the *original* dot product $a \cdot b$) and $a_2 b_1 - a_1 b_2$ are fixed numbers that don't involve $\alpha$ or $\beta$ at all — only $\cos(\beta-\alpha)$ and $\sin(\beta - \alpha)$ do. So $a' \cdot b'$ is entirely a function of $\beta - \alpha$: rotating both vectors' *starting* angles by the same additional amount changes nothing.

**Special case $\alpha = \beta$.** Then $\beta - \alpha = 0$, so $\cos(\beta-\alpha)=1$ and $\sin(\beta-\alpha)=0$, giving $a' \cdot b' = a \cdot b$ exactly — rotating two vectors together, by the same angle, never changes their dot product.

## Try it

```python
# Rotate a and b by different angles that share the same 0.2-radian gap.
import modern_swaps as swaps
a, b = (1.0, 2.0), (3.0, -1.0)
for alpha, beta in [(0.0, 0.0), (0.3, 0.1), (1.3, 1.1), (2.0, 1.8)]:
    ra, rb = swaps.rotate_2d(*a, alpha), swaps.rotate_2d(*b, beta)
    dot = ra[0] * rb[0] + ra[1] * rb[1]
    print(f"alpha={alpha:.1f} beta={beta:.1f} (offset {beta - alpha:+.1f}): a.b={dot:+.5f}")
```

## Exercises

### rotate-2d
Implement `rotate_2d(x, y, theta)`: rotate the point `(x, y)` by angle `theta` (radians) around the origin.

```python
import math

def rotate_2d(x, y, theta):
    ...  # return the rotated point (x', y')
```
```python solution
import math

def rotate_2d(x, y, theta):
    c, s = math.cos(theta), math.sin(theta)
    return x * c - y * s, x * s + y * c
```
```python test
import math

# Rotating (1, 0) by 90 degrees lands on (0, 1).
x, y = rotate_2d(1.0, 0.0, math.pi / 2)
assert abs(x - 0.0) < 1e-6 and abs(y - 1.0) < 1e-6

# Rotation preserves length: (3, 4) has length 5, so length^2 = 25 no matter the angle.
x2, y2 = rotate_2d(3.0, 4.0, 1.234)
assert abs((x2 ** 2 + y2 ** 2) - 25.0) < 1e-6

# Edge case: rotating by theta=0 changes nothing.
x3, y3 = rotate_2d(-2.5, 7.0, 0.0)
assert abs(x3 - (-2.5)) < 1e-9 and abs(y3 - 7.0) < 1e-9
```
