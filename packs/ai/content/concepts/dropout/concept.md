+++
slug = "dropout"
tier = "core"
review = "draft"
code = ["dropout"]

why = "A model that leans on a few inner numbers memorizes; switching random ones off forces backups."
key_points = ["Each training step zeroes every unit with probability p", "Survivors are scaled by 1/(1 − p), so the average is unchanged", "Off in eval mode; often 0 when each token is seen once"]

[pretest]
question = "Dropout zeroes half of a layer's numbers during training. Is anything zeroed when the model answers questions later?"
answer = "No: in eval mode dropout is switched off; every unit is used."

[mistake]
wrong = "Dropout makes the network smaller by deleting units for good."
right = "Nothing is deleted: a fresh random set is zeroed each training step, and in eval mode every unit works again."

[paper]
title = "Dropout: A Simple Way to Prevent Neural Networks from Overfitting"
authors = ["Nitish Srivastava", "Geoffrey Hinton", "Alex Krizhevsky", "Ilya Sutskever", "Ruslan Salakhutdinov"]
venue = "Journal of Machine Learning Research (JMLR), 15(56):1929-1958"
year = 2014
arxiv = ""
doi = ""
url = "https://jmlr.org/papers/v15/srivastava14a.html"

[viz]
primitive = "matrix"
[viz.params]
data = [
  [2.0, 0.0, 2.0, 2.0, 0.0, 2.0],
  [0.0, 2.0, 2.0, 0.0, 2.0, 0.0],
  [2.0, 2.0, 0.0, 2.0, 0.0, 2.0],
  [0.0, 2.0, 2.0, 0.0, 2.0, 2.0],
]
rowLabels = ["the", "cat", "sat", "on"]
caption = "One dropout mask at p = 0.5 on a (4 tokens × 6 channels) block of ones: each number is zeroed or doubled (× 1/(1 − 0.5)). The next step draws a new mask."

[[cards]]
id = "predict-p-0-5-training"
type = "predict"
front = "With p = 0.5 in training, what happens to the numbers that are not zeroed?"
back = "They are doubled, × 1/(1 − 0.5), so the average stays the same."

[[cards]]
id = "why-large-language-models-trained"
type = "why"
front = "Why do large language models trained on each token once often set dropout to 0?"
back = "Seeing each token once leaves little to memorize, and dropout slows learning."

[[cards]]
id = "code-write-apply-dropout-x"
type = "code"
front = "Write `apply_dropout(x, keep, p, training)`: inverted dropout with a given 0/1 mask."
back = "Training and p > 0: `x * keep / (1 - p)`; otherwise return `x` unchanged."
exercise = "apply-dropout"

[[explainers]]
title = "Dropout (Dive into Deep Learning, 5.6)"
by = "Aston Zhang, Zachary Lipton, Mu Li, Alexander Smola"
url = "https://d2l.ai/chapter_multilayer-perceptrons/dropout.html"
kind = "course"
note = "Derives the 1/(1 − p) scaling from the unchanged average, then codes dropout from scratch in PyTorch."

[[explainers]]
title = "Dropout Regularization (C2W1L06)"
by = "Andrew Ng (DeepLearning.AI)"
url = "https://www.youtube.com/watch?v=D8PJAL-MZv8"
kind = "video"
note = "Whiteboard walk-through of inverted dropout and why it is switched off at test time."

[[explainers]]
title = "Understanding Dropout (C2W1L07)"
by = "Andrew Ng (DeepLearning.AI)"
url = "https://www.youtube.com/watch?v=ARq74QuavAo"
kind = "video"
note = "Why a unit that can vanish any step spreads its weight instead of relying on one input."
+++

## In one sentence
Dropout switches off a random share of a layer's numbers at every training step, so the network can't rely on any single one.

## Picture it
A team where random members call in sick each day: everyone learns to cover, and no one depends on one colleague. Breaks down where: on exam day the whole team shows up, and dropout rescales during training so the full team isn't too loud.

