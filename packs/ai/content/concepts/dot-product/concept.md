+++
slug = "dot-product"
tier = "core"
review = "checked"
code = ["dot-product"]

why = "Attention decides which words matter to each other by scoring pairs of vectors; the dot product is that score."
key_points = ["Multiply matching entries and add the products", "Same direction gives a large positive score", "Perpendicular gives zero; opposite gives a negative score"]

[pretest]
question = "Two vectors point in opposite directions. Is their dot product positive, zero or negative?"
answer = "Negative."

[mistake]
wrong = "A bigger dot product always means the two vectors are more alike."
right = "Length counts too: [1, 1] · [10, 10] = 20 beats [1, 1] · [1, 1] = 2, though the second pair is identical."

[paper]
title = "Elements of Vector Analysis"
authors = ["Josiah Willard Gibbs"]
venue = "Privately printed, New Haven, 1881 (lecture notes for Gibbs's Yale students)"  # VERIFY: exact publication form not confirmed from a primary source.
year = 1881
arxiv = ""
doi = ""
url = ""

[viz]
bespoke = "dot-arrows"
[viz.params]
a = [2, 0]
b = [3, 2]
showProjection = true

[[cards]]
id = "name-called-dot-product"
type = "name"
front = "Why is it called the \"dot\" product?"
back = "Gibbs wrote a raised dot between vectors, to distinguish it from the cross product."

[[cards]]
id = "predict-if-q-k-point"
type = "predict"
front = "If `q` and `k` point in the same direction, is `q · k` positive or negative?"
back = "Positive — and bigger the more closely they're aligned."

[[cards]]
id = "bug-fix-dot-q-k"
type = "bug"
front = "Fix `dot(q, k)` so it sums the products instead of returning them unsummed."
exercise = "vector-dot"
back = "Multiply elementwise, then `.sum()` — a dot product is one number, not a vector."

[[explainers]]
title = "Dot products and duality | Chapter 9, Essence of linear algebra"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=LyGKycYT2v0"
kind = "video"
note = "Animates the dot product as projection: one arrow's shadow on the other times its length."

[[explainers]]
title = "Dot Product"
by = "Math is Fun"
url = "https://www.mathsisfun.com/algebra/vectors-dot-product.html"
kind = "article"
note = "Plain-language 'shine a light, measure the shadow' explanation with both formulas side by side."
+++

## In one sentence
Multiply matching entries of two vectors and add up the results: one number saying how much they point the same way.

## Picture it
Draw each vector as an arrow (`[2, 0]`: 2 right, 0 up). Shine a light straight down onto arrow `a`: `b` casts a shadow along it. Shadow length times `a`'s length is the dot product; a backwards shadow makes it negative. Breaks down where: beyond 3 numbers there's no picture, but multiply-and-add still works.

## How it works
$$q \cdot k = \sum_{i=1}^{n} q_i k_i$$
In words: `n` is how many entries each vector has. Multiply matching entries, then add the `n` products into one total — the loop from reading formulas. Arrows pointing the same way score big and positive; at right angles, 0 (no shadow); opposite ways, negative (a backwards shadow). Longer arrows score bigger too. Attention (three pages on) uses this number to score how well two tokens match.

## Worked example
`q = [1, 2, 3]`, `k = [-1, 0, 2]`
`q · k = (1)(-1) + (2)(0) + (3)(2) = -1 + 0 + 6 = 5`: positive, so they mostly agree
Shadow: `a = [2, 0]`, `b = [3, 2]`. b's shadow on a is 3 long, a is 2 long: 3 × 2 = 6 = (2)(3) + (0)(2)
`c = [-1, 2]`: shadow 1 long, pointing backwards: −1 × 2 = −2 = (2)(−1) + (0)(2)
```python check
q = [1, 2, 3]
k = [-1, 0, 2]
dot = sum(a * b for a, b in zip(q, k))
assert dot == 5
a = [2, 0]
for b, shadow in [([3, 2], 3), ([-1, 2], -1)]:
    assert shadow * 2 == sum(x * y for x, y in zip(a, b))
```

## The name
- **dot product**: named for the raised dot (·) Gibbs wrote between two vectors, to set it apart from the cross product (×), which makes a vector, not a number.
- **inner product / scalar product**: two other names for the exact same thing.

## Try it
```python
import math
q = torch.tensor([1.0, 0.0])
angle_deg = 45  # @slider 0..180 step 15
theta = math.radians(angle_deg)
k = torch.tensor([math.cos(theta), math.sin(theta)])  # a length-1 arrow at that angle
print(f"angle {angle_deg}: q . k = {(q * k).sum().item():+.2f}")
```

## Break it
- Drag the angle past 90° — predict first: where does the score turn negative, and why there?

## Exercises
### vector-dot
Fix `dot(q, k)`, which multiplies elementwise but forgets to add the products together.

```python
def dot(q, k):
    return q * k   # bug: this is elementwise, not a single number
```
```python solution
def dot(q, k):
    return (q * k).sum()
```
```python test
q = torch.tensor([1.0, 2.0, 3.0])
k = torch.tensor([-1.0, -2.0, -3.0])
assert torch.allclose(dot(q, k), torch.tensor(-14.0), atol=1e-6)

# Edge case: a zero vector has zero dot product with anything.
q2 = torch.tensor([0.0, 0.0, 0.0])
k2 = torch.tensor([5.0, -3.0, 2.0])
assert torch.allclose(dot(q2, k2), torch.tensor(0.0), atol=1e-6)
```
