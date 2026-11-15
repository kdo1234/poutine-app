+++
slug = "gqa"
review = "draft"
name = "Grouped-query attention: split the n_head query heads into groups, and give each GROUP a single shared key/value head instead of n_head separate ones (n_head must be a multiple of n_kv_head). n_kv_head == n_head is ordinary multi-head attention; n_kv_head == 1 is multi-query attention (MQA), the extreme case GQA sits between. This is what replaces multi-head attention's one-key/value-head-per-query-head design in modern models."
roots = "Multi-Query Attention (Shazeer, 2019, arXiv 1911.02150) is the n_kv_head = 1 extreme — every query head shares the same single key/value head. GQA (Ainslie et al., 2023) generalizes it to any number of groups between 1 and n_head, trading a little quality for most of MQA's memory savings."
code = ["gqa"]

[paper]
title = "GQA: Training Generalized Multi-Query Transformer Models from Multi-Head Checkpoints"
authors = ["Joshua Ainslie", "James Lee-Thorp", "Michiel de Jong", "Yury Zemlyanskiy", "Federico Lebrón", "Sumit Sanghai"]
venue = "arXiv"
year = 2023
arxiv = "2305.13245"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "KV cache size (GiB, 16-bit) -- 32 layers, head size 128, 8192 tokens", x = [1, 8, 32], y = [0.125, 1.0, 4.0] },
]

[[cards]]
type = "fact"
front = "Who introduced grouped-query attention (GQA), and when? What earlier scheme does it generalize?"
back = "Ainslie et al., 2023. It generalizes Multi-Query Attention (Shazeer, 2019), which is the extreme case of GQA where every query head shares one single key/value head."

[[cards]]
type = "name"
front = "Why \"grouped-query\" attention?"
back = "The n_head query heads are split into n_kv_head GROUPS; every query head in a group reads the SAME key/value head. Ordinary multi-head attention is the group-of-1 case (n_kv_head = n_head); MQA is the everything-in-one-group case (n_kv_head = 1)."

[[cards]]
type = "shape"
front = "`repeat_kv(x, n_rep)` takes keys (or values) of shape (B, n_kv_head, T, hs). What shape does it return, and with n_kv_head=2, n_rep=2, which output head index reads from kv head 0?"
back = "(B, n_kv_head * n_rep, T, hs) -- here (B, 4, T, hs). Output heads [0, 1] both read from kv head 0; output heads [2, 3] both read from kv head 1 -- heads repeat in place ([0, 0, 1, 1]), not interleaved."

[[cards]]
type = "predict"
front = "Everything else fixed, n_kv_head shrinks from 32 to 8 (4x fewer key/value heads, ordinary multi-head attention down to a GQA setting). What happens to the KV cache's memory footprint?"
back = "It shrinks by the same 4x factor -- cache size is directly proportional to n_kv_head (previous concept's formula). The viz above shows exactly this: 4.0 GiB at n_kv_head=32 down to 1.0 GiB at n_kv_head=8, and 0.125 GiB at the MQA extreme, n_kv_head=1."

[[cards]]
type = "order"
front = "Put one GQA attention forward pass in order: (a) ordinary scaled dot-product attention (b) repeat_kv to match n_head (c) project x into q (n_head heads) and k, v (only n_kv_head heads) (d) output projection c_proj."
back = "(c) project into q/k/v, with fewer k/v heads than q heads -> (b) repeat_kv, so each k/v head is duplicated for every query head in its group -> (a) ordinary scaled dot-product attention, unchanged from multi-head attention -> (d) c_proj."

[[cards]]
type = "code"
front = "Implement `repeat_kv(x, n_rep)`: repeat each key/value head `n_rep` times so it lines up with its group of query heads."
exercise = "repeat-kv"
back = "`torch.cat([x[:, j:j+1] for j in range(x.size(1)) for _ in range(n_rep)], dim=1)` -- each kv head is sliced out and concatenated `n_rep` times in place, giving heads `[0, 0, 1, 1, ...]`, not `[0, 1, 0, 1, ...]`."
+++

## Explain

Multi-head attention gives every query head its own key and value head: `n_head` query heads, `n_head` key heads, `n_head` value heads, one-to-one. Grouped-query attention (GQA) changes exactly one thing about that design: it projects `x` into far fewer key/value heads, `n_kv_head < n_head`, and has every query head in a *group* of `n_head / n_kv_head` heads share the same one. `CausalSelfAttention`'s `k_proj`/`v_proj` shrink from producing `n_head` heads down to `n_kv_head`; `q_proj` is untouched. Nothing about the attention formula itself changes — no new step is added to scaled dot-product attention, and softmax, the causal mask, and the query projection are all exactly as multi-head attention already does them.

