"""
functions -- the `torch.*` free functions: creating tensors and ops that take several
tensors (cat, stack, where) or that need index bookkeeping (sort, topk, gather, cumsum).
"""

import numbers

import numpy as np

from . import dtypes
from .autograd import unbroadcast
from .tensor import (Tensor, _broadcast_shape, _make, _operands, _shape_arg, _wrap, _wrap_dim,
                     matmul, return_types)
from .unsupported import unsupported


# ---------------------------------------------------------------------------- creation

def _infer_dtype(array_from_python):
    """torch.tensor([...]) dtype rules: Python floats -> float32, ints -> int64, bools -> bool."""
    kind = array_from_python.dtype.kind
    if kind == "b":
        return np.bool_
    if kind in "iu":
        return np.int64
    if kind == "f":
        return np.float32
    raise TypeError(f"minitorch.tensor(): could not infer a dtype for {array_from_python.dtype}")


def tensor(data, dtype=None, requires_grad=False, device=None):
    """Create a tensor by COPYING `data` (a nested list, a number, a numpy array or a tensor)."""
    if isinstance(data, Tensor):
        array = data.array.copy()
    elif isinstance(data, np.ndarray):
        array = data.copy()                           # dtype follows the numpy array
    else:
        array = np.array(data)
        array = array.astype(_infer_dtype(array), copy=False)
    if dtype is not None:
        array = array.astype(dtypes.to_numpy_dtype(dtype), copy=False)
    return Tensor(np.array(array, order="C"), requires_grad=requires_grad)


def from_numpy(array):
    """Wrap a numpy array WITHOUT copying (changes show up on both sides)."""
    return _wrap(array)


def as_tensor(data, dtype=None):
    if isinstance(data, Tensor) and dtype is None:
        return data
    if isinstance(data, np.ndarray) and dtype is None:
        return _wrap(data)
    return tensor(data, dtype=dtype)


def _filled(size, value, dtype, requires_grad, default):
    np_dtype = dtypes.to_numpy_dtype(dtype) if dtype is not None else default
    return Tensor(np.full(_shape_arg(size), value, dtype=np_dtype), requires_grad=requires_grad)


def zeros(*size, dtype=None, requires_grad=False, device=None):
    return _filled(size, 0, dtype, requires_grad, np.float32)


def ones(*size, dtype=None, requires_grad=False, device=None):
    return _filled(size, 1, dtype, requires_grad, np.float32)


def empty(*size, dtype=None, requires_grad=False, device=None):
    return zeros(*size, dtype=dtype, requires_grad=requires_grad)


def full(size, fill_value, dtype=None, requires_grad=False, device=None):
    if isinstance(fill_value, (bool, np.bool_)):
        default = np.bool_
    elif isinstance(fill_value, numbers.Integral):
        default = np.int64
    else:
        default = np.float32
    return _filled((size,) if isinstance(size, int) else (tuple(size),), fill_value, dtype,
                   requires_grad, default)


def zeros_like(t, dtype=None, requires_grad=False):
    return Tensor(np.zeros_like(t.array, dtype=dtypes.to_numpy_dtype(dtype) if dtype else None),
                  requires_grad=requires_grad)


def ones_like(t, dtype=None, requires_grad=False):
    return Tensor(np.ones_like(t.array, dtype=dtypes.to_numpy_dtype(dtype) if dtype else None),
                  requires_grad=requires_grad)


def full_like(t, fill_value, dtype=None, requires_grad=False):
    return Tensor(np.full_like(t.array, fill_value,
                               dtype=dtypes.to_numpy_dtype(dtype) if dtype else None),
                  requires_grad=requires_grad)


def arange(start, end=None, step=1, dtype=None, requires_grad=False, device=None):
    """arange(5) -> 0..4; arange(2, 5) -> 2, 3, 4. int64 unless a bound/step is a float."""
    if end is None:
        start, end = 0, start
    is_int = all(isinstance(v, numbers.Integral) for v in (start, end, step))
    default = np.int64 if is_int else np.float32
    np_dtype = dtypes.to_numpy_dtype(dtype) if dtype is not None else default
    return Tensor(np.arange(start, end, step).astype(np_dtype), requires_grad=requires_grad)


