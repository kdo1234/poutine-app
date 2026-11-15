+++
slug = "lora"
tier = "core"
review = "checked"
code = ["lora"]

why = "Fine-tuning every weight is costly; training a thin add-on makes it cheap enough for one laptop."
key_points = ["Freeze the big weight matrix and train a small correction", "The correction is two thin matrices multiplied together", "It trains well under one percent of the numbers"]

[pretest]
question = "When training starts, does the thin add-on change the model's answers?"
answer = "No; one of its two pieces starts at zero."

[mistake]
wrong = "LoRA shrinks the model, so the fine-tuned model is smaller and faster to run."
right = "The full frozen W is still there; LoRA only shrinks what you train: 65,536 numbers instead of 16.8 million."

[paper]
title = "LoRA: Low-Rank Adaptation of Large Language Models"
authors = ["Edward J. Hu", "Yelong Shen", "Phillip Wallis", "Zeyuan Allen-Zhu", "Yuanzhi Li", "Shean Wang", "Lu Wang", "Weizhu Chen"]
venue = "ICLR 2022"
year = 2021
arxiv = "2106.09685"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[3, 0, 1, 0], [6, 0, 2, 0], [0, 0, 0, 0], [3, 0, 1, 0]]
rowLabels = ["B = 1", "B = 2", "B = 0", "B = 1"]
colLabels = ["A = 3", "A = 0", "A = 1", "A = 0"]
caption = "A rank-1 correction B @ A: 16 numbers built from 8. Every cell is its row's B times its column's A, so every row is a multiple of the same row."

[[cards]]
id = "picture-many-numbers-lora-train"
type = "picture"
front = "How many numbers does LoRA train for this layer, at rank 8?"
back = "8 × (4096 + 4096) = 65,536, versus 16,777,216 in the frozen W."
[cards.viz]
primitive = "shape"
[cards.viz.params]
op = "matmul"
tensors = [
  { name = "B (trained)", shape = [4096, 8], dims = ["out", "r"] },
  { name = "A (trained)", shape = [8, 4096], dims = ["r", "in"] },
  { name = "B @ A, added to the frozen W", shape = [4096, 4096], dims = ["out", "in"] },
]

[[cards]]
id = "why-lora-start-b-zero"
type = "why"
front = "Why does LoRA start `B` at zero?"
back = "Then `B @ A` is zero, so the model starts exactly as pretrained."

[[cards]]
id = "shape-r-b-out-r"
type = "shape"
front = "`A` is `(r, in)` and `B` is `(out, r)`. What shape is `B @ A`?"
back = "(out, in)"

[[explainers]]
title = "Parameter-Efficient LLM Finetuning With Low-Rank Adaptation (LoRA)"
by = "Sebastian Raschka"
url = "https://sebastianraschka.com/blog/2023/llm-finetuning-lora.html"
kind = "article"
note = "Figures of frozen W plus a thin A·B update, with parameter counts and implementation code."

[[explainers]]
title = "LoRA (PEFT conceptual guide)"
by = "Hugging Face PEFT docs"
url = "https://huggingface.co/docs/peft/main/en/conceptual_guides/lora"
kind = "docs"
note = "Clean diagram, then merging adapters into W for zero extra inference cost."
+++

## In one sentence
LoRA (low-rank adaptation) fine-tunes a model cheaply: each big weight matrix stays frozen, and a thin two-piece correction is trained beside it.

## Picture it
A mural with a clip-on transparent overlay: you paint only the overlay, and can swap overlays per customer. Breaks down where: this overlay is built from a few stripes, so it can only make broad, simple changes.

## How it works
A linear layer's weight `W` is a big grid, say 4096 × 4096: 16.8 million numbers. LoRA freezes `W` and trains a correction `B @ A`: `B` is 4096 × r, `A` is r × 4096, and the rank r is small, like 8.

**Low-rank** means the grid is described by a few thin lists: each of the r column-and-row pairs multiplies out into a full grid, and those grids add up. `B` starts at zero, so nothing changes at first:
```
self.B = nn.Parameter(torch.zeros(out_features, r))
return self.base(x) + (x @ self.A.T @ self.B.T) * self.scale
```
`scale` = alpha / r, fixed in the config (`lora_alpha` 16 at r 8 gives 2). After training, `B @ A` can be added into `W`: one ordinary matrix, so answering costs nothing extra.

## Worked example
`W` is 4 × 4 = 16 numbers. At rank 1, `B` is a column [1, 2, 0, 1] and `A` a row [3, 0, 1, 0]: 4 + 4 = 8 numbers.
`B @ A`, row by row, is each entry of `B` times `A`: [3, 0, 1, 0], [6, 0, 2, 0], [0, 0, 0, 0], [3, 0, 1, 0]. A full 4 × 4 grid.
At 4096 × 4096 and rank 8: 4096 × 4096 = 16,777,216 frozen; 8 × (4096 + 4096) = 65,536 trained, about 0.4%.
```python check
import modern_llms as ml
B = torch.tensor([[1.0], [2.0], [0.0], [1.0]])
A = torch.tensor([[3.0, 0.0, 1.0, 0.0]])
assert (B @ A).tolist() == [[3, 0, 1, 0], [6, 0, 2, 0], [0, 0, 0, 0], [3, 0, 1, 0]]
assert B.numel() + A.numel() == 8 and ml.lora_param_counts(4, 4, 1) == (16, 8)
full, lora = ml.lora_param_counts(4096, 4096, 8)
assert (full, lora) == (16_777_216, 65_536) and round(100 * lora / full, 1) == 0.4
```

## The name
- **low-rank**: at rank 1, every row is a multiple of one row.
- **adapter**: the small trained add-on; one base model can carry many.

## Try it
```python
import modern_llms as ml
torch.manual_seed(0)
layer = ml.LoRALinear(nn.Linear(6, 4), r=2)       # frozen 4 x 6 weight + B (4 x 2), A (2 x 6)
x = torch.randn(1, 6)
print("same as before training:", torch.allclose(layer(x), layer.base(x)))  # B starts at zero
print("trained:", [n for n, p in layer.named_parameters() if p.requires_grad])
print("scale = alpha / r =", layer.scale)           # alpha 4, r 2
print("(frozen, trained) at 4096 x 4096, rank 8:", ml.lora_param_counts(4096, 4096, 8))
```

## Break it
- Start `B` with random numbers instead of zeros. What happens to the model's answers before any fine-tuning?
- Set the rank to 4096, the full width. What happens to the savings?
