+++
slug = "micrograd"
review = "draft"
name = "Not 'micro' as in small-scale training — micro as in minimal code: the entire reverse-mode autodiff engine that PyTorch's `backward()` runs, in a few dozen lines of Python you write and test yourself."
code = []

[paper]
title = "micrograd"
authors = ["Andrej Karpathy"]
venue = "GitHub repository (github.com/karpathy/micrograd)"
year = 2020
arxiv = ""
doi = ""
url = "https://github.com/karpathy/micrograd"

[viz]
primitive = "graph"
[viz.params]
nodes = [
  { id = "a", label = "a", value = 0.5, grad = -0.198 },
  { id = "b", label = "b", value = -1.2, grad = 0.495 },
  { id = "c", label = "a*b", value = -0.6, grad = 0.990 },
  { id = "d", label = "a*b+a", value = -0.1, grad = 0.990 },
  { id = "out", label = "tanh(a*b+a)", value = -0.0997, grad = 1 },
]
edges = [
  { from = "a", to = "c", op = "*" },
  { from = "b", to = "c", op = "*" },
  { from = "c", to = "d", op = "+" },
  { from = "a", to = "d", op = "+" },
  { from = "d", to = "out", op = "tanh" },
]
stepper = "backward"

[[cards]]
type = "fact"
front = "What is micrograd, and who built it?"
back = "A roughly 150-line scalar-valued automatic differentiation engine written by Andrej Karpathy (2020), built to teach exactly the mechanism behind PyTorch's `autograd` without any of the tensor or performance machinery."

[[cards]]
type = "name"
front = "Why build a tiny `Value` class instead of just trusting PyTorch's `autograd`?"
back = "Every operation is a few lines of plain Python: forward computes a number, and stores a closure that pushes a gradient backward through that ONE operation. Chain those closures together in reverse topological order and you've implemented exactly what `loss.backward()` does at scale — nothing about real autograd is conceptually hidden from you anymore."

[[cards]]
type = "formula"
front = "For `out = a * b` in micrograd's `Value` class, `_backward` sets: a.grad += ▢ ; b.grad += ▢"
back = "a.grad += b.data * out.grad ; b.grad += a.data * out.grad — the product rule, using the OTHER value's data and the gradient that already arrived at `out`."

[[cards]]
type = "order"
front = "Order these steps inside `Value.backward()`: run every node's `_backward` closure in that (reversed) order · set the output Value's own `.grad` to 1.0 · depth-first search from the output, visiting a node's inputs before appending the node itself, then reverse the resulting list"
back = "Depth-first search from the output, visiting a node's inputs before appending the node itself, then reverse the resulting list -> set the output Value's own `.grad` to 1.0 -> run every node's `_backward` closure in that (reversed) order."

[[cards]]
type = "code"
front = "Complete `Value.__add__` and `Value.__mul__`."
exercise = "value-add-mul"
back = "Sum rule: both grads get `+= out.grad`. Product rule: each grad gets `+= (the OTHER value's data) * out.grad`."
+++

## Explain

You've now seen backpropagation described in the abstract: forward pass, then a reverse walk applying the chain rule at every node. This project makes it concrete by having you build the whole engine — forward pass, graph construction, and the backward walk — in plain Python, on plain numbers.

The engine is a single class, `Value`, wrapping one number. Every arithmetic operation you overload (`+`, `*`, and one nonlinearity, `tanh`) does two things: it computes the forward result as an ordinary number, AND it stashes a small closure — `_backward` — that knows how to push a gradient from the output back onto its inputs, using that operation's local derivative. Building an expression out of `Value`s (like `d = a * b + c`) silently builds the computational graph alongside the arithmetic; you never construct the graph explicitly.

Calling `.backward()` on the final `Value` does exactly what the previous concept described: build a reverse topological order by walking backward through each node's recorded inputs, set the output's own gradient to 1.0, then run every node's stored `_backward` closure in that order. Because you write `_backward` to `+=` into `.grad` rather than overwrite it, a `Value` used in more than one place correctly accumulates gradient contributions from every path — the same multivariable chain rule, now visible as one line of code (`self.grad += ...`) instead of a subscript in a formula.

This project lives outside `gpt2_reference.py` entirely — there's no GPT-2 code slice to read here, because you're writing the engine those slices quietly depend on, not reading a piece of the model. PyTorch's real `autograd`, which you'll meet next, is this same idea — the same closures-on-a-graph trick — scaled up to run on whole tensors instead of one Python float at a time, and written in fast compiled code instead of pure Python.

## Math

**The `Value` node.** Each `Value` wraps a number `data`, an accumulator `grad` (initialized to 0.0), a set of input `Value`s `_prev`, and a closure `_backward` that pushes gradient onto those inputs.

**Sum rule.** For `out = a + b`: $\partial\text{out}/\partial a = 1$, $\partial\text{out}/\partial b = 1$. So `_backward` does `a.grad += out.grad` and `b.grad += out.grad`.

**Product rule.** For `out = a * b`: $\partial\text{out}/\partial a = b$, $\partial\text{out}/\partial b = a$. So `_backward` does `a.grad += b.data * out.grad` and `b.grad += a.data * out.grad`.

