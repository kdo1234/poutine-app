+++
slug = "multi-head-attention"
review = "draft"
name = "'Multi-head' because the model runs several independent attention computations ('heads') in parallel, each in its own lower-dimensional subspace, instead of one attention computation over the full width. Different heads can then specialize in different kinds of relationships — one might track adjacent tokens, another a matching earlier word — rather than averaging every relationship into a single shared computation."
code = ["multi-head-attention"]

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
source = "model:attention:0:1"
caption = "The bundled model's layer 0, head 1 — a different head from the one shown for scaled dot-product attention (layer 0, head 0). Same layer, same input, a different learned pattern."

[[cards]]
type = "name"
front = "Why does GPT-2 split attention into `n_head` separate heads instead of one attention computation over the full width `C`?"
back = "Each head gets its own `hs = C / n_head`-sized subspace to compute attention in, so different heads can specialize — one might track adjacent tokens, another a matching earlier word — instead of averaging every kind of relationship into a single shared computation. Vaswani et al. 2017 found this outperforms one large single-head attention at comparable cost."

[[cards]]
type = "order"
front = "Put the steps of multi-head attention (inside `CausalSelfAttention.forward`) in order: merge heads back together · project x into q, k, v · per-head scaled dot-product attention · split into heads · output projection (`c_proj`)."
back = "project x into q, k, v (linear layers) → split into heads (view + transpose) → per-head scaled dot-product attention → merge heads back together (transpose + contiguous + view) → output projection (`c_proj`)."

[[cards]]
type = "formula"
front = "MultiHead(X) = ▢, given head_i = Attention(XW_i^Q, XW_i^K, XW_i^V)"
back = "$\\mathrm{Concat}(\\mathrm{head}_1,\\dots,\\mathrm{head}_{nh})\\,W^O$ — the heads' outputs are placed side by side (the same shape trick as view/transpose) and mixed back together by one output projection, `c_proj`."

[[cards]]
type = "shape"
front = "Input `x`: `(B, T, C)`. After splitting into `n_head` heads, running attention, and merging back, what shape is `y` right before `c_proj`, and after it?"
back = "`(B, T, C)` both times — splitting into `(B, nh, T, hs)` and merging back to `(B, T, nh*hs) = (B, T, C)` is shape-preserving, and `c_proj` is a `(C, C)` linear layer, so its output is `(B, T, C)` too."

[[cards]]
type = "code"
front = "Implement `merge_heads(x)`: the inverse of splitting into heads, `(B, n_head, T, hs) -> (B, T, n_head * hs)`."
exercise = "merge-heads"
back = "`x.transpose(1, 2).contiguous().view(B, T, n_head * hs)`."
+++

## Explain

One scaled dot-product attention computation gives every token a single weighted average of value vectors. Multi-head attention runs several of those computations in parallel, each in its own slice of the embedding, so the model isn't limited to one notion of "relevant."

Concretely: the query, key, and value projections produce `q`, `k`, `v`, each `(B, T, C)`. Instead of one attention computation over the full width `C`, that width is split into `n_head` heads of size `hs = C / n_head`, using the view/transpose trick from the previous concept: `q.view(B, T, n_head, hs).transpose(1, 2)` gives `(B, n_head, T, hs)`. Now the head dimension sits next to the batch dimension, so one batched matmul computes scaled dot-product attention for every head of every batch element at once — `n_head` independent attention computations for the price of one.

Splitting one wide projection into chunks like this is mathematically identical to having `n_head` separate, smaller projection matrices (Math works this out) — it's simply cheaper to run as one matrix multiply than as several small ones.