## How it works
At each training step, every unit (one number in a layer's output) is zeroed with probability `p`, redrawn every step. Survivors are multiplied by 1/(1 − p), so each unit's average over many steps is unchanged: that is inverted dropout. In eval mode it does nothing.

```python
keep = (torch.rand(x.shape) >= p).float()  # 1 = kept, 0 = dropped
return x * keep / (1 - p)                  # survivors scaled up
```

Why it helps: units can't co-adapt, one fixing another's quirks, because either may vanish. The original 2017 Transformer used p = 0.1. Big modern models, which see each training token about once, often use p = 0: little to memorize.

## Worked example
x = [1, 2, 3, 4], p = 0.5, so survivors × 1/(1 − 0.5) = × 2.
Mask keep = [1, 0, 0, 1] gives [2, 0, 0, 8]: the sum is 10, as without dropout, by luck.
One unit alone: half the time 0, half the time 2 × 3 = 6. Average: 0.5 × 0 + 0.5 × 6 = 3, the original.
Averaged over all 16 masks the output is exactly [1, 2, 3, 4]. In eval mode it is [1, 2, 3, 4] every time.
```python check
import regularization as rg
x = torch.tensor([1.0, 2.0, 3.0, 4.0])
assert 1 / (1 - 0.5) == 2
out = rg.dropout(x, 0.5, keep=torch.tensor([1.0, 0.0, 0.0, 1.0]))
assert out.tolist() == [2.0, 0.0, 0.0, 8.0] and out.sum().item() == 10.0 == x.sum().item()
assert 0.5 * 0 + 0.5 * (2 * 3) == 3
assert 2 ** 4 == 16
assert all(abs(a - b) < 1e-6 for a, b in zip(rg.average_over_masks([1.0, 2.0, 3.0, 4.0], 0.5), [1, 2, 3, 4]))
assert rg.dropout(x, 0.5, training=False).tolist() == [1.0, 2.0, 3.0, 4.0]
```

## The name
- **dropout**: units "drop out" of the network for one step, then return.
- **inverted**: rescaling happens in training, so eval mode is untouched.
- **co-adaptation**: units that only work as a pair.

## Try it
```python
import regularization as rg
torch.manual_seed(0)
x = torch.ones(8)
for p in [0.0, 0.25, 0.5]:
    out = rg.dropout(x, p)
    print(f"p={p}: {out.tolist()}  mean {out.mean().item():.2f}")
print("eval mode:", rg.dropout(x, 0.5, training=False).tolist())
print("average over every mask:", rg.average_over_masks([1.0, 2.0, 3.0], 0.5))
# Change: x to torch.ones(10000). Predict: how close does the mean get to 1?
```

## Break it
- Remove the `/ (1 - p)`: predict what happens to the next layer's input when dropout switches off in eval mode.
- Set p = 0.9: predict whether training still learns, and how noisy each step's output gets.

## Exercises
### apply-dropout
Write `apply_dropout(x, keep, p, training)`: inverted dropout with a given mask `keep` (1.0 = kept, 0.0 = dropped). In eval mode (`training=False`), or when `p == 0`, return `x` unchanged.

```python
def apply_dropout(x, keep, p, training):
    ...  # your code
```
```python solution
def apply_dropout(x, keep, p, training):
    if not training or p == 0:
        return x
    return x * keep / (1 - p)
```
```python test
x = torch.tensor([1.0, 2.0, 3.0, 4.0])
keep = torch.tensor([1.0, 0.0, 0.0, 1.0])
assert torch.allclose(apply_dropout(x, keep, 0.5, True), torch.tensor([2.0, 0.0, 0.0, 8.0]))
assert torch.allclose(apply_dropout(x, keep, 0.25, True), torch.tensor([4 / 3, 0.0, 0.0, 16 / 3]))

# Eval mode: the mask is ignored and nothing is scaled.
assert torch.equal(apply_dropout(x, keep, 0.5, False), x)

# Edge case: p = 0 keeps everything, even with an all-zero mask.
assert torch.equal(apply_dropout(x, torch.zeros(4), 0.0, True), x)
```
