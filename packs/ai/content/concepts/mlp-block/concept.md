+++
slug = "mlp-block"
tier = "core"
review = "checked"
code = ["mlp-block", "gelu"]

why = "After attention gathers context, each token needs its own step to process it; that step is the MLP."
key_points = ["Widen each token's vector to 4× its size, bend it, narrow back", "Without the bend (GELU), stacked linear layers collapse into one", "It works on each token separately, with no mixing"]

[pretest]
question = "Does the MLP block mix information between different tokens?"
answer = "No; it processes each token's vector on its own."

[mistake]
wrong = "Each token position gets its own MLP with its own weights."
right = "There is one MLP, shared: the same `c_fc` and `c_proj` weights run on 'the', 'cat' and 'sat', each separately."

[paper]
title = "Attention Is All You Need"
authors = ["Ashish Vaswani", "Noam Shazeer", "Niki Parmar", "Jakob Uszkoreit", "Llion Jones", "Aidan N. Gomez", "Lukasz Kaiser", "Illia Polosukhin"]
venue = "Advances in Neural Information Processing Systems (NeurIPS) 30"
year = 2017
arxiv = "1706.03762"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "ReLU", x = [-4, -3, -2, -1, 0, 1, 2, 3, 4], y = [0, 0, 0, 0, 0, 1, 2, 3, 4] },
  { label = "GELU", x = [-4, -3, -2, -1, 0, 1, 2, 3, 4], y = [-0.0001, -0.0036, -0.0454, -0.1588, 0.0, 0.8412, 1.9546, 2.9964, 3.9999] },
]
xRange = [-4, 4]

[[cards]]
id = "name-call-feed-forward-block"
type = "name"
front = "Why call this the *feed-forward* block?"
back = "Information flows straight through, no loops, no mixing across token positions."

[[cards]]
id = "why-network-need-gelu-between"
type = "why"
front = "Why does a network need GELU between the two linear layers at all?"
back = "Without it, stacked linear layers always collapse into one linear layer."

[[cards]]
id = "shape-c-fc-linear-c"
type = "shape"
front = "c_fc is Linear(C, 4C). What shape is gelu(c_fc(x)) for x: (B, T, C)?"
back = "(B, T, 4C) — GELU is elementwise; only c_fc widens the vector."

[[explainers]]
title = "How might LLMs store facts | Deep Learning Chapter 7"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=9-Jl0dxWQs8&t=367s"
kind = "video"
note = "'Michael Jordan plays basketball': rows ask questions, ReLU keeps yeses, down-projection adds the fact."

[[explainers]]
title = "Let's build GPT: from scratch, in code, spelled out. (feedforward layers)"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=kCc8FmEb1nY&t=5065s"
kind = "video"
note = "Adds the feed-forward layer after attention: tokens 'communicate', then each 'thinks' on its own."
+++

## In one sentence
Lets each token "think alone": widen its vector to 4 times the size, bend it (GELU), narrow it back. No mixing across tokens.

## Picture it
A wall of yes/no questions: the first layer asks the token many questions ("is this *cat*?"), GELU keeps the yeses, and the second layer adds each yes's stored fact ("an animal; sits on things"). Breaks down where: real questions are rarely this clean; facts smear across many rows.

## How it works
A linear layer, `c_fc` (fully connected), widens each token's `C` numbers to `4*C`. GELU bends every number: positives stay about the same, negatives get squashed toward 0. A second linear layer, `c_proj` (projection), narrows back to `C`. The bend matters: two linear steps in a row are just one (times 2, then times 3, is times 6), so without it, depth buys nothing. GELU is a smooth ReLU (rectified linear unit, which sets negatives to exactly 0).

```python
def gelu(x):   # a smooth bend: about x for big x, about 0 for very negative x
    return 0.5 * x * (1.0 + torch.tanh(math.sqrt(2.0 / math.pi) * (x + 0.044715 * x ** 3)))
x = self.c_proj(gelu(self.c_fc(x)))   # widen -> bend -> narrow
```