After attention, the heads are put back side by side: `y.transpose(1, 2).contiguous().view(B, T, C)` reverses the split exactly (`.contiguous()` is needed because `transpose` leaves the tensor in a layout `view` can't read directly). One more linear layer, `c_proj`, then mixes information across heads back into a single `(B, T, C)` tensor — without it, the heads' outputs would just sit side by side, never actually combined.

Each head learns its own pattern from data: one might attend mostly to the immediately preceding token, another to a matching noun several positions back. No head is told what to specialize in — it falls out of training alone.

## Math

**Definition.** Split $W^Q, W^K, W^V \in \mathbb{R}^{C\times C}$ into $nh$ column-blocks of width $hs = C/nh$: $W_i^Q, W_i^K, W_i^V \in \mathbb{R}^{C \times hs}$. Then, for $i = 1, \dots, nh$:

$$\mathrm{head}_i = \mathrm{Attention}(XW_i^Q,\ XW_i^K,\ XW_i^V)$$

$$\mathrm{MultiHead}(X) = \mathrm{Concat}(\mathrm{head}_1, \dots, \mathrm{head}_{nh})\, W^O$$

with $X:(T,C)$, each $\mathrm{head}_i:(T, hs)$, the concatenation $(T, nh\cdot hs) = (T,C)$, and $W^O \in \mathbb{R}^{C\times C}$.

**Why splitting one projection equals $nh$ separate ones.** Computing $XW^Q$ once — $(T,C)\,@\,(C,C) \to (T,C)$ — and then slicing the result into $nh$ column-blocks of width $hs$ gives *exactly* the same numbers as computing $XW_i^Q$ separately for each block $W_i^Q$, since matrix multiplication distributes over column-blocks of the right-hand matrix:

$$X\,[\,W_1^Q \mid \cdots \mid W_{nh}^Q\,] = [\,XW_1^Q \mid \cdots \mid XW_{nh}^Q\,]$$

So `q_proj` doesn't need $nh$ separate `nn.Linear` layers; one $(C,C)$ layer plus a reshape (`view` + `transpose`) is equivalent, and faster (one matmul instead of $nh$ small ones).

**Batched shapes.** With batch and heads folded together, $Q,K,V: (B, nh, T, hs)$; each head's attention output is $(B, nh, T, hs)$; merging heads back gives $(B, T, nh\cdot hs) = (B, T, C)$; the final $W^O$ (`c_proj`, a $(C,C)$ linear layer) keeps the shape $(B,T,C)$.

## Try it

```python
import gpt2_reference as ref, os
cfg = ref.GPTConfig(); model = ref.GPT(cfg); ref.load_weights(model, os.path.join(MODEL_DIR, "tiny-gpt2.npz")); model.eval()
x = torch.randn(1, 5, cfg.n_embd)                      # (B, T, C): 5 fake tokens, real trained weights
attn = model.h[0].attn
q = attn.q_proj(x)                                     # (B, T, C): one wide projection
heads = q.view(1, 5, attn.n_head, -1).transpose(1, 2)  # (B, nh, T, hs): split into heads
print("q before split:", tuple(q.shape), "-> per head:", tuple(heads.shape))
for h in range(attn.n_head):
    print(f"head {h}, token 0 (first 3 of hs):", heads[0, h, 0, :3].tolist())
print("full attention output shape:", tuple(attn(x).shape))
```

## Exercises

### merge-heads
Implement `merge_heads`, the inverse of splitting into heads: put the heads back side by side into one `C`-wide vector per token.

```python
def merge_heads(x):
    ...  # x: (B, n_head, T, hs) -> (B, T, n_head * hs)
```
```python solution
def merge_heads(x):
    B, nh, T, hs = x.size()
    return x.transpose(1, 2).contiguous().view(B, T, nh * hs)
```
```python test
def split_heads(x, n_head):
    B, T, C = x.size()
    hs = C // n_head
    return x.view(B, T, n_head, hs).transpose(1, 2)

B, nh, T, hs = 2, 2, 3, 2
x = torch.arange(0, B * nh * T * hs).view(B, nh, T, hs)
out = merge_heads(x)
assert out.size() == (B, T, nh * hs)

# merge_heads must be the exact inverse of split_heads: split back and compare.
recovered = split_heads(out, nh)
assert recovered.tolist() == x.tolist()

# Edge case: a single head merges with no real change to the values, just the shape.
x1 = torch.arange(0, B * 1 * T * hs).view(B, 1, T, hs)
out1 = merge_heads(x1)
assert out1.size() == (B, T, hs)
assert split_heads(out1, 1).tolist() == x1.tolist()
```
