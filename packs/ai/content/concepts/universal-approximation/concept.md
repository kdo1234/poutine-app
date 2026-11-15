+++
slug = "universal-approximation"
tier = "core"
review = "draft"
code = ["universal-approximation"]

why = "It's why one kind of network can learn so many different tasks, and why the promise has limits."
key_points = ["Each ReLU unit adds one kink; enough kinks follow any curve", "Doubling the width quarters the gap on a smooth curve", "It promises weights exist, not that training finds them"]

[pretest]
question = "Can one hidden layer of ReLUs, made wide enough, follow any continuous curve on 0 to 1 as closely as you like?"
answer = "Yes: that's the universal approximation theorem."

[mistake]
wrong = "A wide enough network can fit anything, so training a big one will learn any task."
right = "The theorem says good weights exist. How many units, whether gradient descent finds them, and how new inputs fare are separate questions."

[paper]
title = "Approximation by superpositions of a sigmoidal function"
authors = ["George Cybenko"]
venue = "Mathematics of Control, Signals and Systems"
year = 1989
arxiv = ""
doi = "10.1007/BF02551274"
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "x", y = "output" }
[[viz.params.series]]
label = "the curve: x × x"
x = [0.0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1.0]
y = [0.0, 0.0025, 0.01, 0.0225, 0.04, 0.0625, 0.09, 0.1225, 0.16, 0.2025, 0.25, 0.3025, 0.36, 0.4225, 0.49, 0.5625, 0.64, 0.7225, 0.81, 0.9025, 1.0]
[[viz.params.series]]
label = "2 ReLU units: widest gap 1/16"
x = [0.0, 0.5, 1.0]
y = [0.0, 0.25, 1.0]
[[viz.params.series]]
label = "4 ReLU units: widest gap 1/64"
x = [0.0, 0.25, 0.5, 0.75, 1.0]
y = [0.0, 0.0625, 0.25, 0.5625, 1.0]

[[cards]]
id = "predict-2-relu-units-fit"
type = "predict"
front = "2 ReLU units fit x × x on 0 to 1 with a widest gap of 1/16. What is the gap with 8 units?"
back = "1/256: each doubling of the width quarters the gap."

[[cards]]
id = "why-doesn-t-theorem-mean"
type = "why"
front = "Why doesn't the theorem mean a big enough network will learn any task?"
back = "It promises good weights exist, not that training finds them or that they generalize."

[[cards]]
id = "code-write-ramp-sum-x"
type = "code"
front = "Write `ramp_sum(x, knots, weights, bias)`: bias plus each weight times relu(x − its knot)."
exercise = "ramp-sum"
back = "`bias + sum(w * max(0.0, x - k) for k, w in zip(knots, weights))`."

[[explainers]]
title = "Why Neural Networks can learn (almost) anything"
by = "Emergent Garden"
url = "https://www.youtube.com/watch?v=0QczhVg5HaI"
kind = "video"
note = "Animates a network bending lines into any shape, then fitting harder and harder functions."

[[explainers]]
title = "Universal approximation theorem"
by = "Wikipedia"
url = "https://en.wikipedia.org/wiki/Universal_approximation_theorem"
kind = "article"
note = "The exact statements, the ReLU and deep-and-narrow versions, and who proved what when."
+++

## In one sentence
Universal approximation: one hidden layer of bends, made wide enough, can follow any continuous curve on a bounded range as closely as you like.

## Picture it
Bending a straight wire along a drawing, one kink at a time: more kinks, closer fit. Breaks down where: the theorem promises good kinks exist, not how many, or where they go.

## How it works
Take the MLP block with one input and one output. Hidden unit i computes relu(x − kᵢ): zero until its knot kᵢ, then a ramp. The output adds the ramps, each times a weight, the change of slope at that knot:

```python
h = torch.relu(x.unsqueeze(1) - knots.unsqueeze(0))  # (N, n): unit i, a ramp from knot i
return h @ weights + bias                            # (N,): add the ramps, each scaled
```

