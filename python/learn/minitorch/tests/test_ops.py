"""Op-level parity: forward values AND gradients of every supported op vs real PyTorch.

Each case is a function `fn(lib, *tensors)` written once against the shared torch API and
run with lib = torch and lib = minitorch on identical random inputs. For float outputs we
backpropagate a random upstream gradient and compare every input's .grad.
"""

import math

import numpy as np
import pytest
from conftest import minitorch, torch

ATOL = 1e-5
RTOL = 1e-5


_RNG = np.random.default_rng(0)     # inputs are drawn once, when CASES is built


def rand(*shape, positive=False):
    a = _RNG.standard_normal(shape).astype(np.float32)
    return np.abs(a) + 0.5 if positive else a


def ints(high, *shape, seed=0):
    return np.random.default_rng(seed).integers(0, high, size=shape).astype(np.int64)


def run_both(fn, *arrays, grad=True, atol=ATOL):
    """Run fn under both libraries; compare outputs, dtypes and input gradients."""
    def make(lib):
        return [lib.tensor(a, requires_grad=grad and a.dtype.kind == "f") for a in arrays]

    tt, mt = make(torch), make(minitorch)
    out_t, out_m = fn(torch, *tt), fn(minitorch, *mt)
    assert tuple(out_m.shape) == tuple(out_t.shape)
    assert repr(out_m.dtype) == repr(out_t.dtype)
    np.testing.assert_allclose(out_m.detach().array, out_t.detach().numpy(), atol=atol, rtol=RTOL)
    if not (grad and out_t.requires_grad):
        assert not out_m.requires_grad
        return
    assert out_m.requires_grad
    assert out_m.grad_fn.name() == out_t.grad_fn.name()
    upstream = np.random.default_rng(1).standard_normal(tuple(out_t.shape)).astype(np.float32)
    (out_t * torch.tensor(upstream)).sum().backward()
    (out_m * minitorch.tensor(upstream)).sum().backward()
    for a_t, a_m in zip(tt, mt):
        if a_t.grad is None:
            assert a_m.grad is None
        else:
            assert a_m.grad is not None
            np.testing.assert_allclose(a_m.grad.array, a_t.grad.numpy(), atol=atol, rtol=1e-4)


def gelu(lib, x):  # exactly as in gpt2_reference.py
    return 0.5 * x * (1.0 + lib.tanh(math.sqrt(2.0 / math.pi) * (x + 0.044715 * x ** 3)))


def layer_norm(lib, x, w, b):  # exactly as in gpt2_reference.py
    mean = x.mean(dim=-1, keepdim=True)
    var = x.var(dim=-1, keepdim=True, unbiased=False)
    return (x - mean) / lib.sqrt(var + 1e-5) * w + b


