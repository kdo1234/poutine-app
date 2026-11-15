+++
slug = "loss-masking"
review = "draft"
name = "Computing the usual next-token loss at every position, then \"masking\" (zeroing out) every position that isn't part of the assistant's reply before averaging — so only the assistant's tokens actually push the gradient. \"Masking\" is the same word, and the same idea, as the causal mask: a 0/1 pattern that switches parts of a computation off."
code = ["loss-masking"]

[paper]
title = "Training language models to follow instructions with human feedback"
authors = ["Long Ouyang", "Jeff Wu", "et al."]
venue = "Advances in Neural Information Processing Systems 35 (NeurIPS 2022)"
year = 2022
arxiv = "2203.02155"
doi = "10.52202/068431-2011"
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1]]
rowLabels = ["loss weight"]
colLabels = ["<|user|>", "Who", " is", " Romeo", "?", "<|end|>", "<|assistant|>", "A", " Montague", ".", "<|end|>"]
caption = "1 = this position's prediction counts toward the loss; 0 = ignored. Only the assistant's tokens, including the closing <|end|>, count."

[[cards]]
type = "fact"
front = "Training only on the assistant's tokens, with the user's turn masked out of the loss, is standard practice from which line of work, and around when?"
back = "InstructGPT-era practice (Ouyang et al., 2022): the SFT stage trains on demonstration conversations but only penalizes the assistant's half of them."

[[cards]]
type = "name"
front = "Why call this \"masking\" — what gets masked, and against what other mask have you already seen the same idea?"
back = "A 0/1 pattern turns part of a computation off without changing its shape — exactly like the causal mask, which zeroes out attention to future positions instead of penalizing them. Here the mask (`targets != -1`) zeroes out the LOSS at every non-assistant position instead of an attention weight."

[[cards]]
type = "formula"
front = "Given per-token losses $\\ell_t = -\\log p(y_t)$ and a 0/1 mask $m_t$ (1 = assistant token), the masked loss over a batch is ▢"
back = "$\\dfrac{\\sum_t m_t \\, \\ell_t}{\\sum_t m_t}$ — sum only over the positions that count, divide by how many of them there are (not by the total sequence length)."

[[cards]]
type = "shape"
front = "`logits: (B, T, V)`, `targets: (B, T)` with -1 = ignore. `F.cross_entropy(logits.view(B*T, V), safe.view(B*T), reduction=\"none\")` runs before the final `.view(B, T)` — what shape does it return?"
back = "`(B*T,)` — one scalar loss per flattened position, still unmasked at this point."

[[cards]]
type = "predict"
front = "Suppose the final `<|end|>` after the assistant's answer were accidentally left OUT of the unmasked region (mask = 0 there too). What would the model fail to learn?"
back = "When to stop. Every other assistant token still gets trained normally, but nothing ever penalizes the model for continuing to generate past a correct answer — so at inference it would keep talking instead of ending its turn."

[[cards]]
type = "code"
front = "Implement `masked_lm_loss(logits, targets)`: cross-entropy averaged only over positions where `targets != -1`."
exercise = "masked-lm-loss"
back = "Compute cross-entropy at EVERY position (`reduction=\"none\"`), multiply by a 0/1 mask, and divide by the number of 1s — not by the total position count."
+++

## Explain

`build_example` (from the SFT concept) already produces a target list where every position that isn't part of the assistant's reply is `-1`: the question, the `<|user|>`/`<|assistant|>` markers, and any padding all get `-1`. Loss masking is what makes that `-1` actually mean something to the optimizer: "compute nothing here."

The mechanism is a filter applied *after* the usual per-position loss, not a special case inside it. `F.cross_entropy` is called with `reduction="none"`, which returns one loss number per position instead of already averaging them — the same `(B, T)` shape as the targets. A 0/1 mask (`targets != -1`) is multiplied in elementwise, zeroing out every position that shouldn't count, and the final average divides by the number of *unmasked* positions, not by `B*T`. Get that denominator wrong — divide by `B*T` instead — and a conversation with a short answer and a long question would report an artificially tiny loss, because most of its "0 contributions" are masked positions, not genuinely low-loss ones.

One wrinkle: `-1` isn't a valid class id for `F.cross_entropy` to look up, so it would crash if passed straight through. The fix is `targets.clamp(min=0)`, which turns every `-1` into a harmless `0` before the lookup. This doesn't make the loss wrong, because that position's contribution is about to be multiplied by `0` anyway from the mask — clamping only needs to prevent a crash, not produce a meaningful number.

