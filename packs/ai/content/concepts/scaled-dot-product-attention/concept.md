+++
slug = "scaled-dot-product-attention"
tier = "core"
review = "checked"
code = ["scaled-dot-product-attention", "query-key-value"]

why = "This is how 'sat' finds out who sat: it scores the other words and blends what they carry."
key_points = ["Each token's query is scored against every key by dot product", "Softmax turns the scores into weights that sum to 1", "The output is the weighted average of the values"]

[pretest]
question = "Does attention pick the single best-matching word, or blend several?"
answer = "It blends all of them, weighted by how well they match."

[mistake]
wrong = "Attention weights are learned numbers, fixed once training ends."
right = "Only the query, key and value layers are learned. Weights are recomputed for each sentence: 'sat' gives 'cat' 0.67 here, something else elsewhere."

[paper]
title = "Attention Is All You Need"
authors = ["Ashish Vaswani", "Noam Shazeer", "Niki Parmar", "Jakob Uszkoreit", "Llion Jones", "Aidan N. Gomez", "Lukasz Kaiser", "Illia Polosukhin"]
venue = "Advances in Neural Information Processing Systems 30 (NeurIPS 2017)"
year = 2017
arxiv = "1706.03762"
doi = ""       # VERIFY: NeurIPS proceedings DOI not confirmed from a primary source.
url = ""

[viz]
primitive = "matrix"
[viz.params]
source = "snapshot:attention:0:0"
caption = "Real attention weights from a small trained model (rows = query position, columns = key position). Each row sums to 1; the empty upper half is the causal mask, next page."

[[cards]]
id = "why-divide-scores-d-k"
type = "why"
front = "Why divide the scores by √d_k before softmax?"
back = "Dot products grow with vector length; dividing stops softmax piling all weight on one token."

[[cards]]
id = "name-call-q-k-v"
type = "name"
front = "Why call q, k, v \"query\", \"key\" and \"value\"?"
back = "A database-lookup metaphor: what you want, what's indexed, what you get back."

[[cards]]
id = "picture-attention-map-key-last"
type = "picture"
front = "In this attention map, which key does the last row's query mostly attend to?"
back = "Whichever column is brightest in that row — usually a recent or self position."
[cards.viz]
primitive = "matrix"
[cards.viz.params]
source = "snapshot:attention:0:0"

[[explainers]]
title = "Attention in transformers, step-by-step | Deep Learning Chapter 6"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=eMlx5fFNoYc"
kind = "video"
note = "'Fluffy blue creature' example: adjectives' keys answer nouns' queries, animated grid of weights."

[[explainers]]
title = "The Illustrated Transformer (Self-Attention in Detail)"
by = "Jay Alammar"
url = "https://jalammar.github.io/illustrated-transformer/#self-attention-in-detail"
kind = "article"
note = "Classic step diagrams: query, key, value vectors, score, divide by 8, softmax, weighted sum."

[[explainers]]
title = "Let's build GPT: from scratch, in code, spelled out. (\"scaled\" self-attention)"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=kCc8FmEb1nY&t=4616s"
kind = "video"
note = "Shows numerically how unscaled scores make softmax nearly one-hot, motivating the √d_k."
+++

## In one sentence
Each token compares its query to every key, turns the scores into weights with softmax, and outputs a weighted average of the values.

## Picture it
A library lookup: your query is checked against every book's index card (key), and you get back a blend of their contents (values). Breaks down where: a library hands you one best match; attention blends them all.

## How it works
$$\mathrm{Attention}(Q,K,V)=\mathrm{softmax}\!\left(\frac{QK^\top}{\sqrt{d_k}}\right)V$$
In words: three linear layers turn each token's vector into a query (what it looks for), a key (what it can be found by) and a value (what it hands over). Stack them as rows of `Q`, `K`, `V`. `QKᵀ` dots every query with every key in one matrix multiply. Softmax turns each row into weights summing to 1; times `V` gives each token a weighted average of the values. Dividing by `√d_k` (`d_k`: key length) matters: longer vectors give bigger dot products, and unscaled scores like `[0, 8]` softmax to `≈ [0.0003, 0.9997]`, so a token hears only one other. With `d_k = 64`, `÷ 8` gives `[0, 1]` → `[0.27, 0.73]`: still a blend.

## Worked example
"sat" asks "who did this?" Its query `q = [1, 0]`; to keep it small, it looks at just two words.
Keys: "the" `[0, 1]`, "cat" `[1, 0]`. Values: "the" `[0, 3]`, "cat" `[3, 0]`. (d_k = 2)
Scores `q · k`: the 1·0 + 0·1 = 0, cat 1·1 + 0·0 = 1 → ÷√2 (≈ 1.41) → `[0, 0.71]`
Softmax: e⁰ = 1, e^0.71 ≈ 2.03, sum 3.03 → weights `≈ [0.33, 0.67]`
Output `≈ 0.33·[0, 3] + 0.67·[3, 0] ≈ [2.01, 0.99]`: mostly what "cat" offers.
```python check
import math
q = [1, 0]
keys, vals = [[0, 1], [1, 0]], [[0, 3], [3, 0]]
s = [sum(a * b for a, b in zip(q, k)) / math.sqrt(2) for k in keys]
e = [math.exp(v) for v in s]
w = [v / sum(e) for v in e]
out = [w[0] * vals[0][i] + w[1] * vals[1][i] for i in range(2)]
assert [round(v, 2) for v in s] == [0, 0.71]
assert round(sum(e), 2) == 3.03 and round(e[1], 2) == 2.03
assert abs(w[1] - 0.67) < 0.01
assert abs(out[0] - 2.01) < 0.02 and abs(out[1] - 0.99) < 0.02
sm = lambda z: [math.exp(v) / sum(math.exp(u) for u in z) for v in z]
assert [round(v, 4) for v in sm([0, 8])] == [0.0003, 0.9997]
assert [round(v, 2) for v in sm([0, 8 / math.sqrt(64)])] == [0.27, 0.73]
```

## The name
- **attention**: just a weighted average of values, no awareness involved.
- **query / key / value**: borrowed from database lookups: what you want, what's indexed, what you get back.

## Try it
```python
q = torch.tensor([[1.0, 0.0], [0.0, 1.0]])
k = torch.tensor([[1.0, 0.0], [0.0, 1.0]])
v = torch.tensor([[3.0, 0.0], [0.0, 3.0]])
scores = q @ k.T / (2 ** 0.5)
att = torch.softmax(scores, dim=-1)
print("weights:\n", att)
print("output:\n", att @ v)
```

## Break it
- Multiply `q` by 10 before scoring, and predict first: does nearly all the weight land on one key?