The one new step is `repeat_kv`: after the (few) key/value heads are computed — and, in a modern model, rotated by RoPE and appended to the KV cache — each one is duplicated `n_rep = n_head / n_kv_head` times, so the resulting tensor has `n_head` heads again and lines up shape-for-shape with the query tensor for the ordinary batched attention matmul. `n_kv_head == n_head` (every group has size 1) recovers ordinary multi-head attention exactly; `n_kv_head == 1` (one giant group) is Multi-Query Attention (MQA), the extreme GQA sits between.

Why bother sharing key/value heads at all? The previous concept's KV cache stores one key vector and one value vector, per layer, per position, *per head* — and that memory grows directly with `n_head`. For long contexts and many layers, the cache — not the model's own weights — becomes the memory bottleneck during generation. GQA divides that cache size by exactly `n_head / n_kv_head`, since there are now only `n_kv_head` distinct key/value vectors to store per position instead of `n_head`. Ainslie et al.'s 2023 experiments found this saves most of MQA's memory at a much smaller quality cost than going all the way to a single shared kv head — which is why GQA, not ordinary multi-head attention or MQA, is the design used throughout the Llama family and most other current large language models serving long contexts.

## Math

**`repeat_kv`.** For keys $K \in \mathbb{R}^{B \times n_{kv} \times T \times hs}$ and $n_{\text{rep}} = n_{\text{head}} / n_{kv}$, define the repeated tensor $K'\in\mathbb{R}^{B\times n_{\text{head}} \times T \times hs}$ by:

$$K'_{b,\,h,\,t,\,:} = K_{b,\ \lfloor h / n_{\text{rep}} \rfloor,\ t,\ :}$$

so query head $h$ reads from kv head $\lfloor h / n_{\text{rep}} \rfloor$ — heads $0, \ldots, n_{\text{rep}}{-}1$ all read kv head 0, heads $n_{\text{rep}}, \ldots, 2n_{\text{rep}}{-}1$ all read kv head 1, and so on. Values $V'$ are built identically. From here on, attention is computed exactly as in ordinary multi-head attention, with $K'$, $V'$ in place of $K$, $V$.

**KV cache size.** Reusing the previous concept's formula, a full cache stores $2 \cdot L \cdot B \cdot n_{kv} \cdot T \cdot hs$ numbers ($L$ layers, batch $B$, sequence length $T$, head size $hs$; the factor of 2 is keys plus values). This is exactly $n_{\text{head}} / n_{kv}$ times smaller than ordinary multi-head attention's cache, which is the special case $n_{kv} = n_{\text{head}}$.

**Shapes.** After projection, $Q: (B, n_{\text{head}}, T, hs)$ but $K, V: (B, n_{kv}, T, hs)$ — narrower than $Q$ in the head dimension. After `repeat_kv`, $K', V': (B, n_{\text{head}}, T, hs)$, matching $Q$. Scaled dot-product attention then proceeds unchanged, producing $(B, n_{\text{head}}, T, hs)$, merged and projected by `c_proj` back to $(B, T, C)$ exactly as in multi-head attention.

## Try it

```python
# KV-cache size for 32 layers, head size 128, 8192 tokens of context.
import modern_swaps as swaps
for n_kv in (32, 8, 1):
    n = swaps.kv_cache_floats(n_layer=32, n_kv_head=n_kv, head_size=128, T=8192)
    print(f"n_kv_head={n_kv:2d}: {n / 1e9:.2f}G numbers ({2 * n / 2 ** 30:.2f} GiB in fp16)")
```

## Exercises

### repeat-kv
Implement `repeat_kv(x, n_rep)`: repeat each of `x`'s `n_kv_head` heads `n_rep` times in place, so the result has `n_kv_head * n_rep` heads.

```python
def repeat_kv(x, n_rep):
    ...  # x: (B, n_kv_head, T, hs) -> (B, n_kv_head * n_rep, T, hs)
```
```python solution
def repeat_kv(x, n_rep):
    if n_rep == 1:
        return x
    return torch.cat([x[:, j:j + 1] for j in range(x.size(1)) for _ in range(n_rep)], dim=1)
```
```python test
B, nkv, T, hs = 1, 2, 3, 4
x = torch.arange(0, B * nkv * T * hs).view(B, nkv, T, hs)
out = repeat_kv(x, n_rep=2)
assert out.shape == (B, nkv * 2, T, hs)

# Heads repeat in place: [0, 0, 1, 1], not interleaved as [0, 1, 0, 1].
assert torch.equal(out[:, 0:1], x[:, 0:1]) and torch.equal(out[:, 1:2], x[:, 0:1])
assert torch.equal(out[:, 2:3], x[:, 1:2]) and torch.equal(out[:, 3:4], x[:, 1:2])

# Edge case: n_rep=1 (ordinary multi-head attention, n_kv_head == n_head) is a no-op.
same = repeat_kv(x, n_rep=1)
assert torch.equal(same, x)
```
