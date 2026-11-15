+++
slug = "activation-checkpointing"
tier = "core"
review = "draft"
code = ["activation-checkpointing"]

why = "Stored activations can outgrow the weights many times over; recomputing them buys that memory back for a third more compute."
key_points = ["Backward needs every layer's forward values, normally all kept", "Keep only some layers' inputs; rebuild the rest during backward", "About one extra forward pass: roughly 33% more compute"]

[pretest]
question = "If you recompute the forward pass's values during backward instead of storing them, roughly how much extra compute is that?"
answer = "About one extra forward pass: roughly a third more."

[mistake]
wrong = "Activation checkpointing saves the model to disk during training, so a crashed run can resume."
right = "That's a model checkpoint. Activation checkpointing keeps fewer activations in GPU memory and recomputes the rest during the backward pass."

[paper]
title = "Training Deep Nets with Sublinear Memory Cost"
authors = ["Tianqi Chen", "Bing Xu", "Chiyuan Zhang", "Carlos Guestrin"]
venue = "arXiv preprint"
year = 2016
arxiv = "1604.06174"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "sequences of 1,024 tokens per batch", y = "GB of activations, GPT-2 small (16-bit)" }
series = [
  { label = "store every activation", x = [1, 2, 3, 4, 5, 6, 7, 8], y = [1.08, 2.15, 3.23, 4.3, 5.38, 6.46, 7.53, 8.61] },
  { label = "checkpoint every block: keep its input, rebuild one block at a time", x = [1, 2, 3, 4, 5, 6, 7, 8], y = [0.11, 0.22, 0.33, 0.43, 0.54, 0.65, 0.76, 0.87] },
]

[[cards]]
id = "predict-checkpointing-every-block-about"
type = "predict"
front = "Checkpointing every block, about how much more compute does each training step take?"
back = "About 33%: forward 1 plus backward 2 becomes 4 with one recomputed forward."

[[cards]]
id = "why-chain-n-equal-pieces"
type = "why"
front = "For a chain of n equal pieces, why keep every √n-th input?"
back = "Memory is about n/k kept plus k rebuilt; that's smallest at k = √n."

[[cards]]
id = "name-activation-checkpointing-checkpoint"
type = "name"
front = "In activation checkpointing, what is a \"checkpoint\"?"
back = "A kept layer input that recomputation restarts from; not a saved model file."

[[explainers]]
title = "gradient-checkpointing: Make huge neural nets fit in memory"
by = "Tim Salimans and Yaroslav Bulatov (OpenAI)"
url = "https://github.com/cybertronai/gradient-checkpointing"
kind = "code"
note = "Animations of plain, memory-poor and checkpointed backprop on a chain, showing the √n trade."

[[explainers]]
title = "torch.utils.checkpoint"
by = "PyTorch"
url = "https://docs.pytorch.org/docs/stable/checkpoint.html"
kind = "docs"
note = "The official API: what is kept, what is rerun in backward, and random-number handling."
+++

## In one sentence
Activation checkpointing saves training memory by keeping only some layers' activations and recomputing the rest during the backward pass.

## Picture it
Keeping a diary of a long walk with a photo at every tenth signpost; to retrace a stretch, you walk it again from the last photo. Breaks down where: the GPU re-walks each stretch exactly, and only once.

## How it works
Backpropagation needs each layer's forward-pass values (its activations), so normally all stay in memory until the backward pass reaches that layer.

Checkpointing keeps only each checkpointed layer's input, one (B, T, C) tensor. In backward, it reruns the forward from that input, uses the rebuilt values, then frees them. Each layer runs forward twice. Backward costs about two forwards, so a step goes from 3 to 4 forward-units: about 33% more compute.

On a chain of n equal pieces, keeping every k-th input stores about n/k + k values at once; k = √n gives 2√n.

## Worked example
GPT-2 small, one 1,024-token sequence, 16-bit: each of 12 blocks stores about 89.7 MB (NVIDIA's 2022 estimate, 1,024 × 768 × (34 + 5 × 12 × 1,024 / 768) bytes): 1.08 GB.
Checkpoint every block: 12 inputs of 1,024 × 768 × 2 bytes ≈ 1.57 MB, plus one block rebuilt at a time: 108.5 MB, 10 times less.
Compute: forward 1 + backward 2 = 3, plus one recomputed forward = 4: 33% more.
A 16-layer chain: store all 16 inputs, or every 4th: 4 kept plus 3 rebuilt = 7 at once, still the same gradient.
```python check
import training_start as ts
per_block = ts.layer_activation_bytes(1024, 1, 768, 12)
assert per_block == 1024 * 768 * (34 + 5 * 12 * 1024 / 768) and round(per_block / 1e6, 1) == 89.7
assert round(12 * per_block / 1e9, 2) == 1.08
assert round(ts.layer_input_bytes(1024, 1, 768) / 1e6, 2) == 1.57
ck = ts.checkpointed_bytes(12, 1024, 1, 768, 12)
assert round(ck / 1e6, 1) == 108.5 and round(12 * per_block / ck) == 10
assert ts.compute_cost(False) == 3 and ts.compute_cost(True) == 4 and round((4 / 3 - 1) * 100) == 33
full, ckpt = ts.backprop_checkpointed([1.5] * 16, 0.5, 1), ts.backprop_checkpointed([1.5] * 16, 0.5, 4)
assert full[2] == 16 and ckpt[2] == 7 and abs(full[1] - ckpt[1]) < 1e-15
for b in range(1, 9):                                          # the chart
    assert round(12 * ts.layer_activation_bytes(1024, b, 768, 12) / 1e9, 2) == [1.08, 2.15, 3.23, 4.3, 5.38, 6.46, 7.53, 8.61][b - 1]
    assert round(ts.checkpointed_bytes(12, 1024, b, 768, 12) / 1e9, 2) == [0.11, 0.22, 0.33, 0.43, 0.54, 0.65, 0.76, 0.87][b - 1]
```

## The name
- **activation checkpointing**: also called gradient checkpointing or rematerialization; the "checkpoint" is a kept activation, not a saved model.
- **recomputation**: rerunning part of the forward pass, inside the backward pass.

## Real code
PyTorch's `torch.utils.checkpoint`, as of PyTorch 2.14: wrap each block so only its input is kept; the block reruns during backward. Pass `use_reentrant=False` explicitly, as the docs require. Not run here.

```python
from torch.utils.checkpoint import checkpoint

def forward(self, x):
    for block in self.h:
        x = checkpoint(block, x, use_reentrant=False)   # keep x; rerun block in backward
    return x
```

## Try it
```python
import training_start as ts
for B in [1, 8]:
    full = 12 * ts.layer_activation_bytes(1024, B, 768, 12) / 1e9
    kept = ts.checkpointed_bytes(12, 1024, B, 768, 12) / 1e9
    print(f"GPT-2 small, batch {B}: store all {full:.2f} GB, checkpointed {kept:.2f} GB")
ws = [1.5] * 16                                  # a 16-layer toy chain, h = tanh(1.5 h)
for every in [1, 2, 4, 8, 16]:
    out, grad, peak, redo = ts.backprop_checkpointed(ws, 0.5, every)
    print(f"keep every {every:2d}: {peak:2d} values at once, {redo:2d} recomputed, gradient {grad:.3e}")
# Change: 64 layers. Predict which `every` needs the fewest values at once.
```

## Break it
- Run GPT-2 small on just "the cat sat on the" (5 tokens): predict whether checkpointing is worth a third more compute.
