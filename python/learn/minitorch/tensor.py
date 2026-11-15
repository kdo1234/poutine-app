"""
tensor -- the Tensor class: a numpy array + autograd bookkeeping.

A minitorch Tensor holds
    array         the values, a numpy ndarray (its numpy dtype IS the tensor's dtype)
    requires_grad whether gradients should flow to this tensor
    grad          after loss.backward(): d(loss)/d(this tensor), for leaves only
    grad_fn       the autograd Node that produced it (None for leaves / constants)

Every differentiable method computes its result with numpy and registers a backward
function (the chain rule for that op) through `_make(...)`; see autograd.py for how those
functions are chained together by `backward()`.

Views and strides
-----------------
numpy arrays have views and strides just like torch tensors, so `view`, `transpose`,
slicing and `detach` return numpy views that SHARE memory with the original (writing
through one is visible in the other, exactly as in torch), and `.stride()` /
`.is_contiguous()` are read from the numpy array (strides in elements, not bytes). numpy
and torch agree on the layout produced by every op the lessons use; the only difference
is that numpy gives an inserted size-1 dimension stride 0, which `.stride()` reports the
way torch does. `view()` follows torch's rule (it refuses when the memory layout would
need a copy, and says to use `.reshape()`), so the "transpose -> contiguous -> view"
lesson behaves exactly like PyTorch.
"""

import math
import numbers

import numpy as np

from . import dtypes, kernels
from .autograd import Node, _GradMode, run_backward, unbroadcast
from .formatting import tensor_repr
from .unsupported import unsupported


# ---------------------------------------------------------------------------- helpers

class Size(tuple):
    """torch.Size: a tuple that prints as `torch.Size([2, 3])`."""

    def __repr__(self):
        return f"torch.Size({list(self)})"

    __str__ = __repr__

    def __getitem__(self, key):
        result = tuple.__getitem__(self, key)
        return Size(result) if isinstance(key, slice) else result

    def numel(self):
        n = 1
        for s in self:
            n *= s
        return n


def _wrap(array):
    """Wrap a numpy array in a Tensor without copying and without autograd history."""
    t = Tensor.__new__(Tensor)
    t.array = array
    t._requires_grad = False
    t.grad = None
    t.grad_fn = None
    return t


def _make(array, inputs, backward_fn, name):
    """Create the result of an op. If grad mode is on and any input requires grad, record
    a Node so that backward() can later call `backward_fn(grad_of_result)`."""
    if type(array) is not np.ndarray:
        array = np.asarray(array)       # numpy returns scalars for 0-d results
    out = _wrap(array)
    if _GradMode.enabled:
        for inp in inputs:
            if inp is not None and inp._requires_grad:
                out._requires_grad = True
                out.grad_fn = Node(name, inputs, backward_fn)
                break
    return out


def _wrap_dim(dim, ndim):
    """Turn a possibly negative dim into 0..ndim-1, with torch's error message."""
    n = max(ndim, 1)
    if not -n <= dim < n:
        raise IndexError(f"Dimension out of range (expected to be in range of [{-n}, {n - 1}], "
                         f"but got {dim})")
    return dim % n


def _dims(dim, ndim):
    """dim=None -> all axes; int -> (axis,); tuple -> axes. Returns a tuple of axes."""
    if dim is None:
        return tuple(range(ndim))
    if isinstance(dim, (tuple, list)):
        return tuple(sorted(_wrap_dim(d, ndim) for d in dim))
    return (_wrap_dim(dim, ndim),)


def _shape_arg(args):
    """view(2, 3), view((2, 3)) and view(torch.Size([2, 3])) all mean shape (2, 3)."""
    if len(args) == 1 and isinstance(args[0], (tuple, list)):
        args = args[0]
    return tuple(int(s) for s in args)


def _broadcast_shape(sa, sb):
    """Broadcasting rule (align shapes on the right; sizes must match or be 1), with
    PyTorch's error message when they don't."""
    if sa == sb:
        return sa
    n = max(len(sa), len(sb))
    out = [0] * n
    for i in range(n - 1, -1, -1):
        ia, ib = i - (n - len(sa)), i - (n - len(sb))
        da = sa[ia] if ia >= 0 else 1
        db = sb[ib] if ib >= 0 else 1
        if da != db and da != 1 and db != 1:
            raise RuntimeError(f"The size of tensor a ({da}) must match the size of tensor b "
                               f"({db}) at non-singleton dimension {i}")
        out[i] = da if db == 1 else db
    return tuple(out)


def _is_scalar(x):
    return isinstance(x, (numbers.Number, np.number, np.bool_))


def _operands(a, b):
    """Prepare the numpy operands of a binary op `a <op> b` (a is a Tensor).

    Returns (x, y, b_tensor) where x and y already have torch's result dtype, or None if
    b is not something a tensor can be combined with."""
    x = a.array
    if isinstance(b, Tensor):
        y, bt = b.array, b
    elif _is_scalar(b):
        dt = dtypes.result_type(x, b)
        if x.dtype != dt:
            x = x.astype(dt)
        return x, dt.type(b), None
    elif isinstance(b, np.ndarray):
        y, bt = b, None
    else:
        return None
    if x.dtype != y.dtype:
        dt = dtypes.result_type(x, y)
        x = x.astype(dt, copy=False)
        y = y.astype(dt, copy=False)
    if x.shape != y.shape:
        _broadcast_shape(x.shape, y.shape)
    return x, y, bt


def _float_array(t):
    """Values as floating point (int tensors are promoted to float32, like torch)."""
    a = t.array
    return a if a.dtype.kind == "f" else a.astype(np.float32)


