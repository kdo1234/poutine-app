+++
slug = "backpropagation"
tier = "core"
review = "checked"
code = ["backpropagation"]

why = "It gets the slope of every parameter in one backward pass, which makes training huge models possible."
key_points = ["The forward pass records every operation in a graph", "Walking the graph backward applies the chain rule at each step", "One backward pass costs about the same as one forward pass"]

[pretest]
question = "If a value feeds two later steps, how are the two slopes coming back combined?"
answer = "They are added together."

[mistake]
wrong = "Backpropagation is the step that changes the weights."
right = "It only works out each weight's slope and stores it in .grad. Gradient descent then uses those slopes to change the weights."

[paper]
title = "Learning representations by back-propagating errors"
authors = ["David E. Rumelhart", "Geoffrey E. Hinton", "Ronald J. Williams"]
venue = "Nature, vol. 323, pp. 533-536"
year = 1986
arxiv = ""
doi = "10.1038/323533a0"
url = ""

[viz]
bespoke = "backprop-stepper"
[viz.params]
expression = "(a+b)*(a-b)"
values = { a = 3, b = 2 }

[[cards]]
id = "name-back-propagation"
type = "name"
front = "Why \"back\"-propagation?"
back = "It walks the same graph as the forward pass, but output-to-input."

[[cards]]
id = "predict-if-feeds-branches-way"
type = "predict"
front = "If `a` feeds two branches on the way to the loss, is its gradient the sum or the biggest of both paths?"
back = "The sum — every path's contribution adds in."

[[cards]]
id = "picture-graph-b-b-node"
type = "picture"
front = "On the graph for (a+b)(a−b), which node's gradient sums two path-contributions?"
back = "a — it feeds both (a+b) and (a−b)."
[cards.viz]
bespoke = "backprop-stepper"
[cards.viz.params]
expression = "(a+b)*(a-b)"

[[explainers]]
title = "The spelled-out intro to neural networks and backpropagation: building micrograd"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=VMj-3S1tku0"
kind = "video"
note = "Builds a tiny autograd by hand on small expressions, filling each node's grad backward; the canonical explainer."

[[explainers]]
title = "Backpropagation, intuitively | Deep Learning Chapter 3"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=Ilg3gGewQ5U"
kind = "video"
note = "No-math animation of 'which nudges help most', propagating desired changes backward through layers."

[[explainers]]
title = "Calculus on Computational Graphs: Backpropagation"
by = "Christopher Olah"
url = "https://colah.github.io/posts/2015-08-Backprop/"
kind = "article"
note = "Shows why reverse mode gets every slope in one pass while forward mode needs one pass per input."
+++

## In one sentence
Backpropagation walks the computation backward from the loss, multiplying local slopes with the chain rule, to get every parameter's slope in one pass.

## Picture it
Tracing blame backward: after a bad final score, you work back through every decision that led to it, crediting or blaming each one by how much it swayed the outcome. Breaks down where: it needs the forward computation recorded first — no blame-tracing without a record.

## How it works
The forward pass builds a graph: every operation records its inputs. Backpropagation walks that graph backward from the loss, applying the chain rule at each step: a step's slope = the slope arriving from the loss side × its own local slope. If a value fed two later steps, its slope is the SUM of what comes back through each. One backward pass gives every parameter's slope for about the cost of one forward pass. PyTorch's autograd does exactly this; `.grad` adds up across calls, so training clears it before each one:

```python
loss.backward()   # walk the graph backward, filling every parameter's .grad
```

## Worked example
a = 3, b = 2: u = a+b = 5, v = a−b = 1, L = u·v = 5
L = u·v, so nudging u moves L by v (1) per unit; nudging v moves L by u (5).
a feeds both: via u 1·1, via v 5·1 (arriving × local), so ∂L/∂a = 1 + 5 = 6
b feeds both: via u 1·1, via v 5·(−1), so ∂L/∂b = 1 − 5 = −4
```python check
a, b = 3.0, 2.0
u, v = a + b, a - b
L = u * v
assert (u, v, L) == (5.0, 1.0, 5.0)
dLda = v * 1 + u * 1       # via u, plus via v
dLdb = v * 1 + u * (-1)    # via u, plus via v (v = a - b falls as b rises)
assert dLda == 6.0 and dLda == 2 * a
assert dLdb == -4.0 and dLdb == -2 * b
```

## The name
- **backprop / autograd / backward pass**: the algorithm, PyTorch's automatic version of it, and running it (`loss.backward()`).

## Try it
```python
a = torch.tensor(3.0, requires_grad=True)   # requires_grad: record ops on a, fill a.grad
b = torch.tensor(2.0, requires_grad=True)
L = (a + b) * (a - b)
L.backward()
print("dL/da:", a.grad.item(), " dL/db:", b.grad.item())
# Change: reuse a as (a+b)*(a-b)*a. Predict: does a.grad's shape or just its value change?
```

## Break it
- Call `.backward()` twice without clearing gradients — predict: does `a.grad` double, or reset?
- Create `b` without `requires_grad=True` — predict: does `b.grad` still get computed?
