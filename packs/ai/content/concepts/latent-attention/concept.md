+++
slug = "latent-attention"
tier = "term"
review = "checked"
code = ["latent-attention"]

why = "Long chats make the key and value cache huge; storing a compressed version shrinks it many times over."
key_points = ["Only a short latent per token is cached", "Every head's keys and values are computed from the latent", "It is LoRA's two-thin-matrices trick, with the middle stored"]

[pretest]
question = "Does multi-head latent attention make heads share keys, or compress them?"
answer = "Compress: each head's keys come from a small stored vector."

[mistake]
wrong = "MLA squeezes the whole conversation into one small vector."
right = "It squeezes each token: one latent per token is still cached, so the cache still grows with the text, just many times slower."

[paper]
title = "DeepSeek-V2: A Strong, Economical, and Efficient Mixture-of-Experts Language Model"
authors = ["DeepSeek-AI"]
venue = "arXiv preprint, 2024"
year = 2024
arxiv = "2405.04434"
doi = ""
url = ""

[viz]
bespoke = "latent-cache"
[viz.params]
seqLen = 16
maxSeqLen = 128
nHead = 4
headDim = 8
latentDim = 16

[[cards]]
id = "predict-4-heads-size-8"
type = "predict"
front = "4 heads of size 8 per token, and a latent of 16 numbers. How many times smaller is the latent cache?"
back = "4 times: 2 × 4 × 8 = 64 numbers versus 16."

[[cards]]
id = "shape-batch-b-t-tokens"
type = "shape"
front = "Batch B, T tokens so far, latent size d_latent. What shape does one MLA layer's cache hold?"
back = "(B, T, d_latent)"

[[cards]]
id = "why-mla-split-key-value"
type = "why"
front = "Why does MLA split the key and value projection into a thin `down` and wide `up_k` / `up_v`?"
back = "Only the thin middle, the latent, is cached; keys and values are computed from it."

[[explainers]]
title = "How DeepSeek Rewrote the Transformer [MLA]"
by = "Welch Labs"
url = "https://www.youtube.com/watch?v=0VLAoVGf_74"
kind = "video"
note = "Animated walk from the KV-cache problem to MLA's latent; shows the 57× cache saving for DeepSeek-V3."

[[explainers]]
title = "A Visual Guide to Attention Variants in Modern LLMs — 3. Multi-Head Latent Attention"
by = "Sebastian Raschka"
url = "https://magazine.sebastianraschka.com/p/visual-attention-variants"
kind = "article"
note = "Side-by-side diagrams of MHA, GQA and MLA: 'compression, not sharing', with ablations."
+++

## In one sentence
Multi-head latent attention (MLA) caches one small compressed vector per token instead of every head's keys and values, shrinking the KV cache.

## Picture it
A zip file: store the small archive, unzip it when needed, trading space for a little work. Breaks down where: zip loses nothing; this squeeze is learned and keeps only what attention needs.

## How it works
The KV cache normally holds every head's key and value for every token. MLA passes each token's vector through `down`, a linear layer with few outputs, and caches only that short latent. `up_k` and `up_v` expand latents back into every head's keys and values. In practice `up_k` is folded ("absorbed") into the query weights, so queries score the cached latents directly and keys are never rebuilt.

It's LoRA's trick again: one big matrix split into two thin ones, with the narrow middle stored. Grouped-query attention (GQA) makes heads share keys and values; MLA keeps each head's own and compresses them.

## Worked example
Toy sizes: 4 heads, head size 8, latent 16 numbers.
Full cache per token per layer: a key and a value for every head = 2 × 4 × 8 = 64 numbers.
Latent cache: 16 numbers, so 64 / 16 = 4 times smaller.
DeepSeek-V2: 2 × 128 heads × 128 numbers = 32,768, versus a 512-number latent plus a 64-number key carrying RoPE's turns = 576: about 57 times smaller.

```python check
full = 2 * 4 * 8
assert full == 64 and full / 16 == 4
full_v2, latent_v2 = 2 * 128 * 128, 512 + 64
assert full_v2 == 32768 and latent_v2 == 576
assert round(full_v2 / latent_v2) == 57
```

## The name
- **latent**: hidden: a learned compressed vector, not a key or value until expanded.
- **multi-head**: every head still gets its own keys and values, all computed from one shared latent.

## Try it
```python
import modern_llms as ml
print(ml.kv_cache_numbers(T=1000, n_layer=1, n_head=32, head_size=128, n_kv_head=8, d_latent=512))
torch.manual_seed(0)
mla = ml.LatentAttention(n_embd=8, n_head=2, d_latent=4)
cache = {}
y = mla(torch.randn(1, 5, 8), cache)
print("output:", tuple(y.shape), " cached:", tuple(cache["latent"].shape))  # (B, T, d_latent)
# Change: d_latent=2. Predict the cached shape.
```

## Break it
- Set `d_latent=32` with `n_embd=8`. A token's full keys plus values are 16 numbers: does caching the latent still save memory?
- Set `d_latent=1`. Every head's keys now come from one number per token: what can attention no longer tell apart?
