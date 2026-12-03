"""Module-level parity: gpt2_reference.py run unmodified under torch and under minitorch.

No trained model is shipped, so the checkpoint is a randomly initialised small GPT built by
real torch at test time (weights widened to std 0.2 so logits are well separated and greedy
decoding has no near-ties), saved to a temporary .npz and loaded into both libraries."""

import numpy as np
import pytest
from conftest import TOY_TEXT, minitorch, to_numpy, torch

CONFIG = {"block_size": 64, "vocab_size": 300, "n_layer": 2, "n_head": 4, "n_embd": 64}
TRAIN = {"batch_size": 4, "max_steps": 10, "learning_rate": 2e-3, "min_lr": 2e-4,
         "warmup_steps": 2, "weight_decay": 0.1, "grad_clip": 1.0, "eval_interval": 5,
         "eval_iters": 2, "seed": 0}


@pytest.fixture(scope="module")
def tokenizer(ref_torch):
    return ref_torch.train_bpe(TOY_TEXT, CONFIG["vocab_size"])


@pytest.fixture(scope="module")
def tokens(tokenizer):
    return tokenizer.encode(TOY_TEXT)


@pytest.fixture(scope="module")
def NPZ(ref_torch, tmp_path_factory):
    torch.manual_seed(0)
    model = ref_torch.GPT(ref_torch.GPTConfig(**CONFIG, dropout=0.0))
    with torch.no_grad():
        for name, p in model.named_parameters():
            if p.dim() >= 2:
                p.normal_(0.0, 0.2)
    path = tmp_path_factory.mktemp("ckpt") / "random-gpt.npz"
    ref_torch.save_weights(model, path)
    return str(path)


def build(ref, NPZ, **overrides):
    cfg = ref.GPTConfig(**{**CONFIG, "dropout": 0.0, **overrides})
    model = ref.GPT(cfg)
    ref.load_weights(model, NPZ)
    return model


@pytest.fixture(scope="module")
def models(ref_torch, ref_mini, NPZ):
    return build(ref_torch, NPZ).eval(), build(ref_mini, NPZ).eval()


def batch(lib, tokens, B=2, T=32, offset=10):
    x = [tokens[offset + b * 100: offset + b * 100 + T] for b in range(B)]
    y = [tokens[offset + b * 100 + 1: offset + b * 100 + T + 1] for b in range(B)]
    return lib.tensor(x, dtype=lib.long), lib.tensor(y, dtype=lib.long)


def test_structure_matches(models, NPZ):
    mt, mm = models
    assert mm.wte.weight is mm.lm_head.weight                       # tying survives loading
    assert mm.num_params() == mt.num_params()
    assert [n for n, _ in mm.named_parameters()] == [n for n, _ in mt.named_parameters()]
    assert list(mm.state_dict()) == list(mt.state_dict())          # both tied names present
    with np.load(NPZ) as f:
        assert list(f.files) == list(mm.state_dict())
    assert [type(m).__name__ for m in mm.modules()] == [type(m).__name__ for m in mt.modules()]


def test_load_npz_helper(models, NPZ):
    state = minitorch.load_npz(NPZ)
    assert set(state) >= {"wte.weight", "lm_head.weight"}
    assert isinstance(state["wte.weight"], minitorch.Tensor)
    np.testing.assert_array_equal(state["wte.weight"].array, state["lm_head.weight"].array)
    _, mm = models
    np.testing.assert_array_equal(mm.lm_head.weight.array, state["lm_head.weight"].array)


def test_logits_and_loss_match(models, tokens):
    mt, mm = models
    xt, yt = batch(torch, tokens)
    xm, ym = batch(minitorch, tokens)
    with torch.no_grad():
        logits_t, loss_t = mt(xt, yt)
    with minitorch.no_grad():
        logits_m, loss_m = mm(xm, ym)
    np.testing.assert_allclose(to_numpy(logits_m), to_numpy(logits_t), atol=1e-4, rtol=1e-4)
    assert abs(loss_m.item() - loss_t.item()) < 1e-4


