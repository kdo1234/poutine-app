+++
slug = "batch-norm"
tier = "core"
review = "draft"
code = ["batch-norm"]

why = "It explains why GPT-2 uses LayerNorm: batch norm ties each example to its batch, which breaks for text generation."
key_points = ["Batch norm averages each feature over the batch", "Layer norm averages each example's own features", "Batch norm needs running averages and fails with one example"]

[pretest]
question = "In a (B, C) table of B examples, does batch norm average along the B examples or along each example's C features?"
answer = "Along the B examples, one feature (column) at a time."

[mistake]
wrong = "Layer norm is just batch norm applied once per layer."
right = "Both sit inside layers. They differ in axis: batch norm averages each feature over examples, layer norm each example's features."

[paper]
title = "Batch Normalization: Accelerating Deep Network Training by Reducing Internal Covariate Shift"
authors = ["Sergey Ioffe", "Christian Szegedy"]
venue = "ICML 2015 (PMLR 37:448–456)"
year = 2015
arxiv = "1502.03167"
doi = ""
url = "https://proceedings.mlr.press/v37/ioffe15.html"

[viz]
primitive = "matrix"
[viz.params]
showValues = true
diverging = true
rowLabels = ["the", "cat"]
colLabels = ["feature 0", "feature 1", "feature 2"]
data = [[1, 2, 3], [3, 6, 9]]
caption = "A batch of two examples with three features each (B = 2, C = 3). Layer norm uses one row at a time; batch norm uses one column at a time. The worked example's numbers."

[[viz.variants]]
label = "before"
[viz.variants.params]
data = [[1, 2, 3], [3, 6, 9]]

[[viz.variants]]
label = "layer norm (each row)"
[viz.variants.params]
data = [[-1.22, 0.0, 1.22], [-1.22, 0.0, 1.22]]

[[viz.variants]]
label = "batch norm (each column)"
[viz.variants.params]
data = [[-1.0, -1.0, -1.0], [1.0, 1.0, 1.0]]

[[cards]]
id = "predict-training-batch-example-batch"
type = "predict"
front = "Training with a batch of one example, what does batch norm output for every feature?"
back = "0: each feature minus its own mean over a batch of one."

[[cards]]
id = "why-transformers-use-layer-norm"
type = "why"
front = "Why do transformers use layer norm instead of batch norm?"
back = "It needs no other examples: same result at any batch size, during generation too."

[[cards]]
id = "code-write-batch-norm-x"
type = "code"
front = "Write `batch_norm(x)` for a `(B, C)` tensor: normalize each column over the batch."
exercise = "batch-norm-columns"
back = "Mean and variance with `dim=0`, then (x − mean) / √(var + 1e-5)."

[[explainers]]
title = "Batch Normalization (Dive into Deep Learning, 8.5)"
by = "Dive into Deep Learning (Zhang, Lipton, Li, Smola)"
url = "https://d2l.ai/chapter_convolutional-modern/batch-norm.html"
kind = "article"
note = "Implements batch norm from scratch, including prediction-time running averages, and contrasts layer normalization."

[[explainers]]
title = "Building makemore Part 3: Activations & Gradients, BatchNorm"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=P6sfmUTpUmc&t=2440s"
kind = "video"
note = "Adds batch norm to a small network by hand and shows how it couples a batch's examples."

[[explainers]]
title = "Build Better Deep Learning Models with Batch and Layer Normalization"
by = "Bala Priya C (Pinecone)"
url = "https://www.pinecone.io/learn/batch-layer-normalization/"
kind = "article"
note = "Side-by-side diagrams of which axis each method normalizes, with their limits."
+++

## In one sentence
Batch norm rescales each feature using the whole batch; layer norm, used in transformers, rescales each example using only its own features.

## Picture it
Grading on a curve versus against yourself: batch norm scores each student against the class, test by test; layer norm against the student's own average. Breaks down where: a learned scale and shift follow.

## How it works
In a (B, C) table of B examples and C features, layer norm uses each row's own mean and spread. Batch norm (Ioffe and Szegedy, 2015) uses each column's, over the batch.