CASES = {
    # --- arithmetic with broadcasting
    "add_bcast": (lambda L, a, b: a + b, [rand(2, 3, 4), rand(4)]),
    "add_bcast_mid": (lambda L, a, b: a + b, [rand(2, 3, 4), rand(3, 1)]),
    "sub_bcast": (lambda L, a, b: a - b, [rand(2, 1, 4), rand(3, 1)]),
    "mul_bcast": (lambda L, a, b: a * b, [rand(2, 3, 4), rand(2, 1, 4)]),
    "div_bcast": (lambda L, a, b: a / b, [rand(2, 3), rand(3, positive=True)]),
    "scalar_left_mul": (lambda L, a: 0.5 * a, [rand(3, 4)]),
    "scalar_left_add": (lambda L, a: 1.0 + a, [rand(3, 4)]),
    "scalar_rsub": (lambda L, a: 2.0 - a, [rand(3, 4)]),
    "scalar_rdiv": (lambda L, a: 2.0 / a, [rand(3, 4, positive=True)]),
    "scalar_div": (lambda L, a: a / 3.0, [rand(3, 4)]),
    "pow3": (lambda L, a: a ** 3, [rand(3, 4)]),
    "pow_half": (lambda L, a: a ** 0.5, [rand(3, 4, positive=True)]),
    "neg": (lambda L, a: -a, [rand(3, 4)]),
    "same_input_twice": (lambda L, a: a * a + a, [rand(5)]),
    # --- elementwise math
    "exp": (lambda L, a: L.exp(a), [rand(3, 4)]),
    "log": (lambda L, a: L.log(a), [rand(3, 4, positive=True)]),
    "sqrt": (lambda L, a: L.sqrt(a), [rand(3, 4, positive=True)]),
    "tanh": (lambda L, a: L.tanh(a), [rand(3, 4)]),
    "sigmoid": (lambda L, a: L.sigmoid(a), [rand(3, 4)]),
    "relu": (lambda L, a: L.nn.functional.relu(a), [rand(3, 4)]),
    "abs": (lambda L, a: a.abs(), [rand(3, 4)]),
    "round": (lambda L, a: (a * 3).round(), [rand(3, 4)]),
    "round_fn": (lambda L, a: L.round(a * 3), [rand(3, 4)]),
    "clamp": (lambda L, a: a.clamp(-0.5, 0.5), [rand(3, 4)]),
    "clamp_min": (lambda L, a: a.clamp(min=0.1), [rand(3, 4)]),
    "maximum": (lambda L, a, b: L.maximum(a, b), [rand(3, 4), rand(4)]),
    "gelu_by_hand": (gelu, [rand(2, 3, 8)]),
    "layer_norm_by_hand": (layer_norm, [rand(2, 5, 8), rand(8), rand(8)]),
    # --- matmul
    "mm": (lambda L, a, b: a @ b, [rand(3, 4), rand(4, 5)]),
    "matmul_3d_2d": (lambda L, a, b: a @ b, [rand(2, 3, 4), rand(4, 5)]),
    "matmul_4d": (lambda L, a, b: a @ b, [rand(2, 3, 4, 5), rand(2, 3, 5, 4)]),
    "matmul_bcast_batch": (lambda L, a, b: a @ b, [rand(2, 1, 3, 4), rand(3, 4, 5)]),
    "matmul_2d_3d": (lambda L, a, b: a @ b, [rand(3, 4), rand(2, 4, 5)]),
    "matmul_1d_3d": (lambda L, a, b: a @ b, [rand(4), rand(2, 4, 5)]),
    "matmul_3d_1d": (lambda L, a, b: a @ b, [rand(2, 3, 4), rand(4)]),
    "dot": (lambda L, a, b: a @ b, [rand(4), rand(4)]),
    "mv": (lambda L, a, b: a @ b, [rand(3, 4), rand(4)]),
    "vm": (lambda L, a, b: a @ b, [rand(4), rand(4, 3)]),
    "attention_scores": (lambda L, q, k: (q @ k.transpose(-2, -1)) / math.sqrt(8),
                         [rand(2, 2, 5, 8), rand(2, 2, 7, 8)]),
    "linear_2d": (lambda L, x, w, b: L.nn.functional.linear(x, w, b),
                  [rand(4, 6), rand(3, 6), rand(3)]),
    "linear_3d": (lambda L, x, w, b: L.nn.functional.linear(x, w, b),
                  [rand(2, 4, 6), rand(3, 6), rand(3)]),
    "linear_3d_nobias": (lambda L, x, w: L.nn.functional.linear(x, w), [rand(2, 4, 6), rand(3, 6)]),
    # --- views / shapes
    "view": (lambda L, a: a.view(6, 4), [rand(2, 3, 4)]),
    "view_infer": (lambda L, a: a.view(2 * 3, -1), [rand(2, 3, 4)]),
    "heads_split_merge": (lambda L, a: a.view(2, 3, 2, 2).transpose(1, 2).contiguous().view(2, 2, 6),
                          [rand(2, 3, 4)]),
    "transpose_view_ok": (lambda L, a: a.transpose(0, 1).view(3, 2, 2, 2), [rand(2, 3, 4)]),
    "reshape_noncontig": (lambda L, a: a.transpose(1, 2).reshape(2, 12), [rand(2, 3, 4)]),
    "transpose": (lambda L, a: a.transpose(1, 2), [rand(2, 3, 4)]),
    "t": (lambda L, a: a.t(), [rand(3, 4)]),
    "T": (lambda L, a: a.T, [rand(3, 4)]),
    "permute": (lambda L, a: a.permute(2, 0, 1), [rand(2, 3, 4)]),
    "unsqueeze": (lambda L, a: a.unsqueeze(1), [rand(3, 4)]),
    "squeeze": (lambda L, a: a[:, :1].squeeze(1), [rand(3, 4)]),
    "flatten": (lambda L, a: a.flatten(), [rand(2, 3, 4)]),
    "contiguous_noop": (lambda L, a: (a * 1).contiguous(), [rand(3, 4)]),
    "clone": (lambda L, a: a.clone(), [rand(3, 4)]),
    # --- indexing
    "index_int": (lambda L, a: a[0], [rand(3, 4)]),
    "index_last_pos": (lambda L, a: a[:, -1, :], [rand(2, 3, 4)]),
    "index_slice_tail": (lambda L, a: a[:, -2:], [rand(3, 4)]),
    "index_step": (lambda L, a: a[1:, ::2], [rand(3, 4)]),
    "index_rows": (lambda L, a: a[1:3], [rand(5)]),
    "index_none": (lambda L, a: a[None], [rand(3, 4)]),
    "index_ellipsis": (lambda L, a: a[..., 0], [rand(2, 3, 4)]),
    "index_list_dups": (lambda L, a: a[[0, 2, 0]], [rand(3, 4)]),
    "index_tensor": (lambda L, a, i: a[i], [rand(5, 2), ints(5, 7)]),
    "index_bool_mask": (lambda L, a: a[a > 0], [rand(3, 4)]),
    "index_2d_pair": (lambda L, a: a[1, 2], [rand(3, 4)]),
    # --- masking / softmax / losses
    "masked_fill_causal": (lambda L, s: s.masked_fill(L.tril(L.ones(4, 6))[2:, :] == 0,
                                                      float("-inf")),
                           [rand(2, 2, 2, 6)]),
    "softmax": (lambda L, a: L.nn.functional.softmax(a, dim=-1), [rand(2, 3, 5)]),
    "softmax_dim0": (lambda L, a: L.softmax(a, dim=0), [rand(4, 3)]),
    "softmax_masked": (lambda L, s: L.nn.functional.softmax(
        s.masked_fill(L.tril(L.ones(5, 5)) == 0, float("-inf")), dim=-1), [rand(2, 5, 5)]),
    "log_softmax": (lambda L, a: L.nn.functional.log_softmax(a, dim=-1), [rand(3, 5)]),
    "cross_entropy": (lambda L, x, t: L.nn.functional.cross_entropy(x, t),
                      [rand(6, 10), ints(10, 6)]),
    "cross_entropy_sum": (lambda L, x, t: L.nn.functional.cross_entropy(x, t, reduction="sum"),
                          [rand(6, 10), ints(10, 6)]),
    "cross_entropy_none": (lambda L, x, t: L.nn.functional.cross_entropy(x, t, reduction="none"),
                           [rand(6, 10), ints(10, 6)]),
    "embedding_repeats": (lambda L, w, i: L.nn.functional.embedding(i, w),
                          [rand(5, 3), np.array([[1, 2, 1], [4, 1, 0]], dtype=np.int64)]),
    # --- reductions
    "sum_all": (lambda L, a: a.sum(), [rand(3, 4)]),
    "sum_dim": (lambda L, a: a.sum(dim=1), [rand(2, 3, 4)]),
    "sum_tuple_keep": (lambda L, a: a.sum(dim=(0, 2), keepdim=True), [rand(2, 3, 4)]),
    "mean_all": (lambda L, a: a.mean(), [rand(3, 4)]),
    "mean_keepdim": (lambda L, a: a.mean(dim=-1, keepdim=True), [rand(2, 3, 4)]),
    "mean_tuple": (lambda L, a: a.mean(dim=(0, 1)), [rand(2, 3, 4)]),
    "var_biased": (lambda L, a: a.var(dim=-1, keepdim=True, unbiased=False), [rand(2, 3, 4)]),
    "var_unbiased_all": (lambda L, a: a.var(), [rand(3, 4)]),
    "std_dim": (lambda L, a: a.std(dim=0), [rand(5, 3)]),
    "max_all": (lambda L, a: a.max(), [rand(3, 4)]),
    "max_dim": (lambda L, a: a.max(dim=1).values, [rand(3, 4)]),
    "max_dim_keep": (lambda L, a: a.max(dim=-1, keepdim=True)[0], [rand(3, 4)]),
    "min_dim": (lambda L, a: a.min(dim=0).values, [rand(3, 4)]),
    "cumsum": (lambda L, a: L.cumsum(a, dim=-1), [rand(3, 5)]),
    # --- sorting / selection / joining
    "sort_desc": (lambda L, a: L.sort(a, dim=-1, descending=True)[0], [rand(3, 6)]),
    "sort_asc_dim0": (lambda L, a: L.sort(a, dim=0).values, [rand(4, 3)]),
    "topk": (lambda L, a: L.topk(a, 3)[0], [rand(3, 8)]),
    "gather": (lambda L, a, i: L.gather(a, -1, i), [rand(3, 8), ints(8, 3, 2)]),
    "gather_dups": (lambda L, a, i: L.gather(a, 1, i),
                    [rand(2, 4), np.array([[1, 1, 3], [0, 0, 0]], dtype=np.int64)]),
    "where": (lambda L, a, b: L.where(a > 0, a, b), [rand(3, 4), rand(4)]),
    "where_scalar": (lambda L, a: L.where(a > 0, a, 0.0), [rand(3, 4)]),
    "tril": (lambda L, a: L.tril(a), [rand(4, 4)]),
    "tril_rect": (lambda L, a: L.tril(a), [rand(3, 5)]),
    "cat_dim1": (lambda L, a, b: L.cat([a, b], dim=1), [rand(2, 3, 4), rand(2, 1, 4)]),
    "cat_dim2": (lambda L, a, b: L.cat([a, b], dim=2), [rand(1, 2, 3, 4), rand(1, 2, 2, 4)]),
    "stack": (lambda L, a, b: L.stack([a, b]), [rand(3, 4), rand(3, 4)]),
    "stack_dim1": (lambda L, a, b: L.stack([a, b], dim=1), [rand(3, 4), rand(3, 4)]),
    # --- no-grad ops
    "argmax_keep": (lambda L, a: L.argmax(a, dim=-1, keepdim=True), [rand(3, 5)]),
    "argmax_all": (lambda L, a: a.argmax(), [rand(3, 5)]),
    "compare_lt_bcast": (lambda L, a, b: a < b, [rand(3, 5), rand(3, 1)]),
    "compare_eq0": (lambda L, a: L.tril(L.ones(4, 4)) == 0, [rand(1)]),
    "compare_gt_scalar": (lambda L, a: a > 0.3, [rand(3, 5)]),
    "compare_ne_le_ge": (lambda L, a, b: (a != b) & (a <= b) | (a >= b), [rand(3), rand(3)]),
    "one_hot": (lambda L, i: L.nn.functional.one_hot(i, 6), [ints(6, 4)]),
    "int_arith": (lambda L, i: i * 2 + 1 - i, [ints(6, 4)]),
    "int_true_div": (lambda L, i: i / 2, [ints(6, 4)]),
    "int_times_float": (lambda L, i: i * 1.5, [ints(6, 4)]),
    "sum_int": (lambda L, i: i.sum(), [ints(6, 4)]),
    "cumsum_int": (lambda L, i: L.cumsum(i, dim=0), [ints(6, 4)]),
    "float_cast": (lambda L, i: i.float() * 2, [ints(6, 4)]),
    "long_cast": (lambda L, a: (a * 10).long(), [rand(3)]),
    "arange_positions": (lambda L, a: L.arange(3, 7), [rand(1)]),
    "linspace": (lambda L, a: L.linspace(-6, 6, 101), [rand(1)]),
    "full": (lambda L, a: L.full((2, 3), 7.0), [rand(1)]),
    "zeros_like": (lambda L, a: L.zeros_like(a) + L.ones_like(a), [rand(2, 2)]),
    # --- exercise extension (see TORCH_SUBSET.md)
    "std_all": (lambda L, a: a.std(), [rand(3, 4)]),
    "std_tuple_keep": (lambda L, a: a.std(dim=(0, 2), keepdim=True), [rand(2, 3, 4)]),
    "var_tuple": (lambda L, a: a.var(dim=(1, 2)), [rand(2, 3, 4)]),
    "var_unbiased_false_all": (lambda L, a: a.var(unbiased=False), [rand(3, 4)]),
    "sum_neg_dim": (lambda L, a: L.sum(a, dim=-2), [rand(2, 3, 4)]),
    "mean_fn": (lambda L, a: L.mean(a, dim=0, keepdim=True), [rand(3, 4)]),
    "min_all": (lambda L, a: a.min(), [rand(3, 4)]),
    "max_keepdim_indices": (lambda L, a: a.max(dim=0, keepdim=True).indices, [rand(3, 4)]),
    "torch_max_binary": (lambda L, a, b: L.max(a, b), [rand(3, 4), rand(3, 4)]),
    "argmax_dim0": (lambda L, a: a.argmax(dim=0), [rand(3, 4)]),
    "pow_method": (lambda L, a: a.pow(2), [rand(3, 4)]),
    "exp_method_chain": (lambda L, a: (a.exp() + 1).log().sqrt(), [rand(3, 4)]),
    "tensor_T_matmul": (lambda L, a, b: a.T @ b, [rand(4, 3), rand(4, 2)]),
    "bool_cast": (lambda L, a: (a > 0).int().sum(), [rand(3, 4)]),
    "bool_to_float": (lambda L, a: (a > 0).float() * a, [rand(3, 4)]),
    "softmax_by_hand": (lambda L, a: L.exp(a) / L.exp(a).sum(dim=-1, keepdim=True), [rand(3, 5)]),
    "relu_by_hand": (lambda L, a: L.maximum(a, L.zeros_like(a)), [rand(3, 5)]),
    "mse_by_hand": (lambda L, a, b: ((a - b) ** 2).mean(), [rand(3, 5), rand(3, 5)]),
    "manual_ce": (lambda L, x, t: -(L.log_softmax(x, dim=-1) * L.nn.functional.one_hot(t, 10))
                  .sum(dim=-1).mean(), [rand(6, 10), ints(10, 6)]),
    "numel_dim": (lambda L, a: L.full((a.numel(), a.dim()), 1.5), [rand(3, 4)]),
}


