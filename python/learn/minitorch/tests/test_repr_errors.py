"""repr() and error-message parity with real PyTorch."""

import numpy as np
import pytest
from conftest import minitorch, torch

_RNG = np.random.default_rng(42)
X23 = _RNG.standard_normal((2, 3)).astype(np.float32)
X100 = _RNG.standard_normal(100).astype(np.float32)
X4 = _RNG.standard_normal((2, 3, 4)).astype(np.float32)
BIG = (_RNG.standard_normal((40, 40)) * 3).astype(np.float32)

# Each expression is evaluated with `lib` bound to torch and to minitorch; the reprs
# must be identical character for character.
REPR_CASES = [
    "lib.tensor([1, 2, 3])",
    "lib.tensor([[1, 2], [3, 4]])",
    "lib.tensor([[1, -20], [300, 4]], dtype=lib.long)",
    "lib.tensor(3)",
    "lib.tensor(2.5)",
    "lib.tensor(-0.125)",
    "lib.tensor([True, False])",
    "lib.tensor([1.0, 2.0, 3.0])",
    "lib.tensor([1.5, -2.25])",
    "lib.zeros(3)",
    "lib.ones(2, 3) * 2",
    "lib.ones(2, 2, 2)",
    "lib.ones(3, dtype=lib.int32)",
    "lib.arange(5)",
    "lib.arange(2000)",
    "lib.arange(30.0).view(5, 6) * 1.123",
    "lib.tensor([1.0, 2.0, 3e6])",
    "lib.tensor([1e-5, 1.0])",
    "lib.tensor([float('nan'), 1.0, float('inf')])",
    "lib.tensor([float('-inf'), -1.2794])",
    "lib.tensor(np.array([1.5, 2.0]))",
    "lib.zeros(0)",
    "lib.zeros(0, 3)",
    "lib.tensor([], dtype=lib.long)",
    "lib.tensor(X23)",
    "lib.tensor(X100)",
    "lib.tensor(BIG)",
    "lib.tensor(X23, requires_grad=True)",
    "lib.tensor(X23, requires_grad=True) * 2",
    "lib.tensor(X23, requires_grad=True).sum()",
    "lib.tensor(X23, requires_grad=True).mean(dim=-1, keepdim=True)",
    "lib.tensor(X23, requires_grad=True)[0]",
    "lib.tensor(X23, requires_grad=True).view(3, 2)",
    "lib.tensor(X23, requires_grad=True).transpose(0, 1)",
    "lib.tensor(X23, requires_grad=True).masked_fill(lib.tensor(X23) > 0, float('-inf'))",
    "lib.tensor(X4, requires_grad=True)[:, -1, :]",
    "lib.nn.functional.softmax(lib.tensor(X23, requires_grad=True), dim=-1)",
    "lib.tensor(X23) > 0",
    "lib.tensor(X23).argmax(dim=-1, keepdim=True)",
    "lib.topk(lib.tensor([1.0, 3.0, 2.0]), 2)",
    "lib.max(lib.tensor([[1.0, 5.0], [3.0, 2.0]]), dim=1)",
    "lib.sort(lib.tensor([[1.0, 5.0, 3.0]]), dim=-1, descending=True)",
    "lib.tensor([[1, 2, 3]]).size()",
    "lib.tensor(X4).shape",
    "lib.zeros(()).shape",
    "lib.float32",
    "lib.long",
    "lib.bool",
    "lib.tensor([1, 2]).dtype",
    "lib.tensor(X23).dtype",
    "lib.nn.Parameter(lib.zeros(2))",
    "lib.nn.Linear(2, 3)",
    "lib.nn.Linear(2, 3, bias=False)",
    "lib.nn.Embedding(5, 3)",
    "lib.nn.Dropout(0.1)",
    "lib.nn.ModuleList([lib.nn.Linear(2, 2), lib.nn.Linear(2, 2), lib.nn.Dropout(0.1)])",
    "lib.nn.Linear(2, 3).load_state_dict(lib.nn.Linear(2, 3).state_dict())",
    "lib.tensor([2.0]) / lib.tensor([3])",
    "lib.tensor([1, 2]) / 2",
    "lib.tensor([1, 2]) // 2",
    "lib.linspace(0, 1, 5)",
    "lib.full((2, 2), 7)",
    "lib.nn.functional.one_hot(lib.tensor([0, 2]), 3)",
]


def _eval(expr, lib):
    ns = {"lib": lib, "np": np, "X23": X23, "X100": X100, "X4": X4, "BIG": BIG}
    if lib is minitorch:
        with minitorch.as_torch():
            return eval(expr, ns)
    return eval(expr, ns)


