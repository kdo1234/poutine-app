"""Tests for tokens_positions.py (Phase 10, tokens and positions revisited): each function's key
claim, under real PyTorch and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_tokens_positions.py
"""

import contextlib
import importlib
import math
import os
import re
import sys
from types import SimpleNamespace

import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

_LOADED = {}


def _load(backend):
    """Import tokens_positions.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = {name: sys.modules.pop(name, None) for name in ("tokens_positions", "gpt2_reference")}
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            tp = importlib.import_module("tokens_positions")
    finally:
        for name, mod in saved.items():
            sys.modules.pop(name, None)
            if mod is not None:
                sys.modules[name] = mod
    ns = SimpleNamespace(torch=lib, tp=tp, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


# ================================================================== tokenizer design

def test_embedding_params(M):
    tp = M.tp
    assert tp.embedding_params(50_257, 4096) == 205_852_672
    assert tp.embedding_params(200_000, 4096) == 819_200_000
    assert tp.embedding_params(200_000, 4096, tied=False) == 1_638_400_000


def test_vocab_sweep_shorter_sequences_rarer_tokens(M):
    rows = M.tp.vocab_sweep()
    assert rows == [(0, 22, 1461, 56.2), (32, 7, 746, 12.9), (64, 7, 605, 8.4),
                    (128, 7, 413, 6.3), (256, 6, 343, 6.4)]
    text_tokens = [r[2] for r in rows]
    assert all(b < a for a, b in zip(text_tokens, text_tokens[1:]))


def test_byte_fallback_never_unknown(M):
    tp = M.tp
    assert tp.byte_fallback("café", set("caf")) == ["c", "a", "f", "<0xC3>", "<0xA9>"]
    assert tp.byte_fallback("", set("abc")) == []
    assert tp.byte_fallback("🐱", set()) == ["<0xF0>", "<0x9F>", "<0x90>", "<0xB1>"]
    assert tp.sp_text("the cat") == "▁the▁cat"


def test_unigram_picks_the_likeliest_split(M):
    tp = M.tp
    logp = {"c": -4.0, "a": -4.0, "t": -4.0, "s": -3.0, "cat": -5.0, "at": -4.5}
    assert tp.unigram_split("cats", logp) == (["cat", "s"], -8.0)
    assert tp.unigram_split("at", logp) == (["at"], -4.5)
    assert tp.unigram_split("dog", logp) == (None, -math.inf)


# ================================================================== tokenization quirks

def test_glitch_token_is_in_the_vocabulary_but_never_trained(M):
    tp = M.tp
    tok = tp.glitch_tokenizer()
    unseen = tp.untrained_tokens(tok, tp.TOKENIZER_TEXT, tp.QUIRK_TEXT)
    assert " catnipking" in unseen and " counted" in unseen and " cat" not in unseen
    (glitch,) = tok.encode(" catnipking")
    rows = tp.rows_with_gradient(tok, tp.QUIRK_TEXT)
    assert glitch not in rows and tok.encode(" cat")[0] in rows
    assert rows == set(tok.encode(tp.QUIRK_TEXT))


def test_letters_hide_inside_tokens(M):
    tp = M.tp
    tok = tp.glitch_tokenizer()
    assert tp.pieces(tok, " strawberry") == [" strawberry"]
    assert tp.pieces(tok, "the cat sat on the ")[-1] == " "
    assert tp.pieces(tok, "the cat sat on the mat")[-1] == " mat"


def test_split_digits(M):
    tp = M.tp
    assert tp.split_digits("1234567") == ["1234567"]
    assert tp.split_digits("1234567", 1) == list("1234567")
    assert tp.split_digits("1234567", 3) == ["123", "456", "7"]
    assert tp.split_digits("12", 3) == ["12"]


def test_language_tax(M):
    tp = M.tp
    tok = tp.toy_bpe(64)
    assert len(tok.encode(tp.SENTENCE)) == 7 and len(tok.encode(tp.GREEK)) == 40
    assert len(tp.GREEK) == 22 and len(tp.GREEK.encode("utf-8")) == 40
    assert round(tp.token_ratio(tok, tp.GREEK), 1) == 5.7


# ================================================================== position mixing

def test_layer_plan_and_masks(M):
    tp = M.tp
    assert tp.layer_plan(8) == ["rope"] * 3 + ["nope"] + ["rope"] * 3 + ["nope"]
    assert [k for k in range(8) if tp.can_see(5, k, "rope", 4)] == [4, 5]
    assert [k for k in range(8) if tp.can_see(5, k, "nope", 4)] == [0, 1, 2, 3, 4, 5]
    assert not tp.can_see(2, 3, "nope", 4)
    m = tp.mask(8, "rope", 4)
    assert m.sum().item() == 20 and tp.mask(8, "nope", 4).sum().item() == 36


def test_kv_entries(M):
    tp = M.tp
    assert tp.kv_entries(32, 1_000_000, tp.LLAMA4_CHUNK) == 8_196_608
    assert tp.kv_entries(4, 100, 8192) == 400                      # short text: chunks don't bind
    assert round(32_000_000 / tp.kv_entries(32, 1_000_000, 8192), 1) == 3.9


def test_causal_mask_leaks_position(M):
    got = M.tp.causal_average(5)
    for t, v in enumerate(got):
        assert abs(v - 1 / (t + 1)) < 1e-6


def test_partial_rope(M):
    tp = M.tp
    q, k = [1.0, 0.5, -0.3, 0.8], [0.2, 1.0, 0.7, -0.4]
    rot_a, plain_a = tp.partial_rope_score(q, k, 3, 1, 1)
    rot_b, plain_b = tp.partial_rope_score(q, k, 103, 101, 1)
    rot_c, plain_c = tp.partial_rope_score(q, k, 3, 2, 1)
    assert abs(rot_a - rot_b) < 1e-9 and abs(rot_a - rot_c) > 1e-3     # same gap, same score
    assert plain_a == plain_b == plain_c == -0.3 * 0.7 + 0.8 * -0.4      # unrotated: no position
    assert tp.partial_rope_score(q, k, 9, 0, 0)[0] == 0.0


# ================================================================== matryoshka embeddings

def test_truncate_rescales_to_length_one(M):
    torch, tp = M.torch, M.tp
    v = torch.tensor([[3.0, 4.0, 12.0]])
    assert [round(x, 4) for x in tp.truncate(v, 2)[0].tolist()] == [0.6, 0.8]
    assert [round(x, 4) for x in tp.truncate(v, 3)[0].tolist()] == [round(3 / 13, 4), round(4 / 13, 4), round(12 / 13, 4)]


def test_recall_rises_with_prefix_and_beats_spread(M):
    tp = M.tp
    (docs, qs), (sdocs, sqs) = tp.toy_retrieval()
    mat = [tp.recall_at_1(docs, qs, m) for m in (2, 4, 8, 16)]
    spread = [tp.recall_at_1(sdocs, sqs, m) for m in (2, 4, 8, 16)]
    assert mat == [0.25, 0.8125, 1.0, 1.0]
    assert spread == [0.15625, 0.5, 0.953125, 1.0]
    assert all(a >= b for a, b in zip(mat, spread))


def test_matryoshka_loss_is_a_sum_over_prefixes(M):
    torch, tp = M.torch, M.tp
    (docs, qs), (sdocs, sqs) = tp.toy_retrieval()
    target = torch.arange(0, 64)
    parts = [tp.matryoshka_loss(qs, docs, target, (m,)).item() for m in (4, 8, 16)]
    total = tp.matryoshka_loss(qs, docs, target, (4, 8, 16)).item()
    assert abs(total - sum(parts)) < 1e-4
    assert parts[0] > parts[1] > parts[2]
    assert total < tp.matryoshka_loss(sqs, sdocs, target, (4, 8, 16)).item()


def test_adaptive_search(M):
    tp = M.tp
    (docs, qs), _ = tp.toy_retrieval()
    assert tp.adaptive_recall(docs, qs, 4, 8) == 0.984375
    assert tp.adaptive_recall(docs, qs, 4, 1) == tp.recall_at_1(docs, qs, 4)
    assert tp.adaptive_recall(docs, qs, 4, 64) == tp.recall_at_1(docs, qs, 16)
    assert tp.storage_bytes(1_000_000, 3072) == 12_288_000_000
    assert tp.storage_bytes(1_000_000, 256) == 1_024_000_000
    assert tp.search_multiplies(1_000_000, 256, 100, 3072) == (3_072_000_000, 256_307_200)


# ================================================================== markers

MARKER = re.compile(r"#\s*<(/?)concept:([a-z0-9-]+)>")


def test_markers_are_balanced_and_known():
    ids = known_concept_ids()
    stack, found = [], set()
    with open(os.path.join(LEARN, "tokens_positions.py"), encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            if not re.match(r"\s*#\s*</?concept:", line):
                continue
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
                found.add(cid)
    assert not stack, f"unclosed: {stack}"
    assert found == {"tokenizer-design", "tokenization-quirks", "position-mixing", "matryoshka-embeddings"}