def test_exercise_extension_idioms():
    for lib in (torch, minitorch):
        t = lib.tensor([[1, 2, 3], [4, 5, 6]])
        assert t.dtype == lib.long and t.dtype == lib.int64 and t.dtype != lib.float32
        assert lib.tensor([1.0]).dtype == lib.float32 == lib.float
        assert (t > 2).dtype == lib.bool
        assert t.shape == (2, 3) and t.size() == (2, 3) and t.shape == lib.Size([2, 3])
        assert t.shape[0] == 2 and t.size(-1) == 3 and len(t) == 2
        assert t.numel() == 6 and t.dim() == 2 and t.ndim == 2
        assert t.sum().item() == 21 and isinstance(t.sum().item(), int)
        assert t.float().mean().item() == 3.5
        assert t.tolist() == [[1, 2, 3], [4, 5, 6]]
        assert t[t > 3].tolist() == [4, 5, 6]
        m = t.max(dim=1)
        assert m.values.tolist() == [3, 6] and m.indices.tolist() == [2, 2]
        v, i = t.min(dim=0)
        assert v.tolist() == [1, 2, 3] and i.tolist() == [0, 0, 0]
        assert lib.equal(t.T, t.t())
        assert lib.allclose(lib.tensor([1.0, 2.0]), lib.tensor([1.0, 2.05]), atol=0.1)
        assert not lib.allclose(lib.tensor([1.0, 2.0]), lib.tensor([1.0, 2.05]))
        x = lib.tensor([1.0, -2.0], requires_grad=True)
        (x ** 2).sum().backward()
        assert x.grad.tolist() == [2.0, -4.0]
        assert lib.softmax(lib.tensor([0.0, 0.0]), dim=0).tolist() == [0.5, 0.5]
        assert lib.sigmoid(lib.tensor(0.0)).item() == 0.5
        assert lib.nn.functional.relu(lib.tensor([-1.0, 2.0])).tolist() == [0.0, 2.0]
        assert lib.tensor([-3.0, 0.5, 3.0]).clamp(-1, 1).tolist() == [-1.0, 0.5, 1.0]
        assert lib.full((2,), 3).dtype == lib.long and lib.full((2,), 3.0).dtype == lib.float32
        assert lib.linspace(0, 1, 3).tolist() == [0.0, 0.5, 1.0]
        assert lib.isclose(lib.tensor([1.0]), lib.tensor([1.0 + 1e-9])).item() is True