**Why `+=`, not `=`.** A `Value` can appear as an input to more than one operation (e.g. `y = x + x`, or `x` reused two lines later). Each place `x` is used contributes its own term to `dL/dx` via the multivariable chain rule from the previous concept; overwriting `.grad` would silently drop every contribution but the last.

**Topological order.** `backward()` builds the order by depth-first search from the output: visit a node's inputs before appending the node itself to the list, then reverse that list. Every input therefore appears in the list AFTER every node that uses it — so by the time `backward()` reaches a node in the reversed list, every downstream node that could add to its `.grad` has already run.

**Checking your work.** For any scalar function $f$ built from `Value`s, the numerical (finite-difference) estimate $\dfrac{f(x+h) - f(x-h)}{2h}$ should match `x.grad` after `.backward()`, to within the error the chosen $h$ introduces — that's exactly what the hidden tests check.

## Try it

```python
class V:
    def __init__(s, x): s.x, s.grad = x, 0.0

# out = a * b; the local (product-rule) derivative of each input is the OTHER value's data.
for av, bv in [(2.0, -3.0), (5.0, 5.0)]:
    a, b = V(av), V(bv)
    out_grad = 1.0
    a.grad = b.x * out_grad   # d(out)/da = b
    b.grad = a.x * out_grad   # d(out)/db = a
    print(f"a={av}, b={bv} -> a.grad={a.grad}, b.grad={b.grad}")
```

## Exercises

### value-add-mul
Complete `Value.__add__` and `Value.__mul__`: compute the forward result, and store a `_backward` closure on the output that adds the correct contribution into each input's `.grad`, using the sum and product rules. `backward()` (the topological walk) is already written for you below.

```python
class Value:
    def __init__(self, data, _children=()):
        self.data = data
        self.grad = 0.0
        self._backward = lambda: None
        self._prev = set(_children)

    def __add__(self, other):
        other = other if isinstance(other, Value) else Value(other)
        ...  # your code: create the output Value, wire its backward

    def __mul__(self, other):
        other = other if isinstance(other, Value) else Value(other)
        ...  # your code: create the output Value, wire its backward

    def backward(self):
        topo, visited = [], set()
        def build(v):
            if v not in visited:
                visited.add(v)
                for child in v._prev:
                    build(child)
                topo.append(v)
        build(self)
        self.grad = 1.0
        for v in reversed(topo):
            v._backward()
```
```python solution
class Value:
    def __init__(self, data, _children=()):
        self.data = data
        self.grad = 0.0
        self._backward = lambda: None
        self._prev = set(_children)

    def __add__(self, other):
        other = other if isinstance(other, Value) else Value(other)
        out = Value(self.data + other.data, (self, other))
        def _backward():
            self.grad += out.grad
            other.grad += out.grad
        out._backward = _backward
        return out

    def __mul__(self, other):
        other = other if isinstance(other, Value) else Value(other)
        out = Value(self.data * other.data, (self, other))
        def _backward():
            self.grad += other.data * out.grad
            other.grad += self.data * out.grad
        out._backward = _backward
        return out

    def backward(self):
        topo, visited = [], set()
        def build(v):
            if v not in visited:
                visited.add(v)
                for child in v._prev:
                    build(child)
                topo.append(v)
        build(self)
        self.grad = 1.0
        for v in reversed(topo):
            v._backward()
```
```python test
def num_grad(f, xs, i, h=1e-4):
    xs_hi = list(xs); xs_hi[i] += h
    xs_lo = list(xs); xs_lo[i] -= h
    return (f(xs_hi) - f(xs_lo)) / (2 * h)

def f(xs):
    a, b, c = xs
    return a * b + c

xs = [2.0, -3.0, 10.0]
a, b, c = Value(xs[0]), Value(xs[1]), Value(xs[2])
d = a * b + c
d.backward()

for i, v in enumerate([a, b, c]):
    assert abs(v.grad - num_grad(f, xs, i)) < 1e-3

# Edge case: the same Value used twice must accumulate, not overwrite.
x = Value(3.0)
y = x + x           # dy/dx = 2, not 1
y.backward()
assert abs(x.grad - 2.0) < 1e-6
```

### value-tanh
Complete `Value.tanh()`. `__add__`, `__mul__`, and `backward()` are already implemented below.

