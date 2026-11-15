+++
slug = "residual-connection"
tier = "core"
review = "checked"
code = ["residual-connection"]

why = "Adding each step's output onto its input is what lets dozens of steps stack and still train well."
key_points = ["Each sub-layer adds a change to x instead of replacing it", "The running x is called the residual stream", "Doing nothing is easy to learn, so deep stacks train"]

[pretest]
question = "If a sub-layer outputs all zeros, what happens to its input?"
answer = "It passes through unchanged."

[mistake]
wrong = "A skip connection means some sub-layers get skipped."
right = "Nothing is skipped: every sub-layer runs. Its input also goes around it and is added back: [1, 2, 3] + [0.1, −0.2, 0.3]."

[paper]
title = "Deep Residual Learning for Image Recognition"
authors = ["Kaiming He", "Xiangyu Zhang", "Shaoqing Ren", "Jian Sun"]
venue = "arXiv (later CVPR 2016)"
year = 2015
arxiv = "1512.03385"
doi = "10.1109/cvpr.2016.90"
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [
  { id = "x", label = "x" },
  { id = "keep", label = "x, unchanged" },
  { id = "sub", label = "f(x)" },
  { id = "y", label = "x + f(x)" },
]
edges = [
  { from = "x", to = "keep", op = "skip" },
  { from = "x", to = "sub", op = "f" },
  { from = "keep", to = "y", op = "+" },
  { from = "sub", to = "y", op = "+" },
]
stepper = "forward"

[[cards]]
id = "name-residual-rather-just-skip"
type = "name"
front = "Why \"residual\" rather than just \"skip\" connection?"
back = "Residual names what f learns to add — the leftover, not the whole value."

[[cards]]
id = "why-adding-f-x-onto"
type = "why"
front = "Why does adding f(x) onto x make deep stacks easier to train?"
back = "A do-nothing sub-layer just outputs 0 — the easiest thing to learn."

[[cards]]
id = "shape-x-b-t-c"
type = "shape"
front = "x is (B, T, C) and f is a sub-layer. What shape must f(x) have?"
back = "(B, T, C) — identical to x, since addition requires matching shapes."

[[explainers]]
title = "A Mathematical Framework for Transformer Circuits (Residual stream as communication channel)"
by = "Anthropic (Elhage, Nanda, Olsson et al.)"
url = "https://transformer-circuits.pub/2021/framework/index.html#residual-comms"
kind = "article"
note = "Canonical 'residual stream' picture: every layer reads from and adds into one shared channel."

[[explainers]]
title = "Let's build GPT: from scratch, in code, spelled out. (residual connections)"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=kCc8FmEb1nY&t=5208s"
kind = "video"
note = "Calls the skip path a 'gradient superhighway' and shows deep training improve once added."
+++

## In one sentence
Adds a sub-layer's output f(x) straight onto its input x instead of replacing it: new x = x + f(x).

## Picture it
The residual stream is a shared document every sub-layer reads and adds edits to. Breaks down where: edits are numbers added on; to "delete" something, a sub-layer must add its exact opposite.

## How it works
A sub-layer is one of the two big steps in each block: attention, or the MLP (multilayer perceptron) block on the next page. Each keeps the shape `(B, T, C)`. A residual connection adds the sub-layer's output onto its input, so the sub-layer only learns the useful *change*. One that can't help just outputs zeros, which is easy to learn. In training, the `+` also passes the correction signal (how to nudge each number) back to early blocks unchanged, so they keep learning under dozens of others. The running x is the residual stream. `ln_1` and `ln_2` are LayerNorms, run before each sub-layer:

```python
x = x + self.attn(self.ln_1(x))
x = x + self.mlp(self.ln_2(x))
```

## Worked example
x = [1, 2, 3], sub-layer output f(x) = [0.1, −0.2, 0.3] → y = x + f(x) = [1.1, 1.8, 3.3].
If f(x) = [0, 0, 0] instead, y = x exactly.
```python check
x = torch.tensor([1.0, 2.0, 3.0])
fx = torch.tensor([0.1, -0.2, 0.3])
y = x + fx
assert torch.allclose(y, torch.tensor([1.1, 1.8, 3.3]))
assert torch.equal(x + torch.zeros(3), x)
```

## The name
- **residual / residual stream**: the sub-layer learns the leftover change to add; the running x every block edits.
- **hidden state**: that same x at some point — "hidden" just means "not an input or output."

## Try it
```python
x = torch.randn(1, 4, 8)          # (B, T, C): the residual stream
f = nn.Linear(8, 8)               # a toy sub-layer
y = x + f(x)                      # the residual connection
print("shape unchanged:", tuple(x.shape), "->", tuple(y.shape))
zeroed = x + f(x) * 0             # a sub-layer contributing nothing
print("with f(x) zeroed, output equals x exactly:", torch.equal(zeroed, x))
```

## Break it
- Replace `x + f(x)` with just `f(x)` (drop the residual) — why does training many stacked layers get harder?
- Multiply `f(x)` by 10 before adding — why might the stream's scale blow up after many blocks?
