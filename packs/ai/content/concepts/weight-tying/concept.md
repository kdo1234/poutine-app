+++
slug = "weight-tying"
review = "draft"
name = "The token embedding table (`wte`, which turns a token id into a vector) and the unembedding matrix (`lm_head`, which turns a hidden vector into per-vocabulary logits) are made to literally share one (V, C) tensor — \"tied\" together like two ends of the same rope, not just initialized to equal values. Update one and the other changes too, because they're the same object in memory."
code = ["weight-tying"]

[paper]
title = "Using the Output Embedding to Improve Language Models"
authors = ["Ofir Press", "Lior Wolf"]
venue = "arXiv"
year = 2016
arxiv = "1608.05859"
doi = "10.18653/v1/e17-2025"
url = "https://aclanthology.org/E17-2025/"

[viz]
primitive = "matrix"
[viz.params]
source = "model:embedding"
diverging = true
caption = "wte and lm_head share this exact (V, C) matrix -- the same table used to embed a token id in and to score every candidate token out."

[[cards]]
type = "fact"
front = "Who proposed tying the input embedding and output (unembedding) weights in a language model, and when?"
back = "Ofir Press and Lior Wolf, 2016 (\"Using the Output Embedding to Improve Language Models\", arXiv 1608.05859)."

[[cards]]
type = "name"
front = "Why \"tying\" rather than just \"reusing\" or \"sharing\" the weights?"
back = "It's not a copy and not merely initialized the same: `self.wte.weight = self.lm_head.weight` makes both names point at the exact same tensor object, so a gradient update to one moves the other too -- like tying two ends of one rope, not two separate ropes cut to the same length."

[[cards]]
type = "shape"
front = "`wte.weight` is (V, C); `lm_head.weight` is (V, C). After tying, how many independent parameters does the pair contribute -- 2 * V * C, or V * C?"
back = "V * C. Tying doesn't change either tensor's shape -- it makes both names refer to the SAME (V, C) tensor, so there is only one matrix's worth of parameters, not two."

[[cards]]
type = "order"
front = "Put in order: token id -> row of the SAME (V, C) table (`wte` lookup) -> ... -> final hidden state -> row of the SAME (V, C) table again (`lm_head`, as a dot product) -> logits."
back = "The table is read twice in one forward pass, at opposite ends of the model: once to look up a row by id (input), once to dot every row against the final hidden state (output) -- exactly the same (V, C) tensor both times."

[[cards]]
type = "code"
front = "Build an embedding table and a bias-free linear layer, then tie the linear layer's weight to the embedding's."
exercise = "tie-weights"
back = "Assign `linear.weight = embedding.weight` after constructing both -- attribute assignment, not a copy, so they stay the same tensor for the rest of training."
+++

## Explain

You've now met both ends of GPT-2's vocabulary-sized matrices: `wte`, the `(V, C)` table that turns a token id into a vector on the way *in*, and `lm_head.weight`, the `(V, C)` matrix from the previous concept that turns a hidden vector into `V` logits on the way *out*. They're the same shape by coincidence of the architecture — but GPT-2 goes further and makes them the *same tensor*.

In code, this is one line: `self.wte.weight = self.lm_head.weight`. After that assignment, both names refer to the identical object in memory. There is no separate "input matrix" and "output matrix" anymore — there is one `(V, C)` matrix doing double duty, and updating it during training updates both roles at once.

Why would sharing help? Recall from the previous concept that a logit for candidate token `i` is the dot product between the final hidden state and row `i` of `lm_head.weight`. If that row is *also* token `i`'s own input embedding, then "does the model currently favor token `i`?" becomes "how well does the current hidden state align with token `i`'s own learned direction?" — the same vector used to represent a token going in is reused to recognize that token coming out. Press and Wolf found this halves the model's largest pair of weight matrices and, in their experiments, matched or improved language-model quality — fewer independent parameters to learn, not just a smaller model.

It also matters for scale: `V * C` is often one of the biggest single blocks of parameters in the whole model (you'll compute exactly how big, for this app's bundled model, in the next concept). Tying removes one full copy of it for free.

## Math

**Without tying**, the embedding and unembedding would be two independent `(V, C)` matrices: `wte.weight` and `lm_head.weight`, contributing

$$2 \cdot V \cdot C$$

parameters between them.

**With tying**, `self.wte.weight = self.lm_head.weight` makes them one object, contributing

$$V \cdot C$$

— exactly half as many parameters for this pair, a saving of $V \cdot C$. For example, with $V = 512$, $C = 128$ (this app's bundled tiny model), that's $512 \times 128 = 65{,}536$ parameters saved by never storing a second copy.

**Shapes are unaffected.** Tying is a statement about *identity*, not shape: `wte.weight` and `lm_head.weight` both have shape `(V, C)` whether or not they're tied. What changes is that after tying, a gradient step through either the embedding lookup or the `lm_head` projection updates the one shared tensor — both computations read from (and both backward passes write to) the same $(V, C)$ matrix.

## Try it

```python
import gpt2_reference as ref, os
cfg = ref.GPTConfig(); model = ref.GPT(cfg); ref.load_weights(model, os.path.join(MODEL_DIR, "tiny-gpt2.npz")); model.eval()
print("same tensor object, not just equal values:", model.wte.weight is model.lm_head.weight)
before = model.lm_head.weight[5, :3].tolist()
with torch.no_grad():
    model.wte.weight[5] += 1.0  # mutate the INPUT embedding table
print("wte row 5 after mutation:     ", model.wte.weight[5, :3].tolist())
print("lm_head row 5 moved too:      ", model.lm_head.weight[5, :3].tolist())
print("lm_head row 5 before mutation:", before)
V, C = cfg.vocab_size, cfg.n_embd
print(f"parameters saved by tying: V*C = {V}*{C} = {V * C:,}")
```

## Exercises

### tie-weights
Build a small embedding table and a bias-free linear layer with matching shapes, then tie the linear layer's weight to the embedding's, the same way GPT-2 ties `wte` and `lm_head`.

```python
import torch.nn as nn

def build_tied(vocab_size, n_embd):
    ...  # build an nn.Embedding and an nn.Linear(bias=False), tie their weights,
         # return (embedding, linear)
```
```python solution
import torch.nn as nn

def build_tied(vocab_size, n_embd):
    embedding = nn.Embedding(vocab_size, n_embd)
    linear = nn.Linear(n_embd, vocab_size, bias=False)
    linear.weight = embedding.weight
    return embedding, linear
```
```python test
import torch.nn as nn

torch.manual_seed(0)
embedding, linear = build_tied(vocab_size=6, n_embd=4)

# It's the SAME tensor, not a copy: mutating one must move the other.
assert linear.weight is embedding.weight
with torch.no_grad():
    embedding.weight[2] += 100.0
assert torch.allclose(linear.weight[2], embedding.weight[2])

# Edge case: a vocab of size 1 still ties correctly.
e2, l2 = build_tied(vocab_size=1, n_embd=3)
assert l2.weight.shape == (1, 3)
assert l2.weight is e2.weight
```