```python
import math

class Value:
    def __init__(self, data, _children=()):
        self.data = data
        self.grad = 0.0
        self._backward = lambda: None
        self._prev = set(_children)

    def __add__(self, other):
        other = other if isinstance(other, Value) else Value(other)
        out = Value(self.data + other.data, (self, other))
        def _backward():
            self.grad += out.grad
            other.grad += out.grad
        out._backward = _backward
        return out

    def __mul__(self, other):
        other = other if isinstance(other, Value) else Value(other)
        out = Value(self.data * other.data, (self, other))
        def _backward():
            self.grad += other.data * out.grad
            other.grad += self.data * out.grad
        out._backward = _backward
        return out

    def tanh(self):
        ...  # your code: forward tanh(self.data), backward via d/dx tanh(x) = 1 - tanh(x)^2

    def backward(self):
        topo, visited = [], set()
        def build(v):
            if v not in visited:
                visited.add(v)
                for child in v._prev:
                    build(child)
                topo.append(v)
        build(self)
        self.grad = 1.0
        for v in reversed(topo):
            v._backward()
```
```python solution
import math

class Value:
    def __init__(self, data, _children=()):
        self.data = data
        self.grad = 0.0
        self._backward = lambda: None
        self._prev = set(_children)

    def __add__(self, other):
        other = other if isinstance(other, Value) else Value(other)
        out = Value(self.data + other.data, (self, other))
        def _backward():
            self.grad += out.grad
            other.grad += out.grad
        out._backward = _backward
        return out

    def __mul__(self, other):
        other = other if isinstance(other, Value) else Value(other)
        out = Value(self.data * other.data, (self, other))
        def _backward():
            self.grad += other.data * out.grad
            other.grad += self.data * out.grad
        out._backward = _backward
        return out

    def tanh(self):
        t = math.tanh(self.data)
        out = Value(t, (self,))
        def _backward():
            self.grad += (1 - t ** 2) * out.grad
        out._backward = _backward
        return out

    def backward(self):
        topo, visited = [], set()
        def build(v):
            if v not in visited:
                visited.add(v)
                for child in v._prev:
                    build(child)
                topo.append(v)
        build(self)
        self.grad = 1.0
        for v in reversed(topo):
            v._backward()
```
```python test
import math

def num_grad(f, x, h=1e-4):
    return (f(x + h) - f(x - h)) / (2 * h)

x0 = 0.8
a = Value(x0)
b = a.tanh()
b.backward()
assert abs(a.grad - num_grad(math.tanh, x0)) < 1e-4

# Edge case: tanh saturates for large |x| -- gradient should be near zero, not nan/inf.
big = Value(20.0)
out = big.tanh()
out.backward()
assert abs(big.grad) < 1e-6
assert not math.isnan(big.grad) and not math.isinf(big.grad)
```

### value-backward
Complete `Value.backward()`: build a reverse topological order from the output, then run the chain rule back to front. `__add__`, `__mul__`, and `tanh` are already implemented below.

```python
import math

class Value:
    def __init__(self, data, _children=()):
        self.data = data
        self.grad = 0.0
        self._backward = lambda: None
        self._prev = set(_children)

    def __add__(self, other):
        other = other if isinstance(other, Value) else Value(other)
        out = Value(self.data + other.data, (self, other))
        def _backward():
            self.grad += out.grad
            other.grad += out.grad
        out._backward = _backward
        return out

    def __mul__(self, other):
        other = other if isinstance(other, Value) else Value(other)
        out = Value(self.data * other.data, (self, other))
        def _backward():
            self.grad += other.data * out.grad
            other.grad += self.data * out.grad
        out._backward = _backward
        return out

    def tanh(self):
        t = math.tanh(self.data)
        out = Value(t, (self,))
        def _backward():
            self.grad += (1 - t ** 2) * out.grad
        out._backward = _backward
        return out

    def backward(self):
        ...  # your code: build reverse topological order, then apply chain rule back to front
```
```python solution
import math

class Value:
    def __init__(self, data, _children=()):
        self.data = data
        self.grad = 0.0
        self._backward = lambda: None
        self._prev = set(_children)

    def __add__(self, other):
        other = other if isinstance(other, Value) else Value(other)
        out = Value(self.data + other.data, (self, other))
        def _backward():
            self.grad += out.grad
            other.grad += out.grad
        out._backward = _backward
        return out

    def __mul__(self, other):
        other = other if isinstance(other, Value) else Value(other)
        out = Value(self.data * other.data, (self, other))
        def _backward():
            self.grad += other.data * out.grad
            other.grad += self.data * out.grad
        out._backward = _backward
        return out

    def tanh(self):
        t = math.tanh(self.data)
        out = Value(t, (self,))
        def _backward():
            self.grad += (1 - t ** 2) * out.grad
        out._backward = _backward
        return out

    def backward(self):
        topo, visited = [], set()
        def build(v):
            if v not in visited:
                visited.add(v)
                for child in v._prev:
                    build(child)
                topo.append(v)
        build(self)
        self.grad = 1.0
        for v in reversed(topo):
            v._backward()
```
```python test
import math

def num_grad(f, xs, i, h=1e-4):
    xs_hi = list(xs); xs_hi[i] += h
    xs_lo = list(xs); xs_lo[i] -= h
    return (f(xs_hi) - f(xs_lo)) / (2 * h)

def f(xs):
    a, b = xs
    return math.tanh(a * b + a)

xs = [0.5, -1.2]
a, b = Value(xs[0]), Value(xs[1])
out = (a * b + a).tanh()
out.backward()
for i, v in enumerate([a, b]):
    assert abs(v.grad - num_grad(f, xs, i)) < 1e-3

# Edge case: an unreachable Value (not part of the graph) must keep grad 0.
unused = Value(99.0)
assert unused.grad == 0.0
```
