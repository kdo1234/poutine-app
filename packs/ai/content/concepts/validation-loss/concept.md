+++
slug = "validation-loss"
review = "draft"
name = "The overfitting concept's 'held-out loss', formalized: cross-entropy loss averaged over a handful of random batches drawn ONLY from the split of data set aside and never trained on. Measuring it correctly needs both tools from the last two concepts at once—`model.eval()` so dropout doesn't add noise, and `torch.no_grad()` so measuring doesn't cost memory it doesn't need."
roots = "Holding out data to measure generalization, rather than trusting training performance, formalizes cross-validation: Stone (1974)."
code = ["validation-loss"]

[paper]
title = "Cross-Validatory Choice and Assessment of Statistical Predictions"
authors = ["M. Stone"]
venue = "Journal of the Royal Statistical Society, Series B, 36(2), 111-147"
year = 1974
arxiv = ""
doi = "10.1111/j.2517-6161.1974.tb00994.x"
url = ""

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "train loss", x = [0, 250, 500, 750, 1000, 1250, 1500, 1750, 2000, 2250, 2500], y = [6.2544, 3.5761, 3.197, 3.0076, 2.8438, 2.7439, 2.6451, 2.5824, 2.5354, 2.5104, 2.4787] },
  { label = "val loss", x = [0, 250, 500, 750, 1000, 1250, 1500, 1750, 2000, 2250, 2500], y = [6.2547, 3.7152, 3.4413, 3.3065, 3.1302, 3.0499, 3.0073, 2.96, 2.9454, 2.9118, 2.9354] },
]

[[cards]]
type = "fact"
front = "What classical statistics idea does splitting data into a piece you train on and a piece you only ever measure trace back to, and when?"
back = "Cross-validation: Stone's 1974 formalization of choosing and assessing statistical predictions by holding out data the model never saw during fitting."

[[cards]]
type = "name"
front = "Why not just watch training loss—why measure a SEPARATE validation loss at all?"
back = "Training loss can keep falling even after the model stops learning anything general—it can always fit its own training batches better, given enough capacity, per overfitting. Validation loss is measured on data the model never trained on, so it's the only number here that tells you whether the model generalizes."

[[cards]]
type = "formula"
front = "Validation loss over `eval_iters` random batches drawn from `val_data`: $L_{\\text{val}} = ▲$"
back = "$\\dfrac{1}{\\texttt{eval\\_iters}}\\displaystyle\\sum_{k=1}^{\\texttt{eval\\_iters}} \\ell(\\text{batch}_k)$—the plain average of cross-entropy loss over several random batches, none of them ever used to update a parameter."

[[cards]]
type = "predict"
front = "What would go wrong if you measured validation loss WITHOUT calling `model.eval()` first?"
back = "Dropout would still be zeroing random activations during the measurement, adding noise that has nothing to do with how well the model actually generalizes—the number you'd read would be a worse, jumpier estimate of the model's real validation performance, changing between runs for no meaningful reason."

[[cards]]
type = "code"
front = "Compute the average loss over a list of batches, without training on any of them or leaving the model in eval mode afterward."
exercise = "average-loss"
back = "`model.eval()`, run every batch through the model inside `torch.no_grad()` and average the `.item()`s, then `model.train()` before returning—exactly `train-eval-mode` and `no-grad` used together."
+++

## Explain

Overfitting introduced the idea in the abstract: a gap between training performance and performance on data never trained on is the tell-tale sign a model is memorizing rather than generalizing. Validation loss is that "held-out loss," made concrete and computable: cross-entropy loss (the same `F.cross_entropy` from step 8), averaged over several random batches, drawn only from `val_data`—the last 10% of the dataset that `train_val_split` set aside and that no training step is ever allowed to touch.

Measuring it correctly takes both of the last two concepts working together. First, `model.eval()`: without it, dropout would still be active, zeroing random activations and adding noise that has nothing to do with how well the model generalizes—the whole point of validation loss is a clean, repeatable read of the model's current behavior, not a noisy one. Second, `torch.no_grad()`: this measurement never calls `.backward()`, so there's no reason to pay the memory and time cost of building a graph for it. `estimate_loss`, the reference function, does exactly this: switch to eval mode, average the loss over `eval_iters` random batches under `no_grad`, switch back to train mode, and return the plain Python number.