## Worked example
Tiny case, `C = 1`, biases 0: x = [1]. `c_fc` weights [1, −1, 2, −2] widen it to [1, −1, 2, −2].
GELU each: [0.84, −0.16, 1.95, −0.05]. Positives (the yeses) kept, negatives squashed near 0 (ReLU gives exactly 0).
`c_proj` weights [1, 1, 1, 1] add them up: 0.84 − 0.16 + 1.95 − 0.05 ≈ 2.6.
Without GELU: 1 − 1 + 2 − 2 = 0. For any x it's 0 × x: the two layers collapse into one.
```python check
import math
def gelu(x):
    return 0.5 * x * (1.0 + torch.tanh(math.sqrt(2.0 / math.pi) * (x + 0.044715 * x ** 3)))
h = torch.tensor([1.0, -1.0, 2.0, -2.0]) * 1.0
g = gelu(h)
assert [round(v, 2) for v in g.tolist()] == [0.84, -0.16, 1.95, -0.05]
assert round(g.sum().item(), 1) == 2.6 and round(0.84 - 0.16 + 1.95 - 0.05, 1) == 2.6
for x in [1.0, -3.0, 7.5]:
    assert (torch.tensor([1.0, -1.0, 2.0, -2.0]) * x).sum().item() == 0.0
```

## The name
- **feed-forward / FFN (feed-forward network) / MLP**: three names for this sub-layer.
- **activation**: the bending *function* (GELU) — "activations" also means any intermediate values.
- **GELU**: Gaussian Error Linear Unit — a smooth ReLU, not a hard cutoff at 0.

## Try it
```python
xs = torch.linspace(-3, 3, 7)
relu = torch.relu(xs)
gelu = 0.5 * xs * (1.0 + torch.tanh((2.0 / 3.14159) ** 0.5 * (xs + 0.044715 * xs ** 3)))
for x, r, g in zip(xs.tolist(), relu.tolist(), gelu.tolist()):
    print(f"x={x:+.2f}  relu={r:+.3f}  gelu={g:+.3f}")
```

## Break it
- Remove GELU entirely (`c_proj(c_fc(x))`) — why does stacking many such blocks now collapse to one linear layer?
- Shrink the widen factor from 4x to 1x — what capacity is lost, even though the shape still matches?

## Exercises
### mlp-forward
Implement the MLP block's forward pass: widen with `c_fc`, apply GELU, narrow with `c_proj`.

```python
import math

def gelu(x):
    return 0.5 * x * (1.0 + torch.tanh(math.sqrt(2.0 / math.pi) * (x + 0.044715 * x ** 3)))

def mlp_forward(x, c_fc, c_proj):
    ...  # your code: c_proj(gelu(c_fc(x)))
```
```python solution
import math

def gelu(x):
    return 0.5 * x * (1.0 + torch.tanh(math.sqrt(2.0 / math.pi) * (x + 0.044715 * x ** 3)))

def mlp_forward(x, c_fc, c_proj):
    return c_proj(gelu(c_fc(x)))
```
```python test
import torch.nn as nn

torch.manual_seed(0)
C = 8
c_fc = nn.Linear(C, 4 * C)
c_proj = nn.Linear(4 * C, C)

x = torch.randn(2, 3, C)  # (B=2, T=3, C=8)
out = mlp_forward(x, c_fc, c_proj)

# Shape is preserved: (B, T, C) in, (B, T, C) out, even though the hidden layer is 4x wider.
assert out.shape == (2, 3, C)

# Matches the manual computation of the same three steps.
expected = c_proj(gelu(c_fc(x)))
assert torch.allclose(out, expected, atol=1e-6)

# Edge case: a single token (T=1) still works and keeps its own shape.
x1 = torch.randn(1, 1, C)
out1 = mlp_forward(x1, c_fc, c_proj)
assert out1.shape == (1, 1, C)
```