def test_adamw_step_with_clipping_matches(ref_torch, ref_mini, NPZ, tokens):
    """Identical weights + identical batch -> identical update (dropout off so both
    libraries compute the same function; their RNGs differ by design).

    Caveat: on Adam's FIRST step the update is lr * g / (|g| + eps) with eps = 1e-8, so for
    a tiny gradient entry a float32 rounding difference in g moves the update by 1e-5 or
    more (up to 2 * lr when g is pure rounding noise). How much each system's maths
    libraries round differs, so no fixed gradient size separates the two. Instead the
    part of the difference that the two measured gradients explain through that formula
    is taken out, and what is left must agree to atol 1e-5."""
    results = []
    for ref, lib in ((ref_torch, torch), (ref_mini, minitorch)):
        model = build(ref, NPZ)
        model.train()
        tc = ref.TrainConfig(**TRAIN)
        opt = ref.configure_optimizer(model, tc)
        for group in opt.param_groups:
            group["lr"] = tc.learning_rate
        x, y = batch(lib, tokens, B=4, T=32)
        _, loss = model(x, y)
        opt.zero_grad(set_to_none=True)
        loss.backward()
        norm = lib.nn.utils.clip_grad_norm_(model.parameters(), tc.grad_clip)
        grads = {n: to_numpy(p.grad) for n, p in model.named_parameters()}
        opt.step()
        params = {n: to_numpy(p) for n, p in model.named_parameters()}
        results.append((loss.item(), float(norm), grads, params))
    (loss_t, norm_t, grads_t, params_t), (loss_m, norm_m, grads_m, params_m) = results
    assert abs(loss_t - loss_m) < 1e-4
    assert abs(norm_t - norm_m) < 1e-4 * max(1.0, norm_t)
    lr = TRAIN["learning_rate"]
    for name in params_t:
        if name.endswith("attn.k_proj.bias"):
            # d loss / d key-bias is exactly 0 in exact arithmetic (adding the same vector
            # to every key adds the same number to every score of a query, and softmax
            # ignores that), so both libraries hold pure rounding noise here, which Adam's
            # first step normalizes into steps of up to lr. Only check it stays noise.
            assert np.abs(grads_t[name]).max() < 1e-5 and np.abs(grads_m[name]).max() < 1e-5
            assert np.all(np.abs(params_m[name] - params_t[name]) <= 2.1 * lr)
            continue
        np.testing.assert_allclose(grads_m[name], grads_t[name], atol=1e-5, rtol=1e-3,
                                   err_msg=name)
        eps = 1e-8
        first_step = lambda g: -lr * g.astype(np.float64) / (np.abs(g.astype(np.float64)) + eps)
        explained = first_step(grads_m[name]) - first_step(grads_t[name])
        np.testing.assert_allclose(params_m[name] - params_t[name], explained, atol=1e-5, rtol=0,
                                   err_msg=name)
        # ill-conditioned entries: Adam's first step is bounded by lr either way
        assert np.all(np.abs(params_m[name] - params_t[name]) <= 2.1 * lr), name


def test_kv_cache_matches_full_forward(ref_mini, models, tokens):
    _, mm = models
    seq = minitorch.tensor([tokens[:40]], dtype=minitorch.long)
    with minitorch.no_grad():
        full, _ = mm(seq)
        cache = mm.new_kv_cache()
        first, _ = mm(seq[:, :30], kv_cache=cache)
        np.testing.assert_allclose(first.array, full.array[:, :30], atol=1e-4)
        for t in range(30, 40):
            step, _ = mm(seq[:, t:t + 1], kv_cache=cache)
            np.testing.assert_allclose(step.array[:, 0], full.array[:, t], atol=1e-4)


def test_greedy_generation_matches_torch(ref_torch, ref_mini, models, tokenizer):
    mt, mm = models
    tok = tokenizer
    prompt = tok.encode("ROMEO:\nWhat light")
    out_t = ref_torch.generate(mt, torch.tensor([prompt]), 20, greedy=True)
    out_m = ref_mini.generate(mm, minitorch.tensor([prompt]), 20, greedy=True)
    out_m_nocache = ref_mini.generate(mm, minitorch.tensor([prompt]), 20, greedy=True,
                                      use_cache=False)
    assert out_m.tolist() == out_t.tolist()
    assert out_m_nocache.tolist() == out_t.tolist()
    text = ref_mini.generate_text(mm, tok, "ROMEO:", max_new_tokens=20, greedy=True)
    assert text == ref_torch.generate_text(mt, tok, "ROMEO:", max_new_tokens=20, greedy=True)


def test_sampling_paths_run_and_are_seeded(ref_mini, models, tokenizer):
    _, mm = models
    tok = tokenizer
    outs = []
    for _ in range(2):
        minitorch.manual_seed(7)
        outs.append(ref_mini.generate_text(mm, tok, "KING:", max_new_tokens=15,
                                           temperature=0.8, top_k=40))
    assert outs[0] == outs[1]
    minitorch.manual_seed(7)
    text = ref_mini.generate_text(mm, tok, "KING:", max_new_tokens=15, top_p=0.9)
    assert text.startswith("KING:")


def test_save_weights_round_trip(ref_mini, models, NPZ, tmp_path):
    _, mm = models
    path = tmp_path / "w.npz"
    ref_mini.save_weights(mm, path)
    with np.load(path) as f, np.load(NPZ) as g:
        assert f.files == g.files
        for k in f.files:
            np.testing.assert_array_equal(f[k], g[k])