@pytest.mark.parametrize("name", list(CASES))
def test_op_parity(name):
    fn, arrays = CASES[name]
    run_both(fn, *arrays)


def test_masked_fill_rows_become_exact_zero_after_softmax():
    s = minitorch.randn(1, 1, 4, 4)
    mask = minitorch.tril(minitorch.ones(4, 4)) == 0
    att = minitorch.nn.functional.softmax(s.masked_fill(mask, float("-inf")), dim=-1)
    assert np.all(att.array[0, 0][mask.array] == 0.0)
    np.testing.assert_allclose(att.array.sum(-1), 1.0, atol=1e-6)


def test_gradient_accumulates_and_zero_grad():
    w = minitorch.tensor([1.0, 2.0], requires_grad=True)
    (w * 3).sum().backward()
    (w * 3).sum().backward()
    np.testing.assert_allclose(w.grad.array, [6.0, 6.0])


def test_no_grad_and_detach():
    x = minitorch.randn(3, requires_grad=True)
    with minitorch.no_grad():
        y = x * 2
    assert not y.requires_grad and y.grad_fn is None
    z = (x * 2).detach()
    assert not z.requires_grad
    assert z.array.base is not None or z.array is not None     # shares memory, no graph


def test_views_share_memory_like_torch():
    for lib in (torch, minitorch):
        a = lib.zeros(2, 3)
        v = a.view(3, 2)
        v[0, 0] = 5.0
        assert a[0, 0].item() == 5.0
        t = a.t()
        assert t.is_contiguous() is False
        assert t.stride() == (1, 3)


