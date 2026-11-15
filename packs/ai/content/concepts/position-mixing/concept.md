+++
slug = "position-mixing"
tier = "core"
review = "draft"
code = ["position-mixing"]

why = "Recent long-context models drop RoPE from some layers on purpose; this is how they reach millions of tokens."
key_points = ["The causal mask alone leaks position: token t averages t + 1 tokens", "Most layers: RoPE on a local window; every 4th: NoPE, global", "Local layers keep order sharp; NoPE layers carry long-range lookups"]

[pretest]
question = "Can a causal Transformer layer with no position encoding at all tell early tokens from late ones?"
answer = "Yes: the causal mask lets token t average only t + 1 tokens."

[mistake]
wrong = "Without RoPE or a position table, a layer has no idea of word order."
right = "The causal mask still leaks position, and NoPE layers sit between RoPE layers that keep local order sharp."

[paper]
title = "The Impact of Positional Encoding on Length Generalization in Transformers"
authors = ["Amirhossein Kazemnejad", "Inkit Padhi", "Karthikeyan Natesan Ramamurthy", "Payel Das", "Siva Reddy"]
venue = "NeurIPS 2023"
year = 2023
arxiv = "2305.19466"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
rowLabels = ["query 0", "query 1", "query 2", "query 3", "query 4", "query 5", "query 6", "query 7"]
colLabels = ["key 0", "key 1", "key 2", "key 3", "key 4", "key 5", "key 6", "key 7"]
data = [[1, 0, 0, 0, 0, 0, 0, 0], [1, 1, 0, 0, 0, 0, 0, 0], [1, 1, 1, 0, 0, 0, 0, 0], [1, 1, 1, 1, 0, 0, 0, 0], [0.5, 0.5, 0.5, 0.5, 1, 0, 0, 0], [0.5, 0.5, 0.5, 0.5, 1, 1, 0, 0], [0.5, 0.5, 0.5, 0.5, 1, 1, 1, 0], [0.5, 0.5, 0.5, 0.5, 1, 1, 1, 1]]
showValues = true
caption = "8 positions, chunks of 4. 1: every layer may look (same chunk). 0.5: only the NoPE layers, which see the whole past. 0: no layer (the future)."

[[cards]]
id = "predict-rope-layer-attends-within"
type = "predict"
front = "A RoPE layer attends within 4-token chunks. Which keys can the query at position 4 see?"
back = "Only itself: position 4 starts a new chunk."

[[cards]]
id = "why-can-nope-layer-still"
type = "why"
front = "Why can a NoPE layer still tell early tokens from late ones?"
back = "The causal mask: token t averages t + 1 tokens, so early signals dilute with position."

[[cards]]
id = "code-write-window-can-see"
type = "code"
front = "Write `window_can_see(q, k, w)`: may query position q attend to key k in a sliding window of w tokens?"
exercise = "sliding-window"
back = "`k <= q and q - k < w`: the past only, and at most w tokens back, counting itself."

[[explainers]]
title = "Welcome Llama 4 Maverick & Scout on Hugging Face"
by = "Hugging Face"
url = "https://huggingface.co/blog/llama4-release"
kind = "article"
note = "Explains Llama 4's NoPE layers every 4th layer, 8,192-token chunked attention and temperature scaling."

[[explainers]]
title = "No Positional Embeddings (NoPE)"
by = "Sebastian Raschka"
url = "https://sebastianraschka.com/llm-architecture-gallery/nope/"
kind = "article"
note = "Short visual entry on NoPE and the local-global layer mixes recent open models use."
+++

## In one sentence
Recent models mix layers: most use RoPE inside a short local window; every few layers drop positions and attend to everything.

## Picture it
Proofreading: three passes word by word within one page, then one skim of the whole book with no page numbers. Breaks down where: the skimming layer still senses rough order.

## How it works
With a causal mask, token t averages t + 1 tokens, so a signal only the first token carries arrives as 1/(t + 1): position leaks in. Kazemnejad et al. (2023) found such NoPE layers handled longer text better than RoPE on small tasks.

