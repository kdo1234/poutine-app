"""
autograd -- reverse-mode automatic differentiation, in about 100 lines.

The idea
--------
Every operation on tensors that need gradients records a `Node` on its output:
"I was made by <op> from <these input tensors>, and here is how to turn the gradient of
my output into gradients of my inputs" (the op's *backward function*, i.e. the chain
rule for that one op). The recorded nodes form a graph (a DAG) from the parameters to the
loss.

`loss.backward()` then:
  1. sorts the graph topologically, so every tensor comes after the tensors it was made from;
  2. walks it BACKWARDS from the loss (whose gradient w.r.t. itself is 1), calling each
     node's backward function and ADDING the result into its inputs' gradients (a tensor
     used twice receives two contributions: that's the multivariable chain rule);
  3. stores the final gradient of every *leaf* tensor that requires grad (the parameters)
     in `leaf.grad`, adding to whatever is already there (hence `optimizer.zero_grad()`).

Inside `with no_grad():` nothing is recorded, which is why inference is cheaper.
Gradients are plain numpy arrays inside the engine; only `leaf.grad` is a Tensor.
"""


class _GradMode:
    enabled = True


def is_grad_enabled():
    return _GradMode.enabled


class set_grad_enabled:
    """Context manager (and decorator) that turns graph recording on or off."""

    def __init__(self, mode):
        self.mode = bool(mode)
        self.prev = _GradMode.enabled
        _GradMode.enabled = self.mode

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        _GradMode.enabled = self.prev
        return False


class no_grad:
    """`with torch.no_grad():` -- do not record operations (no graph, no gradients).

    Also works as a decorator: `@torch.no_grad()`."""

    def __enter__(self):
        self.prev = _GradMode.enabled
        _GradMode.enabled = False
        return self

    def __exit__(self, *exc):
        _GradMode.enabled = self.prev
        return False

    def __call__(self, fn):
        def wrapper(*args, **kwargs):
            with no_grad():
                return fn(*args, **kwargs)
        wrapper.__name__ = getattr(fn, "__name__", "wrapper")
        wrapper.__doc__ = getattr(fn, "__doc__", None)
        return wrapper


class enable_grad(no_grad):
    """The opposite of no_grad: record operations even inside a no_grad block."""

    def __enter__(self):
        self.prev = _GradMode.enabled
        _GradMode.enabled = True
        return self


class Node:
    """One recorded operation (what torch prints as `grad_fn=<MulBackward0>`).

    inputs      -- the input tensors that may need a gradient
    backward_fn -- grad_of_output (numpy array) -> tuple of gradients, one per input
                   (None where no gradient is needed)
    """

    __slots__ = ("_name", "inputs", "backward_fn")

    def __init__(self, name, inputs, backward_fn):
        self._name = name
        self.inputs = inputs
        self.backward_fn = backward_fn

    def name(self):
        return self._name

    def __repr__(self):
        return f"<{self._name} object at {hex(id(self))}>"


def topological_order(root):
    """All tensors that `root` depends on (through recorded nodes), each listed AFTER
    every tensor it was computed from. Iterative depth-first search (no recursion limit)."""
    order = []
    visited = set()
    stack = [(root, False)]
    while stack:
        tensor, children_done = stack.pop()
        if children_done:
            order.append(tensor)
            continue
        if id(tensor) in visited:
            continue
        visited.add(id(tensor))
        stack.append((tensor, True))
        node = tensor.grad_fn
        if node is not None:
            for inp in node.inputs:
                if inp is not None and inp._requires_grad and id(inp) not in visited:
                    stack.append((inp, False))
    return order


def run_backward(root, grad):
    """Backpropagate `grad` (numpy array, same shape as root) from `root` to the leaves."""
    grads = {id(root): grad}          # tensor id -> accumulated gradient (numpy)
    for tensor in reversed(topological_order(root)):
        g = grads.pop(id(tensor), None)
        if g is None:
            continue
        node = tensor.grad_fn
        if node is None:
            # A leaf: parameters and user-created tensors with requires_grad=True.
            tensor._accumulate_grad(g)
            continue
        input_grads = node.backward_fn(g)
        for inp, ig in zip(node.inputs, input_grads):
            if ig is None or inp is None or not inp._requires_grad:
                continue
            key = id(inp)
            if key in grads:
                grads[key] = grads[key] + ig   # NOT +=: ig may be shared with another input
            else:
                grads[key] = ig


def unbroadcast(grad, shape):
    """Undo broadcasting in the backward pass.

    If x of shape (C,) was broadcast to (B, T, C) in the forward pass, each x[c] was used
    B*T times, so its gradient is the SUM of the B*T gradients. Sum away the leading dims
    that broadcasting added, then the dims where x had size 1."""
    if grad.shape == shape:
        return grad
    extra = grad.ndim - len(shape)
    if extra > 0:
        grad = grad.sum(axis=tuple(range(extra)))
    axes = tuple(i for i, n in enumerate(shape) if n == 1 and grad.shape[i] != 1)
    if axes:
        grad = grad.sum(axis=axes, keepdims=True)
    return grad.reshape(shape)