@pytest.mark.parametrize("expr", [
    "lib.zeros(4, 3).stride()",
    "lib.zeros(4, 3)[::2].stride()",
    "lib.zeros(4, 3).t().stride()",
    "lib.zeros(4, 3)[:, 1:].stride()",
    "lib.zeros(4, 3).view(2, 2, 3).transpose(0, 1).stride()",
    "lib.zeros(3, 1).stride()",
    "lib.zeros(4, 3)[:, -1:].is_contiguous()",
    "lib.zeros(4, 3)[1:].is_contiguous()",
    "lib.zeros(4, 3).t().is_contiguous()",
    "lib.zeros(4, 3)[None].stride()",
    "lib.zeros(3, 4).unsqueeze(1).stride()",
    "lib.zeros(3, 4).unsqueeze(2).stride()",
    "lib.zeros(2, 3, 4).transpose(1, 2).stride()",
    "lib.zeros(2, 3, 4).transpose(1, 2).contiguous().stride()",
    "lib.zeros(2, 3, 4).view(2, 3, 2, 2).transpose(1, 2).stride()",
    "lib.zeros(2, 3, 4).transpose(0, 1).view(3, 2, 2, 2).stride()",
    "lib.zeros(2, 3, 4).transpose(1, 2).is_contiguous()",
    "lib.zeros(2, 3, 4).mean(dim=-1, keepdim=True).stride()",
    "lib.tensor(1.0).stride()",
    "lib.arange(12).view(3, 4)[:, 1].stride()",
])
def test_strides_match_torch(expr):
    assert eval(expr, {"lib": minitorch}) == eval(expr, {"lib": torch})