def _view_strides(old_shape, old_strides, new_shape):
    """Can `new_shape` be a VIEW of memory laid out as (old_shape, old_strides)?
    Returns the new strides, or None if a copy would be needed.

    A port of PyTorch's `computeStride`: walk the old dims from the right, grouping dims
    that are contiguous with each other ("chunks"); each chunk must be exactly covered by
    a run of new dims, otherwise one new dim would have to jump between chunks."""
    new_strides = [0] * len(new_shape)
    view_d = len(new_shape) - 1
    chunk_base_stride = old_strides[-1]
    tensor_numel = 1
    view_numel = 1
    for tensor_d in range(len(old_shape) - 1, -1, -1):
        tensor_numel *= old_shape[tensor_d]
        if tensor_d == 0 or (old_shape[tensor_d - 1] != 1 and
                             old_strides[tensor_d - 1] != tensor_numel * chunk_base_stride):
            while view_d >= 0 and (view_numel < tensor_numel or new_shape[view_d] == 1):
                new_strides[view_d] = view_numel * chunk_base_stride
                view_numel *= new_shape[view_d]
                view_d -= 1
            if view_numel != tensor_numel:
                return None
            if tensor_d > 0:
                chunk_base_stride = old_strides[tensor_d - 1]
                tensor_numel = 1
                view_numel = 1
    if view_d != -1:
        return None
    return new_strides