This is the same "compute everywhere, then zero out with a 0/1 pattern" trick you've already seen in the causal mask, just applied to a loss instead of to attention weights. It's also exactly what `F.cross_entropy(..., ignore_index=-1)` does internally — this implementation just writes the mask out explicitly instead of hiding it behind a keyword argument.

## Math

Let logits have shape $(B, T, V)$ and targets $y \in \{-1, 0, \dots, V-1\}^{B\times T}$. Define the mask:

$$m_{b,t} = \mathbb{1}[y_{b,t} \neq -1]$$

The per-position loss (only meaningful where $m_{b,t}=1$) is ordinary cross-entropy against a class-clamped target $\tilde y_{b,t} = \max(y_{b,t}, 0)$:

$$\ell_{b,t} = -\log \mathrm{softmax}(\mathrm{logits}_{b,t,:})_{\tilde y_{b,t}}$$

and the batch loss averages only over the masked-in positions:

$$\mathcal{L} = \frac{\sum_{b,t} m_{b,t}\, \ell_{b,t}}{\sum_{b,t} m_{b,t}}$$

The numerator sums $B \cdot T$ terms but only $\sum m_{b,t}$ of them are nonzero (every masked position contributes exactly $m_{b,t}\ell_{b,t} = 0 \cdot \ell_{b,t} = 0$, regardless of how large $\ell_{b,t}$ itself is). The denominator — the *count* of unmasked positions, not $B \cdot T$ — is what makes this a true average over assistant tokens rather than a diluted average over the whole batch.

## Try it

```python
import sft

model, base_tok = sft.load_pretrained(model_dir=MODEL_DIR)
tok = sft.ChatTokenizer(base_tok)
model = sft.add_token_rows(model, len(sft.SPECIAL_TOKENS))
x, y = sft.build_example(tok, "Who is Romeo?", "A Montague, and Juliet's love.")
logits, _ = model(torch.tensor([x]))
print("mask (1 = counts toward loss):", [int(t != -1) for t in y])

# Compare the real masked loss against naively averaging over EVERY position.
masked = sft.masked_lm_loss(logits, torch.tensor([y]))
full = F.cross_entropy(logits.view(-1, logits.size(-1)), torch.tensor([y]).clamp(min=0).view(-1))
print(f"masked loss {masked.item():.3f} vs naive (unmasked) loss {full.item():.3f}")
```

## Exercises

### masked-lm-loss
Implement `masked_lm_loss(logits, targets)`. `logits` has shape `(B, T, V)`; `targets` has shape `(B, T)` with `-1` marking positions to ignore. Return the scalar cross-entropy loss, averaged only over positions where `targets != -1`.

```python
def masked_lm_loss(logits, targets):
    ...  # your code
```
```python solution
def masked_lm_loss(logits, targets):
    B, T, V = logits.size()
    mask = (targets != -1).float()
    safe = targets.clamp(min=0)
    per_token = F.cross_entropy(logits.view(B * T, V), safe.view(B * T),
                                reduction="none").view(B, T)
    return (per_token * mask).sum() / mask.sum()
```
```python test
torch.manual_seed(0)
B, T, V = 2, 3, 4
logits = torch.randn(B, T, V)
targets = torch.tensor([[2, 3, -1], [-1, 1, 0]], dtype=torch.long)

loss = masked_lm_loss(logits, targets)

# Cross-check against manually averaging only the unmasked positions.
flat_logits = logits.view(B * T, V)
flat_targets = targets.view(B * T)
keep = flat_targets != -1
expected = F.cross_entropy(flat_logits[keep], flat_targets[keep])
assert torch.allclose(loss, expected, atol=1e-5)

# Edge case: one whole row masked out entirely still averages correctly over
# only the positions that remain (not divided by B*T).
targets2 = torch.tensor([[-1, -1, -1], [0, 1, 2]], dtype=torch.long)
loss2 = masked_lm_loss(logits, targets2)
keep2 = targets2.view(-1) != -1
expected2 = F.cross_entropy(logits.view(-1, V)[keep2], targets2.view(-1)[keep2])
assert torch.allclose(loss2, expected2, atol=1e-5)
```
