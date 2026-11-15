+++
slug = "linear-layer"
tier = "core"
review = "checked"
code = ["linear-layer", "matmul"]

why = "Most of a GPT's parameters sit in linear layers; they turn one vector into another."
key_points = ["Each output number is a dot product with one weight row", "nn.Linear computes x times W transposed, plus a bias", "Extra leading axes like batch and time pass through unchanged"]

[pretest]
question = "Multiplying a (3, 4) matrix by a (4, 5) matrix gives what shape?"
answer = "(3, 5): the shared 4 disappears into the sums."

[mistake]
wrong = "Output 0 comes from input 0, output 1 from input 1, and so on."
right = "Every output reads every input: `y₂ = 2·1 + 3·1 + 1 = 6` uses both `x` values. Its weight row says how much of each."

[paper]
title = "The Perceptron: A Probabilistic Model for Information Storage and Organization in the Brain"
authors = ["Frank Rosenblatt"]
venue = "Psychological Review, 65(6)"
year = 1958
arxiv = ""
doi = "10.1037/h0042519"
url = ""

[viz]
primitive = "shape"
[viz.params]
op = "matmul"

[[viz.params.tensors]]
name = "A"
shape = [2, 3]
dims = ["m", "k"]

[[viz.params.tensors]]
name = "B"
shape = [3, 4]
dims = ["k", "n"]

[[viz.params.tensors]]
name = "A @ B"
shape = [2, 4]
dims = ["m", "n"]

[[cards]]
id = "name-nn-linear-computes-xw"
type = "name"
front = "`nn.Linear` computes `xWᵀ + b`, and in strict math the `+ b` breaks \"linear\". Why the name anyway?"
back = "Deep-learning shorthand: the core is a matrix multiply; the `+ b` is treated as an extra."

[[cards]]
id = "shape-3-4-b-4"
type = "shape"
front = "`A` is `(3, 4)`, `B` is `(4, 5)`. What shape is `A @ B`, and what happens to the `4`?"
back = "`(3, 5)` — the inner `4` must match on both sides, and it disappears into the sum."

[[cards]]
id = "predict-3-4-b-5"
type = "predict"
front = "`A` is `(3, 4)`, `B` is `(5, 6)`. What happens when you compute `A @ B`?"
back = "It fails — the inner dimensions (4 and 5) don't match."

[[explainers]]
title = "But what is a neural network? | Deep learning chapter 1 (Notation and linear algebra)"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=aircAruvnKk&t=806s"
kind = "video"
note = "Shows weighted sums plus bias for every neuron collapsing into one matrix-vector product."

[[explainers]]
title = "Linear transformations and matrices | Chapter 3, Essence of linear algebra"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=kYB8IZa5AuE"
kind = "video"
note = "Animates a matrix as a function that moves every vector, building geometric intuition."
+++

## In one sentence
A linear layer turns one vector into another: each output number is the input dotted with one learned weight row, plus a bias.

## Picture it
A mixing desk: each output channel has its own row of dials, one per input channel, blending them all, plus a fixed offset. Breaks down where: a real desk's dials are set by hand; here training sets every dial.

## How it works
PyTorch's `nn.Linear` keeps its weights in a matrix `W` (a 2-D tensor) of shape `(out, in)`: one row per output. Each row is a pattern: its output says how strongly `x` matches it, the dot product's "same way" score. The bias `b` holds one number per output.
$$y = x W^\top + b$$
In words: ᵀ (transpose) flips `W` to `(in, out)`. Then `xWᵀ` is a matrix multiply (`@` in Python): it dots `x` with each column, one output each. In general `(m, k) @ (k, n)` gives `(m, n)`: the shared `k` is summed away. Extra leading axes like batch and time ride along: `(B, T, in) -> (B, T, out)`.

## Worked example
`x = [2, 3]`, `W (out=3, in=2) = [[1,0],[0,1],[1,1]]`, `b = [0, 0, 1]`
row 0: 2·1 + 3·0 = 2 → `y₀ = 2`
row 1: 2·0 + 3·1 = 3 → `y₁ = 3`
row 2: 2·1 + 3·1 = 5, + 1 → `y₂ = 6`
```python check
x = [2, 3]
W = [[1, 0], [0, 1], [1, 1]]
b = [0, 0, 1]
y = [sum(x[i] * row[i] for i in range(2)) + b[j] for j, row in enumerate(W)]
assert y == [2, 3, 6]
```

## The name
- **linear**: strict math would call it "affine" because of the `+ b`; deep learning says "linear" anyway. Also called dense, fully connected or a projection.
- **bias**: the added `b` here, unrelated to unfair bias.

## Try it
```python
layer = nn.Linear(3, 2)
x = torch.tensor([2.0, 3.0, 4.0])
y = layer(x)
manual = x @ layer.weight.T + layer.bias
print("weight shape (out, in):", tuple(layer.weight.shape))
print("layer(x) == x @ W.T + b?", torch.allclose(y, manual))
```

## Break it
- Build `nn.Linear(3, 2, bias=False)` and predict first: what happens to `layer.bias`, and to the output formula?
