+++
slug = "pca"
tier = "core"
review = "draft"
code = ["pca"]

why = "Embeddings and activations have hundreds of numbers, but most of their spread lies along a few directions; PCA finds them."
key_points = ["Center, then SVD: the right singular vectors are the components", "σᵢ² over the sum of all σ² is component i's variance share", "Keep the top k; the rebuild misses exactly the dropped σ²"]

[pretest]
question = "Points in 3-D lie almost on one straight line. How many numbers per point do you really need?"
answer = "About one: how far along the line it sits. The rest is small wobble."

[mistake]
wrong = "PCA picks the most important of your original features."
right = "Each component mixes every feature into a new direction, ranked by spread, not by how useful it is for your task."

[paper]
title = "On lines and planes of closest fit to systems of points in space"
authors = ["Karl Pearson"]
venue = "The London, Edinburgh, and Dublin Philosophical Magazine and Journal of Science, Series 6, 2(11)"
year = 1901
arxiv = ""
doi = "10.1080/14786440109462720"
url = ""

[viz]
primitive = "line"
[viz.params]
equalAspect = true
yFromZero = false
axes = { x = "feature 1", y = "feature 2" }
points = [
  { x = 8, y = 5, label = "(8, 5)" },
  { x = 2, y = -1, label = "(2, −1)" },
  { x = 6, y = 1, label = "(6, 1)" },
  { x = 4, y = 3, label = "(4, 3)" },
  { x = 5, y = 2, label = "mean (5, 2)" },
]
arrows = [
  { from = [5, 2], to = [8, 5], label = "PC1: σ₁ = 6, 90% of the variance" },
  { from = [5, 2], to = [6, 1], label = "PC2: σ₂ = 2, 10%" },
  { from = [2, -1], to = [8, 5], label = "keep PC1 only: every point lands on this line", dashed = true },
]

[[cards]]
id = "predict-rewrite-column-millimetres-instead"
type = "predict"
front = "You rewrite one column in millimetres instead of metres and skip standardizing. What does PC1 do?"
back = "Swings onto that column: its variance just grew a million times."

[[cards]]
id = "why-center-data-before-taking"
type = "why"
front = "Why center the data before taking the SVD for PCA?"
back = "Otherwise the top direction points at the mean, not along the spread."

[[cards]]
id = "code-write-components-needed-sigmas"
type = "code"
front = "Write `components_needed(sigmas, target)`: the fewest components whose variance shares add up to `target`."
exercise = "components-needed"
back = "Turn each σ into σ² / sum of all σ²; add them up until the total reaches `target`."

[[explainers]]
title = "StatQuest: Principal Component Analysis (PCA), Step-by-Step"
by = "StatQuest with Josh Starmer"
url = "https://www.youtube.com/watch?v=FgakZw6K1QQ"
kind = "video"
note = "Builds PC1 and PC2 by hand on a tiny dataset, with variance shares and a scree plot."

[[explainers]]
title = "Principal Component Analysis explained visually"
by = "Victor Powell and Lewis Lehe (Setosa)"
url = "https://setosa.io/ev/principal-component-analysis/"
kind = "interactive"
note = "Drag 2-D and 3-D points and watch the components turn to follow the spread."
+++

## In one sentence
Principal component analysis (PCA) finds the few directions along which data varies most, so you can keep those and drop the rest.

## Picture it
Photographing a pencil: side-on shows its full length; end-on, a dot. PCA picks the camera angle that shows the most spread. Breaks down where: it only turns the camera; no angle unrolls a curled-up shape.

## How it works
Subtract the mean point, then take the SVD of the centered (n, d) data. Its right singular vectors are the **principal components**: at right angles to each other, biggest spread first.

```python
mean = X.mean(dim=0)                       # (d,): the average point
Xc = X - mean                              # centered: every column averages 0
top = svd_pieces(Xc, k)                    # the SVD's top k pieces, biggest first
comps = torch.cat([v for _, v in top], dim=1)          # (d, k): the principal components
```

Variance along a component is σ² / n, so σᵢ² over the sum of all σ² is its share. Keep the top k: each point becomes k coordinates, `(x - mean) @ comps`. The rebuild misses exactly the dropped σ², and no other k directions miss less. Big units win: standardize columns first. Used to plot embeddings in 2-D, compress vectors, and find the main directions in a model's activations.

