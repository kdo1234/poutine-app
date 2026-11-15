+++
id = "jepa-step"
phase = 5
title = "A JEPA loss and its target update"
pages = ["representation-collapse", "jepa"]
hints = [
  "The target keeps most of its old value: decay × target + (1 − decay) × online.",
  "Encode with `x @ W.T`. The target side gets `.detach()`: that's the stop-gradient.",
  "Sum the squared differences in each row, then average over the rows.",
]
+++

From memory, write `ema_update(target, online, decay=0.99)`, which moves the target encoder's numbers a little toward the online encoder's. Then write `jepa_loss(visible, hidden, enc, predictor, target_enc)`: encode the visible parts, predict the hidden parts' embeddings, and compare with the target encoder's embeddings of the hidden parts, with no gradient into the target. All weights are (out, in) matrices, applied as `x @ W.T`.

```python
def ema_update(target, online, decay=0.99):
    pass

def jepa_loss(visible, hidden, enc, predictor, target_enc):
    # visible, hidden: (N, 2). enc, predictor, target_enc: (2, 2). Return a 0-d tensor.
    pass
```
```python solution
def ema_update(target, online, decay=0.99):
    return decay * target + (1 - decay) * online

def jepa_loss(visible, hidden, enc, predictor, target_enc):
    guess = (visible @ enc.T) @ predictor.T
    answer = (hidden @ target_enc.T).detach()
    return ((guess - answer) ** 2).sum(dim=-1).mean()
```
```python test
new = ema_update(torch.tensor([1.0, 0.0]), torch.tensor([0.8, 1.0]))
assert new is not None and torch.allclose(new, torch.tensor([0.998, 0.01]), atol=1e-6), "keep 99% of the old target"
assert torch.allclose(ema_update(torch.tensor([1.0, 0.0]), torch.tensor([0.8, 1.0]), decay=0.0), torch.tensor([0.8, 1.0])), \
    "decay 0 copies the online encoder"
v = torch.tensor([[2.0, 1.0], [-2.0, 1.0]])
h = torch.tensor([[2.0, -1.0], [-2.0, -1.0]])
enc = torch.tensor([[1.0, 1.0], [0.0, 1.0]], requires_grad=True)
target_enc = torch.tensor([[1.0, 1.0], [0.0, 1.0]], requires_grad=True)
predictor = torch.tensor([[1.0, 0.0], [0.0, 0.5]])
loss = jepa_loss(v, h, enc, predictor, target_enc)
assert loss is not None and abs(loss.item() - 6.25) < 1e-5, f"expected 6.25, got {None if loss is None else loss.item()}"
loss.backward()
assert target_enc.grad is None, "the target encoder must get no gradient: detach its output"
assert enc.grad is not None, "the context encoder learns from this loss"
```