That last step—switching back to train mode before returning—matters as much as switching into eval mode in the first place. `estimate_loss` is called in the middle of the training loop, right between two ordinary training steps; if it left the model in eval mode, every training step after the first measurement would silently run with dropout off, with no error to say so.

The picture above is the bundled model's actual `config.json` history: train loss keeps falling smoothly all the way to the end, but validation loss flattens out and even ticks up slightly over the last stretch (`2.9118 -> 2.9354`)—a small, honest instance of exactly the gap overfitting described, on real numbers from a real (if tiny) trained model.

## Math

**Validation loss.** For `eval_iters` random batches sampled from `val_data`, each with per-batch cross-entropy loss $\ell(\mathrm{batch}_k)$:

$$L_{\text{val}} = \frac{1}{\texttt{eval\_iters}} \sum_{k=1}^{\texttt{eval\_iters}} \ell(\mathrm{batch}_k)$$

This is the same average-cross-entropy definition training loss uses—the only difference is which data the batches come from, and that no gradient is ever taken with respect to it.

**The generalization gap, computed.** Reusing overfitting's definition with this concrete estimator:

$$\text{gap} = L_{\text{val}} - L_{\text{train}}$$

Near zero early in training (both losses are falling together); a gap that grows while $L_{\text{train}}$ keeps falling, as in the bundled model's last few checkpoints above, is the measurable signature overfitting described only qualitatively.

**Why the mode matters.** With dropout active (train mode), the model computes with probability $p$ per unit as described in train-eval-mode—a genuinely different, noisier function than the one eval mode computes. $L_{\text{val}}$ is only a fair, repeatable measurement of the model that actually gets used at inference time if it's computed in eval mode, matching the function that eval-time behavior actually runs.

## Try it

```python
import gpt2_reference as ref
torch.manual_seed(0)
config = ref.GPTConfig(block_size=8, vocab_size=32, n_layer=1, n_head=1, n_embd=8, dropout=0.3)
model = ref.GPT(config)
data = ref.ids_to_tensor(torch.randint(0, 32, (200,)).tolist())
tc = ref.TrainConfig(batch_size=4, eval_iters=5)
for eval_iters in (1, 5, 20):
    tc.eval_iters = eval_iters
    val_loss = ref.estimate_loss(model, data, config.block_size, tc)
    print(f"eval_iters={eval_iters}: val_loss={val_loss:.4f}")
```

## Exercises

### average-loss
Given a model and a list of `(x, y)` batches, return the average loss over all of them—without ever updating the model's parameters, and leaving it back in train mode when you're done.

```python
def average_loss(model, batches):
    ...  # your code
```
```python solution
def average_loss(model, batches):
    model.eval()
    with torch.no_grad():
        losses = []
        for x, y in batches:
            _, loss = model(x, y)
            losses.append(loss.item())
    model.train()
    return sum(losses) / len(losses)
```
```python test
import gpt2_reference as ref

torch.manual_seed(0)
config = ref.GPTConfig(block_size=8, vocab_size=32, n_layer=1, n_head=1, n_embd=8, dropout=0.0)
model = ref.GPT(config)
before = {k: v.clone() for k, v in model.state_dict().items()}

data = ref.ids_to_tensor(torch.randint(0, 32, (40,)).tolist())
batches = [ref.get_batch(data, config.block_size, batch_size=4) for _ in range(3)]

result = average_loss(model, batches)

# A plain Python float, matching the average computed directly.
assert isinstance(result, float)
manual = sum(model(x, y)[1].item() for x, y in batches) / len(batches)
assert abs(result - manual) < 1e-4

# Edge case: parameters are completely unchanged—measuring did not train the model.
after = model.state_dict()
for k in before:
    assert torch.equal(before[k], after[k])

# Edge case: the model is left in TRAIN mode afterward, not stuck in eval mode.
assert model.training is True
```
