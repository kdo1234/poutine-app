+++
slug = "position-embedding"
tier = "core"
review = "checked"
code = ["position-embedding"]

why = "Without it, 'cat sat' and 'sat cat' would look identical to the model."
key_points = ["Token vectors alone carry no word order", "A second table gives each position its own learned vector", "The input is token vector plus position vector"]

[pretest]
question = "Does the token vector for 'cat' change depending on where 'cat' appears?"
answer = "No; a separate position vector is added to mark where."

[mistake]
wrong = "Position is given to the model as one extra number, like 1 for 'cat' in 'the cat'."
right = "It's a whole learned vector, as wide as the token vector, and it's added in: 'cat' at position 1 gets row 1 of wpe added."

[paper]
title = "Convolutional Sequence to Sequence Learning"
authors = ["Jonas Gehring", "Michael Auli", "David Grangier", "Denis Yarats", "Yann N. Dauphin"]
venue = "arXiv"
year = 2017
arxiv = "1705.03122"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
source = "snapshot:positions"
diverging = true
caption = "Cosine similarity between the learned position vectors wpe[0..31]. Nearby positions look alike; far-apart ones don't."

[[cards]]
id = "why-gpt-2-need-position"
type = "why"
front = "Why does GPT-2 need a position embedding at all?"
back = "Token vectors carry no order — \"cat sat\" and \"sat cat\" would look identical."

[[cards]]
id = "shape-wpe-block-size-c"
type = "shape"
front = "`wpe` is `(block_size, C)`. For a sequence of length `T`, what shape is `pos_emb = wpe(pos)`?"
back = "`(T, C)` — no batch axis, since every sequence uses the same positions."

[[cards]]
id = "order-order-gpt-2-s"
type = "order"
front = "In what order are GPT-2's input vectors built?"
items = ["pos = arange(T)", "pos_emb = wpe(pos)", "tok_emb = wte(idx)", "x = tok_emb + pos_emb"]
back = "`pos = arange(T)` → `pos_emb = wpe(pos)` → `tok_emb = wte(idx)` → `x = tok_emb + pos_emb`."

[[explainers]]
title = "The Illustrated GPT-2 (Input Encoding)"
by = "Jay Alammar"
url = "https://jalammar.github.io/illustrated-gpt2/#input-encoding"
kind = "article"
note = "Shows GPT-2's token and position tables as matrices and the per-position vector being added."

[[explainers]]
title = "Let's build GPT: from scratch, in code, spelled out. (positional encoding)"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=kCc8FmEb1nY&t=3618s"
kind = "video"
note = "Adds a learned position table in two lines and explains why attention alone ignores order."

[[explainers]]
title = "You could have designed state of the art positional encoding"
by = "Christopher Fleetwood (Hugging Face)"
url = "https://huggingface.co/blog/designing-positional-encoding"
kind = "article"
note = "Builds from naive integer positions to sinusoids to RoPE, showing why each earlier idea fails."
+++

## In one sentence
A second lookup table, `wpe`, gives each sequence position its own learned vector, added onto that position's token vector so word order isn't lost.

## Picture it
Like a seat number: whoever sits in seat 1 gets the same "seat 1" mark, whatever sentence they came from. Breaks down where: the mark is a learned list of numbers added in, not a label, and only `block_size` seats exist.

## How it works
```python
wte = nn.Embedding(vocab_size, n_embd)  # row i = vector for token id i
wpe = nn.Embedding(block_size, n_embd)  # row t = vector for position t
pos = torch.arange(T)                   # positions 0, 1, ..., T-1
x = wte(idx) + wpe(pos)                 # (B, T, C) + (T, C)
```
`n_embd` (embedding width) is `C`, the numbers per row; `idx` (index) holds the `(B, T)` token ids. The token vector says only *which* token: "cat" gets the same vector first or last. Why not just add the number `t`? Position 900 would add 900, drowning the token's small numbers. So `wpe` is a second table, looked up by position: row `t` is a small learned vector meaning "position `t`", nudged by training. The same `(T, C)` position rows are added to all `B` sequences; that sum carries word order.

## Worked example
`wpe = [[1,0],[0,1]]` (2 positions, 2 numbers each); "cat" always has token vector `[2,2]`.
- "cat sat", position 0: `x = [2,2] + [1,0] = [3,2]`
- "the cat", position 1: `x = [2,2] + [0,1] = [2,3]`

Same token, different position → different sum.
```python check
wpe = [[1, 0], [0, 1]]
tok = [2, 2]
x0 = [tok[i] + wpe[0][i] for i in range(2)]
x1 = [tok[i] + wpe[1][i] for i in range(2)]
assert x0 == [3, 2]
assert x1 == [2, 3]
assert x0 != x1
```

## The name
- **wpe**: "word position embedding" — GPT-2's second lookup table, sibling of `wte` (word token embedding), indexed by position instead of token id.
- **positional encoding**: same idea; GPT-2 learns its table, while the 2017 Transformer paper used fixed wave patterns.

## Try it
```python
wpe = nn.Embedding(4, 2)                     # 4 positions, C=2
tok_emb = torch.tensor([2.0, 2.0])           # pretend "cat" always looks like this
for pos in (0, 1, 2):
    x = tok_emb + wpe(torch.tensor(pos))
    print(f"position {pos}: x = {x.tolist()}")
```

## Break it
- Look up `wpe(torch.tensor(0))` for every position instead of the real one — every sum collapses to the same vector, and order information is gone.
