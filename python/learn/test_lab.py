"""pytest for `lab.py`. Run with the torch-enabled venv so the torch-shaped
duck-typing paths (real `grad_fn`/`next_functions`) get exercised too:

    .venv-torch/bin/python -m pytest python/learn/test_lab.py

`torch` is optional here — every test other than the two marked
`requires_torch` runs with plain numpy and a hand-rolled micrograd-style
`Value`, so this file also passes without torch installed (e.g. once
`minitorch` lands and CI runs lab.py tests without real torch).
"""

import json
import math
import os
import sys

import numpy as np
import pytest

sys.path.insert(0, os.path.dirname(__file__))
import lab  # noqa: E402

try:
    import torch

    HAS_TORCH = True
except ImportError:
    HAS_TORCH = False

requires_torch = pytest.mark.skipif(not HAS_TORCH, reason="torch not installed")


@pytest.fixture(autouse=True)
def _reset_lab():
    lab.set_emit(None)
    lab.clear_captured()
    yield
    lab.set_emit(None)
    lab.clear_captured()


# ---------------------------------------------------------------------------
# spec.ts validation, via a small Node script that imports the same
# validateVizSpec used by the app and the pack build.
# ---------------------------------------------------------------------------

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
VALIDATE_SCRIPT = os.path.join(REPO_ROOT, "scripts", "learn-validate-viz-spec.mjs")


def assert_valid_specs(specs):
    """Shells out to Node to validate `specs` against `src/learn/viz/spec.ts`
    (the same module the app and the pack build use). Skips (rather than
    fails) when Node or the checked-in helper script aren't available, since
    this file must also run in isolation for quick lab.py iteration."""
    if not os.path.exists(VALIDATE_SCRIPT):
        pytest.skip("scripts/learn-validate-viz-spec.mjs not found")
    import subprocess

    proc = subprocess.run(
        ["node", VALIDATE_SCRIPT],
        input=json.dumps(specs),
        capture_output=True,
        text=True,
        cwd=REPO_ROOT,
    )
    if proc.returncode != 0:
        pytest.fail(f"viz spec validation failed:\n{proc.stdout}\n{proc.stderr}")


# ---------------------------------------------------------------------------
# show()
# ---------------------------------------------------------------------------


def test_show_1d_emits_only_shape():
    lab.show(np.arange(5), name="x")
    assert len(lab.captured) == 1
    spec = lab.captured[0]
    assert spec == {"primitive": "shape", "params": {"tensors": [{"name": "x", "shape": [5]}]}}
    assert_valid_specs(lab.captured)


def test_show_2d_emits_shape_and_matrix():
    t = np.arange(12).reshape(3, 4)
    lab.show(t, name="w")
    assert len(lab.captured) == 2
    shape_spec, matrix_spec = lab.captured
    assert shape_spec["params"]["tensors"][0]["shape"] == [3, 4]
    assert matrix_spec["primitive"] == "matrix"
    assert matrix_spec["params"]["data"] == t.tolist()
    assert matrix_spec["params"]["caption"] == "w"
    assert_valid_specs(lab.captured)


def test_show_3d_uses_first_2d_slice():
    t = np.arange(2 * 3 * 4).reshape(2, 3, 4)
    lab.show(t, name="batch")
    _, matrix_spec = lab.captured
    assert matrix_spec["params"]["data"] == t[0].tolist()


def test_show_downsamples_large_matrix_to_64x64():
    t = np.random.rand(200, 130)
    lab.show(t)
    _, matrix_spec = lab.captured
    data = matrix_spec["params"]["data"]
    assert len(data) <= 64
    assert len(data[0]) <= 64
    assert_valid_specs(lab.captured)


def test_show_default_name():
    lab.show(np.array([1.0]))
    assert lab.captured[0]["params"]["tensors"][0]["name"] == "tensor"


def test_show_skips_matrix_for_zero_size_leading_slice():
    t = np.zeros((0, 3, 4))
    lab.show(t)
    assert len(lab.captured) == 1  # shape only; no matrix for an empty slice


