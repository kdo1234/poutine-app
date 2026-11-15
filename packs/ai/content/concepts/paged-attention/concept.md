+++
slug = "paged-attention"
tier = "core"
review = "checked"
code = ["paged-attention"]

why = "Wasted cache memory limits how many chats a server runs at once; paging it serves 2 to 4 times more."
key_points = ["Split the KV cache into small fixed-size blocks", "A block table lists each reply's blocks in order", "Waste only in each last block; shared prompts stored once"]

[pretest]
question = "Servers reserved room for each reply's longest possible KV cache. Most replies end early. How much memory sat unused?"
answer = "Most of it: 60 to 80% in earlier systems."

[mistake]
wrong = "PagedAttention compresses the KV cache, like latent attention or quantization does."
right = "It stores exactly the same keys and values; it just stops reserving memory that no token ever uses."

[paper]
title = "Efficient Memory Management for Large Language Model Serving with PagedAttention"
authors = ["Woosuk Kwon", "Zhuohan Li", "Siyuan Zhuang", "Ying Sheng", "Lianmin Zheng", "Cody Hao Yu", "Joseph E. Gonzalez", "Hao Zhang", "Ion Stoica"]
venue = "SOSP 2023"
year = 2023
arxiv = "2309.06180"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[1, 1, 1, 1], [2, 2, 2, 2], [1, 1, 0, 0], [2, 2, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]
rowLabels = ["block 0", "block 1", "block 2", "block 3", "block 4", "block 5"]
colLabels = ["slot 0", "slot 1", "slot 2", "slot 3"]
caption = "Memory as 6 blocks of 4 slots: 1 = reply A, 2 = reply B, 0 = free. A's block table is [0, 2], B's is [1, 3]."

[[cards]]
id = "predict-blocks-hold-4-tokens"
type = "predict"
front = "Blocks hold 4 tokens. A reply has 6 tokens. How many slots does it waste?"
back = "2: one full block, plus a second block half filled."

[[cards]]
id = "shape-key-pool-holds-n"
type = "shape"
front = "The key pool holds N blocks of 16 slots, each key of size d. What shape is it?"
back = "(N, 16, d)"

[[cards]]
id = "name-called-paged-attention"
type = "name"
front = "Why is it called *paged* attention?"
back = "The KV cache is split into fixed-size pages, as an operating system splits memory."

[[explainers]]
title = "vLLM: Easy, Fast, and Cheap LLM Serving with PagedAttention"
by = "vLLM team (Kwon, Li, Zhuang, Sheng, Zheng, Yu, Gonzalez, Zhang, Stoica)"
url = "https://vllm.ai/blog/2023-06-20-vllm"
kind = "article"
note = "The authors' launch post: animations of blocks filling, block tables, and shared prompts."

[[explainers]]
title = "Fast LLM Serving with vLLM and PagedAttention"
by = "Anyscale (the vLLM team's talk)"
url = "https://www.youtube.com/watch?v=5ZlavKF_98U"
kind = "video"
note = "The vLLM team explains why KV-cache memory goes to waste and how paging fixes it."
+++

## In one sentence
PagedAttention stores each reply's KV cache in small fixed-size blocks anywhere in memory, listed in a block table, so almost none is wasted.


## Picture it
A library shelving a book's chapters wherever there's room, with a card listing where each one is, instead of one long reserved shelf per book. Breaks down where: following the card takes time.


## How it works
Servers used to reserve room for each reply's longest possible KV cache, in one stretch. Most replies end early: 60–80% of it sat unused.

PagedAttention (Kwon et al. 2023) splits the cache into blocks of 16 tokens, for example, like an operating system's memory pages. A reply takes any free block when its last one fills; its block table lists them in order, and attention reads through it. Only each reply's last block has empty slots: under 4% waste. Replies to one prompt share its blocks, copying one only to write into it. So continuous batching fits more replies.


## Worked example
Blocks of 4 slots. A reply that reserves 16 slots but ends at 6 tokens wastes 10.
Paged: its 6 tokens fill one block (4) and half of a second (2): 8 slots, 2 wasted.
Its block table might read [0, 2]: tokens 1–4 in block 0, tokens 5–6 in block 2, while another reply holds block 1.
Two replies to one 8-token prompt point at the same 2 blocks: 8 slots stored once, not twice.

```python check
import serving as sv
assert sv.reserved_waste([6], 16) == 10 and sv.paged_waste([6], 4) == 2 and 4 + 2 == 6
cache = sv.PagedKVCache(n_blocks=6, block_size=4, d=1)
for t in range(6):
    cache.append("A", torch.tensor([float(t)]), torch.tensor([0.0]))
    cache.append("B", torch.tensor([float(t)]), torch.tensor([0.0]))
assert cache.tables["A"] == [0, 2] and cache.tables["B"] == [1, 3]
p = sv.PagedKVCache(n_blocks=4, block_size=4, d=1)
for t in range(8):
    p.append("prompt", torch.tensor([float(t)]), torch.tensor([0.0]))
p.fork("prompt", "reply 2")
assert p.tables["reply 2"] == p.tables["prompt"] == [0, 1] and p.free == [2, 3]
```

## The name
- **page / block**: a fixed-size chunk of memory, named after how operating systems manage it.
- **block table**: which memory block holds each part of a reply.


## Try it
```python
import serving as sv
cache = sv.PagedKVCache(n_blocks=6, block_size=4, d=2)
for t in range(6):                                   # two replies grow side by side
    cache.append("A", torch.tensor([float(t), 0.0]), torch.tensor([0.0, float(t)]))
    cache.append("B", torch.tensor([float(t), 1.0]), torch.tensor([1.0, float(t)]))
print("block tables:", cache.tables, " free blocks:", cache.free)
print("A's keys, in order:", cache.gather("A")[0].tolist())
print("slots wasted, reserve 16 vs paged:", sv.reserved_waste([6, 6], 16), sv.paged_waste([6, 6], 4))
# Change: block_size=2. Predict the block tables and the waste.
```

## Break it
- Make `_take` hand out the last free block instead of the first. Does attention's output change, and why not?
- In `append`, skip the copy step for shared blocks. Fork a reply, append to it, and predict what the parent's keys look like.
