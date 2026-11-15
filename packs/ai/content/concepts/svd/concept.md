+++
slug = "svd"
tier = "core"
review = "draft"
code = ["svd"]

why = "Big weight matrices often have a few pieces that matter most; keeping only those stores and changes them cheaply."
key_points = ["Any matrix is a sum of rank-1 pieces", "The pieces come sorted by size, their singular values", "The top r pieces: the closest rank-r copy, 2dr numbers"]

[pretest]
question = "A 1000 × 1000 matrix has every row a multiple of the same row. How many numbers do you need to store it?"
answer = "About 2,000: that one row, plus one multiplier per row."

[mistake]
wrong = "Low rank means a small matrix, with few rows or columns."
right = "Rank counts pieces, not cells: a 1000 × 1000 matrix whose rows are all multiples of one row has rank 1."

[paper]
title = "The approximation of one matrix by another of lower rank"
authors = ["Carl Eckart", "Gale Young"]
venue = "Psychometrika, 1(3)"
year = 1936
arxiv = ""
doi = "10.1007/BF02288367"
url = ""

[viz]
primitive = "matrix"
[viz.params]
showValues = true
data = [[3, 2, 3, 2], [2, 3, 2, 3], [3, 2, 3, 2], [2, 3, 2, 3]]
rowLabels = ["row 1", "row 2", "row 3", "row 4"]
colLabels = ["col 1", "col 2", "col 3", "col 4"]
caption = "W is two rank-1 pieces added up: a big flat one (singular value 10) and a small checkerboard (singular value 2). Keep only the big one and every cell is off by just 0.5."

[[viz.variants]]
label = "W"
[viz.variants.params]
data = [[3, 2, 3, 2], [2, 3, 2, 3], [3, 2, 3, 2], [2, 3, 2, 3]]

[[viz.variants]]
label = "piece 1 (σ₁ = 10)"
[viz.variants.params]
data = [[2.5, 2.5, 2.5, 2.5], [2.5, 2.5, 2.5, 2.5], [2.5, 2.5, 2.5, 2.5], [2.5, 2.5, 2.5, 2.5]]

[[viz.variants]]
label = "piece 2 (σ₂ = 2)"
[viz.variants.params]
data = [[0.5, -0.5, 0.5, -0.5], [-0.5, 0.5, -0.5, 0.5], [0.5, -0.5, 0.5, -0.5], [-0.5, 0.5, -0.5, 0.5]]

[[cards]]
id = "predict-1000-1000-matrix-kept"
type = "predict"
front = "A 1000 × 1000 matrix is kept at rank 10. How many numbers does that store?"
back = "20,000: ten 1000-long columns and ten 1000-long rows, not 1,000,000."

[[cards]]
id = "name-matrix-s-rank-count"
type = "name"
front = "What does a matrix's *rank* count?"
back = "How many rank-1 pieces, each a column times a row, build it exactly."

[[cards]]
id = "code-write-rebuild-pieces-r"
type = "code"
front = "Write `rebuild(pieces, r)`: add up the first `r` pieces σ · u · vᵀ into a grid."
exercise = "rebuild"
back = "Start from zeros; for each of the first r pieces, add σ · u[i] · v[j] to cell (i, j)."

[[explainers]]
title = "SVD Visualized, Singular Value Decomposition explained | SEE Matrix , Chapter 3 #SoME2"
by = "Visual Kernel"
url = "https://www.youtube.com/watch?v=vSczTbgc8Rc"
kind = "video"
note = "Animates what a matrix does to space, then pulls the SVD's pieces out of it."

[[explainers]]
title = "Singular Value Decomposition (SVD): Overview"
by = "Steve Brunton"
url = "https://www.youtube.com/watch?v=gXbThCXjZFM"
kind = "video"
note = "Short lecture on the SVD as a data matrix's building blocks, most important first."
+++

## In one sentence
The singular value decomposition (SVD) splits any matrix into simple rank-1 pieces, biggest first; the top few alone make a close, cheap copy.

## Picture it
A sketch: a few bold strokes already show the scene, and each extra stroke adds less. Breaks down where: every piece covers the whole grid, not one spot as a stroke does.

## How it works
A **rank-1** piece is a column `u` times a row `vᵀ`, `u @ v.T`: every row is a multiple of one row. SVD writes any `W` as

$$W = \sum_{i=1}^{r} \sigma_i \, u_i v_i^\top$$

In words: add up r pieces, each a column times a row, scaled by σᵢ, its **singular value**. Each uᵢ and vᵢ has length 1, so σᵢ sets the piece's size; biggest first.

Keep only the top r: Eckart and Young (1936) proved no other rank-r matrix is closer. A d × d matrix then costs 2dr numbers instead of d². LoRA (low-rank adaptation), next, trains such a rank-r correction; latent attention and compression reuse the idea.