class _ListLike:
    """Duck-typed tensor: has `.shape` and `.tolist()`, is not an ndarray."""

    def __init__(self, data):
        self._arr = np.asarray(data)
        self.shape = self._arr.shape

    def tolist(self):
        return self._arr.tolist()


def test_show_duck_types_non_numpy_tensor():
    lab.show(_ListLike([[1, 2], [3, 4]]), name="dt")
    shape_spec, matrix_spec = lab.captured
    assert shape_spec["params"]["tensors"][0]["shape"] == [2, 2]
    assert matrix_spec["params"]["data"] == [[1.0, 2.0], [3.0, 4.0]]


@requires_torch
def test_show_real_torch_tensor():
    t = torch.arange(6, dtype=torch.float32).reshape(2, 3)
    lab.show(t, name="t")
    shape_spec, matrix_spec = lab.captured
    assert shape_spec["params"]["tensors"][0]["shape"] == [2, 3]
    assert matrix_spec["params"]["data"] == t.tolist()


# ---------------------------------------------------------------------------
# plot()
# ---------------------------------------------------------------------------


def test_plot_default_xs():
    lab.plot([1.0, 2.0, 4.0], label="loss")
    spec = lab.captured[0]
    assert spec["primitive"] == "line"
    series = spec["params"]["series"][0]
    assert series == {"label": "loss", "x": [0.0, 1.0, 2.0], "y": [1.0, 2.0, 4.0]}
    assert_valid_specs(lab.captured)


def test_plot_explicit_xs_and_default_label():
    lab.plot(np.array([1.0, 2.0]), xs=np.array([10.0, 20.0]))
    series = lab.captured[0]["params"]["series"][0]
    assert series["label"] == "y"
    assert series["x"] == [10.0, 20.0]
    assert_valid_specs(lab.captured)


def test_plot_keeps_a_series_that_fills_the_cap():
    ys = np.arange(lab.PLOT_MAX_POINTS, dtype=float)
    lab.plot(ys)
    series = lab.captured[0]["params"]["series"][0]
    assert len(series["y"]) == lab.PLOT_MAX_POINTS
    assert series["y"][0] == 0.0
    assert series["y"][-1] == float(lab.PLOT_MAX_POINTS - 1)
    assert series["x"] == list(range(lab.PLOT_MAX_POINTS))


def test_plot_strides_a_longer_series_and_keeps_x_aligned():
    count = 5000
    ys = np.arange(count, dtype=float)
    xs = ys * 10
    lab.plot(ys, xs=xs)
    series = lab.captured[0]["params"]["series"][0]
    assert len(series["y"]) <= lab.PLOT_MAX_POINTS
    assert len(series["y"]) < count
    assert len(series["x"]) == len(series["y"])
    assert series["y"][0] == 0.0
    assert series["x"][0] == 0.0


# ---------------------------------------------------------------------------
# attn()
# ---------------------------------------------------------------------------


def test_attn_emits_masked_matrix_with_token_labels():
    weights = np.array([[1.0, 0.0], [0.5, 0.5]])
    lab.attn(weights, ["the", "cat"])
    spec = lab.captured[0]
    assert spec["primitive"] == "matrix"
    assert spec["params"]["data"] == weights.tolist()
    assert spec["params"]["rowLabels"] == ["the", "cat"]
    assert spec["params"]["colLabels"] == ["the", "cat"]
    assert spec["params"]["mask"] == "causal"
    assert_valid_specs(lab.captured)


def test_attn_uses_first_head_of_batched_weights():
    weights = np.stack([np.eye(3), np.ones((3, 3))])  # (heads, T, T)
    lab.attn(weights, ["a", "b", "c"])
    spec = lab.captured[0]
    assert spec["params"]["data"] == np.eye(3).tolist()