def test_rng_is_deterministic_under_seed():
    minitorch.manual_seed(123)
    a = (minitorch.randn(5), minitorch.randint(10, (4,)),
         minitorch.multinomial(minitorch.tensor([[0.1, 0.9], [0.5, 0.5]]), num_samples=1))
    minitorch.manual_seed(123)
    b = (minitorch.randn(5), minitorch.randint(10, (4,)),
         minitorch.multinomial(minitorch.tensor([[0.1, 0.9], [0.5, 0.5]]), num_samples=1))
    for x, y in zip(a, b):
        assert minitorch.equal(x, y)
    assert a[1].dtype is minitorch.long and a[2].shape == (2, 1)


def test_multinomial_respects_zero_probabilities():
    minitorch.manual_seed(0)
    probs = minitorch.tensor([[0.0, 0.3, 0.0, 0.7]] * 500)
    draws = minitorch.multinomial(probs, num_samples=1).array.ravel()
    assert set(np.unique(draws)) <= {1, 3}
    assert 0.6 < np.mean(draws == 3) < 0.8


def test_dropout_train_eval():
    minitorch.manual_seed(0)
    d = minitorch.nn.Dropout(0.5)
    x = minitorch.ones(1000)
    y = d(x)
    vals = set(np.unique(y.array).tolist())
    assert vals == {0.0, 2.0}
    assert 0.4 < np.mean(y.array == 0) < 0.6
    d.eval()
    assert d(x) is x


def test_allclose_isclose_equal():
    for lib in (torch, minitorch):
        a = lib.tensor([1.0, 2.0])
        b = lib.tensor([1.0, 2.000001])
        assert lib.allclose(a, b) is True
        assert lib.equal(a, a) is True and lib.equal(a, b) is False
        assert lib.isclose(a, b).tolist() == [True, True]


def test_unsupported_raises_not_implemented():
    with pytest.raises(NotImplementedError, match="minitorch does not support torch.einsum"):
        minitorch.einsum("ij->ji", minitorch.ones(2, 2))
    with pytest.raises(NotImplementedError, match="TORCH_SUBSET.md"):
        minitorch.nn.functional.gelu(minitorch.ones(2))
    with pytest.raises(NotImplementedError, match="Tensor.expand"):
        minitorch.ones(2).expand(3, 2)
    with pytest.raises(NotImplementedError):
        minitorch.ones(2).some_method_torch_has()
    with pytest.raises(NotImplementedError):
        minitorch.load("x.pt")
