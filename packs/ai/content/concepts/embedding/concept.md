+++
slug = "embedding"
tier = "core"
review = "checked"
code = ["embedding"]

why = "An id like 1 for 'cat' means nothing by itself; the embedding gives it a learned vector."
key_points = ["The embedding table has one learned row per vocabulary entry", "Looking up id i returns row i, with no multiplication", "Training moves similar tokens' vectors closer together"]

[pretest]
question = "Is looking up a token's vector a calculation, or just reading a row?"
answer = "Just reading a row: row i of the table."

[mistake]
wrong = "A token's vector is worked out from its letters, so 'cat' and 'cats' start out alike."
right = "It's just a row of a table, random at first; 'cat' and 'cats' end up close only if training pushes their rows together."

[paper]
title = "A Neural Probabilistic Language Model"
authors = ["Yoshua Bengio", "Réjean Ducharme", "Pascal Vincent", "Christian Jauvin"]
venue = "Journal of Machine Learning Research (JMLR), vol. 3"
year = 2003
arxiv = ""
doi = ""
url = "https://www.jmlr.org/papers/v3/bengio03a.html"

[viz]
bespoke = "token-map"
[viz.params]
trained = true

[[cards]]
id = "name-call-embedding-instead-just"
type = "name"
front = "Why call it an \"embedding\" instead of just a \"lookup table\"?"
back = "It places a bare id into a space where distance means similarity."

[[cards]]
id = "shape-embedding-table-wte-has"
type = "shape"
front = "The embedding table `wte` has shape `(V, C)`. Looking up a `(B, T)` batch of ids returns what shape?"
back = "`(B, T, C)` — one length-`C` vector per id, same `B` and `T` as the input."

[[cards]]
id = "predict-appears-twice-cat-sat"
type = "predict"
front = "\"The\" appears twice in \"the cat sat on the\". Same vector both times, or different?"
back = "Same: both are id 0, so both read row 0."

[[explainers]]
title = "Transformers, the tech behind LLMs | Deep Learning Chapter 5 (Word embeddings)"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=wjZofJX0v4M&t=747s"
kind = "video"
note = "Embedding matrix animated; directions carry meaning (woman − man ≈ queen − king), dot product as similarity."

[[explainers]]
title = "The Illustrated Word2vec"
by = "Jay Alammar"
url = "https://jalammar.github.io/illustrated-word2vec/"
kind = "article"
note = "Colour-coded vector strips make 'similar words have similar numbers' visible, before any maths."

[[explainers]]
title = "Embedding projector - visualization of high-dimensional data"
by = "TensorFlow (Google)"
url = "https://projector.tensorflow.org/"
kind = "interactive"
note = "Explore real word vectors in 3D; click a word to see its nearest neighbours."
+++

## In one sentence
An embedding is a lookup table: row `i` holds the learned vector for token id `i`, so each token enters the model as numbers.

## Picture it
A paint swatch book: look up swatch 1 ("cat") and read its mix, like `[0.2, −0.5, 0.9]`. Similar colours have similar mixes. Breaks down where: nobody designs these mixes; they start random, training shapes them, and no single number means "red".

## How it works
The table is one `(V, C)` tensor: `V` rows, one per vocabulary entry, and `C` numbers per row (C for "channels"). GPT-2's code calls it `wte` (word token embedding).

Row `i` is the vector for id `i` — no multiplication, just indexing. It's called an "embedding" because it places a bare id, which has no near or far, among vectors where similar numbers can mean similar tokens. The table is a parameter: random at first, nudged by training so alike tokens end up close. Differences carry meaning too: in trained word vectors, king − man + woman (entry by entry) lands near queen.

## Worked example
Toy vocabulary: the, cat, sat, on, mat, "." → `V = 6` rows. Pick `C = 3` numbers per row.
So `wte` is `(6, 3)`. "cat" is id 1, so its vector is row 1, say `[0.2, −0.5, 0.9]`.
"the cat sat" = ids `[0, 1, 2]` → rows 0, 1, 2: a `(3, 3)` block (3 tokens × 3 numbers).
```python check
V, C = 6, 3
table = [[0.0] * C for _ in range(V)]
table[1] = [0.2, -0.5, 0.9]
assert table[1] == [0.2, -0.5, 0.9]
block = [table[i] for i in [0, 1, 2]]
assert (len(block), len(block[0])) == (3, 3)
```

## The name
- **embedding**: strictly the id → vector table; loosely, any vector representing something ("sentence embeddings").
- **wte**: word token embedding — "word" survives from when a row meant one whole word.

## Try it
```python
import torch.nn as nn

table = nn.Embedding(8, 4)
ids = torch.tensor([5, 2, 5])
vecs = table(ids)
print("table shape:", tuple(table.weight.shape), "-> lookup:", tuple(vecs.shape))
print("same id -> same vector:", torch.allclose(vecs[0], vecs[2]))
# Change: nn.Embedding(8, 2). Predict the lookup shape before running.
```

## Break it
- Look up an id past the table's size, like `table(torch.tensor([8]))` on an 8-row table — what breaks, and why?