def test_attn_caps_a_large_matrix_and_long_labels():
    weights = np.ones((128, 128))
    long_token = "t" * (lab.TOKEN_MAX_CHARS + 16)
    lab.attn(weights, [long_token] * 200)
    params = lab.captured[0]["params"]
    assert len(params["data"]) <= lab.ATTN_MAX_SIDE
    assert all(len(row) <= lab.ATTN_MAX_SIDE for row in params["data"])
    assert len(params["rowLabels"]) <= lab.ATTN_MAX_SIDE
    assert params["rowLabels"] == params["colLabels"]
    assert params["rowLabels"][0] == "t" * lab.TOKEN_MAX_CHARS


# ---------------------------------------------------------------------------
# graph() — a hand-rolled micrograd/minitorch-shaped Value, no torch needed.
# ---------------------------------------------------------------------------


class Value:
    """Mimics the minimal `_prev`/`_op`/`data`/`grad` shape lab.graph()
    expects from a minitorch-style autograd node (spec:
    `python/learn/TORCH_SUBSET.md`)."""

    def __init__(self, data, _children=(), _op="", label=""):
        self.data = data
        self.grad = 0.0
        self._prev = tuple(dict.fromkeys(_children))  # ordered, deduplicated
        self._op = _op
        self.label = label

    def __add__(self, other):
        return Value(self.data + other.data, (self, other), "+")

    def __mul__(self, other):
        return Value(self.data * other.data, (self, other), "*")


def test_graph_walks_micrograd_style_value():
    a = Value(2.0, label="a")
    b = Value(3.0, label="b")
    c = a * b
    c.label = "c"
    d = c + a
    d.label = "d"
    d.grad = 1.0

    lab.graph(d)
    spec = lab.captured[0]
    assert spec["primitive"] == "graph"
    node_labels = {n["label"] for n in spec["params"]["nodes"]}
    assert node_labels == {"a", "b", "c", "d"}
    d_node = next(n for n in spec["params"]["nodes"] if n["label"] == "d")
    assert d_node["value"] == pytest.approx(8.0)
    assert d_node["grad"] == pytest.approx(1.0)
    # c = a*b, d = c+a: two edges into d (from c, from a), one op each on
    # the edges into c (from a, from b).
    ops = {(e["from"], e["to"], e.get("op")) for e in spec["params"]["edges"]}
    assert len(ops) == 4
    assert_valid_specs(lab.captured)


def test_graph_dedupes_repeated_edges():
    a = Value(2.0, label="a")
    d = a + a  # same parent used twice
    d.label = "d"
    lab.graph(d)
    spec = lab.captured[0]
    # a->d should appear once even though a is used twice as an operand.
    a_id = next(n["id"] for n in spec["params"]["nodes"] if n["label"] == "a")
    d_id = next(n["id"] for n in spec["params"]["nodes"] if n["label"] == "d")
    matching = [e for e in spec["params"]["edges"] if e["from"] == a_id and e["to"] == d_id]
    assert len(matching) == 1


def _make_fake_grad_fn(name, next_functions=()):
    cls = type(name, (), {})
    fn = cls()
    fn.next_functions = next_functions
    return fn


class _TorchLikeNode:
    """Mimics a torch tensor's `grad_fn`/`next_functions` shape without
    needing real torch installed."""

    def __init__(self, data, grad_fn=None, label=""):
        self.data = data
        self.grad_fn = grad_fn
        self.label = label


def test_graph_walks_torch_style_grad_fn():
    leaf_a = _TorchLikeNode(2.0, grad_fn=None, label="a")
    leaf_b = _TorchLikeNode(3.0, grad_fn=None, label="b")
    mul_fn = _make_fake_grad_fn("MulBackward0", ((leaf_a, 0), (leaf_b, 0)))
    result = _TorchLikeNode(6.0, grad_fn=mul_fn, label="c")

    lab.graph(result)
    spec = lab.captured[0]
    labels = {n["label"] for n in spec["params"]["nodes"]}
    assert labels == {"a", "b", "c"}
    ops = {e.get("op") for e in spec["params"]["edges"]}
    assert ops == {"Mul"}
    assert_valid_specs(lab.captured)


