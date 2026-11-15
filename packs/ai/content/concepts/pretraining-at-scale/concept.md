+++
slug = "pretraining-at-scale"
review = "draft"
name = "The exact training loop you just built—sample a batch, predict the next token, back-propagate, step—run on far more data, with a far bigger model, for far longer. Nothing about the objective changes with scale; what changes is that a large enough model trained on enough general text starts solving tasks it was never explicitly trained on, just by being shown a few examples in its input (in-context learning), without a single gradient update."
roots = "GPT-2 (Radford et al., 2019) itself already showed the core finding at a much smaller scale: a single next-token-prediction model, pretrained on a large, diverse web-text corpus with no task-specific labels, transfers to many tasks it was never fine-tuned on."
code = []

[paper]
title = "Language Models are Few-Shot Learners"
authors = ["Tom B. Brown", "et al."]
venue = "Advances in Neural Information Processing Systems 33 (NeurIPS 2020)"
year = 2020
arxiv = "2005.14165"
doi = ""       # VERIFY: DOI not confirmed from a primary source.
url = ""

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "validation loss (illustrative trend, not published figures)", x = [117, 345, 762, 1542, 175000], y = [3.3, 3.0, 2.8, 2.6, 1.7] },
]

[[cards]]
type = "fact"
front = "GPT-3 scaled the same architecture and objective up to how many parameters, and when was it published?"
back = "175 billion parameters (Brown et al., 2020)—about 113x GPT-2's largest configuration (1.5B), same next-token-prediction objective, same decoder-only Transformer, trained on far more text."

[[cards]]
type = "name"
front = "Why is this concept called \"pretraining at scale\" rather than a new training technique?"
back = "Because nothing about the loop, the loss, or the objective is different—it's the exact same next-token-prediction training you already built, just with orders of magnitude more parameters, more data, and more steps. \"Scale\" names the axis that changed, not a new idea."

[[cards]]
type = "order"
front = "Put GPT-2's four published configurations in order from fewest to most parameters: GPT-2 large (36 layers) · GPT-2 (12 layers) · GPT-2 XL (48 layers) · GPT-2 medium (24 layers)."
back = "GPT-2 (12 layers, 117M) → GPT-2 medium (24 layers, 345M) → GPT-2 large (36 layers, 762M) → GPT-2 XL (48 layers, 1542M). More layers (and a wider `n_embd` at each step) is the whole difference between them—same architecture, same training recipe, just bigger."

[[cards]]
type = "predict"
front = "GPT-3 solves a new task at inference time—translation, arithmetic, answering questions—just from a few examples written into its prompt, with no fine-tuning. Does generating that answer ever call `.backward()` or `optimizer.step()`?"
back = "No. In-context learning happens entirely inside forward passes—the model conditions on the examples in its input the same way it conditions on any earlier tokens, exactly like the no_grad-only measurements you've already done. Not one parameter changes; nothing here is training."
+++

## Explain

There's no new code region for this concept—everything in it happens outside `gpt2_reference.py`. It's the identical training loop from the last four concepts, run with a much bigger `GPTConfig`, much more data, and many more steps than the toy run you just did.

GPT-2 (2019) trained a decoder-only Transformer—the same architecture you've built—on WebText, a large, general corpus of web pages, using no task-specific labels at all: just next-token prediction, at scale, on ordinary text. That alone let a single pretrained model handle many different language tasks reasonably well without ever being fine-tuned on them specifically. OpenAI released four sizes of it, from the smallest, 12-layer, 117M-parameter GPT-2 up through the 48-layer, 1.5-billion-parameter GPT-2 XL—same architecture and training recipe at every size, just scaled up.

GPT-3 (Brown et al., 2020) pushed the same recipe another two orders of magnitude further: 175 billion parameters, trained on hundreds of billions of tokens of text. The headline result wasn't just "lower loss"—it was a new capability that emerged from scale alone: **in-context learning**. Show a large enough pretrained model a handful of example input-output pairs, written directly into its prompt, and it can often perform that task on a new input—translation, simple arithmetic, answering questions—without a single gradient update, without touching `optimizer.step()` at all. The "learning" happens purely by conditioning on context during a forward pass, the same mechanism that lets the model use any earlier token to predict the next one; no parameter ever changes.

That's a genuinely different kind of generalization than anything in this module so far. Everything up to now improved by updating parameters via the training loop. In-context learning improves task performance *within a single forward pass*, using only what's already baked into the pretrained weights plus whatever appears in the current prompt—the same forward-only computation you already used to measure validation loss, just repurposed at inference time on new text. How a model actually turns those forward-pass logits into generated text, one token at a time, is next.

## Math

**Same loop, bigger numbers.** Reusing training-loop's formula for tokens processed:

$$\text{tokens} = \text{steps} \times B \times T$$

the toy run processed $200 \times 16 \times 32 = 102{,}400$ tokens with a 32-token context. GPT-3 used a 2048-token context ($T$), far larger batches, and hundreds of billions of tokens total ($\text{steps} \times B \times T$)—every factor in the same formula scaled up together, not a different equation.

**What doesn't change.** The training objective is the identical average cross-entropy loss from step 8, computed the identical way, at any scale:

$$L(\theta) = \mathbb{E}_{(x, y)}\big[-\log p_\theta(y \mid x)\big]$$

Nothing about pretraining at scale changes this loss, the architecture computing $p_\theta$, or the update rule that minimizes it—only $\theta$'s size, and how much $(x, y)$ data it's minimized over, change.

## Try it

```python
import json, gpt2_reference as ref
cfg = json.load(open(MODEL_DIR + "/config.json"))["model"]
tiny_params = ref.GPT(ref.GPTConfig(**cfg)).num_params()
batch_size, block_size = 16, cfg["block_size"]
for steps in (200, 2_000, 200_000):
    tokens = steps * batch_size * block_size
    print(f"{steps:>7} steps x B={batch_size} x T={block_size} = {tokens:,} tokens seen")
print(f"bundled tiny model: {tiny_params:,} params  |  GPT-2 small: 117,000,000 ({117_000_000 / tiny_params:.0f}x bigger)")
```
