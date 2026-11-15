+++
id = "adam-step"
phase = 1
title = "One Adam step"
pages = ["gradient-descent", "adam"]
hints = [
  "Update both running averages first: m keeps b1 of itself plus (1 − b1) × g; v does the same with b2 and g².",
  "Bias correction: divide m by 1 − b1 ** t and v by 1 − b2 ** t. On step 1 that undoes starting at zero.",
  "Step theta by lr × corrected m ÷ (square root of corrected v + eps). Return the uncorrected m and v.",
]
+++

From memory, write `adam_step(theta, m, v, g, t, lr=0.1, b1=0.9, b2=0.999, eps=1e-8)`: one Adam update of a single parameter `theta`, all plain numbers. `m` and `v` are its running averages of the gradient and the gradient squared, `g` is this step's gradient and `t` counts steps from 1. Return the new `(theta, m, v)`.

```python
def adam_step(theta, m, v, g, t, lr=0.1, b1=0.9, b2=0.999, eps=1e-8):
    # Plain floats in, plain floats out: return (theta, m, v).
    pass
```
```python solution
def adam_step(theta, m, v, g, t, lr=0.1, b1=0.9, b2=0.999, eps=1e-8):
    m = b1 * m + (1 - b1) * g
    v = b2 * v + (1 - b2) * g ** 2
    m_hat, v_hat = m / (1 - b1 ** t), v / (1 - b2 ** t)
    return theta - lr * m_hat / (v_hat ** 0.5 + eps), m, v
```
```python test
for g in (0.01, 10.0):
    out = adam_step(1.0, 0.0, 0.0, g, 1)
    assert out is not None, "return (theta, m, v)"
    theta, m, v = out
    assert abs((1.0 - theta) - 0.1) < 1e-5, \
        f"step 1 moves theta by about lr = 0.1 whatever the gradient's size (bias correction); g = {g} moved it {1.0 - theta:.5f}"
    assert abs(m - 0.1 * g) < 1e-9 * max(1, g), f"after step 1, m = 0.1 x g = {0.1 * g}; got {m} (return m before bias correction)"
    assert abs(v - 0.001 * g * g) < 1e-9 * max(1, g * g), f"after step 1, v = 0.001 x g^2 = {0.001 * g * g}; got {v}"
theta, m, v = adam_step(-2.0, 0.0, 0.0, -10.0, 1)
assert abs(theta - (-1.9)) < 1e-5, "a negative gradient moves theta up"
# Step 2 by hand: g = 10, then g = 2.
theta, m, v = adam_step(1.0, 0.0, 0.0, 10.0, 1)          # theta 0.9, m 1.0, v 0.1
theta, m, v = adam_step(theta, m, v, 2.0, 2)
m2 = 0.9 * 1.0 + 0.1 * 2.0                               # 1.1
v2 = 0.999 * 0.1 + 0.001 * 4.0                           # 0.1039
step = 0.1 * (m2 / (1 - 0.9 ** 2)) / ((v2 / (1 - 0.999 ** 2)) ** 0.5 + 1e-8)   # about 0.0803
assert abs(m - m2) < 1e-9 and abs(v - v2) < 1e-9, f"step 2: m = {m2}, v = {v2}; got {m}, {v}"
assert abs(theta - (0.9 - step)) < 1e-6, f"step 2 should end at {0.9 - step:.6f} (use 1 - b ** t with t = 2); got {theta}"
```
