+++
slug = "rope"
tier = "term"
review = "checked"

why = "Modern models mark word order by rotating vectors, which lets attention depend on distance between words."
key_points = ["Queries and keys are split into pairs that rotate with position", "Rotation keeps length, so scores depend only on the angle between", "Other swaps: RMSNorm, SwiGLU, and shared key/value heads (GQA)"]

[pretest]
question = "With rotary position encoding, do positions 5 and 2 score the same as 105 and 102?"
answer = "Yes: the same gap gives the same score."

[mistake]
wrong = "RoPE adds a position vector to each token once, at the input, like GPT-2's table."
right = "Nothing is added: inside every attention layer, only queries and keys are turned; values and the token's own vector stay unturned."

[paper]
title = "RoFormer: Enhanced Transformer with Rotary Position Embedding"
authors = ["Jianlin Su", "Yu Lu", "Shengfeng Pan", "Ahmed Murtadha", "Bo Wen", "Yunfeng Liu"]
venue = "arXiv"
year = 2021
arxiv = "2104.09864"
doi = ""
url = ""

[viz]
bespoke = "rotating-vector"
[viz.params]
frequency = 1.5708
offset = 2
maxPosition = 12

[[cards]]
id = "predict-rope-query-position-5"
type = "predict"
front = "With RoPE, a query at position 5 and a key at position 2 score 0.8. What do positions 105 and 102 score?"
back = "0.8: the same gap of 3 gives the same score."

[[cards]]
id = "name-rope-called-position-embedding"
type = "name"
front = "Why is RoPE called a position embedding when nothing is looked up or added?"
back = "It does the same job, marking position, by turning queries and keys instead."

[[cards]]
id = "predict-gqa-8-query-heads"
type = "predict"
front = "With GQA, 8 query heads share 2 key/value heads. How much smaller is the KV cache?"
back = "4 times smaller: it stores keys and values for 2 heads, not 8."

[[explainers]]
title = "Rotary Embeddings: A Relative Revolution"
by = "EleutherAI (Stella Biderman et al.)"
url = "https://blog.eleuther.ai/rotary-embeddings/"
kind = "article"
note = "The standard explainer: intuition, derivation, and experiments comparing RoPE with learned positions."

[[explainers]]
title = "You could have designed state of the art positional encoding"
by = "Christopher Fleetwood (Hugging Face)"
url = "https://huggingface.co/blog/designing-positional-encoding"
kind = "article"
note = "Builds up from integers, binary, sinusoids to rotation, with animated plots; very motivating."
+++

## In one sentence
RoPE (rotary position embedding) turns each query and key by an angle set by its position, so scores see only the gap.

## Picture it
Clock hands: each query and key is a hand, turned further for later tokens; how two line up depends only on the gap. Breaks down where: nothing ticks; turns are fixed arithmetic.

## How it works
Without positions, both "the"s in "the cat sat on the" get identical queries and keys: attention can't tell them apart. RoPE splits both into pairs, each an arrow. At position p, a pair turns p times its speed; fast and slow pairs mark near and far, like second and hour hands. Turning keeps length, so a dot product sees only the angle between them: the position gap.

| GPT-2 | Now |
|---|---|
| learned position table | RoPE |
| LayerNorm | RMSNorm (root mean square normalization): rescale only, no mean |
| GELU MLP | SwiGLU (Swish gated linear unit): one layer's output scales another's |
| per-head keys and values | GQA: heads share them, shrinking the KV cache |
| 1,024-token context | 128,000+ (next page) |

## Worked example
One pair turning 90° per position; query and key both start as the arrow (1, 0).
Query at 3 turns 270° → (0, −1); key at 1 turns 90° → (0, 1). Score = 0 × 0 + (−1) × 1 = −1.
Shift both by 1: query at 4 turns 360° → (1, 0); key at 2 turns 180° → (−1, 0). Score = −1 again.
Same gap of 2, same score. A gap of 1 (query at 2 → (−1, 0), key at 1 → (0, 1)) scores 0.
```python check
import math, modern_swaps as ms
def turn(pos):
    x, y = ms.rotate_2d(1.0, 0.0, math.radians(90 * pos))
    return round(x, 9) + 0.0, round(y, 9) + 0.0
dot = lambda a, b: a[0] * b[0] + a[1] * b[1]
assert turn(3) == (0.0, -1.0) and turn(1) == (0.0, 1.0) and dot(turn(3), turn(1)) == -1
assert turn(4) == (1.0, 0.0) and turn(2) == (-1.0, 0.0) and dot(turn(4), turn(2)) == -1
assert dot(turn(2), turn(1)) == 0
```

## The name
- **rotary position embedding**: nothing is looked up or added; queries and keys are turned.

## Try it
```python
import modern_swaps as ms
q = torch.tensor([1.0, 0.5, -0.3, 0.8])
k = torch.tensor([0.2, 1.0, 0.7, -0.4])
for pos_q, pos_k in [(3, 1), (13, 11), (103, 101), (3, 2)]:
    print("query at", pos_q, "key at", pos_k, "score", round(ms.rope_score(q, k, pos_q, pos_k), 4))
```

## Break it
- Turn only the query, not the key — does the score still depend only on the gap?
- Give every pair the same speed — which far-apart gaps can no longer be told apart, and why?

## Exercises

### rotate-2d
Implement `rotate_2d(x, y, theta)`: turn the point `(x, y)` by angle `theta` (radians) around the origin. Here cos and sin of an angle are just the x and y of the point you reach by walking that angle around a circle of radius 1; the turned point is `(x cos − y sin, x sin + y cos)`.

```python
import math

def rotate_2d(x, y, theta):
    ...  # return the turned point (x', y')
```
```python solution
import math

def rotate_2d(x, y, theta):
    c, s = math.cos(theta), math.sin(theta)
    return x * c - y * s, x * s + y * c
```
```python test
import math

# Turning (1, 0) by 90 degrees lands on (0, 1).
x, y = rotate_2d(1.0, 0.0, math.pi / 2)
assert abs(x - 0.0) < 1e-6 and abs(y - 1.0) < 1e-6

# Turning keeps length: (3, 4) has length 5, so length^2 = 25 at any angle.
x2, y2 = rotate_2d(3.0, 4.0, 1.234)
assert abs((x2 ** 2 + y2 ** 2) - 25.0) < 1e-6

# Edge case: turning by theta=0 changes nothing.
x3, y3 = rotate_2d(-2.5, 7.0, 0.0)
assert abs(x3 - (-2.5)) < 1e-9 and abs(y3 - 7.0) < 1e-9
```
