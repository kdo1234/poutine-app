+++
slug = "kv-cache"
tier = "term"
review = "checked"
code = ["kv-cache", "gqa"]

why = "Without it, writing each new word recomputes everything before it; with it, chat replies arrive fast."
key_points = ["Each earlier token's keys and values are stored once", "Each new step computes only the newest token's key and value", "The cache grows with length, layers and heads"]

[pretest]
question = "Why are keys and values cached but not queries?"
answer = "A query is used once; keys and values are reused every step."

[mistake]
wrong = "The cache is a shortcut that trades a little accuracy for speed."
right = "Output is exactly the same. The causal mask means keys and values for 'the cat sat on the' never change, so reusing them loses nothing."

[paper]
title = "Efficiently Scaling Transformer Inference"
authors = ["Reiner Pope", "Sholto Douglas", "Aakanksha Chowdhery", "Jacob Devlin", "James Bradbury", "Anselm Levskaya", "Jonathan Heek", "Kefan Xiao", "Shivani Agrawal", "Jeff Dean"]
venue = "arXiv"       # VERIFY: also presented at MLSys 2023; exact proceedings venue not confirmed here.
year = 2022
arxiv = "2211.05102"
doi = ""
url = ""

[viz]
bespoke = "kv-cache"
[viz.params]
tokens = ["the", "cat", "sat", "on", "the", "mat"]
nHead = 4
headDim = 8

[[cards]]
id = "why-cache-only-k-v"
type = "why"
front = "Why cache only K and V, never Q?"
back = "Each query is used once, then discarded; keys/values get reused by every later query."

[[cards]]
id = "shape-cache-i-k-has"
type = "shape"
front = "`cache[i][\"k\"]` has shape `(B, n_head, T, head_dim)`. After one more token, what shape is it?"
back = "`(B, n_head, T + 1, head_dim)` — grown along the time axis."

[[cards]]
id = "predict-predict-cache-reaches-exactly"
type = "predict"
front = "Predict: the cache reaches exactly `block_size` entries and generation keeps going. What has to happen?"
back = "It can't keep appending — the window slides, so the cache rebuilds from it."

[[explainers]]
title = "Understanding and Coding the KV Cache in LLMs from Scratch"
by = "Sebastian Raschka"
url = "https://magazine.sebastianraschka.com/p/coding-the-kv-cache-in-llms"
kind = "article"
note = "Side-by-side figures of recomputation versus store-and-retrieve, then a minimal code implementation."

[[explainers]]
title = "KV Caching Explained: Optimizing Transformer Inference Efficiency"
by = "not-lain (Hugging Face community blog)"
url = "https://huggingface.co/blog/not-lain/kv-caching"
kind = "article"
note = "Short step-by-step cache growth with a measured speedup (about 5×) on real generation."
+++

## In one sentence
Store every earlier token's key and value once, so each new step reuses them instead of recomputing the whole sequence.

## Picture it
Like writing each finished line of a long proof on its own index card instead of re-deriving the whole proof each time you add a line. Breaks down where: once the context window slides, every position number shifts, so the whole stack must be rebuilt.

## How it works
```python
k = torch.cat([cache["k"], k_new], dim=2)  # append this step's key (dim 2 is T)
v = torch.cat([cache["v"], v_new], dim=2)  # same for value
```
Each step computes the key and value for the newest token only; all earlier ones are read from the cache. Queries are never cached: only the newest token asks a question this step, and old queries are never needed again. The cache grows with length × layers × heads, so long texts use lots of memory. Modern models shrink it with grouped-query attention (GQA): several query heads share one key/value head.

## Worked example
Writing "the cat sat on the mat", one token per step.
No cache: step 1 computes keys and values for 1 token, step 2 for 2, … step 6 for 6.
Total: 1 + 2 + 3 + 4 + 5 + 6 = 21.
With a cache: one new token per step, 6 in total. At "mat", the other 5 come from the cache.
Memory, per layer: 6 tokens × 4 heads × 8 numbers per head × 2 (key and value) = 384 numbers. Twice the text, twice the cache: 768.
```python check
steps = 6
assert sum(range(1, steps + 1)) == 21
assert steps == 6 and steps - 1 == 5
n_head, head_dim = 4, 8
assert steps * n_head * head_dim * 2 == 384 and 2 * steps * n_head * head_dim * 2 == 768
```

## The name
- **KV (key and value) cache**: no Q (query): each query is used once.
- **prefill / decode**: filling the cache from the whole prompt at once / generating one token at a time.
- **GQA (grouped-query attention)**: several query heads share one key/value head.

## Try it
```python
cache = {"k": torch.randn(1, 2, 3, 4)}   # (B, n_head, T_so_far, head_dim)
k_new = torch.randn(1, 2, 1, 4)          # this step's new key
cache["k"] = torch.cat([cache["k"], k_new], dim=2)
print("cache grew to:", tuple(cache["k"].shape))
```

## Break it
- Recompute every token from scratch each step instead of caching — does the output change, or only the speed?
- Let the cache keep appending past `block_size` without rebuilding — what goes wrong?
