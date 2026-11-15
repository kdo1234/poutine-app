+++
slug = "query-key-value"
review = "draft"
name = "Three independent linear projections of the same input vector: a query (\"what am I looking for?\"), a key (\"what do I contain, for others to match against?\"), and a value (\"what do I actually contribute if someone attends to me?\"). Attention is built entirely out of comparing queries against keys, then mixing values."
code = ["query-key-value"]

[paper]
title = "Attention Is All You Need"
authors = ["Ashish Vaswani", "Noam Shazeer", "Niki Parmar", "Jakob Uszkoreit", "Llion Jones", "Aidan N. Gomez", "Lukasz Kaiser", "Illia Polosukhin"]
venue = "Advances in Neural Information Processing Systems 30 (NeurIPS 2017)"
year = 2017
arxiv = "1706.03762"
doi = ""
url = ""

[viz]
primitive = "shape"
[viz.params]

[[viz.params.tensors]]
name = "x"
shape = ["B", "T", "C"]
dims = ["B", "T", "C"]

[[viz.params.tensors]]
name = "q"
shape = ["B", "T", "C"]
dims = ["B", "T", "C"]

[[viz.params.tensors]]
name = "k"
shape = ["B", "T", "C"]
dims = ["B", "T", "C"]

[[viz.params.tensors]]
name = "v"
shape = ["B", "T", "C"]
dims = ["B", "T", "C"]

[[cards]]
type = "fact"
front = "Which paper introduced the query/key/value framing for attention, and when?"
back = "Vaswani et al., \"Attention Is All You Need,\" 2017 — the paper that also introduced the Transformer architecture GPT-2 is built from."

[[cards]]
type = "name"
front = "Why three separate names — query, key, value — instead of just three numbered projections?"
back = "A lookup-table analogy: your *query* gets compared against every *key* to produce a relevance score, and that score decides how much of the matching *value* you actually get back."

[[cards]]
type = "order"
front = "Order these steps in causal self-attention's forward pass: (a) compute attention scores from Q and K, (b) compute Q, K, V via three Linear layers, (c) weight V by the attention scores."
back = "(b) compute Q, K, V → (a) compute attention scores from Q and K → (c) weight V by those scores. Q, K, and V themselves are computed independently of each other — none needs the others to exist first."

[[cards]]
type = "shape"
front = "`x` has shape `(B, T, C)`. After `q = q_proj(x)`, `k = k_proj(x)`, `v = v_proj(x)`, what shape does each of `q`, `k`, `v` have?"
back = "`(B, T, C)` each — same shape as `x`. Three separate `Linear(C, C)` layers preserve the width; they only get reshaped into per-head chunks in a later concept."

[[cards]]
type = "predict"
front = "Suppose `v_proj` were the identity function, so `v` was just `x` unchanged. What would attention effectively compute?"
back = "A weighted average of the raw input token vectors — the weights would still come from comparing queries against keys, but the thing being mixed would just be the original inputs, not a learned representation of them."
+++

## Explain

Every token vector going into attention gets turned into three separate vectors, each by its own `nn.Linear(C, C)` layer applied to the exact same input `x`: a **query** `q = q_proj(x)`, a **key** `k = k_proj(x)`, and a **value** `v = v_proj(x)`. Three different learned weight matrices, one shared input.

The names come from a lookup-table picture. Imagine searching a table of documents: your search text is the *query*; every document has an *index term* (a *key*) it can be matched against; and if a document matches well, you get back its actual *content* (its *value*). Attention does the same thing with vectors instead of text: each token's query gets compared against every other token's key, and the comparison score decides how much of that other token's value gets folded in.

Concretely, the comparison is the dot product you just learned: token $t$'s query dotted with token $s$'s key gives a single number, the raw attention score between them — how much $t$ should attend to $s$. Turning those raw scores into actual weights, and using them to combine the value vectors, is the very next two concepts; for now, just the three ingredients matter.

Because $q$, $k$, and $v$ come from three *independently* learned weight matrices, the model isn't forced to treat "what I'm looking for" and "what I contain" as the same thing, even though both start from the identical input vector `x`. That extra flexibility — three separate views of the same token — is a big part of why this projection, simple as it is, is worth its own concept.

In the reference model, `q_proj`, `k_proj`, and `v_proj` are three `nn.Linear(config.n_embd, config.n_embd)` layers defined side by side in `CausalSelfAttention.__init__`, then applied to the same `x` in `forward`.

## Math

**Definition.** For input $x \in \mathbb{R}^{B \times T \times C}$ and three independent weight matrices $W_q, W_k, W_v \in \mathbb{R}^{C \times C}$ (plus biases, omitted here for brevity):

$$q = x W_q^\top, \qquad k = x W_k^\top, \qquad v = x W_v^\top$$

Each is exactly the affine map from the previous concept, applied once per projection.

**Shapes.** $x: (B, T, C)$, and each of $W_q, W_k, W_v: (C, C)$ (PyTorch's `(out, in)` layout, here with `out = in = C`), so each of $q, k, v: (B, T, C)$ — the same shape as $x$ comes out the other side.

**Independence.** Nothing in the definitions of $q$, $k$, $v$ refers to the other two — they can be computed in any order, or all at once, since each is a separate matrix multiply against $x$. The relationship between them only appears later, once queries are compared against keys.

## Try it

```python
import gpt2_reference as ref, json
cfg = ref.GPTConfig(**json.load(open(f"{MODEL_DIR}/config.json"))["model"])
model = ref.GPT(cfg); ref.load_weights(model, f"{MODEL_DIR}/tiny-gpt2.npz")
attn = model.h[0].attn
x = model.wte.weight[0]  # one real, trained token vector, shape (C,)
q, k, v = attn.q_proj(x), attn.k_proj(x), attn.v_proj(x)
print("q[:5]:", q[:5])
print("k[:5]:", k[:5])
print("v[:5]:", v[:5])
print("same input, three learned views -> q close to k?", torch.allclose(q, k))
```
