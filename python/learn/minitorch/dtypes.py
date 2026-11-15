"""
dtypes -- what kind of number each tensor element is.

A minitorch tensor stores its values in a numpy array, so the numpy dtype of that array IS
the tensor's dtype. This module only gives those numpy dtypes torch's names
(`torch.float32`, `torch.long`, ...) and implements torch's *type promotion* rule: what
dtype the result of `a + b` has when a and b differ.
"""

import builtins

import numpy as np


class dtype:
    """A torch-style dtype object, e.g. `torch.float32`. Wraps a numpy dtype."""

    def __init__(self, name, np_dtype, is_floating_point):
        self.name = name                    # "float32"
        self.np = np.dtype(np_dtype)        # numpy.dtype('float32')
        self.is_floating_point = is_floating_point

    def __repr__(self):
        return "torch." + self.name

    # Used in error messages such as "mask with dtype float" (torch's C++ type names).
    @property
    def cpp_name(self):
        return _CPP_NAMES[self.name]


float32 = dtype("float32", np.float32, True)
float64 = dtype("float64", np.float64, True)
float16 = dtype("float16", np.float16, True)
int64 = dtype("int64", np.int64, False)
int32 = dtype("int32", np.int32, False)
int16 = dtype("int16", np.int16, False)
int8 = dtype("int8", np.int8, False)
uint8 = dtype("uint8", np.uint8, False)
bool_ = dtype("bool", np.bool_, False)

# torch's aliases
float = float32   # noqa: A001  (torch.float is float32)
double = float64
half = float16
long = int64
int = int32       # noqa: A001  (torch.int is int32)
short = int16

_CPP_NAMES = {"float32": "float", "float64": "double", "float16": "half", "int64": "long",
              "int32": "int", "int16": "short", "int8": "signed char", "uint8": "unsigned char",
              "bool": "bool"}

_BY_NUMPY = {d.np: d for d in (float32, float64, float16, int64, int32, int16, int8, uint8, bool_)}

DEFAULT_FLOAT = float32
DEFAULT_INT = int64


def from_numpy_dtype(np_dtype):
    """numpy dtype -> torch-style dtype object."""
    try:
        return _BY_NUMPY[np_dtype]
    except KeyError:
        raise TypeError(f"minitorch does not support numpy dtype {np_dtype}") from None


def to_numpy_dtype(d):
    """Accept a minitorch dtype (or a numpy dtype / type) and return a numpy dtype."""
    if isinstance(d, dtype):
        return d.np
    return np.dtype(d)


def _category(np_dtype):
    """0 = bool, 1 = integer, 2 = floating point. Promotion never goes down a category."""
    if np_dtype == np.bool_:
        return 0
    if np_dtype.kind in "iu":
        return 1
    return 2


def _scalar_category(value):
    if isinstance(value, (builtins.bool, np.bool_)):
        return 0
    if isinstance(value, (builtins.int, np.integer)):
        return 1
    return 2


_DEFAULT_FOR_CATEGORY = {0: np.dtype(np.bool_), 1: np.dtype(np.int64), 2: np.dtype(np.float32)}


def result_type(a, b):
    """torch's type promotion for a binary op, as a numpy dtype.

    a and b are numpy arrays (from tensors) or Python scalars. The rules, simplified:
      * A Python scalar only changes the dtype if it is a "higher" kind of number:
        int_tensor * 0.5 -> float32, but float32_tensor * 2 stays float32.
      * Two tensors of different kinds -> the higher kind (int + float -> float).
      * Same kind, different sizes -> the bigger one (float32 + float64 -> float64),
        except that a 0-d tensor does not upgrade a tensor with dimensions.
    """
    a_is_array = isinstance(a, np.ndarray)
    b_is_array = isinstance(b, np.ndarray)
    if a_is_array and b_is_array:
        if a.dtype == b.dtype:
            return a.dtype
        ca, cb = _category(a.dtype), _category(b.dtype)
        if ca != cb:
            return a.dtype if ca > cb else b.dtype
        if a.ndim == 0 and b.ndim > 0:
            return b.dtype
        if b.ndim == 0 and a.ndim > 0:
            return a.dtype
        return np.promote_types(a.dtype, b.dtype)
    if a_is_array:
        array, scalar = a, b
    else:
        array, scalar = b, a
    c_arr, c_sc = _category(array.dtype), _scalar_category(scalar)
    if c_sc > c_arr:
        return _DEFAULT_FOR_CATEGORY[c_sc]
    return array.dtype