@requires_torch
def test_graph_walks_real_torch_autograd():
    a = torch.tensor(2.0, requires_grad=True)
    b = torch.tensor(3.0, requires_grad=True)
    c = a * b + a
    c.backward()

    lab.graph(c)
    spec = lab.captured[0]
    assert spec["primitive"] == "graph"
    assert len(spec["params"]["nodes"]) >= 2
    assert len(spec["params"]["edges"]) >= 1
    assert_valid_specs(lab.captured)


def test_graph_respects_max_nodes():
    node = Value(0.0, label="n0")
    for i in range(1, 50):
        node = Value(float(i), (node,), "+", label=f"n{i}")
    lab.graph(node, max_nodes=5)
    spec = lab.captured[0]
    assert len(spec["params"]["nodes"]) == 5


# ---------------------------------------------------------------------------
# tokens()
# ---------------------------------------------------------------------------


class _HfLikeTokenizer:
    def convert_ids_to_tokens(self, ids):
        return [f"tok{i}" for i in ids]


class _DecodeOnlyTokenizer:
    def decode(self, ids):
        assert len(ids) == 1
        return f"piece{ids[0]}"


def test_tokens_with_hf_style_tokenizer():
    lab.tokens([1, 2, 3], _HfLikeTokenizer())
    spec = lab.captured[0]
    assert spec == {"primitive": "tokens", "params": {"mode": "bpe", "tokens": ["tok1", "tok2", "tok3"]}}
    assert_valid_specs(lab.captured)


def test_tokens_with_decode_only_tokenizer():
    lab.tokens(np.array([5, 6]), _DecodeOnlyTokenizer())
    spec = lab.captured[0]
    assert spec["params"]["tokens"] == ["piece5", "piece6"]
    assert_valid_specs(lab.captured)


class _LongTokenTokenizer:
    def convert_ids_to_tokens(self, ids):
        return ["z" * (lab.TOKEN_MAX_CHARS + 16) for _ in ids]


def test_tokens_caps_count_and_piece_length():
    lab.tokens(list(range(1000)), _LongTokenTokenizer())
    pieces = lab.captured[0]["params"]["tokens"]
    assert len(pieces) == lab.TOKEN_MAX_COUNT
    assert pieces[0] == "z" * lab.TOKEN_MAX_CHARS
    assert all(len(piece) <= lab.TOKEN_MAX_CHARS for piece in pieces)


# ---------------------------------------------------------------------------
# set_emit() / captured
# ---------------------------------------------------------------------------


def test_set_emit_routes_to_callback_instead_of_captured():
    received = []
    lab.set_emit(received.append)
    lab.plot([1.0, 2.0])
    assert received and lab.captured == []


def test_clear_captured():
    lab.plot([1.0])
    assert lab.captured
    lab.clear_captured()
    assert lab.captured == []


# ---------------------------------------------------------------------------
# snapshot() -- the shipped trained-model snapshots (design doc §10.3)
# ---------------------------------------------------------------------------

SNAPSHOT_DIR = os.path.join(REPO_ROOT, "packs", "ai", "content", "snapshots")


def test_snapshot_files_exist_and_fit_the_budget():
    names = sorted(os.listdir(SNAPSHOT_DIR))
    assert names == sorted(f"{sid}.json" for sid in lab.SNAPSHOT_IDS)
    total = sum(os.path.getsize(os.path.join(SNAPSHOT_DIR, n)) for n in names)
    assert total < 150 * 1024, total


@pytest.mark.parametrize("snapshot_id", lab.SNAPSHOT_IDS)
def test_snapshot_has_provenance(snapshot_id):
    data = lab.snapshot(snapshot_id)
    assert next(iter(data)) == "provenance"  # the file starts with it
    prov = data["provenance"]
    for key in ("config", "params", "captured", "commit", "note"):
        assert key in prov, key
    assert prov["params"] == 875264
    assert "captured once" in prov["note"].lower()


