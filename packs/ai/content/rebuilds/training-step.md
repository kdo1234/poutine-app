+++
id = "training-step"
phase = 1
title = "One training step"
pages = ["cross-entropy-loss", "backpropagation", "adam", "training-loop"]
hints = [
  "Four moves: run the model, measure the loss, work out the gradients, step the weights.",
  "`F.cross_entropy` wants 2-D scores and 1-D targets: flatten with `.view(-1, V)` and `.view(-1)`.",
  "Clear old gradients with `optimizer.zero_grad()` before `loss.backward()`, then `optimizer.step()`. Return `loss.item()`.",
]
+++

From memory, write `train_step(model, x, y, optimizer)`: one step of the training loop. `model(x)` returns scores of shape (B, T, V) for token ids `x` of shape (B, T); `y` holds the right next tokens, shape (B, T). Update the weights once and return the loss as a plain number.

```python
def train_step(model, x, y, optimizer):
    # model(x): (B, T, V) scores. y: (B, T) targets. Return the loss as a float.
    pass
```
```python solution
def train_step(model, x, y, optimizer):
    logits = model(x)
    V = logits.shape[-1]
    loss = F.cross_entropy(logits.view(-1, V), y.view(-1))
    optimizer.zero_grad()
    loss.backward()
    optimizer.step()
    return loss.item()
```
```python test
torch.manual_seed(0)
model = nn.Embedding(3, 3)            # a 9-number toy: row i holds the scores after token i
x = torch.tensor([[0, 1, 2, 0]])
y = torch.tensor([[1, 2, 0, 1]])
opt = torch.optim.AdamW([{"params": list(model.parameters()), "weight_decay": 0.0}], lr=0.1)
want = F.cross_entropy(model(x).view(-1, 3), y.view(-1)).item()
model.weight.grad = torch.randn(3, 3) * 100   # stale gradient from "last step"
fresh = nn.Embedding(3, 3)
fresh.load_state_dict(model.state_dict())
F.cross_entropy(fresh(x).view(-1, 3), y.view(-1)).backward()
before = model.weight.detach().clone()
got = train_step(model, x, y, opt)
assert isinstance(got, float), "return loss.item(), a plain number"
assert abs(got - want) < 1e-5, f"the loss should be {want:.4f} (measured before the update), got {got}"
assert not torch.allclose(model.weight.detach(), before), "the weights should change"
g = model.weight.grad
assert g is None or torch.allclose(g, fresh.weight.grad, atol=1e-5) or torch.allclose(g, torch.zeros(3, 3)), \
    "last step's gradient leaked in: clear gradients before backward()"
losses = [train_step(model, x, y, opt) for _ in range(30)]
assert losses[-1] < 0.5 * want, f"the loss should fall with repeated steps: {want:.3f} -> {losses[-1]:.3f}"
```