So batch norm mixes examples: each output depends on the batch-mates. At evaluation it uses running averages saved in training; training on one example gives all zeros. Text makes it worse: lengths vary, and generation runs one token at a time. Layer norm (Ba, Kiros and Hinton, 2016) needs no other examples. Image networks still often use batch norm.

## Worked example
A batch of two, C = 3: "the" = [1, 2, 3], "cat" = [3, 6, 9].
Layer norm, row by row: "the" has mean 2, spread 0.82 → [−1.22, 0, 1.22]; "cat" has mean 6, spread 2.45 → the same [−1.22, 0, 1.22].
Batch norm, column by column: feature 0 is [1, 3], mean 2, spread 1 → −1 and 1. Every column alike: "the" = [−1, −1, −1], "cat" = [1, 1, 1].
A batch of just "the": each column's mean is its own value, so batch norm gives [0, 0, 0].
```python check
import training_stability as st
X = [[1.0, 2.0, 3.0], [3.0, 6.0, 9.0]]
r = lambda T: [[round(v, 2) + 0.0 for v in row] for row in T]
assert [round(st.mean_var(row)[0], 2) for row in X] == [2.0, 6.0] and [round(st.mean_var(row)[1] ** 0.5, 2) for row in X] == [0.82, 2.45]
assert r(st.layer_norm(X)) == [[-1.22, 0.0, 1.22], [-1.22, 0.0, 1.22]]
assert st.column_stats(X)[0] == (2.0, 1.0) and r(st.batch_norm(X)) == [[-1.0, -1.0, -1.0], [1.0, 1.0, 1.0]]
assert r(st.batch_norm(X[:1])) == [[0.0, 0.0, 0.0]] and r(st.layer_norm(X[:1])) == [[-1.22, 0.0, 1.22]]
```

## The name
- **batch norm**: normalize across the batch, one feature at a time.
- **layer norm**: normalize across one example's features in a layer.
- **running statistics**: batch means and spreads averaged in training, for evaluation.

## Try it
```python
import training_stability as st
r = lambda T: [[round(v, 2) for v in row] for row in T]
X = [[1.0, 2.0, 3.0], [3.0, 6.0, 9.0]]                 # (B, C): "the", "cat"
print("layer norm:", r(st.layer_norm(X)))
print("batch norm:", r(st.batch_norm(X)))
Y = [X[0], [0.0, 0.0, 30.0]]                           # same "the", a different batch-mate
print("'the' with a new batch-mate: layer", r(st.layer_norm(Y))[0], "batch", r(st.batch_norm(Y))[0])
print("batch of one, batch norm:", r(st.batch_norm(X[:1])))
# Change: add a third example, [2.0, 4.0, 6.0], to X. Predict "the"'s batch norm output.
```

## Break it
- Make "cat" = [0.0, 0.0, 0.0]: predict "the"'s batch norm output, and whether its layer norm output moves.

## Exercises
### batch-norm-columns
Write `batch_norm(x)` for a `(B, C)` tensor: for each feature (column), subtract its mean over the batch and divide by √(variance + 1e-5), using the plain variance (`unbiased=False`). Leave out the learned scale and shift.

```python
def batch_norm(x):
    ...
```
```python solution
def batch_norm(x):
    mean = x.mean(dim=0, keepdim=True)
    var = x.var(dim=0, keepdim=True, unbiased=False)
    return (x - mean) / torch.sqrt(var + 1e-5)
```
```python test
x = torch.tensor([[1.0, 2.0, 3.0], [3.0, 6.0, 9.0]])
out = batch_norm(x)
assert out.shape == (2, 3)
assert torch.allclose(out, torch.tensor([[-1.0, -1.0, -1.0], [1.0, 1.0, 1.0]]), atol=1e-4), "normalize columns (dim=0), not rows"
y = batch_norm(torch.tensor([[0.0, 5.0], [2.0, 5.0], [4.0, 20.0]]))
assert torch.allclose(y.mean(dim=0), torch.zeros(2), atol=1e-5)
assert torch.allclose(batch_norm(torch.tensor([[1.0, 2.0, 3.0]])), torch.zeros(1, 3))   # edge case: a batch of one
```
