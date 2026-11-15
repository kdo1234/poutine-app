+++
id = "sae-forward"
phase = 7
title = "A sparse autoencoder's forward pass"
pages = ["sparse-autoencoders"]
hints = [
  "Features: f = relu(h @ E.T + b). The ReLU is what makes most of them exactly 0.",
  "Rebuild: f @ D. Error: squared difference with h, summed per row, averaged over rows.",
  "Add l1 × the sum of |f| per row, averaged over rows.",
]
+++

From memory, write `sae_forward(h, E, b, D, l1)`: a sparse autoencoder's forward pass. `h` holds N activations, shape (N, d). The encoder `E` is (m, d) with bias `b` (m,); the decoder `D` is (m, d), one direction per feature. Return `(f, loss)`: the features, shape (N, m), and the loss, rebuild error plus `l1` times how much the features are on.

```python
def sae_forward(h, E, b, D, l1):
    # Return (f, loss): f is (N, m), loss is a 0-d tensor.
    pass
```
```python solution
def sae_forward(h, E, b, D, l1):
    f = torch.relu(h @ E.T + b)
    error = ((h - f @ D) ** 2).sum(dim=-1).mean()
    return f, error + l1 * f.abs().sum(dim=-1).mean()
```
```python test
import interpretability as ip
E, b, D = ip.toy_sae()
names, h = ip.sae_inputs()
out = sae_forward(h, E, b, D, 0.1)
assert out is not None, "return (f, loss)"
f, loss = out
assert tuple(f.shape) == (4, 3), "one row of features per activation"
assert (f >= 0).all(), "features can't be negative: apply the ReLU"
want = torch.tensor([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0], [0.5, 0.5, 0.0]])
assert torch.allclose(f, want, atol=1e-5), f"got {f.tolist()}"
assert abs(loss.item() - 0.1625) < 1e-4, f"expected 0.1625, got {loss.item():.4f}"
assert abs(sae_forward(h, E, b, D, 0.0)[1].item() - 0.0625) < 1e-4, "with l1 = 0 only the rebuild error is left"
```