The sum is straight pieces joining dots on the curve; more units, closer fit. Cybenko, and Hornik, Stinchcombe and White, proved it in 1989 for S-shaped bends; ReLU works too. It does not say how many units a curve needs, whether gradient descent finds the weights, or how the fit does on inputs it never saw.

## Worked example
Fit x × x on 0 to 1 with 2 units, knots 0 and 0.5. Dots: (0, 0), (0.5, 0.25), (1, 1).
Slopes: 0.25 / 0.5 = 0.5, then 0.75 / 0.5 = 1.5. Weights: 0.5, and 1.5 − 0.5 = 1.
At x = 0.75: 0.5 × 0.75 + 1 × 0.25 = 0.625. The curve says 0.5625: off by 0.0625 = 1/16, the widest gap.
Widest gaps: 1 unit 1/4, 2 units 1/16, 4 units 1/64, 8 units 1/256. Doubling the width quarters the gap.

```python check
import big_ideas as bi
knots, weights, bias = bi.relu_fit(bi.square, 2)
assert knots.tolist() == [0.0, 0.5] and weights.tolist() == [0.5, 1.0] and bias == 0.0
assert 0.25 / 0.5 == 0.5 and 0.75 / 0.5 == 1.5 and 1.5 - 0.5 == 1
out = bi.relu_net(torch.tensor([0.75]), knots, weights, bias).item()
assert abs(out - 0.625) < 1e-6 and abs(0.5 * 0.75 + 1 * 0.25 - 0.625) < 1e-12
assert 0.75 ** 2 == 0.5625 and abs(0.625 - 0.5625 - 1 / 16) < 1e-12
for width, gap in [(1, 1 / 4), (2, 1 / 16), (4, 1 / 64), (8, 1 / 256)]:
    assert abs(bi.max_error(bi.square, width) - gap) < 1e-5
```

## The name
- **universal**: works for every continuous curve on a bounded range, not for every task.
- **approximation**: as close as you ask, never promised exact.

## Try it
```python
import math
import big_ideas as bi
for width in [1, 2, 4, 8, 16]:
    print(f"{width:2d} units: widest gap on x*x {bi.max_error(bi.square, width):.5f}")
wiggly = lambda x: math.sin(6 * x)                  # a curve with more bends
for width in [2, 4, 8, 16]:
    print(f"{width:2d} units: widest gap on the wiggly curve {bi.max_error(wiggly, width):.5f}")
print(bi.relu_fit(bi.square, 4))                    # knots, weights (slope changes), bias
# Change: width to 32. Predict the gap on x*x before you run it.
```

## Break it
- Fit `lambda x: abs(x - 0.5)` with 2 units, then 3: predict which width fits it exactly, and why.

## Exercises
### ramp-sum
Write `ramp_sum(x, knots, weights, bias)` for one number `x`: `bias`, plus each weight times relu(x − its knot), where relu(z) is `max(0.0, z)`. This is the one-hidden-layer network above, on plain numbers.

```python
def ramp_sum(x, knots, weights, bias):
    ...
```
```python solution
def ramp_sum(x, knots, weights, bias):
    return bias + sum(w * max(0.0, x - k) for k, w in zip(knots, weights))
```
```python test
out = ramp_sum(0.75, [0.0, 0.5], [0.5, 1.0], 0.0)
assert out is not None and abs(out - 0.625) < 1e-12, "the worked example: 0.375 + 0.25"
assert ramp_sum(0.25, [0.0, 0.5], [0.5, 1.0], 0.0) == 0.125, "before the second knot, only one ramp is on"
assert ramp_sum(-1.0, [0.0, 0.5], [0.5, 1.0], 0.3) == 0.3, "left of every knot: just the bias"
assert ramp_sum(0.5, [], [], 2.0) == 2.0, "no units: a flat line"
assert abs(ramp_sum(0.9, [0.0, 0.3], [1.0, -2.0], 0.0) - (0.9 - 1.2)) < 1e-12, "negative weights bend down"
```