def test_snapshot_attention_schema():
    data = lab.snapshot("attention")
    T = len(data["tokens"])
    assert 1 <= T <= 16 and isinstance(data["prompt"], str)
    assert len(data["layers"]) == data["provenance"]["config"]["n_layer"]
    for layer in data["layers"]:
        assert len(layer["heads"]) == data["provenance"]["config"]["n_head"]
        for head in layer["heads"]:
            mat = np.array(head)
            assert mat.shape == (T, T)
            assert np.allclose(mat.sum(axis=1), 1.0, atol=0.01)   # rounded to 3 decimals
            assert np.all(np.triu(mat, k=1) == 0.0)                # causal


def test_snapshot_token_map_schema():
    data = lab.snapshot("token-map")
    for key in ("trained", "untrained"):
        points = data[key]
        assert 250 <= len(points) <= 350
        assert all(set(p) == {"text", "x", "y"} for p in points)
        assert max(max(abs(p["x"]), abs(p["y"])) for p in points) == pytest.approx(1.0)
    assert [p["text"] for p in data["trained"]] == [p["text"] for p in data["untrained"]]


def test_snapshot_positions_schema():
    sim = np.array(lab.snapshot("positions")["similarity"])
    assert sim.shape[0] == sim.shape[1] <= 32
    assert np.allclose(np.diag(sim), 1.0, atol=1e-3)
    assert np.allclose(sim, sim.T, atol=1e-3)


def test_snapshot_next_token_schema():
    prompts = lab.snapshot("next-token")["prompts"]
    assert 4 <= len(prompts) <= 6
    for row in prompts:
        logits = [t["logit"] for t in row["top"]]
        assert len(logits) == 20 and logits == sorted(logits, reverse=True)
        assert all(isinstance(t["token"], str) for t in row["top"])


def test_snapshot_logit_lens_schema():
    data = lab.snapshot("logit-lens")
    T = len(data["tokens"])
    for layer in data["layers"]:
        assert len(layer["top"]) == T
        for top in layer["top"]:
            ps = [t["p"] for t in top]
            assert len(ps) == 3 and ps == sorted(ps, reverse=True) and sum(ps) <= 1.001


def test_snapshot_samples_and_loss_curve_schema():
    samples = lab.snapshot("samples")
    assert isinstance(samples["untrained"], str) and samples["untrained"]
    assert [s["temperature"] for s in samples["trained"]] == sorted(s["temperature"] for s in samples["trained"])
    assert all(s["text"] for s in samples["trained"])
    curve = lab.snapshot("loss-curve")
    assert len(curve["steps"]) == len(curve["train"]) == len(curve["val"]) >= 2
    assert curve["val"][-1] < curve["val"][0]


def test_snapshot_unknown_id_raises():
    with pytest.raises(ValueError):
        lab.snapshot("model:attention:0:0")


def test_snapshot_reads_snapshot_dir_from_the_callers_namespace(tmp_path):
    """The kernel and the concept checker define SNAPSHOT_DIR in the namespace
    that runs lesson code; lab.snapshot must pick it up from there."""
    (tmp_path / "samples.json").write_text(json.dumps({"provenance": {}, "untrained": "x", "trained": []}))
    namespace = {"lab": lab, "SNAPSHOT_DIR": str(tmp_path)}
    exec("result = lab.snapshot('samples')", namespace)
    assert namespace["result"]["untrained"] == "x"
    # An explicit argument wins over everything.
    assert lab.snapshot("samples", snapshot_dir=str(tmp_path))["untrained"] == "x"


# ---------------------------------------------------------------------------
# lab-spec-fixtures.generated.json (generated by lab_spec_fixtures.py, checked
# by `npm run learn:lab-fixtures:check` in `generated:check`).
# ---------------------------------------------------------------------------


def test_spec_fixtures_are_current_and_valid():
    """The committed fixture is what lab.py emits now (RULE-2: regenerate with
    `npm run learn:lab-fixtures:generate`, never edit it by hand)."""
    import lab_spec_fixtures

    specs = lab_spec_fixtures.build_fixture_specs()
    assert len(specs) == 7
    with open(lab_spec_fixtures.FIXTURE_PATH, encoding="utf-8") as f:
        assert f.read() == lab_spec_fixtures.fixture_text(specs)
    assert_valid_specs(specs)
