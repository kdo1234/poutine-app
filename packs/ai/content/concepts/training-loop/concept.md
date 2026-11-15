+++
slug = "training-loop"
tier = "core"
review = "checked"
code = ["training-loop"]

why = "Every piece so far runs here, over and over; this loop is literally what makes a model learn."
key_points = ["Sample a batch, run the model, compute the loss", "Clear old gradients, backpropagate, clip, then take an optimizer step", "Run it on huge amounts of text to get a base model"]

[pretest]
question = "Why must old gradients be cleared before each backward pass?"
answer = "Gradients accumulate, so old ones would add to the new."

[mistake]
wrong = "Calling loss.backward() is what updates the weights."
right = "backward() only fills in each parameter's gradient. The weights change only when optimizer.step() runs."

[paper]
title = "Language Models are Unsupervised Multitask Learners"
authors = ["Alec Radford", "Jeffrey Wu", "Rewon Child", "David Luan", "Dario Amodei", "Ilya Sutskever"]
venue = "OpenAI report"
year = 2019
arxiv = ""     # released as an OpenAI report/blog post; not posted to arXiv (confirmed via arXiv API search)
doi = ""
url = "https://cdn.openai.com/better-language-models/language_models_are_unsupervised_multitask_learners.pdf"

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "train loss", x = [0, 250, 500, 750, 1000, 1250, 1500, 1750, 2000, 2250, 2500], y = [6.2544, 3.5761, 3.197, 3.0076, 2.8438, 2.7439, 2.6451, 2.5824, 2.5354, 2.5104, 2.4787] },
  { label = "val loss", x = [0, 250, 500, 750, 1000, 1250, 1500, 1750, 2000, 2250, 2500], y = [6.2547, 3.7152, 3.4413, 3.3065, 3.1302, 3.0499, 3.0073, 2.96, 2.9454, 2.9118, 2.9354] },
]

[[cards]]
id = "order-s-correct-order-training"
type = "order"
front = "What's the correct order of one training iteration's six steps?"
items = ["get_batch()", "model(x, y)", "optimizer.zero_grad()", "loss.backward()", "clip gradients", "optimizer.step()"]
back = "Sample, forward, clear old grad, backward, clip, step."

[[cards]]
id = "why-must-optimizer-zero-grad"
type = "why"
front = "Why must `optimizer.zero_grad()` run before `loss.backward()`?"
back = "`.grad` accumulates (+=); skipping it adds new gradients onto old ones."

[[cards]]
id = "name-checkpoint-mean-here"
type = "name"
front = "What does a \"checkpoint\" mean here?"
back = "The saved weights — a state_dict — at one training step."

[[explainers]]
title = "nanoGPT train.py (the training loop)"
by = "Andrej Karpathy"
url = "https://github.com/karpathy/nanoGPT/blob/master/train.py#L255"
kind = "code"
note = "The real loop our page mirrors: eval interval, backward, grad clipping, optimizer step, zero_grad."

[[explainers]]
title = "Optimizing Model Parameters"
by = "PyTorch Tutorials"
url = "https://docs.pytorch.org/tutorials/beginner/basics/optimization_tutorial.html#optimization-loop"
kind = "docs"
note = "Official minimal train/test loop with zero_grad, backward, step, plus a full runnable example."

[[explainers]]
title = "A Recipe for Training Neural Networks"
by = "Andrej Karpathy"
url = "https://karpathy.github.io/2019/04/25/recipe/"
kind = "article"
note = "Practical habits for loops that fail silently, including 'overfit one batch' as a first sanity check."
+++

## In one sentence
Training repeats one update — sample a batch, score it, backpropagate, step — until the loss stops falling.

## Picture it
Like practicing a piece on an instrument: play it (forward), hear which notes were off (loss), adjust your fingers slightly (backward + step), and repeat. Breaks down where: real training adjusts millions of "fingers" at once, from one shared error signal.

## How it works
```python
x, y = get_batch(train_data, block_size, batch_size)  # sample a batch
_, loss = model(x, y)                                  # forward pass
optimizer.zero_grad(set_to_none=True)                  # clear last step's grad
loss.backward()                                        # fill fresh .grad
clip_grad_norm_(model.parameters(), grad_clip)         # shrink the gradient if huge
optimizer.step()                                       # move against the gradient
```
Every few hundred steps, switch to `model.eval()` and measure validation loss inside `no_grad()`, which skips recording the graph since no update follows. Then switch back with `model.train()`. Run this same loop on far more text with a far bigger model, and that's pretraining; the result is a "base model."

## Worked example
One update, shrunk to one number: the model's output is just its weight w = 1; the target is 3; learning rate 0.1.
Forward: a toy loss, (w − 3)² = (−2)² = 4. Backward: slope 2 × (w − 3) = −4.
Step: w = 1 − 0.1 × (−4) = 1.4, closer to 3. Repeat.
```python check
w, y, lr = 1.0, 3.0, 0.1
loss = (w - y) ** 2
grad = 2 * (w - y)
w_new = w - lr * grad
assert loss == 4.0
assert grad == -4.0
assert abs(w_new - 1.4) < 1e-9
```

## The name
- **pretraining / training / fine-tuning**: the same loop, only the data differs.
- **checkpoint**: the saved weights (`state_dict`) at some step, not a config file.
- **no_grad**: "don't record the graph" — used only for measuring, never for the update itself.

## Try it
```python
import lab
samples = lab.snapshot("samples")
print("before training:", repr(samples["untrained"][:70]))
after = next(s for s in samples["trained"] if s["temperature"] == 1.0)
print("after training: ", repr(after["text"][:70]))
```

## Break it
- Skip `optimizer.zero_grad()` for a few steps — what happens to the gradients, and why?
- Train on one fixed batch over and over — predict: should the loss fall near 0? If it doesn't, the loop has a bug.
