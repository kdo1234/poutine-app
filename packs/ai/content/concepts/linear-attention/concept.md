+++
slug = "linear-attention"
tier = "term"
review = "checked"
code = ["linear-attention"]

# Modern hybrid: Kimi Team, "Kimi Linear: An Expressive, Efficient Attention Architecture",
# arXiv 2510.26692 (Oct 2025) — gated linear-attention layers (Kimi Delta Attention) interleaved with MLA layers.
why = "Instead of remembering every earlier word, keep a fixed-size running summary, so memory never grows."
key_points = ["Replace softmax so keys and values can be summed into a state", "The state's size depends on head size, not text length", "Details blur, so hybrids add a few full-attention layers"]

[pretest]
question = "After reading 10 tokens and then 10,000, how big is linear attention's memory each time?"
answer = "The same size: it never grows with length."

[mistake]
wrong = "Linear attention gives the same answers as normal attention, just faster."
right = "Dropping softmax changes the answers, and the fixed state blurs old details, so exactly recalling \"cat\" from 5,000 tokens back can fail."

[paper]
title = "Transformers are RNNs: Fast Autoregressive Transformers with Linear Attention"
authors = ["Angelos Katharopoulos", "Apoorv Vyas", "Nikolaos Pappas", "François Fleuret"]
venue = "ICML 2020"
year = 2020
arxiv = "2006.16236"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "KV cache (head size 4): numbers stored", x = [1, 2, 3, 4, 5, 6, 7, 8], y = [8, 16, 24, 32, 40, 48, 56, 64] },
  { label = "linear-attention state (4 × 4)", x = [1, 2, 3, 4, 5, 6, 7, 8], y = [16, 16, 16, 16, 16, 16, 16, 16] },
]

[[cards]]
id = "predict-linear-attention-head-size"
type = "predict"
front = "A linear-attention head of size 64 has read 10 tokens, then 10,000. How big is its state each time?"
back = "64 × 64 both times: the state never grows with length."

[[cards]]
id = "shape-keys-size-d-values"
type = "shape"
front = "Keys of size d and values of size dv. What shape is the linear-attention state?"
back = "(d, dv)"

[[cards]]
id = "name-called-linear-attention"
type = "name"
front = "Why is it called *linear* attention?"
back = "Its cost grows in step with text length, not with length squared."

[[explainers]]
title = "DeltaNet Explained (Part I)"
by = "Songlin Yang"
url = "https://sustcsonglin.github.io/blog/2024/deltanet-1/"
kind = "article"
note = "Linear attention as an RNN with a matrix state; explains why recall fails when keys overlap."

[[explainers]]
title = "Beyond Standard LLMs — 2. (Linear) Attention Hybrids"
by = "Sebastian Raschka"
url = "https://magazine.sebastianraschka.com/p/beyond-standard-llms"
kind = "article"
note = "Diagrams of Qwen3-Next and Kimi Linear: mostly linear layers plus a few full-attention ones."
+++

## In one sentence
Linear attention replaces the ever-growing KV cache with a fixed-size running summary, so memory stays constant however long the text gets.

## Picture it
A notebook of running totals instead of a shoebox of every receipt: the notebook never grows. Breaks down where: totals can't give back one specific old receipt, so details blur.

## How it works
Softmax attention must keep every earlier key and value, because each query rescores them all. Linear attention swaps softmax for a simple positive function. Then each token's key and value can be multiplied into one small matrix and added to a running total, the state; a query just reads from the state.

The state's size depends on the head size, never the text length. The price: all tokens share one fixed memory. Modern versions shrink the state a little before each write (a decay), so old tokens fade. Kimi Linear (2025) mixes such layers with a few full-attention layers for exact recall.

## Worked example
Head size 2, positive function skipped. Token 1: k = [1, 0], v = [0.5, 1]. Token 2: k = [0, 1], v = [2, 0].
Write token 1, k as a column × v as a row (row i = k's i-th number × v, as in LoRA): [[0.5, 1], [0, 0]]. Token 2 adds [[0, 0], [2, 0]]: state = [[0.5, 1], [2, 0]].
Read with q = [1, 0]: q × state = 1 × row 1 + 0 × row 2 = [0.5, 1], token 1's value, same as (q·k1) v1 + (q·k2) v2.
Token 3: k = [1, 0] again, v = [9, 9]. Writing it adds [[9, 9], [0, 0]]: state = [[9.5, 10], [2, 0]], still 2 × 2.
The same q now reads [9.5, 10]: tokens 1 and 3 share a key direction, so their values blend. A 2 × 2 state holds only 2 clean pairs.

```python check
k1, v1 = torch.tensor([[1.0, 0.0]]), torch.tensor([[0.5, 1.0]])
k2, v2 = torch.tensor([[0.0, 1.0]]), torch.tensor([[2.0, 0.0]])
assert (k1.T @ v1).tolist() == [[0.5, 1.0], [0.0, 0.0]] and (k2.T @ v2).tolist() == [[0.0, 0.0], [2.0, 0.0]]
S = k1.T @ v1 + k2.T @ v2
assert S.tolist() == [[0.5, 1.0], [2.0, 0.0]]
q = torch.tensor([[1.0, 0.0]])
assert (q @ S).tolist() == [[0.5, 1.0]] and ((q @ k1.T) * v1 + (q @ k2.T) * v2).tolist() == [[0.5, 1.0]]
k3, v3 = torch.tensor([[1.0, 0.0]]), torch.tensor([[9.0, 9.0]])
assert (k3.T @ v3).tolist() == [[9.0, 9.0], [0.0, 0.0]]
S = S + k3.T @ v3
assert S.tolist() == [[9.5, 10.0], [2.0, 0.0]] and tuple(S.shape) == (2, 2)
assert (q @ S).tolist() == [[9.5, 10.0]]
```

## The name
- **linear**: the cost grows in step with length, not with its square. Nothing to do with a linear layer.
- **state**: the fixed-size memory carried along.

## Try it
```python
import modern_llms as ml
torch.manual_seed(0)
for T in [4, 16, 64]:
    q, k, v = torch.randn(T, 4), torch.randn(T, 4), torch.randn(T, 4)
    out, S = ml.linear_attention_recurrent(q, k, v, decay=0.9)
    print(f"{T} tokens: a KV cache holds {2 * T * 4} numbers, the state {tuple(S.shape)}")
same = torch.allclose(out, ml.linear_attention_quadratic(q, k, v, decay=0.9), atol=1e-4)
print("running state gives the same outputs as all pairs:", same)
```

## Break it
- Set `decay=0`. Predict what each output can still see of the earlier tokens.
- Set `decay=1.0` and feed 1,000 tokens. What happens to the size of the numbers in the state, and why?