def _infer_size(shape, numel):
    """Replace a single -1 in `shape` so the element count matches, as torch does."""
    infer_at = None
    known = 1
    for i, s in enumerate(shape):
        if s == -1:
            if infer_at is not None:
                raise RuntimeError("only one dimension can be inferred")
            infer_at = i
        elif s < 0:
            raise RuntimeError(f"invalid shape dimension {s}")
        else:
            known *= s
    if infer_at is not None:
        if known == 0 or numel % known != 0:
            raise RuntimeError(f"shape '{list(shape)}' is invalid for input of size {numel}")
        shape = shape[:infer_at] + (numel // known,) + shape[infer_at + 1:]
    elif known != numel:
        raise RuntimeError(f"shape '{list(shape)}' is invalid for input of size {numel}")
    return shape


def _numpy_index(index):
    """Translate a torch-style index into a numpy index.

    Returns (numpy_index, kind) with kind "basic" (ints/slices/None: a view),
    "mask" (boolean tensors) or "advanced" (integer tensors/lists: a gather)."""
    items = index if isinstance(index, tuple) else (index,)
    out = []
    kind = "basic"
    for item in items:
        if isinstance(item, Tensor):
            item = item.array
        if isinstance(item, list):
            item = np.asarray(item)
            if item.dtype.kind in "iu":
                item = item.astype(np.int64)
        if isinstance(item, np.ndarray):
            if item.dtype == np.bool_:
                kind = "mask" if kind != "advanced" else kind
            elif item.dtype.kind in "iu":
                if item.ndim == 0:
                    item = int(item)
                else:
                    kind = "advanced"
            else:
                raise IndexError("tensors used as indices must be long, int, byte or bool tensors")
        elif isinstance(item, (bool, np.bool_)):
            raise unsupported("indexing with a Python bool")
        elif isinstance(item, np.integer):
            item = int(item)
        out.append(item)
    if not any(o is Ellipsis for o in out):
        out.append(Ellipsis)            # makes numpy return a 0-d array, not a scalar
    return tuple(out), kind


def _index_grad_fn_name(np_index, kind):
    """The grad_fn name torch shows for an indexing result (the last op it applied)."""
    if kind != "basic":
        return "IndexBackward0"
    name = None
    for item in np_index:
        if item is None:
            name = "UnsqueezeBackward0"
        elif isinstance(item, int):
            name = "SelectBackward0"
        elif isinstance(item, slice) and item != slice(None):
            name = "SliceBackward0"
    return name or "SliceBackward0"


def _torch_index_error(err, ndim):
    msg = str(err)
    if msg.startswith("too many indices"):
        return IndexError(f"too many indices for tensor of dimension {ndim}")
    return IndexError(msg.replace(" axis ", " dimension "))


class _ReturnTypes(tuple):
    """(values, indices) pair, printed like torch.return_types.max(values=..., indices=...)."""

    def __new__(cls, name, values, indices):
        obj = tuple.__new__(cls, (values, indices))
        obj._name = name
        return obj

    @property
    def values(self):
        return self[0]

    @property
    def indices(self):
        return self[1]

    def __repr__(self):
        return f"torch.return_types.{self._name}(\nvalues={self[0]!r},\nindices={self[1]!r})"


def return_types(name, values, indices):
    return _ReturnTypes(name, values, indices)


# ---------------------------------------------------------------------------- Tensor

class Tensor:
    """An n-dimensional array that can remember how it was computed (see module docs)."""

    __slots__ = ("array", "_requires_grad", "grad", "grad_fn", "__weakref__")
    __array_ufunc__ = None          # numpy scalars defer to our operators: np.float32(2) * t
    __hash__ = object.__hash__      # hash by identity (== is elementwise)

    def __init__(self, data, requires_grad=False):
        if isinstance(data, Tensor):
            data = data.array
        if not isinstance(data, np.ndarray):
            data = np.asarray(data, dtype=np.float32)   # torch.Tensor([...]) is float32
        self.array = data
        self._requires_grad = False
        self.grad = None
        self.grad_fn = None
        if requires_grad:
            if data.dtype.kind != "f":
                raise RuntimeError("Only Tensors of floating point and complex dtype can require "
                                   "gradients")
            self._requires_grad = True

    # ------------------------------------------------------------ basic attributes

    @property
    def requires_grad(self):
        return self._requires_grad

    @requires_grad.setter
    def requires_grad(self, flag):
        if self.grad_fn is not None and not flag:
            raise RuntimeError("you can only change requires_grad flags of leaf variables. If "
                               "you want to use a computed variable in a subgraph that doesn't "
                               "require differentiation use var_no_grad = var.detach().")
        if flag and self.array.dtype.kind != "f":
            raise RuntimeError("only Tensors of floating point and complex dtype can require "
                               "gradients")
        self._requires_grad = bool(flag)

    def requires_grad_(self, requires_grad=True):
        if requires_grad and self.array.dtype.kind != "f":
            raise RuntimeError("only Tensors of floating point dtype can require gradients")
        self.requires_grad = requires_grad
        return self

    @property
    def is_leaf(self):
        return self.grad_fn is None

    @property
    def dtype(self):
        return dtypes.from_numpy_dtype(self.array.dtype)

    @property
    def shape(self):
        return Size(self.array.shape)

    @property
    def device(self):
        return "cpu"

    @property
    def ndim(self):
        return self.array.ndim

    @property
    def data(self):
        """A tensor sharing this tensor's memory but outside the autograd graph."""
        return _wrap(self.array)

    @data.setter
    def data(self, value):
        self.array = value.array if isinstance(value, Tensor) else np.asarray(value)

    def size(self, dim=None):
        if dim is None:
            return Size(self.array.shape)
        return self.array.shape[_wrap_dim(dim, self.array.ndim)]

    def dim(self):
        return self.array.ndim

    def numel(self):
        return int(self.array.size)

    def element_size(self):
        return self.array.itemsize

    def stride(self, dim=None):
        """Steps (in elements) to move one position along each dim in memory."""
        a = self.array
        st = [s // a.itemsize for s in a.strides]
        # numpy gives an inserted size-1 dim stride 0; torch uses size*stride of the next dim.
        for i in range(a.ndim - 1, -1, -1):
            if a.shape[i] == 1 and st[i] == 0:
                st[i] = st[i + 1] * a.shape[i + 1] if i + 1 < a.ndim else 1
        if dim is None:
            return tuple(st)
        return st[_wrap_dim(dim, a.ndim)]

    def is_contiguous(self):
        return bool(self.array.flags.c_contiguous)

    def __len__(self):
        if self.array.ndim == 0:
            raise TypeError("len() of a 0-d tensor")
        return self.array.shape[0]

    def __iter__(self):
        if self.array.ndim == 0:
            raise TypeError("iteration over a 0-d tensor")
        return (self[i] for i in range(self.array.shape[0]))

    # ------------------------------------------------------------ conversion

    def item(self):
        if self.array.size != 1:
            raise RuntimeError(f"a Tensor with {self.array.size} elements cannot be converted "
                               f"to Scalar")
        return self.array.reshape(-1)[0].item()

    def tolist(self):
        return self.array.tolist()

    def numpy(self):
        if self._requires_grad:
            raise RuntimeError("Can't call numpy() on Tensor that requires grad. Use "
                               "tensor.detach().numpy() instead.")
        return self.array

    def __array__(self, dtype=None, copy=None):
        return self.array if dtype is None else self.array.astype(dtype)

    def __bool__(self):
        if self.array.size != 1:
            raise RuntimeError("Boolean value of Tensor with more than one value is ambiguous")
        return bool(self.item())

    def __float__(self):
        return float(self.item())

    def __int__(self):
        return int(self.item())

    def __index__(self):
        if self.array.dtype.kind not in "iu" or self.array.size != 1:
            raise TypeError("only integer tensors of a single element can be converted to an "
                            "index")
        return int(self.item())

    def __format__(self, spec):
        if self.array.ndim == 0:
            return format(self.item(), spec)
        return format(repr(self), spec)

    def __repr__(self):
        return tensor_repr(self)

    def __str__(self):
        return self.__repr__()          # so subclasses (Parameter) print their own repr

    def detach(self):
        """Same values (shared memory), but cut off from the autograd graph."""
        return _wrap(self.array)

    def clone(self):
        return _make(self.array.copy(order="K"), (self,), lambda g: (g,), "CloneBackward0")

    def to(self, *args, **kwargs):
        """Only dtype conversion and the device "cpu" are supported."""
        target = kwargs.get("dtype")
        for a in args:
            if isinstance(a, dtypes.dtype):
                target = a
            elif a not in ("cpu", None):
                raise unsupported(f"Tensor.to({a!r}) (minitorch runs on the CPU only)")
        return self if target is None else self._cast(target)

    def cpu(self):
        return self

    def _cast(self, target):
        target_np = dtypes.to_numpy_dtype(target)
        if self.array.dtype == target_np:
            return self
        out = self.array.astype(target_np)
        if target_np.kind == "f" and self.array.dtype.kind == "f":
            src = self.array.dtype
            return _make(out, (self,), lambda g: (g.astype(src),), "ToCopyBackward0")
        return _wrap(out)

    def float(self):
        return self._cast(dtypes.float32)

    def double(self):
        return self._cast(dtypes.float64)

    def long(self):
        return self._cast(dtypes.int64)

    def int(self):
        return self._cast(dtypes.int32)

    def bool(self):
        return self._cast(dtypes.bool_)

    def type(self, dtype=None):
        if dtype is None:
            return {"float32": "torch.FloatTensor", "float64": "torch.DoubleTensor",
                    "int64": "torch.LongTensor", "int32": "torch.IntTensor",
                    "bool": "torch.BoolTensor"}.get(self.dtype.name, "torch.Tensor")
        return self._cast(dtype)

    # ------------------------------------------------------------ autograd

    def backward(self, gradient=None, retain_graph=None, create_graph=False):
        """Compute d(self)/d(leaf) for every leaf that requires grad; add it to leaf.grad."""
        if create_graph:
            raise unsupported("backward(create_graph=True) (higher-order gradients)")
        if not self._requires_grad:
            raise RuntimeError("element 0 of tensors does not require grad and does not have a "
                               "grad_fn")
        if gradient is None:
            if self.array.size != 1:
                raise RuntimeError("grad can be implicitly created only for scalar outputs")
            g = np.ones_like(self.array)
        else:
            g = np.asarray(gradient.array if isinstance(gradient, Tensor) else gradient,
                           dtype=self.array.dtype)
        run_backward(self, g)

    def _accumulate_grad(self, g):
        """Leaf gradient accumulation: grad = grad + g (so zero_grad() between steps!)."""
        if self.grad is None:
            self.grad = _wrap(np.array(g, dtype=self.array.dtype, order="C"))
        else:
            self.grad.array = self.grad.array + g

    def retain_grad(self):
        raise unsupported("Tensor.retain_grad (only leaf tensors get .grad)")

    # ------------------------------------------------------------ arithmetic

    def __add__(self, other):
        ops = _operands(self, other)
        if ops is None:
            return NotImplemented
        x, y, bt = ops
        xs, ys = x.shape, np.shape(y)

        def backward(g):
            return (unbroadcast(g, xs) if self._requires_grad else None,
                    unbroadcast(g, ys) if bt is not None and bt._requires_grad else None)
        return _make(x + y, (self, bt), backward, "AddBackward0")

    __radd__ = __add__

    def __sub__(self, other):
        ops = _operands(self, other)
        if ops is None:
            return NotImplemented
        x, y, bt = ops
        xs, ys = x.shape, np.shape(y)

        def backward(g):
            return (unbroadcast(g, xs) if self._requires_grad else None,
                    unbroadcast(-g, ys) if bt is not None and bt._requires_grad else None)
        return _make(x - y, (self, bt), backward, "SubBackward0")

    def __rsub__(self, other):
        ops = _operands(self, other)
        if ops is None:
            return NotImplemented
        x, y, _ = ops
        return _make(y - x, (self,), lambda g: (-g,), "RsubBackward1")

    def __mul__(self, other):
        ops = _operands(self, other)
        if ops is None:
            return NotImplemented
        x, y, bt = ops
        xs, ys = x.shape, np.shape(y)

        def backward(g):
            return (unbroadcast(g * y, xs) if self._requires_grad else None,
                    unbroadcast(g * x, ys) if bt is not None and bt._requires_grad else None)
        return _make(x * y, (self, bt), backward, "MulBackward0")

    __rmul__ = __mul__

    def __truediv__(self, other):
        ops = _operands(self, other)
        if ops is None:
            return NotImplemented
        x, y, bt = ops
        if x.dtype.kind != "f":         # int / int -> float32 in torch
            x = x.astype(np.float32)
            y = y.astype(np.float32) if isinstance(y, np.ndarray) else np.float32(y)
        xs, ys = x.shape, np.shape(y)

        def backward(g):
            return (unbroadcast(g / y, xs) if self._requires_grad else None,
                    unbroadcast(-g * x / (y * y), ys) if bt is not None and bt._requires_grad
                    else None)
        return _make(x / y, (self, bt), backward, "DivBackward0")

    def __rtruediv__(self, other):
        ops = _operands(self, other)
        if ops is None:
            return NotImplemented
        x, y, _ = ops
        if x.dtype.kind != "f":
            x, y = x.astype(np.float32), np.float32(y)
        out = np.asarray(y / x)
        return _make(out, (self,), lambda g: (-g * out / x,), "MulBackward0")

    def __floordiv__(self, other):
        ops = _operands(self, other)
        if ops is None:
            return NotImplemented
        return _wrap(np.asarray(np.floor_divide(ops[0], ops[1])))

    def __mod__(self, other):
        ops = _operands(self, other)
        if ops is None:
            return NotImplemented
        return _wrap(np.asarray(np.remainder(ops[0], ops[1])))

    def __pow__(self, exponent):
        if isinstance(exponent, Tensor):
            ops = _operands(self, exponent)
            x, y, bt = ops
            out = x ** y
            xs, ys = x.shape, y.shape

            def backward(g):
                gx = gy = None
                if self._requires_grad:
                    gx = unbroadcast(g * y * x ** (y - 1), xs)
                if bt._requires_grad:
                    with np.errstate(divide="ignore", invalid="ignore"):
                        gy = unbroadcast(g * out * np.log(x), ys)
                return gx, gy
            return _make(out, (self, bt), backward, "PowBackward1")
        if not _is_scalar(exponent):
            return NotImplemented
        x, p, _ = _operands(self, exponent)
        out = x ** p

        def backward(g):
            if p == 0:
                return (np.zeros_like(g),)
            return (g * p * x ** (p - 1),)
        return _make(out, (self,), backward, "PowBackward0")

    def __rpow__(self, base):
        if not _is_scalar(base):
            return NotImplemented
        x = _float_array(self)
        out = np.asarray(x.dtype.type(base) ** x)
        log_base = math.log(base) if base > 0 else float("nan")
        return _make(out, (self,), lambda g: (g * out * x.dtype.type(log_base),), "PowBackward1")

    def __matmul__(self, other):
        if not isinstance(other, Tensor):
            return NotImplemented
        return matmul(self, other)

    def __neg__(self):
        return _make(-self.array, (self,), lambda g: (-g,), "NegBackward0")

    def __pos__(self):
        return self

    def __abs__(self):
        return self.abs()

    # in-place operators: allowed on tensors outside the autograd graph (e.g. manual SGD
    # under no_grad); otherwise they fall back to creating a new tensor like x = x + y.
    def _inplace_ok(self):
        if _GradMode.enabled and self._requires_grad:
            if self.grad_fn is None:
                raise RuntimeError("a leaf Variable that requires grad is being used in an "
                                   "in-place operation.")
            return False
        return True

    def __iadd__(self, other):
        if not self._inplace_ok():
            return self + other
        self.array += other.array if isinstance(other, Tensor) else other
        return self

    def __isub__(self, other):
        if not self._inplace_ok():
            return self - other
        self.array -= other.array if isinstance(other, Tensor) else other
        return self

    def __imul__(self, other):
        if not self._inplace_ok():
            return self * other
        self.array *= other.array if isinstance(other, Tensor) else other
        return self

    def __itruediv__(self, other):
        if not self._inplace_ok():
            return self / other
        self.array /= other.array if isinstance(other, Tensor) else other
        return self

    # a few named in-place methods (used by init functions and hand-written optimizers)
    def zero_(self):
        self._inplace_ok()
        self.array[...] = 0
        return self

    def fill_(self, value):
        self._inplace_ok()
        self.array[...] = value
        return self

    def copy_(self, src):
        self._inplace_ok()
        self.array[...] = src.array if isinstance(src, Tensor) else src
        return self

    def add_(self, other, alpha=1):
        self._inplace_ok()
        self.array += (other.array if isinstance(other, Tensor) else other) * alpha
        return self

    def sub_(self, other, alpha=1):
        return self.add_(other, alpha=-alpha)

    def mul_(self, other):
        self._inplace_ok()
        self.array *= other.array if isinstance(other, Tensor) else other
        return self

    def div_(self, other):
        self._inplace_ok()
        self.array /= other.array if isinstance(other, Tensor) else other
        return self

    # ------------------------------------------------------------ comparisons (no grad)

    def _compare(self, other, op):
        ops = _operands(self, other)
        if ops is None:
            return NotImplemented       # e.g. t == None -> Python falls back to identity
        return _wrap(np.asarray(op(ops[0], ops[1])))

    def __eq__(self, other):
        return self._compare(other, np.equal)

    def __ne__(self, other):
        return self._compare(other, np.not_equal)

    def __lt__(self, other):
        return self._compare(other, np.less)

    def __le__(self, other):
        return self._compare(other, np.less_equal)

    def __gt__(self, other):
        return self._compare(other, np.greater)

    def __ge__(self, other):
        return self._compare(other, np.greater_equal)

    eq = __eq__
    ne = __ne__
    lt = __lt__
    le = __le__
    gt = __gt__
    ge = __ge__

    def __invert__(self):
        a = self.array
        return _wrap(np.logical_not(a) if a.dtype == np.bool_ else np.invert(a))

    def logical_not(self):
        return _wrap(np.logical_not(self.array))

    def __and__(self, other):
        ops = _operands(self, other)
        return NotImplemented if ops is None else _wrap(np.asarray(ops[0] & ops[1]))

    def __or__(self, other):
        ops = _operands(self, other)
        return NotImplemented if ops is None else _wrap(np.asarray(ops[0] | ops[1]))

    def __xor__(self, other):
        ops = _operands(self, other)
        return NotImplemented if ops is None else _wrap(np.asarray(ops[0] ^ ops[1]))

    __rand__, __ror__, __rxor__ = __and__, __or__, __xor__

    # ------------------------------------------------------------ elementwise math

    def exp(self):
        out = np.exp(_float_array(self))
        return _make(out, (self,), lambda g: (g * out,), "ExpBackward0")

    def log(self):
        x = _float_array(self)
        with np.errstate(divide="ignore", invalid="ignore"):
            out = np.log(x)
        return _make(out, (self,), lambda g: (g / x,), "LogBackward0")

    def sqrt(self):
        with np.errstate(invalid="ignore"):
            out = np.sqrt(_float_array(self))
        return _make(out, (self,), lambda g: (g / (2 * out),), "SqrtBackward0")

    def tanh(self):
        out = np.tanh(_float_array(self))
        return _make(out, (self,), lambda g: (g * (1 - out * out),), "TanhBackward0")

    def sigmoid(self):
        x = _float_array(self)
        with np.errstate(over="ignore"):
            out = 1 / (1 + np.exp(-x))
        return _make(out, (self,), lambda g: (g * out * (1 - out),), "SigmoidBackward0")

    def relu(self):
        x = self.array
        out = np.maximum(x, 0)
        return _make(out, (self,), lambda g: (g * (x > 0),), "ReluBackward0")

    def abs(self):
        x = self.array
        return _make(np.abs(x), (self,), lambda g: (g * np.sign(x),), "AbsBackward0")

    def round(self):
        # Half to even, like torch.round; a step function, so its gradient is zero everywhere.
        x = self.array
        return _make(np.round(x).astype(x.dtype, copy=False), (self,), lambda g: (np.zeros_like(x),), "RoundBackward0")

    def pow(self, exponent):
        return self ** exponent

    def clamp(self, min=None, max=None):
        if min is None and max is None:
            raise RuntimeError("torch.clamp: At least one of 'min' or 'max' must not be None")
        x = self.array
        lo = -np.inf if min is None else min
        hi = np.inf if max is None else max
        out = np.clip(x, lo, hi).astype(x.dtype, copy=False)
        keep = (x >= lo) & (x <= hi)
        return _make(out, (self,), lambda g: (g * keep,), "ClampBackward1")

    clip = clamp

    def maximum(self, other):
        x, y, bt = _operands(self, other)
        xs, ys = x.shape, np.shape(y)
        out = np.maximum(x, y)

        def backward(g):
            # the bigger input gets the gradient; ties split it in half (as torch does)
            gx = np.where(x == y, g / 2, g * (x > y))
            gy = np.where(x == y, g / 2, g * (y > x))
            return (unbroadcast(gx, xs) if self._requires_grad else None,
                    unbroadcast(gy, ys) if bt is not None and bt._requires_grad else None)
        return _make(out, (self, bt), backward, "MaximumBackward0")

    def minimum(self, other):
        return -((-self).maximum(-other))

    def masked_fill(self, mask, value):
        """Where mask is True, replace by `value` (mask broadcasts against self)."""
        if not isinstance(mask, Tensor) or mask.array.dtype != np.bool_:
            dt = mask.dtype.cpp_name if isinstance(mask, Tensor) else type(mask).__name__
            raise RuntimeError(f"masked_fill_ only supports boolean masks, but got mask with "
                               f"dtype {dt}")
        x, m = self.array, mask.array
        if m.shape != x.shape:
            _broadcast_shape(m.shape, x.shape)
        if isinstance(value, Tensor):
            value = value.item()
        out = np.where(m, x.dtype.type(value), x)
        xs = x.shape
        return _make(out, (self,), lambda g: (unbroadcast(np.where(m, 0, g), xs),),
                     "MaskedFillBackward0")

    def softmax(self, dim):
        from .nn.functional import softmax
        return softmax(self, dim)

    def log_softmax(self, dim):
        from .nn.functional import log_softmax
        return log_softmax(self, dim)

    # ------------------------------------------------------------ reductions

    def sum(self, dim=None, keepdim=False, dtype=None):
        x = self.array
        axes = _dims(dim, x.ndim)
        out = x.sum(axis=axes, keepdims=keepdim)
        if x.dtype.kind in "biu":
            out = np.asarray(out, dtype=np.int64)       # torch sums ints/bools as int64
        if dtype is not None:
            out = np.asarray(out, dtype=dtypes.to_numpy_dtype(dtype))
        shape = x.shape

        def backward(g):
            if not keepdim:
                g = np.expand_dims(g, axes)
            return (np.broadcast_to(g, shape),)
        return _make(out, (self,), backward, "SumBackward0" if dim is None else "SumBackward1")

    def mean(self, dim=None, keepdim=False):
        x = self.array
        if x.dtype.kind != "f":
            raise RuntimeError("mean(): could not infer output dtype. Input dtype must be either "
                               f"a floating point or complex dtype. Got: {self.dtype.cpp_name.title()}")
        axes = _dims(dim, x.ndim)
        out = x.mean(axis=axes, keepdims=keepdim)
        shape = x.shape
        n = 1
        for a in axes:
            n *= shape[a]

        def backward(g):
            if not keepdim:
                g = np.expand_dims(g, axes)
            return (np.broadcast_to(g / n, shape),)
        return _make(out, (self,), backward, "MeanBackward0" if dim is None else "MeanBackward1")

    def var(self, dim=None, unbiased=None, keepdim=False, *, correction=None):
        """Variance. unbiased=True (default) divides by N-1; unbiased=False by N."""
        if isinstance(dim, bool):        # var(False): the old positional `unbiased`
            dim, unbiased = None, dim
        ddof = correction if correction is not None else (0 if unbiased is False else 1)
        x = _float_array(self)
        axes = _dims(dim, x.ndim)
        mean = x.mean(axis=axes, keepdims=True)
        diff = x - mean
        n = 1
        for a in axes:
            n *= x.shape[a]
        out = (diff * diff).sum(axis=axes, keepdims=keepdim) / x.dtype.type(max(n - ddof, 0))

        def backward(g):
            if not keepdim:
                g = np.expand_dims(g, axes)
            return (g * 2 * diff / x.dtype.type(n - ddof),)
        return _make(out, (self,), backward, "VarBackward0")

    def std(self, dim=None, unbiased=None, keepdim=False, *, correction=None):
        if isinstance(dim, bool):
            dim, unbiased = None, dim
        v = self.var(dim, unbiased, keepdim, correction=correction)
        out = np.sqrt(v.array)
        variance_node = v

        def backward(g):
            return (g / (2 * out),)
        return _make(out, (variance_node,), backward, "StdBackward0")

    def _max_or_min(self, dim, keepdim, find_max):
        x = self.array
        name = "max" if find_max else "min"
        if dim is None:
            out = x.max() if find_max else x.min()

            def backward(g):
                hit = x == out                     # ties share the gradient evenly
                return (g * hit / hit.sum(),)
            return _make(out, (self,), backward, ("MaxBackward1" if find_max else "MinBackward1"))
        d = _wrap_dim(dim, x.ndim)
        idx = (np.argmax(x, axis=d) if find_max else np.argmin(x, axis=d)).astype(np.int64)
        idx_k = np.expand_dims(idx, d)
        values = np.take_along_axis(x, idx_k, axis=d)
        if not keepdim:
            values = np.squeeze(values, d)
        shape = x.shape

        def backward(g):
            full = np.zeros(shape, dtype=g.dtype)
            np.put_along_axis(full, idx_k, g if keepdim else np.expand_dims(g, d), axis=d)
            return (full,)
        vals = _make(values, (self,), backward, "MaxBackward0" if find_max else "MinBackward0")
        return return_types(name, vals, _wrap(idx_k if keepdim else idx))

    def max(self, dim=None, keepdim=False):
        if isinstance(dim, Tensor):
            return self.maximum(dim)
        return self._max_or_min(dim, keepdim, True)

    def min(self, dim=None, keepdim=False):
        if isinstance(dim, Tensor):
            return self.minimum(dim)
        return self._max_or_min(dim, keepdim, False)

    def any(self, dim=None, keepdim=False):
        """True where any element (along `dim`, or overall) is non-zero. Bool result, no autograd."""
        if dim is None:
            return _wrap(np.asarray(np.any(self.array)))
        return _wrap(np.asarray(np.any(self.array, axis=_wrap_dim(dim, self.array.ndim), keepdims=keepdim)))

    def all(self, dim=None, keepdim=False):
        """True where every element (along `dim`, or overall) is non-zero. Bool result, no autograd."""
        if dim is None:
            return _wrap(np.asarray(np.all(self.array)))
        return _wrap(np.asarray(np.all(self.array, axis=_wrap_dim(dim, self.array.ndim), keepdims=keepdim)))

    def argmax(self, dim=None, keepdim=False):
        x = self.array
        if dim is None:
            return _wrap(np.asarray(np.argmax(x), dtype=np.int64))
        d = _wrap_dim(dim, x.ndim)
        out = np.argmax(x, axis=d).astype(np.int64)
        return _wrap(np.expand_dims(out, d) if keepdim else out)

    def argmin(self, dim=None, keepdim=False):
        x = self.array
        if dim is None:
            return _wrap(np.asarray(np.argmin(x), dtype=np.int64))
        d = _wrap_dim(dim, x.ndim)
        out = np.argmin(x, axis=d).astype(np.int64)
        return _wrap(np.expand_dims(out, d) if keepdim else out)

    def cumsum(self, dim):
        from .functions import cumsum
        return cumsum(self, dim)

    def sort(self, dim=-1, descending=False):
        from .functions import sort
        return sort(self, dim=dim, descending=descending)

    def topk(self, k, dim=-1, largest=True, sorted=True):
        from .functions import topk
        return topk(self, k, dim=dim, largest=largest, sorted=sorted)

    def gather(self, dim, index):
        from .functions import gather
        return gather(self, dim, index)

    def tril(self, diagonal=0):
        from .functions import tril
        return tril(self, diagonal)

    def triu(self, diagonal=0):
        from .functions import triu
        return triu(self, diagonal)

    def multinomial(self, num_samples, replacement=False):
        from .rng import multinomial
        return multinomial(self, num_samples, replacement)

    def allclose(self, other, rtol=1e-05, atol=1e-08, equal_nan=False):
        from .functions import allclose
        return allclose(self, other, rtol, atol, equal_nan)

    def equal(self, other):
        from .functions import equal
        return equal(self, other)

    # ------------------------------------------------------------ shape / view ops

    def view(self, *shape):
        """Same memory, new shape. Fails (like torch) if the memory layout makes that
        impossible, e.g. after a transpose: call .contiguous() first, or use .reshape()."""
        a = self.array
        new_shape = _infer_size(_shape_arg(shape), a.size)
        if a.flags.c_contiguous:
            out = a.reshape(new_shape)
        else:
            strides = _view_strides(a.shape, [s // a.itemsize for s in a.strides], new_shape)
            if strides is None:
                raise RuntimeError("view size is not compatible with input tensor's size and "
                                   "stride (at least one dimension spans across two contiguous "
                                   "subspaces). Use .reshape(...) instead.")
            out = np.lib.stride_tricks.as_strided(a, new_shape, [s * a.itemsize for s in strides])
        old_shape = a.shape
        return _make(out, (self,), lambda g: (g.reshape(old_shape),), "ViewBackward0")

    def reshape(self, *shape):
        """Like view() when possible, otherwise copies the data into the new shape."""
        a = self.array
        new_shape = _infer_size(_shape_arg(shape), a.size)
        if a.flags.c_contiguous or _view_strides(
                a.shape, [s // a.itemsize for s in a.strides], new_shape) is not None:
            return self.view(new_shape)
        old_shape = a.shape
        out = np.ascontiguousarray(a).reshape(new_shape)
        return _make(out, (self,), lambda g: (g.reshape(old_shape),), "UnsafeViewBackward0")

    def flatten(self, start_dim=0, end_dim=-1):
        shape = self.array.shape
        if not shape:
            return self.reshape(1)
        s, e = _wrap_dim(start_dim, len(shape)), _wrap_dim(end_dim, len(shape))
        n = 1
        for d in shape[s:e + 1]:
            n *= d
        return self.reshape(shape[:s] + (n,) + shape[e + 1:])

    def transpose(self, dim0, dim1):
        """Swap two dims. No data moves: only the strides are swapped."""
        nd = self.array.ndim
        d0, d1 = _wrap_dim(dim0, nd), _wrap_dim(dim1, nd)
        out = np.swapaxes(self.array, d0, d1)
        return _make(out, (self,), lambda g: (np.swapaxes(g, d0, d1),), "TransposeBackward0")

    def t(self):
        if self.array.ndim > 2:
            raise RuntimeError(f"t() expects a tensor with <= 2 dimensions, but self is "
                               f"{self.array.ndim}D")
        out = self.array.T
        return _make(out, (self,), lambda g: (g.T,), "TBackward0")

    @property
    def T(self):
        out = self.array.T
        return _make(out, (self,), lambda g: (g.T,), "PermuteBackward0")

    @property
    def mT(self):
        return self.transpose(-2, -1)

    def permute(self, *dims):
        nd = self.array.ndim
        dims = tuple(_wrap_dim(d, nd) for d in _shape_arg(dims))
        inverse = tuple(np.argsort(dims))
        out = np.transpose(self.array, dims)
        return _make(out, (self,), lambda g: (np.transpose(g, inverse),), "PermuteBackward0")

    def unsqueeze(self, dim):
        d = _wrap_dim(dim, self.array.ndim + 1)
        out = np.expand_dims(self.array, d)
        return _make(out, (self,), lambda g: (np.squeeze(g, d),), "UnsqueezeBackward0")

    def squeeze(self, dim=None):
        a = self.array
        if dim is None:
            out = np.squeeze(a)
            name = "SqueezeBackward0"
        else:
            d = _wrap_dim(dim, a.ndim)
            out = np.squeeze(a, d) if a.ndim and a.shape[d] == 1 else a
            name = "SqueezeBackward1"
        shape = a.shape
        return _make(out, (self,), lambda g: (g.reshape(shape),), name)

    def contiguous(self):
        """Return self if already laid out row-major, otherwise a row-major copy."""
        if self.array.flags.c_contiguous:
            return self
        out = np.ascontiguousarray(self.array)
        return _make(out, (self,), lambda g: (g,), "CloneBackward0")

    def expand(self, *sizes):
        raise unsupported("Tensor.expand")

    # ------------------------------------------------------------ indexing

    def __getitem__(self, index):
        np_index, kind = _numpy_index(index)
        a = self.array
        try:
            out = a[np_index]
        except IndexError as err:
            raise _torch_index_error(err, a.ndim) from None
        shape = a.shape
        name = _index_grad_fn_name(np_index, kind)

        def backward(g):
            full = np.zeros(shape, dtype=g.dtype)
            if kind == "advanced":
                np.add.at(full, np_index, g)      # repeated indices add up
            else:
                full[np_index] = g
            return (full,)
        return _make(out, (self,), backward, name)

    def __setitem__(self, index, value):
        if _GradMode.enabled and self._requires_grad:
            if self.grad_fn is None:
                raise RuntimeError("a leaf Variable that requires grad is being used in an "
                                   "in-place operation.")
            raise unsupported("in-place assignment into a tensor that is part of the autograd "
                              "graph")
        np_index, _ = _numpy_index(index)
        try:
            self.array[np_index] = value.array if isinstance(value, Tensor) else value
        except IndexError as err:
            raise _torch_index_error(err, self.array.ndim) from None

    # ------------------------------------------------------------ everything else

    def __getattr__(self, name):
        # Only called when normal lookup fails, i.e. for torch methods we don't have.
        if name.startswith("_"):
            raise AttributeError(name)
        raise unsupported(f"Tensor.{name}")


# ---------------------------------------------------------------------------- matmul

def _check_matmul_shapes(sa, sb):
    """Raise torch's error message when a @ b has incompatible shapes."""
    na, nb = len(sa), len(sb)
    if na == 0 or nb == 0:
        raise RuntimeError(f"both arguments to matmul need to be at least 1D, but they are "
                           f"{na}D and {nb}D")
    if na == 1 and nb == 1:
        if sa[0] != sb[0]:
            raise RuntimeError(f"inconsistent tensor size, expected tensor [{sa[0]}] and src "
                               f"[{sb[0]}] to have the same number of elements, but got "
                               f"{sa[0]} and {sb[0]} elements respectively")
    elif nb == 1:                       # matrix (or batch folded to a matrix) @ vector
        rows = 1
        for s in sa[:-1]:
            rows *= s
        if sa[-1] != sb[0]:
            raise RuntimeError(f"size mismatch, got input ({rows}), mat ({rows}x{sa[-1]}), "
                               f"vec ({sb[0]})")
    elif nb == 2 and na <= 2 or (na >= 3 and nb == 2):
        rows = 1
        for s in sa[:-1]:
            rows *= s
        if sa[-1] != sb[0]:
            raise RuntimeError(f"mat1 and mat2 shapes cannot be multiplied "
                               f"({rows}x{sa[-1]} and {sb[0]}x{sb[1]})")
    else:                               # batched matmul
        batch = _broadcast_shape(tuple(sa[:-2]), tuple(sb[:-2]))
        n = 1
        for s in batch:
            n *= s
        if sa[-1] != sb[-2]:
            raise RuntimeError(f"Expected size for first two dimensions of batch2 tensor to be: "
                               f"[{n}, {sa[-1]}] but got: [{n}, {sb[-2]}].")


def _matmul_grad_fn_name(na, nb):
    """The grad_fn name torch shows: it depends on which internal kernel torch picked."""
    if na == 2 and nb == 2:
        return "MmBackward0"
    if na == 2 and nb == 1:
        return "MvBackward0"
    if na == 1 and nb == 1:
        return "DotBackward0"
    if na == 1 and nb == 2:
        return "SqueezeBackward4"
    if na == 2 and nb > 2:
        return "CloneBackward0"
    return "UnsafeViewBackward0"


def matmul(a, b):
    """Matrix product with numpy's (= torch's) rules: 1-D vectors, 2-D matrices, and
    batches of matrices whose leading dims broadcast. `a @ b` calls this."""
    x, y = a.array, b.array
    _check_matmul_shapes(x.shape, y.shape)
    if x.dtype != y.dtype:
        raise RuntimeError(f"expected m1 and m2 to have the same dtype, but got: "
                           f"{a.dtype.cpp_name} != {b.dtype.cpp_name}")
    out = kernels.mm(x, y) if x.ndim >= 2 and y.ndim >= 2 else np.matmul(x, y)

    def backward(g):
        if x.ndim == 1 and y.ndim == 1:         # dot product: d(x.y)/dx = y, d(x.y)/dy = x
            return g * y, g * x
        # Treat vectors as 1-row / 1-column matrices so one formula covers every case:
        #   d(x @ y)/dx = g @ y^T,   d(x @ y)/dy = x^T @ g
        xm = x[None, :] if x.ndim == 1 else x
        ym = y[:, None] if y.ndim == 1 else y
        gm = g
        if x.ndim == 1:
            gm = np.expand_dims(gm, -2)
        if y.ndim == 1:
            gm = np.expand_dims(gm, -1)
        gx = gy = None
        if a._requires_grad:
            gx = unbroadcast(kernels.mm_nt(gm, ym), xm.shape).reshape(x.shape)
        if b._requires_grad:
            if ym.ndim == 2 and xm.ndim > 2:
                # (B, T, K) @ (K, N): fold the batch into rows -> one big matrix product
                gy = kernels.mm_tn(xm.reshape(-1, xm.shape[-1]), gm.reshape(-1, gm.shape[-1]))
            else:
                gy = unbroadcast(kernels.mm_tn(xm, gm), ym.shape)
            gy = gy.reshape(y.shape)
        return gx, gy
    return _make(out, (a, b), backward, _matmul_grad_fn_name(x.ndim, y.ndim))
