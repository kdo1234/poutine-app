+++
slug = "nn-module"
review = "draft"
name = "The base class every piece of a PyTorch model inherits from. Assign a submodule or a parameter to an attribute inside `__init__` and nn.Module registers it automatically — no manual bookkeeping — so calling `.parameters()` on the outermost module finds every parameter nested anywhere inside it. Calling a module like a function (`block(x)`) runs its `forward` method."
code = ["nn-module"]

[paper]
title = "Torch7: A Matlab-like Environment for Machine Learning"
authors = ["Ronan Collobert", "Koray Kavukcuoglu", "Clement Farabet"]
venue = "NIPS 2011 BigLearn Workshop"
year = 2011
arxiv = ""
doi = ""       # VERIFY: workshop paper, no DOI confirmed from a primary source.
url = ""

[viz]
primitive = "shape"
[viz.params]
[[viz.params.tensors]]
name = "block.ln_1.weight"
shape = ["C"]
dims = ["C"]
[[viz.params.tensors]]
name = "block.attn.c_proj.weight"
shape = ["C", "C"]
dims = ["C", "C"]
[[viz.params.tensors]]
name = "block.mlp.c_fc.weight"
shape = ["4C", "C"]
dims = ["H", "C"]

[[cards]]
type = "fact"
front = "Which project introduced the module-composition style (assign a submodule as an attribute, get it auto-registered) that PyTorch's `nn.Module` continues, and when?"
back = "Torch7 (Collobert, Kavukcuoglu, and Farabet, 2011). PyTorch, released in 2016, carried the same idea forward as `nn.Module`."

[[cards]]
type = "name"
front = "Why call it a \"module\"?"
back = "Same sense as a software module: a self-contained unit with its own state (parameters) and behavior (`forward`), that can itself contain other modules — the same composability idea as building programs out of smaller functions, applied to networks."

[[cards]]
type = "shape"
front = "A `Block` has an `attn` submodule whose `c_proj` is `nn.Linear(128, 128)`. What name does `block.named_parameters()` give that weight, and what shape does it report?"
back = "`\"attn.c_proj.weight\"` (dotted path down to the parameter) — shape `(128, 128)`, `nn.Linear`'s stored `(out_features, in_features)` layout."

[[cards]]
type = "shape"
front = "Inside `__init__`, you write `self.blocks = [Block(config) for _ in range(4)]` — a plain Python list — instead of `nn.ModuleList([...])`. Does `.parameters()` find the four blocks' parameters?"
back = "No. `nn.Module` only auto-registers attributes that are themselves `nn.Module`s or `nn.Parameter`s (or a container built for this, like `nn.ModuleList`). A plain Python list is invisible to that machinery — its contents' parameters simply won't show up."

[[cards]]
type = "code"
front = "Build `DoubleLinear`, a tiny `nn.Module` with two `nn.Linear(n, n)` submodules applied one after the other."
exercise = "double-linear"
back = "Assign both as attributes in `__init__` (`self.first = nn.Linear(n, n)`, `self.second = nn.Linear(n, n)`) — plain attribute assignment is all `nn.Module` needs to register them — then chain them in `forward`."
+++

## Explain

Every model piece you've built so far — `LayerNorm`, `CausalSelfAttention`, and the `MLP` block from the last concept — is a subclass of `nn.Module`, PyTorch's base class for anything with learnable state. Subclassing it and calling `super().__init__()` buys you two things for free.

First: **automatic registration**. Assign an `nn.Parameter` or another `nn.Module` to `self.something` inside `__init__`, and `nn.Module` notices and tracks it — no separate "register this" call needed. That's why `LayerNorm`'s `self.weight = nn.Parameter(...)` and an attention block's `self.attn = CausalSelfAttention(...)` both just work: plain Python attribute assignment is the entire registration mechanism. Because it's automatic and recursive, calling `.parameters()` on the outermost module walks every submodule, however deeply nested, and returns every parameter in the whole tree — you never manually collect them yourself.

Second: **`forward` via `__call__`**. Calling a module instance like a function — `self.attn(x)`, `block(x)` — doesn't call `forward` directly; it calls `__call__`, which `nn.Module` defines to run some bookkeeping and then invoke your `forward(...)` method. You write `forward`, but you call the module itself.

The code below is `Block`, the class that will become the transformer block in two concepts: notice it does nothing but assign four submodules as plain attributes in `__init__` (`ln_1`, `attn`, `ln_2`, `mlp` — all things you already know) and call them in sequence inside `forward`. There's no special wiring — attribute assignment and `nn.Module`'s bookkeeping are the entire mechanism that turns four separate pieces into one composed unit whose parameters are all reachable from the top.

## Math

**Parameter counting is recursive.** For a module $M$ with direct parameters $P_M$ and submodules $M_1, \ldots, M_k$:

$$\mathrm{num\_params}(M) = \sum_{p \in P_M} \mathrm{numel}(p) \;+\; \sum_{i=1}^k \mathrm{num\_params}(M_i)$$

This is exactly why `.parameters()` on a `GPT` model finds every weight in every layer of every block: the recursion bottoms out at each individual `nn.Parameter`, and every level in between just forwards the sum upward. Nothing about a module's own code needs to know how many parameters live inside a submodule it contains — that submodule answers for itself.

## Try it

```python
class Wrapper(nn.Module):
    def __init__(self):
        super().__init__()
        self.good = nn.ModuleList([nn.Linear(4, 4) for _ in range(3)])  # auto-registered
        self.bad = [nn.Linear(4, 4) for _ in range(3)]                  # plain list: invisible
w = Wrapper()
names = [name for name, _ in w.named_parameters()]
print("parameters nn.Module actually finds:", names)
print("found all 3 ModuleList linears' weights:", sum("good" in n for n in names) == 3)
print("found any of the plain-list linears:", any("bad" in n for n in names))
```

## Exercises

### double-linear
Build a tiny two-submodule `nn.Module`: two `nn.Linear(n, n)` layers, applied one after the other.

```python
import torch.nn as nn

class DoubleLinear(nn.Module):
    def __init__(self, n):
        super().__init__()
        ...  # assign two nn.Linear(n, n) submodules: self.first, self.second

    def forward(self, x):
        ...  # apply self.first, then self.second
```
```python solution
import torch.nn as nn

class DoubleLinear(nn.Module):
    def __init__(self, n):
        super().__init__()
        self.first = nn.Linear(n, n)
        self.second = nn.Linear(n, n)

    def forward(self, x):
        return self.second(self.first(x))
```
```python test
import torch.nn as nn

model = DoubleLinear(4)

# Both submodules were auto-registered as nn.Linear instances.
assert isinstance(model.first, nn.Linear)
assert isinstance(model.second, nn.Linear)

# .parameters() finds all four tensors (weight + bias, for each of the two layers).
params = list(model.parameters())
assert len(params) == 4

# Forward pass preserves shape and matches manual composition.
x = torch.randn(3, 4)  # (B=3, n=4)
out = model(x)
assert out.shape == (3, 4)
assert torch.allclose(out, model.second(model.first(x)))

# Edge case: a single-row batch still works.
x1 = torch.randn(1, 4)
assert model(x1).shape == (1, 4)
```
