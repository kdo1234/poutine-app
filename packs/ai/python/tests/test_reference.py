"""Tests for gpt2_reference.py.  Run:  python -m pytest python/learn/tests"""

import math
import os
import re
import sys

import pytest
import torch
from torch.nn import functional as F

HERE = os.path.dirname(os.path.abspath(__file__))
LEARN = os.path.dirname(HERE)
sys.path.insert(0, LEARN)

import gpt2_reference as ref  # noqa: E402
from lesson_backends import known_concept_ids  # noqa: E402

REPO = os.path.abspath(os.path.join(LEARN, "..", ".."))
REFERENCE = os.path.join(LEARN, "gpt2_reference.py")
# Ids cut from the course in v8 (docs/learn/archive/PLAN.md §12.3). Their marker regions stay in the
# read-only reference file as plain commented code; no page shows them.
RETIRED_IDS = {"view-transpose", "normal-distribution", "entropy", "matmul-gradient",
               "lr-schedule", "vector-norm", "gradient-clipping"}

# A few lines of Shakespeare: enough text to learn a small BPE vocabulary. The course ships
# no corpus and no trained model; nothing here trains beyond a handful of steps on a toy.
TOY_TEXT = """ROMEO:
But soft, what light through yonder window breaks?
It is the east, and Juliet is the sun.
Arise, fair sun, and kill the envious moon,
Who is already sick and pale with grief,
That thou her maid art far more fair than she.

JULIET:
O Romeo, Romeo! wherefore art thou Romeo?
Deny thy father and refuse thy name;
Or, if thou wilt not, be but sworn my love,
And I'll no longer be a Capulet.

HAMLET:
To be, or not to be, that is the question:
Whether 'tis nobler in the mind to suffer
The slings and arrows of outrageous fortune,
Or to take arms against a sea of troubles
And by opposing end them.
"""

SMALL = ref.GPTConfig(block_size=16, vocab_size=300, n_layer=2, n_head=2, n_embd=32, dropout=0.0)


@pytest.fixture(scope="module")
def excerpt():
    return TOY_TEXT


@pytest.fixture(scope="module")
def tokenizer(excerpt):
    return ref.train_bpe(excerpt, 300)


# ---------------------------------------------------------------- tokenizer

def test_bpe_round_trip_unicode(tokenizer):
    text = "Héllo, wörld! naïve café — 日本語 🙂 x̃ \n\n  tabs\tand <|endoftext|> end"
    ids = tokenizer.encode(text)
    assert tokenizer.decode(ids) == text
    assert ids.count(tokenizer.eot_id) == 1
    assert all(0 <= i < tokenizer.vocab_size for i in ids)


def test_bpe_compresses_and_vocab_size(tokenizer, excerpt):
    assert tokenizer.vocab_size == 300
    assert tokenizer.eot_id == 299
    ids = tokenizer.encode(excerpt)
    assert len(ids) < 0.75 * len(excerpt.encode("utf-8"))
    assert tokenizer.decode(ids) == excerpt


def test_tokenizer_save_load(tokenizer, tmp_path):
    path = tmp_path / "tok.json"
    tokenizer.save(path)
    again = ref.Tokenizer.load(path)
    text = "O Romeo, Romeo! wherefore art thou Romeo?"
    assert again.encode(text) == tokenizer.encode(text)
    assert again.vocab == tokenizer.vocab


# ---------------------------------------------------------------- data

def test_batch_shapes_and_shift():
    torch.manual_seed(0)
    data = torch.arange(1000)
    x, y = ref.get_batch(data, block_size=8, batch_size=4)
    assert x.shape == (4, 8) and y.shape == (4, 8)
    assert x.dtype == torch.long
    assert torch.equal(x[:, 1:], y[:, :-1])       # y is x shifted left by one
    assert torch.equal(y, x + 1)                  # data is arange, so next = +1


# ---------------------------------------------------------------- model pieces

def test_layernorm_matches_torch():
    x = torch.randn(2, 5, 32)
    ln = ref.LayerNorm(32)
    expected = F.layer_norm(x, (32,), ln.weight, ln.bias, eps=1e-5)
    assert torch.allclose(ln(x), expected, atol=1e-5)


def test_gelu_matches_torch():
    x = torch.linspace(-6, 6, 101)
    assert torch.allclose(ref.gelu(x), F.gelu(x, approximate="tanh"), atol=1e-6)


def test_causal_attention_ignores_future():
    torch.manual_seed(0)
    model = ref.GPT(SMALL).eval()
    idx = torch.randint(SMALL.vocab_size, (1, 10))
    changed = idx.clone()
    changed[0, 7:] = (changed[0, 7:] + 1) % SMALL.vocab_size
    a, _ = model(idx)
    b, _ = model(changed)
    assert torch.allclose(a[:, :7], b[:, :7], atol=1e-6)