@pytest.mark.parametrize("expr", REPR_CASES)
def test_repr_matches_torch(expr):
    assert repr(_eval(expr, minitorch)) == repr(_eval(expr, torch))


def test_str_and_format():
    for lib in (torch, minitorch):
        assert str(lib.tensor([1, 2])) == "tensor([1, 2])"
        assert f"{lib.tensor(2.5).item():.2f}" == "2.50"
        assert f"{lib.tensor(2.5):.3f}" == "2.500"


def test_gpt_model_repr_matches(ref_torch, ref_mini):
    cfg_t = ref_torch.GPTConfig(block_size=16, vocab_size=64, n_layer=2, n_head=2, n_embd=16,
                                dropout=0.1)
    cfg_m = ref_mini.GPTConfig(block_size=16, vocab_size=64, n_layer=2, n_head=2, n_embd=16,
                               dropout=0.1)
    assert repr(ref_mini.GPT(cfg_m)) == repr(ref_torch.GPT(cfg_t))


ERROR_CASES = [
    "lib.randn(2, 3) @ lib.randn(4, 5)",
    "lib.randn(3) @ lib.randn(4)",
    "lib.randn(2, 3) @ lib.randn(4)",
    "lib.randn(3) @ lib.randn(4, 5)",
    "lib.randn(2, 2, 3) @ lib.randn(4, 5)",
    "lib.randn(2, 2, 3) @ lib.randn(2, 4, 5)",
    "lib.randn(2, 3, 2, 3) @ lib.randn(2, 3, 4, 5)",
    "lib.randn(2, 3, 2, 3) @ lib.randn(4, 3, 3, 5)",
    "lib.randn(2, 3) @ lib.randn(2, 4, 5)",
    "lib.nn.Linear(4, 5)(lib.randn(2, 3))",
    "lib.randn(2, 3).view(4, 4)",
    "lib.randn(2, 3).view(-1, 4)",
    "lib.randn(2, 3).view(-1, -1)",
    "lib.randn(2, 3, 4).transpose(1, 2).view(2, 12)",
    "lib.randn(4, 3)[:, :2].view(8)",
    "lib.randn(2, 3).reshape(4, 4)",
    "lib.randn(2, 3) + lib.randn(4)",
    "lib.randn(2, 3) + lib.randn(3, 3)",
    "lib.randn(2, 3, 4) * lib.randn(5, 4)",
    "lib.randn(2, 3).masked_fill(lib.ones(4, dtype=lib.bool), 0.0)",
    "lib.randn(2, 3).masked_fill(lib.ones(3), 0.0)",
    "lib.randn(2, 3).transpose(0, 2)",
    "lib.randn(2, 3).size(2)",
    "lib.randn(2, 3)[2]",
    "lib.randn(2, 3)[0, 0, 0]",
    "lib.randn(2, 3).mean(dim=2)",
    "lib.cat([lib.randn(2, 3), lib.randn(3, 3)], dim=1)",
    "lib.stack([lib.randn(2, 3), lib.randn(3, 3)])",
    "lib.randn(2, 3).item()",
    "lib.randn(2, 3, requires_grad=True).numpy()",
    "lib.randn(2, 3, requires_grad=True).sum(dim=0).backward()",
    "lib.randn(2, 3).sum().backward()",
    "lib.nn.functional.cross_entropy(lib.randn(2, 3), lib.tensor([0, 3]))",
    "lib.nn.functional.cross_entropy(lib.randn(2, 3), lib.tensor([0, 1, 2]))",
    "lib.nn.Embedding(3, 2)(lib.tensor([3]))",
    "lib.topk(lib.randn(3), 4)",
    "lib.tensor([1, 2]).mean()",
    "lib.zeros(3, dtype=lib.long).requires_grad_()",
    "len(lib.tensor(1.0))",
    "bool(lib.ones(2))",
    "lib.multinomial(lib.zeros(1, 3), num_samples=1)",
]


def _error(expr, lib):
    try:
        _eval(expr, lib)
    except Exception as err:   # noqa: BLE001
        return type(err).__name__, str(err).split("\n")[0]
    return None


@pytest.mark.parametrize("expr", ERROR_CASES)
def test_error_message_matches_torch(expr):
    expected = _error(expr, torch)
    assert expected is not None
    assert _error(expr, minitorch) == expected


def test_load_state_dict_errors_match():
    for bad in ({"weight": (3, 2), "foo": (1,)}, {"weight": (2, 2), "bias": (3,)}):
        msgs = []
        for lib in (torch, minitorch):
            layer = lib.nn.Linear(2, 3)
            with pytest.raises(RuntimeError) as info:
                layer.load_state_dict({k: lib.zeros(*shape) for k, shape in bad.items()})
            msgs.append(str(info.value))
        assert msgs[0] == msgs[1]
