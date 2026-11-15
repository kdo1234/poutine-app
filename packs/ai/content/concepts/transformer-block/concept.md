+++
slug = "transformer-block"
tier = "core"
review = "checked"
code = ["transformer-block"]

why = "A GPT is this one block repeated; understanding it once means understanding the whole stack."
key_points = ["Each block normalizes, runs attention, and adds the result to x", "Then it normalizes again, runs the MLP, and adds again", "Shape in equals shape out, so blocks stack"]

[pretest]
question = "Inside one block, which runs first: attention or the MLP?"
answer = "Attention first; the MLP then reads the updated x."

[mistake]
wrong = "LayerNorm normalizes the residual stream, so x stays at mean 0 and spread 1 between blocks."
right = "It normalizes only the copy fed into attention or the MLP. The stream x itself is never normalized and can keep growing."

[paper]
title = "Language Models are Unsupervised Multitask Learners"
authors = ["Alec Radford", "Jeffrey Wu", "Rewon Child", "David Luan", "Dario Amodei", "Ilya Sutskever"]
venue = "OpenAI (technical report)"
year = 2019
arxiv = ""       # released as an OpenAI technical report; not posted to arXiv (confirmed via arXiv API search)
doi = ""
url = "https://cdn.openai.com/better-language-models/language_models_are_unsupervised_multitask_learners.pdf"

[viz]
primitive = "graph"
[viz.params]
nodes = [
  { id = "x0", label = "x" },
  { id = "s1", label = "x, unchanged" },
  { id = "attn", label = "attn(ln_1(x))" },
  { id = "x1", label = "x + attn" },
  { id = "s2", label = "x, unchanged" },
  { id = "mlp", label = "mlp(ln_2(x))" },
  { id = "x2", label = "x + mlp" },
]
edges = [
  { from = "x0", to = "s1", op = "skip" },
  { from = "x0", to = "attn", op = "ln_1" },
  { from = "s1", to = "x1", op = "+" },
  { from = "attn", to = "x1", op = "+" },
  { from = "x1", to = "s2", op = "skip" },
  { from = "x1", to = "mlp", op = "ln_2" },
  { from = "s2", to = "x2", op = "+" },
  { from = "mlp", to = "x2", op = "+" },
]
stepper = "forward"

[[cards]]
id = "name-pre-ln-refer"
type = "name"
front = "What does \"pre-LN\" refer to?"
back = "LayerNorm runs before each sub-layer reads x, not after the add."

[[cards]]
id = "order-runs-first-inside-block"
type = "order"
front = "Which runs first inside one block: the attention update or the MLP update?"
back = "Attention first — the MLP's LayerNorm reads x after attention already changed it."
items = ["x = x + attn(ln_1(x))", "x = x + mlp(ln_2(x))"]

[[cards]]
id = "shape-x-enters-block-b"
type = "shape"
front = "x enters a block as (B, T, C). What shape does it leave as?"
back = "(B, T, C) — unchanged, so blocks stack identically."

[[explainers]]
title = "LLM Visualization"
by = "Brendan Bycroft"
url = "https://bbycroft.net/llm"
kind = "interactive"
note = "3D walk-through of a real nano-GPT: every block's LayerNorm, attention, MLP and residual adds, step by step."

[[explainers]]
title = "Transformer Explainer: LLM Transformer Model Visually Explained"
by = "Polo Club of Data Science, Georgia Tech"
url = "https://poloclub.github.io/transformer-explainer/"
kind = "interactive"
note = "Expand a GPT-2 block live to see attention and MLP with LayerNorm and residuals around them."

[[explainers]]
title = "The Illustrated GPT-2 (A Journey Up the Stack)"
by = "Jay Alammar"
url = "https://jalammar.github.io/illustrated-gpt2/#a-journey-up-the-stack"
kind = "article"
note = "Simple picture of one token vector passing through block after block, same shape each time."
+++

## In one sentence
One block makes two edits to the residual stream: attention, then the MLP, each reading a normalized copy and adding its result back.

## Picture it
A meeting where tokens compare notes (attention), then quiet desk work where each digests alone (the MLP); both edits are added to a shared notebook. Breaks down where: a GPT holds many such rounds in a row, each block with its own learned numbers.

## How it works
A block wraps two sub-layers in one pattern: normalize a copy of x (`ln_1` and `ln_2` are its two LayerNorms), run the sub-layer on that copy, and add the result onto the original, un-normalized x. Order matters: the MLP line reads x *after* attention already changed it. Normalizing before each sub-layer is called pre-LN. Shape in equals shape out, `(B, T, C)`, so `n_layer` blocks (the number of transformer blocks) can stack back to back.

```python
x = x + self.attn(self.ln_1(x))
x = x + self.mlp(self.ln_2(x))
```

## Worked example
Swap every part for the identity (it returns its input unchanged). Start with x = [1, 2, 3].
Attention line: x + x = [1, 2, 3] + [1, 2, 3] = [2, 4, 6].
MLP line reads the new x: [2, 4, 6] + [2, 4, 6] = [4, 8, 12].
```python check
x = torch.tensor([1.0, 2.0, 3.0])
h = x + x
y = h + h
assert torch.equal(h, torch.tensor([2.0, 4.0, 6.0]))
assert torch.equal(y, torch.tensor([4.0, 8.0, 12.0]))
```

## The name
- **layer**: loosely one block ("a 12-layer model"); strictly any sub-module (Linear, LayerNorm) — a block holds several.
- **pre-LN**: LayerNorm runs *before* each sub-layer reads x, not after the result is added back.

## Try it
```python
import gpt2_reference as ref
C = 8
ln1, ln2 = ref.LayerNorm(C), ref.LayerNorm(C)
attn, mlp = nn.Linear(C, C), nn.Linear(C, C)
x = torch.randn(1, 3, C)
h = x + attn(ln1(x))
y = h + mlp(ln2(h))
print("shape in == shape out:", tuple(x.shape), "->", tuple(y.shape))
wrong = x + mlp(ln2(x)) + attn(ln1(x))   # both read the ORIGINAL x
print("order matters:", not torch.allclose(y, wrong, atol=1e-6))
```

## Break it
- Swap the two lines' order (MLP before attention) — does the result change, and why does order matter here?
- Replace both LayerNorms with the identity — predict what happens to the size of x after many blocks.

## Exercises
### transformer-block-forward
Compose one transformer block's forward pass: two residual sub-layers, each preceded by its own normalization step.

```python
def transformer_block_forward(x, ln_1, attn, ln_2, mlp):
    ...  # your code: apply both residual sub-layers, in order
```
```python solution
def transformer_block_forward(x, ln_1, attn, ln_2, mlp):
    h = x + attn(ln_1(x))
    return h + mlp(ln_2(h))
```
```python test
x = torch.tensor([1.0, 2.0, 3.0])

# Identity stand-ins: ln_1 = ln_2 = identity, attn = mlp = identity.
# h = x + x = 2x; y = h + h = 4x.
identity = lambda t: t
out = transformer_block_forward(x, identity, identity, identity, identity)
assert torch.allclose(out, 4 * x)

# Edge case: sub-layers that contribute nothing (output all zeros) leave x
# completely unchanged -- the block reduces to the identity.
zero = lambda t: t * 0
out_zero = transformer_block_forward(x, identity, zero, identity, zero)
assert torch.allclose(out_zero, x)

# Shape is preserved for a full (B, T, C) tensor.
batch = torch.randn(2, 3, 4)
out_batch = transformer_block_forward(batch, identity, identity, identity, identity)
assert out_batch.shape == (2, 3, 4)
```