## Worked example
Points (8, 5), (2, −1), (6, 1), (4, 3); mean (5, 2). Centered: (3, 3), (−3, −3), (1, −1), (−1, 1).
SVD: σ₁ = 6 along [0.71, 0.71], σ₂ = 2 along [0.71, −0.71]. Shares 36 / 40 = 90% and 4 / 40 = 10%.
Keep PC1: coordinates 4.24, −4.24, 0, 0. Rebuilt: (8, 5), (2, −1), (5, 2), (5, 2).
Squared error 1 + 1 + 1 + 1 = 4 = σ₂², the dropped variance.
Write feature 2 ten times bigger: PC1 turns to [0.08, 1.00] with 99.6%. Standardize: back to 90%.

```python check
import high_dims as hd
X = torch.tensor(hd.POINTS)
mean, comps, sigmas = hd.pca(X, 2)
assert mean.tolist() == [5.0, 2.0] and [round(s, 3) for s in sigmas] == [6.0, 2.0]
assert [[round(v, 2) for v in r] for r in comps.tolist()] == [[0.71, 0.71], [0.71, -0.71]]
assert [round(s, 3) for s in hd.variance_shares(sigmas)] == [0.9, 0.1] and 36 / 40 == 0.9
Z = hd.project(X, mean, comps[:, :1])
assert [round(z[0], 2) for z in Z.tolist()] == [4.24, -4.24, 0.0, 0.0]
R = hd.reconstruct(Z, mean, comps[:, :1])
assert [round(v, 3) for v in R.view(-1).tolist()] == [8, 5, 2, -1, 5, 2, 5, 2] and round(hd.squared_error(X, R), 3) == 4.0
_, c10, s10 = hd.pca(hd.rescaled(X, 1, 10.0), 2)
assert [round(abs(v), 2) for v in c10[:, 0].tolist()] == [0.08, 1.0] and round(hd.variance_shares(s10)[0], 3) == 0.996
assert round(hd.variance_shares(hd.pca(hd.standardize(hd.rescaled(X, 1, 10.0)), 2)[2])[0], 3) == 0.9
```

## The name
- **principal component**: the main ("principal") new axis, made up ("composed") of all the old ones.
- **variance explained**: a component's share of the total squared spread around the mean.

## Real code
In practice one call does it; scikit-learn's `PCA` centers the data and runs the SVD for you (it does not standardize).

```python
from sklearn.decomposition import PCA

pca = PCA(n_components=2)
Z = pca.fit_transform(X)                 # (n, 2): coordinates along PC1 and PC2
print(pca.components_)                   # (2, d): the components, one per row
print(pca.explained_variance_ratio_)     # each one's share of the variance
```

## Try it
```python
import high_dims as hd
X = torch.tensor(hd.POINTS)                     # 4 points in 2-D
mean, comps, sigmas = hd.pca(X, 2)
print("mean", mean.tolist(), "components (columns)", comps.tolist())
print("variance shares", hd.variance_shares(sigmas))
Z = hd.project(X, mean, comps[:, :1])           # keep PC1: one number per point
print("rebuild error", hd.squared_error(X, hd.reconstruct(Z, mean, comps[:, :1])), "sigma_2^2", sigmas[1] ** 2)
for name, X2 in [("x10", hd.rescaled(X, 1, 10.0)), ("x10, standardized", hd.standardize(hd.rescaled(X, 1, 10.0)))]:
    print(name, "shares", hd.variance_shares(hd.pca(X2, 2)[2]))
# Change: POINTS[2] to [7.0, 0.0] (further off the line). Predict: does PC1's share rise or fall?
```

## Break it
- Skip the centering: predict which way the "top direction" of these four points points, and why.

## Exercises
### components-needed
Write `components_needed(sigmas, target)`: `sigmas` are singular values, biggest first. Return the smallest `k` such that the top `k` components' variance shares (σ² over the sum of all σ²) add up to at least `target`.

```python
def components_needed(sigmas, target):
    ...
```
```python solution
def components_needed(sigmas, target):
    squares = [s * s for s in sigmas]
    total, kept = sum(squares), 0.0
    for k, q in enumerate(squares, 1):
        kept += q / total
        if kept >= target - 1e-12:
            return k
    return len(sigmas)
```
```python test
assert components_needed([6.0, 2.0], 0.9) == 1, "36 / 40 is exactly 90%"
assert components_needed([6.0, 2.0], 0.95) == 2
assert components_needed([3.0, 3.0, 3.0, 3.0], 0.5) == 2, "equal spread: half needs half"
assert components_needed([10.0, 1.0, 1.0], 0.0) == 1, "edge: any target <= first share needs one"
assert components_needed([5.0], 1.0) == 1
```
