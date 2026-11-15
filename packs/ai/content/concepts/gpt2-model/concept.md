+++
slug = "gpt2-model"
tier = "core"
review = "checked"
code = ["gpt2-model", "nn-module", "state-dict"]

why = "Every piece so far clicks together here into the full model that maps token ids to next-word scores."
key_points = ["Embed token ids and positions, then run the stack of blocks", "Normalize once more, then project to one logit per vocabulary entry", "A few hyperparameters, like layers and width, set the model's size"]

[pretest]
question = "Through the whole stack of blocks, where does the tensor's shape first change?"
answer = "Only at the very end, when logits are produced."

[mistake]
wrong = "The 12 blocks are one block reused 12 times."
right = "Same wiring, separate weights: each of GPT-2 small's 12 blocks learns its own numbers, so each can make a different edit."

[paper]
title = "Language Models are Unsupervised Multitask Learners"
authors = ["Alec Radford", "Jeffrey Wu", "Rewon Child", "David Luan", "Dario Amodei", "Ilya Sutskever"]
venue = "OpenAI (technical report)"
year = 2019
arxiv = ""     # released as an OpenAI report/blog post; not posted to arXiv (confirmed via arXiv API search)
doi = ""
url = "https://cdn.openai.com/better-language-models/language_models_are_unsupervised_multitask_learners.pdf"

[viz]
primitive = "shape"
[viz.params]
[[viz.params.tensors]]
name = "idx (token ids)"
shape = ["B", "T"]
dims = ["B", "T"]
[[viz.params.tensors]]
name = "x (after wte + wpe)"
shape = ["B", "T", "C"]
dims = ["B", "T", "C"]
[[viz.params.tensors]]
name = "x (after n_layer blocks + ln_f)"
shape = ["B", "T", "C"]
dims = ["B", "T", "C"]
[[viz.params.tensors]]
name = "logits"
shape = ["B", "T", "V"]
dims = ["B", "T", "V"]

[[cards]]
id = "name-each-letter-gpt-mean"
type = "name"
front = "What does each letter of \"GPT\" mean, and the \"2\"?"
back = "Generative, Pre-trained, Transformer; \"2\" is just OpenAI's second version."

[[cards]]
id = "order-put-gpt-s-forward"
type = "order"
front = "Put GPT's forward pass in order: blocks · lm_head · embeddings · final norm · token ids?"
back = "ids -> embed -> n_layer blocks -> final norm -> lm_head -> logits."
items = ["token ids", "token + position embedding", "n_layer transformer blocks", "final LayerNorm (ln_f)", "lm_head"]

[[cards]]
id = "shape-x-keeps-shape-b"
type = "shape"
front = "x keeps shape (B, T, C) through every block. Where does the shape first change?"
back = "Only at the very last step, lm_head: (B, T, C) -> (B, T, V)."

[[explainers]]
title = "Let's reproduce GPT-2 (124M) (implementing the GPT-2 nn.Module)"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=l8pRSuU81PU&t=827s"
kind = "video"
note = "Writes the GPT-2 class line by line and loads OpenAI's real weights to check it."

[[explainers]]
title = "nanoGPT model.py"
by = "Andrej Karpathy"
url = "https://github.com/karpathy/nanoGPT/blob/master/model.py"
kind = "code"
note = "About 300 readable lines: the complete GPT-2 model this page describes."

[[explainers]]
title = "LLM Visualization"
by = "Brendan Bycroft"
url = "https://bbycroft.net/llm"
kind = "interactive"
note = "Interactive 3D model of a GPT with every tensor shape labelled, from token ids to logits."
+++

## In one sentence
The GPT-2 model wires every piece together: token ids in, through `n_layer` blocks, one logit per vocabulary token out.

## Picture it
An assembly line: ids become vectors, the vectors pass through `n_layer` block stations, then a final station turns them into vocabulary scores. Breaks down where: real stations each do a different job; these blocks share one design and differ only in their learned numbers.

## How it works
Five hyperparameters, fixed before training, set the model's size: blocks (`n_layer`), heads per block (`n_head`), vector width (`n_embd`, `C`), longest input (`block_size`), and vocabulary size (`vocab_size`, `V`). The forward pass is a straight line: embed each token and its position, run the blocks in order, normalize once more (`ln_f`, final layer normalization), then turn vectors into logits. You know every piece already; this class fixes the order. In code it's an `nn.Module`, PyTorch's base class for model parts: parts stored on it are tracked, so `.parameters()` finds every weight.

```python
x = self.wte(idx) + self.wpe(pos)   # ids (B, T) + positions 0..T-1 -> (B, T, C)
for block in self.h:                # self.h: the n_layer blocks
    x = block(x)                    # shape stays (B, T, C)
x = self.ln_f(x)                    # final normalize
logits = self.lm_head(x)            # (B, T, V)
```

## Worked example
"the cat" = ids `[[0, 1]]`: shape (1, 2), B = 1 sentence, T = 2 tokens. Toy sizes: V = 6, C = 3.
`wte` + `wpe` give x: (1, 2, 3), one 3-number vector per token.
Every block keeps (1, 2, 3). `lm_head` alone changes it: logits (1, 2, 6), 6 scores per token.
Real GPT-2 small: `n_layer = 12`, `n_head = 12`, `n_embd = 768`, `block_size = 1024`, `vocab_size = 50257`: about 124 million parameters, 38.6 million of them in `wte` (50257 × 768).
```python check
C, V = 3, 6
idx = torch.tensor([[0, 1]])
wte = nn.Embedding(V, C)
wpe = nn.Embedding(3, C)
x = wte(idx) + wpe(torch.arange(2))
assert tuple(x.shape) == (1, 2, C)
lm_head = nn.Linear(C, V, bias=False)
logits = lm_head(x)
assert tuple(logits.shape) == (1, 2, V)
V, T, L, C = 50257, 1024, 12, 768
assert round(V * C / 1e6, 1) == 38.6
assert round((V * C + T * C + L * (12 * C * C + 13 * C) + 2 * C) / 1e6) == 124
```

## The name
- **model vs checkpoint**: the code (architecture) vs a saved copy of its numbers mid-training.
- **nn.Module**: PyTorch's base class — an attribute assigned in `__init__` is tracked automatically.
- **state dict**: `{name: tensor}` for every parameter — just the numbers, no architecture.

## Try it
```python
import gpt2_reference as ref
cfg = ref.GPTConfig(n_layer=2, n_head=2, n_embd=8, vocab_size=16, block_size=8, dropout=0.0)
model = ref.GPT(cfg)
idx = torch.randint(cfg.vocab_size, (1, 5))
logits, _ = model(idx)
print("idx", tuple(idx.shape), "-> logits", tuple(logits.shape))
print("total params:", model.num_params())
```

## Break it
- Set `n_layer=0` — what still runs, and what does the model reduce to?
- Double `n_embd` without changing `vocab_size` — which parameter term grows fastest, and why?
