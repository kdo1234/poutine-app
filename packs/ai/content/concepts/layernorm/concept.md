+++
slug = "layernorm"
tier = "term"
review = "checked"
code = ["layernorm"]

why = "Token vectors grow and shrink as they pass through the model; normalizing keeps each one on a steady scale."
key_points = ["Subtract the vector's mean and divide by its spread", "It works per token, never across the batch", "A learned scale and shift are applied afterwards"]

[pretest]
question = "Does LayerNorm average across tokens in the batch, or within one token's vector?"
answer = "Within one token's own vector."

[mistake]
wrong = "After LayerNorm, every token vector has mean 0 and spread 1."
right = "That is only the middle step. The learned γ and β then rescale and shift each channel, so training picks the final scale."

[paper]
title = "Layer Normalization"
authors = ["Jimmy Lei Ba", "Jamie Ryan Kiros", "Geoffrey E. Hinton"]
venue = "arXiv"
year = 2016
arxiv = "1607.06450"
doi = ""       # VERIFY: no DOI confirmed; this was released as an arXiv preprint.
url = ""

[viz]
primitive = "matrix"
[viz.params]
showValues = true
rowLabels = ["the", "cat", "sat"]
colLabels = ["0", "1", "2", "3", "4", "5", "6", "7"]
diverging = true
data = [[1, 0, 2, 1, 0, 1, 2, 1], [4, -2, 0, 1, 3, -1, 2, 1], [2, -1, 1, 3, -2, 1, -1, 3]]
caption = "Three tokens, 8 numbers each (T = 3, C = 8). LayerNorm works on one row at a time, using only that token's own numbers: after it, every row has mean 0 and spread 1. The sat row is the worked example."

[[viz.variants]]
label = "before LayerNorm"
[viz.variants.params]
data = [[1, 0, 2, 1, 0, 1, 2, 1], [4, -2, 0, 1, 3, -1, 2, 1], [2, -1, 1, 3, -2, 1, -1, 3]]

[[viz.variants]]
label = "after LayerNorm"
[viz.variants.params]
data = [[0.0, -1.41, 1.41, 0.0, -1.41, 0.0, 1.41, 0.0], [1.6, -1.6, -0.53, 0.0, 1.07, -1.07, 0.53, 0.0], [0.7, -0.98, 0.14, 1.26, -1.54, 0.14, -0.98, 1.26]]

[[cards]]
id = "name-layer-normalization-instead-batch"
type = "name"
front = "Why \"layer\" normalization, instead of \"batch\" normalization?"
back = "It normalizes one token's own channels, not across the batch — \"layer\" names the axis."

[[cards]]
id = "why-layernorm-add-tiny-before"
type = "why"
front = "Why does LayerNorm add a tiny ε before the square root?"
back = "So a token vector with exactly zero variance doesn't divide by zero."

[[cards]]
id = "shape-x-b-t-c"
type = "shape"
front = "`x` is `(B, T, C)`. What shape are LayerNorm's `weight` and `bias`?"
back = "`(C,)` each — one scale and one shift per channel, reused at every `(B, T)` position."

[[explainers]]
title = "Let's build GPT: from scratch, in code, spelled out. (layernorm)"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=kCc8FmEb1nY&t=5571s"
kind = "video"
note = "Turns batchnorm into layernorm by changing one axis; explains pre-norm placement in the block."

[[explainers]]
title = "Build Better Deep Learning Models with Batch and Layer Normalization"
by = "Bala Priya C (Pinecone)"
url = "https://www.pinecone.io/learn/batch-layer-normalization/#What-is-Layer-Normalization"
kind = "article"
note = "Diagram contrasts normalizing across the batch versus along each example's own features."
+++

## In one sentence
Shift each token vector to average 0 and rescale it to spread 1, then apply a learned scale and shift per channel.

## Picture it
Auto-levelling a photo's brightness and contrast before the next filter runs. Breaks down where: a photo is levelled once; LayerNorm re-levels every token vector, at many points inside the model, every time it runs.

## How it works
$$\mathrm{LN}(x) = \gamma \cdot \frac{x - \mu}{\sqrt{\sigma^2 + \epsilon}} + \beta$$
In words: μ (mu) is the mean, the average of the token's C numbers. σ² (sigma squared) is the variance: the average squared distance from the mean. Its square root is the spread. Subtract μ, then divide by the spread; the tiny ε (epsilon) stops a divide by zero. Last, multiply by a learned γ (gamma) and add a learned β (beta), one pair per channel, starting at γ = 1, β = 0 ("do nothing"). Each token uses only its own numbers, never other tokens'. Many modern models use RMSNorm: the same, minus subtracting the mean.

## Worked example
`x = [1, 3]`: mean μ = (1 + 3) / 2 = 2
variance σ² = ((1 − 2)² + (3 − 2)²) / 2 = (1 + 1) / 2 = 1, so spread = √1 = 1
normalized = (x − 2) / 1 ≈ [−1, 1] (ε = 0.00001 is too small to show)
with γ = 1, β = 0: `LN(x)` ≈ [−1, 1]; with γ = 2, β = 0.5: [−1.5, 2.5]
```python check
x = [1.0, 3.0]
mean = sum(x) / 2
var = sum((v - mean) ** 2 for v in x) / 2
assert mean == 2 and var == 1
norm = [(v - mean) / (var + 0.00001) ** 0.5 for v in x]
assert abs(norm[0] + 1) < 1e-2 and abs(norm[1] - 1) < 1e-2
out = [2 * v + 0.5 for v in norm]
assert abs(out[0] + 1.5) < 1e-2 and abs(out[1] - 2.5) < 1e-2
```

## The name
- **LayerNorm** (layer normalization): normalizes all of one token's numbers together; BatchNorm instead normalizes each number across the batch.
- **RMSNorm** (root mean square normalization): LayerNorm without subtracting the mean.

## Try it
```python
x = torch.tensor([[2.0, -1.0, 1.0, 3.0], [100.0, 98.0, 102.0, 104.0]])
mean = x.mean(dim=-1, keepdim=True)
var = x.var(dim=-1, keepdim=True, unbiased=False)
y = (x - mean) / torch.sqrt(var + 1e-5)
print("before var:", x.var(dim=-1, unbiased=False).tolist())
print("after var:", y.var(dim=-1, unbiased=False).tolist())
```

## Break it
- Add 1000 to every entry of a row. Predict first: does the "after" variance change? Why not?