def linspace(start, end, steps, dtype=None, requires_grad=False, device=None):
    """`steps` evenly spaced values from start to end (inclusive). Computed like torch:
    the first half counts up from `start`, the second half down from `end`."""
    np_dtype = dtypes.to_numpy_dtype(dtype) if dtype is not None else np.float32
    if steps == 1:
        return Tensor(np.array([start], dtype=np_dtype), requires_grad=requires_grad)
    compute = np.float32 if np_dtype == np.float32 else np.float64
    step = compute((end - start) / (steps - 1))
    i = np.arange(steps)
    half = steps // 2
    values = np.where(i < half, compute(start) + step * i.astype(compute),
                      compute(end) - step * (steps - 1 - i).astype(compute))
    return Tensor(values.astype(np_dtype), requires_grad=requires_grad)


def eye(n, m=None, dtype=None):
    return Tensor(np.eye(n, m, dtype=dtypes.to_numpy_dtype(dtype) if dtype else np.float32))


# ---------------------------------------------------------------------------- joining

def cat(tensors, dim=0):
    """Concatenate along an existing dim (all other dims must match)."""
    tensors = list(tensors)
    if not tensors:
        raise RuntimeError("torch.cat(): expected a non-empty list of Tensors")
    first = tensors[0].array
    d = _wrap_dim(dim, first.ndim)
    for i, t in enumerate(tensors[1:], 1):
        a = t.array
        if a.ndim != first.ndim:
            raise RuntimeError(f"Tensors must have same number of dimensions: got {first.ndim} "
                               f"and {a.ndim}")
        for k in range(first.ndim):
            if k != d and a.shape[k] != first.shape[k]:
                raise RuntimeError(f"Sizes of tensors must match except in dimension {d}. "
                                   f"Expected size {first.shape[k]} but got size {a.shape[k]} "
                                   f"for tensor number {i} in the list.")
    arrays = [t.array for t in tensors]
    dt = arrays[0].dtype
    for a in arrays[1:]:
        dt = dtypes.result_type(np.empty(0, dt), a)
    out = np.concatenate([a.astype(dt, copy=False) for a in arrays], axis=d)
    bounds = np.cumsum([a.shape[d] for a in arrays])[:-1]

    def backward(g):
        return tuple(np.split(g, bounds, axis=d))
    return _make(out, tuple(tensors), backward, "CatBackward0")


def stack(tensors, dim=0):
    """Stack equally-shaped tensors along a NEW dim."""
    tensors = list(tensors)
    if not tensors:
        raise RuntimeError("stack expects a non-empty TensorList")
    shape = tensors[0].array.shape
    for i, t in enumerate(tensors[1:], 1):
        if t.array.shape != shape:
            raise RuntimeError(f"stack expects each tensor to be equal size, but got "
                               f"{list(shape)} at entry 0 and {list(t.array.shape)} at entry {i}")
    d = _wrap_dim(dim, len(shape) + 1)
    out = np.stack([t.array for t in tensors], axis=d)

    def backward(g):
        return tuple(np.take(g, i, axis=d) for i in range(len(tensors)))
    return _make(out, tuple(tensors), backward, "StackBackward0")


def where(condition, input, other):
    """Elementwise choice: input where condition is True, else other (all broadcast)."""
    cond = condition.array
    if isinstance(input, Tensor):
        ops = _operands(input, other)
        x, y, yt = ops
        xt = input
    else:
        ops = _operands(other, input)
        y, x, xt = ops
        yt = other
    if cond.shape != np.shape(x):
        _broadcast_shape(cond.shape, np.shape(x))
    out = np.where(cond, x, y)
    xs, ys = np.shape(x), np.shape(y)

    def backward(g):
        gx = unbroadcast(np.where(cond, g, 0), xs) if isinstance(xt, Tensor) else None
        gy = unbroadcast(np.where(cond, 0, g), ys) if isinstance(yt, Tensor) else None
        return gx, gy
    inputs = (xt if isinstance(xt, Tensor) else None, yt if isinstance(yt, Tensor) else None)
    return _make(out, inputs, backward, "WhereBackward0")


# ---------------------------------------------------------------------------- triangles

def tril(t, diagonal=0):
    """Keep the lower triangle (row >= col - diagonal), zero the rest."""
    a = t.array
    keep = np.tril(np.ones(a.shape[-2:], dtype=bool), diagonal)
    return _make(np.where(keep, a, 0).astype(a.dtype, copy=False), (t,),
                 lambda g: (g * keep,), "TrilBackward0")


