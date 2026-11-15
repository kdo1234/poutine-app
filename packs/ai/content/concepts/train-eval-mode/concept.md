+++
slug = "train-eval-mode"
review = "draft"
name = "Two modes every `nn.Module` remembers as a single boolean, `self.training`: `True` after `.train()` (the default the moment a module is constructed), `False` after `.eval()`. A layer that behaves differently while training than while measuring or generating—so far, only `nn.Dropout`—reads this flag to decide which behavior to run."
roots = "The flag and its recursive propagation are nn.Module's own mechanism, inherited from Torch7 (Collobert, Kavukcuoglu, and Farabet, 2011)—the same base class whose attribute-registration you saw in nn-module."
code = ["train-eval-mode"]

[paper]
title = "Automatic Differentiation in PyTorch"
authors = ["Adam Paszke", "et al."]
venue = "NIPS 2017 Autodiff Workshop"
year = 2017
arxiv = ""     # NIPS 2017 Autodiff Workshop paper; no arXiv listing found (confirmed via arXiv API search)
doi = ""       # workshop paper, not indexed on Crossref
url = ""

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "model.eval()—same output every call", x = [1, 2, 3, 4, 5], y = [0.8, 0.8, 0.8, 0.8, 0.8] },
  { label = "model.train()—dropout p=0.5 rescales or zeroes each call", x = [1, 2, 3, 4, 5], y = [1.6, 0.0, 1.6, 0.0, 0.0] },
]

[[cards]]
type = "fact"
front = "PyTorch's `nn.Module` gives every module a `self.training` flag, flipped by `.train()`/`.eval()`. Which earlier project introduced this base-class, attribute-registration style, and when?"
back = "Torch7 (Collobert, Kavukcuoglu, and Farabet, 2011). PyTorch's `nn.Module`, described in the 2017 autograd paper, carries the same mode flag forward."

[[cards]]
type = "name"
front = "Why does a module need a separate 'mode' at all—why can't `forward()` always behave the same way?"
back = "Because a few layers—so far just Dropout—are DEFINED to behave differently while training versus while measuring or generating. `self.training` is one shared boolean every layer can check, so a single call at the top switches all of them consistently instead of tracking each layer by hand."

[[cards]]
type = "predict"
front = "You construct a fresh `nn.Module` and immediately call it, without ever calling `.train()` or `.eval()`. Is dropout inside it active?"
back = "Yes—a newly constructed module starts with `self.training = True` (train mode) by default, so any `nn.Dropout` inside it is already active until something explicitly calls `.eval()`."

[[cards]]
type = "code"
front = "Build a module whose output depends on `self.training`, and confirm the flag propagates correctly from a parent module into its children."
exercise = "mode-aware-double"
back = "Read `self.training` directly in `forward()`. Calling `.eval()`/`.train()` on a PARENT module recurses into every registered child (the same registration from nn-module), flipping each child's own `self.training` the same way."
+++

## Explain

Every `nn.Module` you've built so far—`LayerNorm`, attention, the `MLP` block, the whole `GPT`—carries one more piece of state you haven't used yet: a boolean, `self.training`, set the moment the module is constructed and readable inside `forward()` at any time. `model.train()` sets it to `True`; `model.eval()` sets it to `False`. Both methods are recursive—calling one on the top-level model walks every submodule, however deeply nested, and flips its flag too. It's the exact same registration mechanism from nn-module that lets `.parameters()` find every weight in the whole tree; here it lets `.train()`/`.eval()` reach every child instead.

Why bother? Because one layer you already know, `nn.Dropout`, is *defined* to behave differently depending on this flag. In train mode, dropout zeroes a random subset of activations and rescales the rest, adding noise on purpose to fight overfitting. In eval mode, it's the identity: every activation passes through unchanged, so measuring loss or generating text is deterministic and doesn't discard information you actually want at that point. Every other layer in the reference model—`LayerNorm`, `Linear`, the attention math—completely ignores `self.training`; only `Dropout` reads it.

That's exactly why `estimate_loss`, coming up next, opens with `model.eval()` before measuring anything and closes with `model.train()` before returning: measuring loss should reflect the model's honest, noise-free predictions, but training needs to resume with dropout back on afterward. Forgetting either call is a common, silent bug—a validation loss measured with dropout still active comes out noisier and worse than it should; training resumed with dropout accidentally left off loses its regularizing effect entirely, with no error to warn you.

The flag is inherited, not something you set by hand: a freshly constructed module starts in train mode. So as long as you call `.eval()` right before measuring or generating and `.train()` right after, every module along the way ends up correctly configured on its own.

## Math

**The flag and its recursion.** For a module $M$ with direct children $C_1, \dots, C_k$ (registered exactly as in nn-module):

$$M.\text{train}(\text{mode}): \quad M.\text{training} \leftarrow \text{mode}; \quad C_i.\text{train}(\text{mode}) \text{ for each } i$$

`model.eval()` is exactly `model.train(False)`; `model.train()` with no argument defaults to `model.train(True)`. The recursion bottoms out the same way `num_params` did in nn-module—every leaf module ends up with its own flag set, no matter how deep it's nested.

**What actually reads it.** Only `nn.Dropout`'s forward pass branches on the flag. For an input $x$ and drop probability $p$ (the formula you already have from dropout):

$$\mathrm{Dropout}(x)_i = \begin{cases} x_i / (1-p) & \text{with probability } 1-p, \text{ if self.training} \\ 0 & \text{with probability } p, \text{ if self.training} \\ x_i & \text{always, if not self.training} \end{cases}$$

Train/eval mode doesn't change this formula—it's just the switch that decides which branch of it runs.

## Try it

```python
layer = nn.Dropout(0.5)
x = torch.ones(10)
print("train:", layer.training, layer(x).tolist())
layer.eval()
print("eval:", layer.training, layer(x).tolist())
layer.train()
print("train again:", layer.training, layer(x).tolist())
```

## Exercises

### mode-aware-double
Build `ModeAwareDouble`, a module that doubles its input in train mode and passes it through unchanged in eval mode.

```python
import torch.nn as nn

class ModeAwareDouble(nn.Module):
    def forward(self, x):
        ...  # your code: use self.training
```
```python solution
import torch.nn as nn

class ModeAwareDouble(nn.Module):
    def forward(self, x):
        return x * 2 if self.training else x
```
```python test
import torch.nn as nn

class Parent(nn.Module):
    def __init__(self):
        super().__init__()
        self.child = ModeAwareDouble()

    def forward(self, x):
        return self.child(x)

m = ModeAwareDouble()
x = torch.tensor([1.0, 2.0, 3.0])

# New modules start in train mode by default.
assert m.training is True
assert torch.allclose(m(x), x * 2)

m.eval()
assert m.training is False
assert torch.allclose(m(x), x)

# Edge case: .eval()/.train() on a PARENT module recurses into its children --
# you never have to set a nested submodule's flag by hand.
parent = Parent()
parent.eval()
assert parent.child.training is False
assert torch.allclose(parent(x), x)

parent.train()
assert parent.child.training is True
assert torch.allclose(parent(x), x * 2)
```