def test_weight_tying_and_param_count():
    model = ref.GPT(SMALL)
    assert model.wte.weight is model.lm_head.weight
    C, V, L, T = SMALL.n_embd, SMALL.vocab_size, SMALL.n_layer, SMALL.block_size
    per_block = 2 * 2 * C + 4 * (C * C + C) + (C * 4 * C + 4 * C) + (4 * C * C + C)
    assert model.num_params() == V * C + T * C + L * per_block + 2 * C


def test_loss_at_init_is_ln_vocab():
    torch.manual_seed(0)
    model = ref.GPT(SMALL)
    x = torch.randint(SMALL.vocab_size, (8, SMALL.block_size))
    y = torch.randint(SMALL.vocab_size, (8, SMALL.block_size))
    _, loss = model(x, y)
    assert abs(loss.item() - math.log(SMALL.vocab_size)) < 0.1


def test_lr_schedule():
    tc = ref.TrainConfig(max_steps=100, warmup_steps=10, learning_rate=1e-3, min_lr=1e-4)
    assert ref.get_lr(0, tc) == pytest.approx(1e-4)
    assert ref.get_lr(9, tc) == pytest.approx(1e-3)
    assert ref.get_lr(10, tc) == pytest.approx(1e-3)
    assert ref.get_lr(100, tc) == pytest.approx(1e-4)
    lrs = [ref.get_lr(s, tc) for s in range(10, 101)]
    assert all(a >= b for a, b in zip(lrs, lrs[1:]))


# ---------------------------------------------------------------- training

def test_a_few_training_steps_on_a_toy_reduce_loss():
    """ref.train wired end to end, for a handful of steps on a repeating toy sequence
    (0, 1, ..., 6, 0, 1, ...) with a 1-layer model. Not a training run: 8 steps."""
    torch.manual_seed(0)
    data = torch.tensor([i % 7 for i in range(200)], dtype=torch.long)
    model = ref.GPT(ref.GPTConfig(block_size=8, vocab_size=7, n_layer=1, n_head=2, n_embd=16))
    tc = ref.TrainConfig(batch_size=8, max_steps=8, learning_rate=3e-2, min_lr=3e-3,
                         warmup_steps=1, eval_interval=8, eval_iters=2)
    history = ref.train(model, data, data, tc, log=lambda s: None)
    assert [h[0] for h in history] == [0, 8]
    (_, start, _), (_, end, _) = history[0], history[-1]
    assert end < start - 0.3, history


def test_dropout_train_vs_eval():
    torch.manual_seed(0)
    cfg = ref.GPTConfig(**{**SMALL.__dict__, "dropout": 0.5})
    model = ref.GPT(cfg)
    x = torch.randint(cfg.vocab_size, (2, 8))
    model.train()
    assert not torch.allclose(model(x)[0], model(x)[0])
    model.eval()
    assert torch.equal(model(x)[0], model(x)[0])


# ---------------------------------------------------------------- inference

def test_kv_cache_logits_match_full_forward():
    torch.manual_seed(0)
    model = ref.GPT(SMALL).eval()
    idx = torch.randint(SMALL.vocab_size, (2, SMALL.block_size))
    with torch.no_grad():
        full, _ = model(idx)                                  # (B, T, V)
        cache = model.new_kv_cache()
        prompt = 5
        first, _ = model(idx[:, :prompt], kv_cache=cache)     # prefill
        steps = [first]
        for t in range(prompt, SMALL.block_size):             # then one token at a time
            logits, _ = model(idx[:, t:t + 1], kv_cache=cache)
            steps.append(logits)
    cached = torch.cat(steps, dim=1)
    assert cached.shape == full.shape
    assert torch.allclose(cached, full, atol=1e-5)


def test_generate_cached_equals_uncached_past_window():
    torch.manual_seed(0)
    model = ref.GPT(SMALL).eval()
    idx = torch.randint(SMALL.vocab_size, (1, 4))
    n = 2 * SMALL.block_size  # long enough to force context-window cropping
    a = ref.generate(model, idx, n, greedy=True, use_cache=True)
    b = ref.generate(model, idx, n, greedy=True, use_cache=False)
    assert a.shape == (1, 4 + n)
    assert torch.equal(a, b)
    torch.manual_seed(1)
    c = ref.generate(model, idx, n, temperature=0.8, top_k=40, use_cache=True)
    torch.manual_seed(1)
    d = ref.generate(model, idx, n, temperature=0.8, top_k=40, use_cache=False)
    assert torch.equal(c, d)