def triu(t, diagonal=0):
    a = t.array
    keep = np.triu(np.ones(a.shape[-2:], dtype=bool), diagonal)
    return _make(np.where(keep, a, 0).astype(a.dtype, copy=False), (t,),
                 lambda g: (g * keep,), "TriuBackward0")


# ---------------------------------------------------------------------------- index ops

def _along_axis_index(index, axis):
    """Full numpy fancy index that picks index[..., i, ...] along `axis` and the matching
    position along every other axis (what torch.gather does)."""
    idx = []
    for d, n in enumerate(index.shape):
        if d == axis:
            idx.append(index)
        else:
            shape = [1] * index.ndim
            shape[d] = n
            idx.append(np.arange(n).reshape(shape))
    return tuple(idx)


def _scatter_back(shape, index, axis, g):
    """Backward of any gather: add each gradient back to where its value came from."""
    full = np.zeros(shape, dtype=g.dtype)
    np.add.at(full, _along_axis_index(index, axis), g)
    return full


def gather(input, dim, index):
    """out[i][j] = input[i][index[i][j]] (for dim=1), and similarly for other dims."""
    idx = index.array
    if idx.dtype != np.int64:
        raise RuntimeError("gather(): Expected dtype int64 for index")
    a = input.array
    d = _wrap_dim(dim, a.ndim)
    if idx.ndim != a.ndim:
        raise RuntimeError("Index tensor must have the same number of dimensions as input tensor")
    if idx.size and (idx.max() >= a.shape[d] or idx.min() < -a.shape[d]):
        bad = int(idx.max() if idx.max() >= a.shape[d] else idx.min())
        raise RuntimeError(f"index {bad} is out of bounds for dimension {d} with size "
                           f"{a.shape[d]}")
    fancy = _along_axis_index(idx, d)
    out = a[fancy]
    shape = a.shape
    return _make(out, (input,), lambda g: (_scatter_back(shape, idx, d, g),), "GatherBackward0")


def sort(input, dim=-1, descending=False, stable=False):
    """Returns (values, indices). Ties keep their original order."""
    a = input.array
    d = _wrap_dim(dim, a.ndim)
    key = -a if descending and a.dtype != np.bool_ else a
    order = np.argsort(key, axis=d, kind="stable").astype(np.int64)
    if descending and a.dtype == np.bool_:
        order = np.flip(np.argsort(a, axis=d, kind="stable"), axis=d).astype(np.int64)
    values = np.take_along_axis(a, order, axis=d)
    shape = a.shape
    vals = _make(values, (input,), lambda g: (_scatter_back(shape, order, d, g),),
                 "SortBackward0")
    return return_types("sort", vals, _wrap(order))


def topk(input, k, dim=-1, largest=True, sorted=True):
    """The k largest (or smallest) entries along dim, returned as (values, indices)."""
    a = input.array
    d = _wrap_dim(dim, a.ndim)
    n = a.shape[d] if a.ndim else 1
    if k > n or k < 0:
        raise RuntimeError("selected index k out of range")
    key = -a if largest else a
    order = np.argsort(key, axis=d, kind="stable").astype(np.int64)
    order = np.take(order, np.arange(k), axis=d)
    values = np.take_along_axis(a, order, axis=d)
    shape = a.shape
    vals = _make(values, (input,), lambda g: (_scatter_back(shape, order, d, g),),
                 "TopkBackward0")
    return return_types("topk", vals, _wrap(order))


def cumsum(input, dim, dtype=None):
    """Running sum along dim. Its gradient is the running sum taken from the other end."""
    a = input.array
    d = _wrap_dim(dim, a.ndim)
    out = np.cumsum(a, axis=d)
    if a.dtype.kind in "biu":
        out = out.astype(np.int64)
    if dtype is not None:
        out = out.astype(dtypes.to_numpy_dtype(dtype))

    def backward(g):
        return (np.flip(np.cumsum(np.flip(g, d), axis=d), d),)
    return _make(out, (input,), backward, "CumsumBackward0")


def argmax(input, dim=None, keepdim=False):
    return input.argmax(dim=dim, keepdim=keepdim)


def argmin(input, dim=None, keepdim=False):
    return input.argmin(dim=dim, keepdim=keepdim)


# ---------------------------------------------------------------------------- comparison helpers

def allclose(input, other, rtol=1e-05, atol=1e-08, equal_nan=False):
    return bool(np.allclose(input.array, other.array, rtol=rtol, atol=atol, equal_nan=equal_nan))


