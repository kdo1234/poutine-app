+++
slug = "vanishing-gradients"
tier = "core"
review = "draft"
code = ["vanishing-gradients", "residual-connection"]

why = "It is why deep networks were once untrainable, and why GPT-2 has residual connections, GELU, LayerNorm and clipping."
key_points = ["The gradient to an early layer is a product of per-layer factors", "Factors below 1 make it vanish; above 1, explode", "Residual paths, good init, GELU, normalization and clipping keep it near 1"]

[pretest]
question = "Ten layers each multiply the gradient by 0.25 on its way back. What fraction reaches the first layer?"
answer = "About one millionth: 0.25 to the 10th power."

[mistake]
wrong = "A vanishing gradient means the model has finished learning."
right = "The loss can still be high: the early layers just stop receiving a learning signal, so they never improve."

[paper]
title = "Learning long-term dependencies with gradient descent is difficult"
authors = ["Yoshua Bengio", "Patrice Simard", "Paolo Frasconi"]
venue = "IEEE Transactions on Neural Networks 5(2):157–166"
year = 1994
arxiv = ""
doi = "10.1109/72.279181"
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "layers the gradient has passed back through", y = "size of the gradient (starts at 1)" }
series = [
  { label = "sigmoid layers, best case × 0.25 each: vanishes", x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], y = [1.0, 0.25, 0.062, 0.016, 0.004, 0.001, 0.0, 0.0, 0.0, 0.0, 0.0] },
  { label = "residual layers, × (1 + 0.02) each: arrives almost whole", x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], y = [1.0, 1.02, 1.04, 1.061, 1.082, 1.104, 1.126, 1.149, 1.172, 1.195, 1.219] },
  { label = "× 1.25 each: explodes", x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], y = [1.0, 1.25, 1.56, 1.95, 2.44, 3.05, 3.81, 4.77, 5.96, 7.45, 9.31] },
]

[[cards]]
id = "predict-twenty-layers-each-multiply"
type = "predict"
front = "Twenty layers each multiply the gradient by 0.5. About how big is what reaches layer 1?"
back = "About one millionth: 0.5 to the 20th is 0.00000095."

[[cards]]
id = "why-residual-connections-stop-gradients"
type = "why"
front = "Why do residual connections stop gradients from vanishing?"
back = "x + f(x) has slope 1 + f's slope: a direct path always survives."

[[cards]]
id = "code-write-clip-norm-grads"
type = "code"
front = "Write `clip_by_norm(grads, max_norm)`: shrink a gradient longer than max_norm to that length."
exercise = "clip-by-norm"
back = "Length = √(sum of squares); multiply every entry by min(1, max_norm / length)."

[[explainers]]
title = "Numerical Stability and Initialization"
by = "Dive into Deep Learning (Zhang, Lipton, Li, Smola)"
url = "https://d2l.ai/chapter_multilayer-perceptrons/numerical-stability-and-init.html"
kind = "article"
note = "Plots the sigmoid's vanishing slope and multiplies 100 random matrices to show gradients exploding."

[[explainers]]
title = "Building makemore Part 3: Activations & Gradients, BatchNorm"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=P6sfmUTpUmc"
kind = "video"
note = "Finds saturated tanh units killing gradients in a real network, then fixes them live."
+++

## In one sentence
In a deep network, the gradient reaching early layers is a product of one factor per layer, so it can vanish or blow up.

## Picture it
Ten toll booths: lose 75% of your money at each and a dollar becomes a millionth of one; gain 25% at each and it grows ninefold. Breaks down where: a layer's factor isn't fixed; it changes with the input and during training.

## How it works
Backpropagation multiplies each layer's local slope (the chain rule). The sigmoid, $1 / (1 + e^{-x})$, squashes numbers into 0 to 1 with slope at most 0.25, so ten sigmoid layers shrink the gradient to under a millionth. Early layers stop learning. Factors above 1 compound the other way: the gradient explodes.

The fixes keep each factor near 1: well-scaled starting weights; ReLU or GELU, with slope about 1 for positive inputs; residual connections, where x + f(x) has slope 1 + f's slope; LayerNorm; and gradient clipping to cap a huge step.

## Worked example
Ten sigmoid layers at their best slope, 0.25 each: 0.25 to the 10th ≈ 0.00000095.
A real chain h = sigmoid(h), from 0: after the first layer the slopes fall below 0.25, giving about 0.00000039.
Ten factors of 1.25: about 9.3, exploding. Ten residual factors of 1 + 0.02: about 1.22, arriving almost whole.
Clipping the gradient (30, 40), of length 50, to 1: (0.6, 0.8), same direction.
```python check
import training_start as ts
assert abs(ts.gradient_through([0.25] * 10) - 0.00000095) < 1e-8 and ts.sigmoid_slope(0.0) == 0.25
assert all(ts.sigmoid_slope(x) < 0.25 for x in (0.5, -1.0, 3.0))
out, g = ts.sigmoid_chain(10, 1.0)
assert round(g * 1e7, 1) == 3.9
assert round(ts.gradient_through([1.25] * 10), 1) == 9.3
assert round(ts.gradient_through(ts.residual_factors([0.02] * 10)), 2) == 1.22
assert [round(v, 6) for v in ts.clip_by_norm([30.0, 40.0], 1.0)] == [0.6, 0.8]
assert [round(0.25 ** d, 3) for d in range(11)][2] == 0.062 and round(1.25 ** 10, 2) == 9.31 and round(1.02 ** 10, 3) == 1.219
```

## The name
- **vanishing / exploding**: the gradient shrinks or grows travelling back; the loss isn't vanishing.
- **sigmoid**: "S-shaped", after its curve.
- **saturated**: on a sigmoid's flat ends, slope almost 0.

## Try it
```python
import training_start as ts
for depth in [1, 5, 10, 20]:
    x = torch.tensor([0.0], requires_grad=True)
    h = x
    for _ in range(depth):
        h = torch.sigmoid(h)                       # one sigmoid layer
    h.sum().backward()
    residual = ts.gradient_through(ts.residual_factors([0.02] * depth))
    print(f"{depth:2d} layers: sigmoid gradient {x.grad.item():.2e}, residual {residual:.2f}")
# Change: start at x = 5.0 (a saturated sigmoid). Predict the 1-layer gradient.
```

## Break it
- Replace `torch.sigmoid(h)` with `h * 1.5`: predict the gradient after 20 layers.

## Exercises
### clip-by-norm
Write `clip_by_norm(grads, max_norm)` for a list of numbers: if the gradient's length (the square root of the sum of squares) is over `max_norm`, scale every entry so the length becomes `max_norm`. Otherwise return it unchanged.

```python
def clip_by_norm(grads, max_norm):
    ...
```
```python solution
def clip_by_norm(grads, max_norm):
    length = sum(g * g for g in grads) ** 0.5
    if length <= max_norm:
        return list(grads)
    return [g * max_norm / length for g in grads]
```
```python test
out = clip_by_norm([30.0, 40.0], 1.0)
assert abs(out[0] - 0.6) < 1e-9 and abs(out[1] - 0.8) < 1e-9
assert clip_by_norm([0.3, 0.4], 1.0) == [0.3, 0.4]            # short already: unchanged
assert clip_by_norm([0.0, 0.0], 1.0) == [0.0, 0.0]            # edge case: a zero gradient
assert abs(sum(g * g for g in clip_by_norm([-6.0, 8.0], 5.0)) ** 0.5 - 5.0) < 1e-9
```