def test_sampling_filters():
    logits = torch.tensor([[1.0, 5.0, 3.0, 2.0, 4.0]])
    assert ref.greedy_next(logits).item() == 1
    kept = ref.apply_top_k(logits, 2)
    assert torch.isinf(kept).tolist() == [[True, False, True, True, False]]
    torch.manual_seed(0)
    # p tiny -> only the top token survives
    assert all(ref.sample_top_p(logits, 0.01).item() == 1 for _ in range(20))
    # low temperature ~ greedy
    assert all(ref.sample_next(logits, temperature=0.01).item() == 1 for _ in range(20))
    torch.manual_seed(0)
    draws = {ref.sample_next(logits, top_p=0.9).item() for _ in range(200)}
    assert draws <= {1, 4, 2} and 1 in draws


# ---------------------------------------------------------------- export

def test_npz_export_roundtrip(tmp_path):
    torch.manual_seed(0)
    model = ref.GPT(SMALL).eval()
    path = tmp_path / "w.npz"
    ref.save_weights(model, path)
    torch.manual_seed(123)  # different init, then overwrite with the saved weights
    fresh = ref.load_weights(ref.GPT(SMALL), path).eval()
    assert fresh.wte.weight is fresh.lm_head.weight  # tying survives loading
    idx = torch.randint(SMALL.vocab_size, (2, 12))
    assert torch.equal(model(idx)[0], fresh(idx)[0])


# ---------------------------------------------------------------- learn pages 1-21 (claims)
# These take the `B` fixture (lesson_backends.py): each runs under real torch and minitorch.

def test_bpe_merges_never_cross_chunks(B):
    text = "the cat sat on the mat"
    assert re.findall(B.ref.SPLIT_PATTERN, text) == ["the", " cat", " sat", " on", " the", " mat"]
    tok = B.ref.train_bpe(text, 300)
    assert tok.vocab[256] == b"at"                       # 3 times inside chunks: the first merge
    for i in range(256, tok.eot_id):                     # a space only ever leads a token
        assert b" " not in tok.vocab[i][1:], tok.vocab[i]
    assert len(tok.encode(" the")) == 1 and tok.encode(" the") != tok.encode("the")  # two tokens


def test_one_window_trains_T_predictions(B):
    B.torch.manual_seed(0)
    x, y = B.ref.get_batch(B.torch.arange(50), block_size=4, batch_size=1)
    for t in range(4):                                   # context x[0, :t+1] -> target y[0, t]
        assert y[0, t].item() == x[0, t].item() + 1
    assert y.numel() == 4                                # 4 targets from one window


def test_mlp_adds_one_vector_per_hidden_unit(B):
    mlp = B.ref.MLP(SMALL).eval()
    x = B.torch.randn(1, 1, SMALL.n_embd)
    h = B.ref.gelu(mlp.c_fc(x))[0, 0]                    # (4C,): how strongly each row "fired"
    manual = mlp.c_proj.bias.clone()
    for j in range(h.shape[0]):                          # one stored vector per hidden unit
        manual = manual + h[j] * mlp.c_proj.weight[:, j]
    assert B.torch.allclose(mlp(x)[0, 0], manual, atol=1e-5)


def test_gpt2_small_has_about_124m_parameters(B):
    V, T, L, C = 50257, 1024, 12, 768
    per_block = 12 * C * C + 13 * C                      # ln_1, attn, ln_2, mlp
    assert V * C + T * C + L * per_block + 2 * C == 124_439_808
    cfg = B.ref.GPTConfig(block_size=8, vocab_size=20, n_layer=2, n_head=2, n_embd=8)
    V, T, L, C = cfg.vocab_size, cfg.block_size, cfg.n_layer, cfg.n_embd
    assert B.ref.GPT(cfg).num_params() == V * C + T * C + L * (12 * C * C + 13 * C) + 2 * C


# ---------------------------------------------------------------- markers

MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")


def test_markers_well_formed():
    ids = known_concept_ids() | RETIRED_IDS
    stack, seen = [], set()
    with open(REFERENCE, encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            if not re.match(r"\s*#\s*</?concept:", line):
                continue  # not a marker line (e.g. the module docstring mentions the syntax)
            m = MARKER.search(line)
            assert m and line.strip() == m.group(0), f"line {n}: {line!r}"
            closing, cid = m.group(1) == "/", m.group(2)
            assert cid in ids, f"line {n}: unknown concept id {cid!r}"
            if closing:
                assert stack and stack[-1][0] == cid, f"line {n}: unbalanced close {cid}"
                assert n - stack[-1][1] > 1, f"line {n}: empty region {cid}"
                stack.pop()
            else:
                assert cid not in [s[0] for s in stack], f"line {n}: {cid} nested in itself"
                stack.append((cid, n))
                seen.add(cid)
    assert not stack, f"unclosed: {stack}"
    assert len(seen) >= 40
