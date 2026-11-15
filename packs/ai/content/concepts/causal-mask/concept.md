+++
slug = "causal-mask"
tier = "core"
review = "checked"
code = ["causal-mask"]

why = "When predicting the word after 'the', the model must not peek at 'mat' already sitting in the text."
key_points = ["Each position may attend only to itself and earlier positions", "Future scores become minus infinity before softmax", "After softmax those positions get exactly zero weight"]

[pretest]
question = "In training, the whole sentence is fed in at once. What stops a token from seeing later words?"
answer = "The causal mask sets their scores to minus infinity before softmax."

[mistake]
wrong = "The mask hides words the model hasn't written yet."
right = "In training the whole sentence is already there, so 'the' could see 'mat'. The mask hides words that exist, so they can't leak the answer."

[paper]
title = "Attention Is All You Need"
authors = ["Ashish Vaswani", "Noam Shazeer", "Niki Parmar", "Jakob Uszkoreit", "Llion Jones", "Aidan N. Gomez", "Lukasz Kaiser", "Illia Polosukhin"]
venue = "Advances in Neural Information Processing Systems 30 (NeurIPS 2017)"
year = 2017
arxiv = "1706.03762"
doi = ""       # VERIFY: NeurIPS proceedings DOI not confirmed from a primary source; left blank rather than guess.
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[0.9, 0.1, -0.2, 0.4], [0.3, 0.8, 0.2, -0.1], [-0.4, 0.5, 0.7, 0.1], [0.2, -0.3, 0.6, 0.9]]
rowLabels = ["the", "cat", "sat", "on"]
colLabels = ["the", "cat", "sat", "on"]
mask = "causal"
caption = "Scores with the causal mask applied: cells above the diagonal are hidden (−∞ before softmax, 0 after), so a token sees only itself and earlier tokens."

[[cards]]
id = "name-call-causal-mask"
type = "name"
front = "Why call this a *causal* mask?"
back = "It only lets a position see the past — nothing to do with cause and effect."

[[cards]]
id = "order-comes-first-scaling-1"
type = "order"
front = "Which comes first: scaling by 1/√d_k, applying the causal mask, or softmax?"
back = "Scale, then mask (−∞ the future), then softmax — masking must precede softmax."
items = ["scale by 1/√d_k", "causal mask (−∞ the future)", "softmax"]

[[cards]]
id = "why-must-masking-happen-before"
type = "why"
front = "Why must masking happen before softmax, not after?"
back = "So masked scores become exactly 0 weight, not blended in afterward."

[[explainers]]
title = "Let's build GPT: from scratch, in code, spelled out. (matrix multiply as weighted aggregation)"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=kCc8FmEb1nY&t=2831s"
kind = "video"
note = "Builds the triangular mask from torch.tril and −inf step by step; the canonical code walkthrough."

[[explainers]]
title = "Attention in transformers, step-by-step | Deep Learning Chapter 6 (Masking)"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=eMlx5fFNoYc&t=668s"
kind = "video"
note = "Explains why later words must not influence earlier ones when all positions train at once."

[[explainers]]
title = "The Illustrated GPT-2 (The Illustrated Masked Self-Attention)"
by = "Jay Alammar"
url = "https://jalammar.github.io/illustrated-gpt2/#the-illustrated-masked-self-attention"
kind = "article"
note = "Diagrams the score matrix before and after masking and the resulting softmax rows."
+++

## In one sentence
Blocks every position from seeing later positions, so predicting the next token can't just look up the answer.

## Picture it
Reading with a card slid down the page: you see the lines above, never the ones below. Breaks down where: every word gets its own card at once, each covering from its own spot, all read in parallel.

## How it works
Before softmax, GPT-2 builds a matrix of 1s and 0s: 1 where a query is allowed to look, 0 where it isn't. For 4 tokens:

$$M=\begin{pmatrix}1&0&0&0\\1&1&0&0\\1&1&1&0\\1&1&1&1\end{pmatrix}$$

In words: counting from 0, row t has 1s in columns 0 to t, then 0s. So token t may look at itself and earlier tokens, never later ones. Wherever M is 0, the score becomes −∞ before softmax. Since e^(−∞) = 0, those positions get exactly zero weight, and the allowed weights still add to 1, with no extra step.

## Worked example
Scores for "the cat sat", one row per asking word: the [0.5, 0.2, 0.1], cat [0.3, 0.6, 0.4], sat [0.2, 0.5, 0.9].
Masked: the → [0.5, −inf, −inf]; cat → [0.3, 0.6, −inf]; sat sees all three, unchanged.
Softmax, row "the": [1, 0, 0] — it can only read itself.
Row "cat": e^0.3 ≈ 1.35, e^0.6 ≈ 1.82, sum 3.17 → [0.43, 0.57, 0].
```python check
scores = torch.tensor([[0.5, 0.2, 0.1], [0.3, 0.6, 0.4], [0.2, 0.5, 0.9]])
mask = torch.tril(torch.ones(3, 3))
masked = scores.masked_fill(mask == 0, float("-inf"))
expected = torch.tensor([[0.5, float("-inf"), float("-inf")],
                          [0.3, 0.6, float("-inf")],
                          [0.2, 0.5, 0.9]])
assert torch.equal(masked, expected)
w = torch.softmax(masked, dim=-1)
assert torch.allclose(w[0], torch.tensor([1.0, 0.0, 0.0]))
assert [round(v, 2) for v in w[1].tolist()] == [0.43, 0.57, 0.0]
import math
assert (round(math.exp(0.3), 2), round(math.exp(0.6), 2), round(math.exp(0.3) + math.exp(0.6), 2)) == (1.35, 1.82, 3.17)
```

## The name
- **causal**: means "past-only", nothing to do with cause and effect — also called a look-ahead mask.
- **mask**: any 0/1 grid that hides positions; later ones hide padding (filler tokens) or the prompt. Three masks, one name.

## Try it
```python
T = 4
scores = torch.randn(T, T)
mask = torch.tril(torch.ones(T, T))
masked = scores.masked_fill(mask == 0, float("-inf"))
print("row 1 unmasked:", scores[1].tolist())
print("row 1 masked:  ", masked[1].tolist())
print("row sums after softmax (still 1):", F.softmax(masked, dim=-1).sum(dim=-1).tolist())
```

## Break it
- Change `tril` to `triu` — what can query 0 see now, and why would that make prediction a cheat?
- Mask with 0 instead of −∞ — why does softmax then leak weight onto future tokens instead of zeroing them?

## Exercises
### causal-mask-apply
Implement `apply_causal_mask(scores)`: given `scores` of shape `(T, T)`, return a version where entry `(i, j)` is `-inf` whenever `j > i`, and unchanged otherwise.

```python
def apply_causal_mask(scores):
    ...  # scores: (T, T) -> (T, T)
```
```python solution
def apply_causal_mask(scores):
    T = scores.size(0)
    mask = torch.tril(torch.ones(T, T))
    return scores.masked_fill(mask == 0, float("-inf"))
```
```python test
scores = torch.tensor([
    [1.0, 2.0, 3.0],
    [4.0, 5.0, 6.0],
    [7.0, 8.0, 9.0],
])
out = apply_causal_mask(scores)
expected = torch.tensor([
    [1.0, float("-inf"), float("-inf")],
    [4.0, 5.0, float("-inf")],
    [7.0, 8.0, 9.0],
])
assert torch.equal(out, expected)

# Edge case: T = 1 has nothing to mask -- the single entry is always on the diagonal.
one = torch.tensor([[42.0]])
assert torch.equal(apply_causal_mask(one), one)
```