def isclose(input, other, rtol=1e-05, atol=1e-08, equal_nan=False):
    b = other.array if isinstance(other, Tensor) else other
    return _wrap(np.asarray(np.isclose(input.array, b, rtol=rtol, atol=atol,
                                       equal_nan=equal_nan)))


def equal(input, other):
    """True if same shape and same values."""
    return input.array.shape == other.array.shape and bool(np.all(input.array == other.array))


def isnan(input):
    """Elementwise NaN test, returning a bool tensor (not differentiable)."""
    return _wrap(np.asarray(np.isnan(input.array)))


def isinf(input):
    """Elementwise ±inf test, returning a bool tensor (not differentiable)."""
    return _wrap(np.asarray(np.isinf(input.array)))


def isfinite(input):
    """Elementwise finiteness test, returning a bool tensor (not differentiable)."""
    return _wrap(np.asarray(np.isfinite(input.array)))


def is_tensor(obj):
    return isinstance(obj, Tensor)


def numel(input):
    return input.numel()


# ---------------------------------------------------------------------------- method aliases

def sum(input, dim=None, keepdim=False, dtype=None):      # noqa: A001
    return input.sum(dim=dim, keepdim=keepdim, dtype=dtype)


def mean(input, dim=None, keepdim=False):
    return input.mean(dim=dim, keepdim=keepdim)


def var(input, dim=None, unbiased=None, keepdim=False, *, correction=None):
    return input.var(dim, unbiased, keepdim, correction=correction)


def std(input, dim=None, unbiased=None, keepdim=False, *, correction=None):
    return input.std(dim, unbiased, keepdim, correction=correction)


def max(input, dim=None, keepdim=False):                   # noqa: A001
    return input.max(dim, keepdim)


def min(input, dim=None, keepdim=False):                   # noqa: A001
    return input.min(dim, keepdim)


def maximum(input, other):
    return input.maximum(other)


def minimum(input, other):
    return input.minimum(other)


def exp(input):
    return input.exp()


def log(input):
    return input.log()


def sqrt(input):
    return input.sqrt()


def tanh(input):
    return input.tanh()


def sigmoid(input):
    return input.sigmoid()


def relu(input):
    return input.relu()


def abs(input):                                            # noqa: A001
    return input.abs()


def round(input):                                          # noqa: A001
    return input.round()


def clamp(input, min=None, max=None):                      # noqa: A002
    return input.clamp(min, max)


clip = clamp


def pow(input, exponent):                                  # noqa: A001
    return input ** exponent


def softmax(input, dim, dtype=None):
    from .nn.functional import softmax as _softmax
    return _softmax(input, dim)


def log_softmax(input, dim, dtype=None):
    from .nn.functional import log_softmax as _log_softmax
    return _log_softmax(input, dim)


def transpose(input, dim0, dim1):
    return input.transpose(dim0, dim1)


def reshape(input, shape):
    return input.reshape(shape)


def flatten(input, start_dim=0, end_dim=-1):
    return input.flatten(start_dim, end_dim)


def unsqueeze(input, dim):
    return input.unsqueeze(dim)


def squeeze(input, dim=None):
    return input.squeeze(dim)


def permute(input, dims):
    return input.permute(dims)


def masked_fill(input, mask, value):
    return input.masked_fill(mask, value)


def mm(input, mat2):
    if input.dim() != 2 or mat2.dim() != 2:
        raise RuntimeError("self must be a matrix")
    return matmul(input, mat2)


def dot(input, other):
    """1-D dot product, like `torch.dot`. Built from ops that already carry gradients, so it
    differentiates like the `(a * b).sum()` a learner would write by hand."""
    if input.dim() != 1 or other.dim() != 1:
        raise RuntimeError(
            f"1D tensors expected, but got {input.dim()}D and {other.dim()}D tensors"
        )
    if input.shape != other.shape:
        raise RuntimeError(
            f"inconsistent tensor size, expected tensor [{input.shape[0]}] and src [{other.shape[0]}] to have the same number of elements"
        )
    return (input * other).sum()


def bmm(input, mat2):
    if input.dim() != 3 or mat2.dim() != 3:
        raise RuntimeError("batch1 must be a 3D tensor")
    return matmul(input, mat2)


def get_default_dtype():
    return dtypes.float32


def set_default_dtype(d):
    if d is not dtypes.float32:
        raise unsupported("set_default_dtype (the default is always float32)")

