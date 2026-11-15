+++
slug = "curse-of-dimensionality"
tier = "core"
review = "draft"
code = ["curse-of-dimensionality"]

why = "Embeddings live in hundreds of dimensions, where distance and volume behave nothing like the 2-D pictures we draw."
key_points = ["Volume piles up at the edges; an inscribed ball holds almost none", "Random unit vectors' dot products spread about 1/√d around 0", "Nearest and farthest neighbours end up almost equally far"]

[pretest]
question = "Pick two random directions in 1,000 dimensions. What angle do you expect between them?"
answer = "Almost exactly 90°: their dot product is within a few hundredths of 0."

[mistake]
wrong = "Embeddings with 1,000 numbers should fail, since high dimensions are cursed."
right = "The curse hits data spread evenly over every direction. Real embeddings lie near far fewer directions, so neighbours stay meaningful."

[paper]
title = "When Is \"Nearest Neighbor\" Meaningful?"
authors = ["Kevin Beyer", "Jonathan Goldstein", "Raghu Ramakrishnan", "Uri Shaft"]
venue = "Database Theory, ICDT '99 (Lecture Notes in Computer Science 1540)"
year = 1999
arxiv = ""
doi = "10.1007/3-540-49257-7_15"
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "dimensions d", y = "share of the cube's volume" }
series = [
  { label = "in the skin, 0.05 thick on every face", x = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20], y = [0.1, 0.19, 0.271, 0.344, 0.41, 0.469, 0.522, 0.57, 0.613, 0.651, 0.686, 0.718, 0.746, 0.771, 0.794, 0.815, 0.833, 0.85, 0.865, 0.878] },
  { label = "in the ball that just fits inside", x = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20], y = [1.0, 0.785, 0.524, 0.308, 0.164, 0.081, 0.037, 0.016, 0.006, 0.002, 0.001, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0] },
]

[[cards]]
id = "predict-random-unit-vectors-10"
type = "predict"
front = "Two random unit vectors in 10,000 dimensions: about how big is their dot product?"
back = "About ±0.01, which is 1/√10,000: nearly at right angles."

[[cards]]
id = "why-k-nearest-neighbours-struggle"
type = "why"
front = "Why does k-nearest-neighbours struggle on evenly spread 1,000-dimensional data?"
back = "Nearest and farthest points are almost equally far, so \"nearest\" means little."

[[cards]]
id = "code-write-far-over-near"
type = "code"
front = "Write `far_over_near(query, points)`: the farthest point's distance divided by the nearest's."
exercise = "far-over-near"
back = "Compute each Euclidean distance with `math.dist`; return max over min."

[[explainers]]
title = "Thinking outside the 10-dimensional box"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=zwAD6dRSVyI"
kind = "video"
note = "A sphere-in-a-box puzzle that shows how strange volume and distance get in 10 dimensions."

[[explainers]]
title = "Curse of dimensionality"
by = "Wikipedia"
url = "https://en.wikipedia.org/wiki/Curse_of_dimensionality"
kind = "article"
note = "Bellman's origin, distance concentration, and the sampling, k-NN and anomaly-detection effects in one place."
+++

## In one sentence
In many dimensions, volume sits at the edges, random directions are almost at right angles, and every point is about equally far away.

## Picture it
An orange in 1,000 dimensions is nearly all peel. Breaks down where: real data isn't spread evenly; it hugs a few directions.

## How it works
Bellman named it in 1957: a grid with 10 values per dimension needs 10ᵈ points. Three more facts:

Volume: a skin 0.05 thick on each face holds 1 − 0.9ᵈ of a cube; the ball that just fits inside holds almost none.

Angles: two random unit vectors' dot product spreads about 1/√d around 0, so they're nearly at right angles. Superposition packs features into exactly this room.

Distances: Beyer et al. (1999) showed that for many kinds of evenly spread data the nearest and farthest points end up almost equally far. k-nearest-neighbours (k-NN) and grid search starve.

Real data escapes: it lies near few directions, as PCA finds, so embedding search works.

## Worked example
Skin: d = 2 holds 1 − 0.9² = 19% of the cube; d = 10, 65%; d = 100, 99.997%.
Inscribed ball: 78.5% of the square at d = 2, 52.4% of the cube at d = 3, 0.25% at d = 10.
200 random pairs of unit vectors: dot products spread 0.30 at d = 10, 0.034 at d = 1000 (1/√1000 ≈ 0.032).
100 random points, one query: farthest ÷ nearest is 11.9 at d = 2, 1.11 at d = 1000.
Grid with 10 values per axis: 100 points at d = 2, 10,000,000,000 at d = 10.

```python check
import high_dims as hd
assert [round(100 * hd.shell_share(d), 3) for d in (2, 10, 100)] == [19.0, 65.132, 99.997] and round(1 - 0.9 ** 2, 2) == 0.19
assert [round(100 * hd.ball_share(d), 2) for d in (2, 3, 10)] == [78.54, 52.36, 0.25]
assert round(hd.dot_spread(10), 2) == 0.30 and round(hd.dot_spread(1000), 3) == 0.034 and round(1000 ** -0.5, 3) == 0.032
near2, far2, _ = hd.distance_contrast(2)
near3, far3, _ = hd.distance_contrast(1000)
assert round(far2 / near2, 1) == 11.9 and round(far3 / near3, 2) == 1.11
assert hd.grid_points(2) == 100 and hd.grid_points(10) == 10_000_000_000
```

## The name
- **curse**: Bellman's word for work that multiplies with every added dimension.
- **dimension**: one number per point; a 768-number embedding lives in 768 dimensions.

## Try it
```python
import high_dims as hd
for d in [2, 10, 100, 1000]:
    near, far, _ = hd.distance_contrast(d)          # 100 random points in the cube, one query
    print(f"d={d:4d}  skin {hd.shell_share(d):.3f}  ball {hd.ball_share(d):.2g}  "
          f"dot spread {hd.dot_spread(d):.3f} (1/sqrt(d) {d ** -0.5:.3f})  far/near {far / near:.2f}")
# Change: seed=1 in distance_contrast. Predict: does far/near at d=1000 move much?
```

## Break it
- Put every point on one line through the cube, whatever d is: predict far/near at d = 1000.

## Exercises
### far-over-near
Write `far_over_near(query, points)`: `query` is a list of numbers and `points` a list of such lists, all the same length. Return the Euclidean distance from `query` to its farthest point divided by the distance to its nearest. Use `math.dist(a, b)`.

```python
import math

def far_over_near(query, points):
    ...
```
```python solution
import math

def far_over_near(query, points):
    dist = [math.dist(query, p) for p in points]
    return max(dist) / min(dist)
```
```python test
assert far_over_near([0.0, 0.0], [[3.0, 4.0], [1.0, 0.0]]) == 5.0
assert far_over_near([1.0], [[2.0], [3.0], [-1.0]]) == 2.0, "1-D works too"
assert far_over_near([0.0, 0.0, 0.0], [[1.0, 0.0, 0.0], [0.0, 0.0, -1.0]]) == 1.0, "edge: all equally far"
import random
rng = random.Random(0)
q = [rng.random() for _ in range(500)]
pts = [[rng.random() for _ in range(500)] for _ in range(50)]
assert far_over_near(q, pts) < 1.3, "high d: nearest and farthest are close"
```