## Worked example
`W` is 4 × 4, rows [3, 2, 3, 2] and [2, 3, 2, 3] twice. Piece 1: σ₁ = 10, u₁ = v₁ = [0.5, 0.5, 0.5, 0.5], so 10 × 0.5 × 0.5 = 2.5 in every cell.
Piece 2: σ₂ = 2, u₂ = v₂ = [0.5, −0.5, 0.5, −0.5]: ±0.5 in a checkerboard. 2.5 + 0.5 = 3 and 2.5 − 0.5 = 2: `W` exactly.
Keep piece 1 only: every cell is off by 0.5; the leftover's size, √(16 × 0.25) = 2, is σ₂.
Squared size: 16 cells give 8 × 9 + 8 × 4 = 104 = 10² + 2², so piece 1 keeps 100/104 ≈ 96%.
Storage: 16 numbers, or 8 for the rank-1 copy. At d = 1000, r = 10: 1,000,000 against 20,000.
```python check
import low_rank as lr
W = torch.tensor(lr.W_EXAMPLE)
(s1, u1, v1), (s2, u2, v2) = lr.pieces(W, 2)
assert round(s1, 4) == 10 and round(s2, 4) == 2
assert [round(abs(x), 4) for x in u1.view(-1).tolist() + v2.view(-1).tolist()] == [0.5] * 8
assert [round(x, 4) for x in (s2 * (u2 @ v2.T)).view(-1).tolist()] == [0.5, -0.5, 0.5, -0.5, -0.5, 0.5, -0.5, 0.5] * 2
one = lr.low_rank(W, 1)
assert [round(x, 4) for x in one.view(-1).tolist()] == [2.5] * 16 and round(lr.size(W - one), 4) == 2
assert round(lr.size(W - lr.low_rank(W, 2)), 4) == 0 and 8 * 9 + 8 * 4 == 104 == 10 ** 2 + 2 ** 2
assert round(lr.size(W) ** 2, 3) == 104 and round(100 * lr.kept_share([10, 2], 1)) == 96
assert lr.numbers_needed(4, 1) == (16, 8) and lr.numbers_needed(1000, 10) == (1_000_000, 20_000)
```

## The name
- **rank**: how many rank-1 pieces the matrix needs; low rank means few.
- **singular value** σᵢ: piece i's size. The name is historical; read it as "piece size".

## Try it
```python
import low_rank as lr
W = torch.tensor(lr.W_EXAMPLE)
for rounds in [1, 2, 3, 10]:                  # top_piece multiplies by W again and again
    sigma, u, v = lr.top_piece(W, rounds)
    print(f"{rounds:2d} rounds: sigma_1 = {sigma:.4f}")
for r in [1, 2]:
    print(f"rank {r}: leftover size {lr.size(W - lr.low_rank(W, r)):.3f}")
print("(full, rank 10) numbers at 1000 x 1000:", lr.numbers_needed(1000, 10))
# Change: set W[0, 0] = 5.0 before the loops. Predict: does rank 2 still rebuild W exactly?
```

## Break it
- Keep the smallest piece instead of the biggest: predict the leftover's size for `W`, compared with 2.

## Exercises
### rebuild
Write `rebuild(pieces, r)`: `pieces` is a list of `(sigma, u, v)`, biggest first, with `u` and `v` plain lists. Return the sum of the first `r` pieces as a list of rows, where piece `(sigma, u, v)` puts `sigma * u[i] * v[j]` in row `i`, column `j`.

```python
def rebuild(pieces, r):
    ...
```
```python solution
def rebuild(pieces, r):
    m, n = len(pieces[0][1]), len(pieces[0][2])
    W = [[0.0] * n for _ in range(m)]
    for sigma, u, v in pieces[:r]:
        for i in range(m):
            for j in range(n):
                W[i][j] += sigma * u[i] * v[j]
    return W
```
```python test
flat, check = [0.5, 0.5, 0.5, 0.5], [0.5, -0.5, 0.5, -0.5]
pieces = [(10.0, flat, flat), (2.0, check, check)]
assert rebuild(pieces, 1) == [[2.5] * 4] * 4, "the top piece alone: 2.5 everywhere"
assert rebuild(pieces, 2) == [[3.0, 2.0, 3.0, 2.0], [2.0, 3.0, 2.0, 3.0]] * 2, "both pieces rebuild W"
assert rebuild(pieces, 0) == [[0.0] * 4] * 4, "no pieces: all zeros"
assert rebuild([(3.0, [1.0, 2.0], [1.0, 0.0, -1.0])], 1) == [[3.0, 0.0, -3.0], [6.0, 0.0, -6.0]], "not square"
```