Llama 4 (2025): three RoPE layers attend inside 8,192-token chunks, then one NoPE layer attends to everything. Cohere's Command A: three RoPE sliding-window layers per global NoPE layer; SmolLM3: no RoPE every 4th layer. RoPE keeps local order sharp; NoPE never meets unseen angles; local layers cache few keys. Partial RoPE turns some numbers only: GPT-NeoX-20B, 25%.

## Worked example
8 positions, chunks of 4. Query at 5, RoPE layer: keys 4 and 5 (its chunk). NoPE layer: keys 0 to 5.
8 layers: RoPE, RoPE, RoPE, NoPE, RoPE, RoPE, RoPE, NoPE.
The NoPE position signal at positions 0 to 4: 1, 0.5, 0.333, 0.25, 0.2.
Cache at 1,000,000 tokens, 32 layers, per head: all global keeps 32,000,000 keys.
Mixed: 8 NoPE layers × 1,000,000 + 24 RoPE layers × 8,192 = 8,196,608 keys: 3.9 times fewer.
```python check
import tokens_positions as tp
assert [k for k in range(8) if tp.can_see(5, k, "rope", 4)] == [4, 5] and [k for k in range(8) if tp.can_see(5, k, "nope", 4)] == [0, 1, 2, 3, 4, 5]
assert tp.layer_plan(8) == ["rope", "rope", "rope", "nope", "rope", "rope", "rope", "nope"]
assert [round(x, 3) for x in tp.causal_average(5)] == [1.0, 0.5, 0.333, 0.25, 0.2]
assert tp.layer_plan(32).count("nope") == 8 and tp.LLAMA4_CHUNK == 8_192
assert 8 * 1_000_000 + 24 * 8_192 == tp.kv_entries(32, 1_000_000, 8_192) == 8_196_608 and round(32_000_000 / 8_196_608, 1) == 3.9
```

## The name
- **NoPE**: no positional encoding; order comes only from the causal mask.
- **iRoPE**: Meta's name: interleaved RoPE and NoPE layers.
- **chunked attention**: only inside your fixed block, unlike a sliding window.

## Try it
```python
import tokens_positions as tp
print("layers:", tp.layer_plan(8))
for kind in ("rope", "nope"):
    print(kind, "mask, chunks of 4:")
    lab.show(tp.mask(8, kind, 4))
print("NoPE position signal:", [round(x, 3) for x in tp.causal_average(6)])
q, k = [1.0, 0.5, -0.3, 0.8], [0.2, 1.0, 0.7, -0.4]
for pq, pk in [(3, 1), (103, 101), (3, 2)]:
    print("partial RoPE, (turned, unturned) score:", [round(s, 3) for s in tp.partial_rope_score(q, k, pq, pk, 1)])
# Change: every=2 in layer_plan and kv_entries. Predict the cache saving at 1,000,000 tokens.
```

## Break it
- Make every layer NoPE: what does the causal-mask signal 1/(t + 1) look like at positions 1,000 and 1,001, and why is local order then blurry?

## Exercises

### sliding-window
Command A's local layers use a sliding window rather than chunks. Write `window_can_see(q, k, w)`: True when the query at position `q` may attend to the key at `k` in a sliding window of `w` tokens (itself included), never the future.

```python
def window_can_see(q, k, w):
    ...
```
```python solution
def window_can_see(q, k, w):
    return k <= q and q - k < w
```
```python test
assert window_can_see(5, 5, 4) is True, "a token always sees itself"
assert [k for k in range(8) if window_can_see(5, k, 4)] == [2, 3, 4, 5], "the last 4 tokens"
assert not window_can_see(5, 6, 4), "never the future"
# Unlike a chunk, the window slides: position 4 still sees 3 earlier tokens.
assert [k for k in range(8) if window_can_see(4, k, 4)] == [1, 2, 3, 4]
assert [k for k in range(3) if window_can_see(2, k, 1)] == [2], "window of 1: only itself"
```
