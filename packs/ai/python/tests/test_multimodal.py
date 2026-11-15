"""Tests for multimodal.py (the "Beyond text" trail): each function's key claim, under real
PyTorch and under minitorch (the `M` fixture below runs every test twice).

Run:  python -m pytest packs/ai/python/tests/test_multimodal.py
"""

import contextlib
import importlib
import math
import os
import re
import sys
import time
from types import SimpleNamespace

import numpy as np
import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

_LOADED = {}


def _load(backend):
    """Import multimodal.py afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = sys.modules.pop("multimodal", None)
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            lib = importlib.import_module("torch")
            F = importlib.import_module("torch.nn.functional")
            mm = importlib.import_module("multimodal")
    finally:
        sys.modules.pop("multimodal", None)
        if saved is not None:
            sys.modules["multimodal"] = saved
    ns = SimpleNamespace(torch=lib, F=F, nn=lib.nn, mm=mm, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


def arr(t):
    return np.array(t.detach().tolist(), dtype=np.float64)


# ================================================================== image patches

def test_patchify_matches_loops_and_inverts(M):
    torch, mm = M.torch, M.mm
    image = torch.arange(0, 6 * 4 * 3).float().view(6, 4, 3)       # H=6, W=4
    patches = mm.patchify(image, 2)
    assert tuple(patches.shape) == (6, 12)                          # (6/2)*(4/2) patches of 2*2*3
    img = arr(image)
    expected = [img[r:r + 2, c:c + 2, :].reshape(-1) for r in range(0, 6, 2) for c in range(0, 4, 2)]
    np.testing.assert_array_equal(arr(patches), np.stack(expected))  # reading order
    assert torch.equal(mm.unpatchify(patches, 6, 4, 2), image)


def test_vit_numbers():
    # "An image is worth 16x16 words": 224 x 224 in 16 x 16 patches.
    assert (224 // 16) ** 2 == 196 and 16 * 16 * 3 == 768


def test_patch_embed_shapes(M):
    torch, mm = M.torch, M.mm
    torch.manual_seed(0)
    emb = mm.PatchEmbed(2, n_embd=5, n_patches=4)
    assert tuple(emb(torch.randn(4, 4, 3)).shape) == (4, 5)


# ================================================================== autoencoder

def test_autoencoder_rebuilds_mixes_of_its_patterns_exactly(M):
    torch, mm = M.torch, M.mm
    ae = mm.toy_autoencoder()
    img = torch.tensor([[3.0, 3.0, 1.0, 1.0]])
    np.testing.assert_allclose(arr(ae.encode(img)), [[4.0, 2.0]])
    np.testing.assert_allclose(arr(ae.decode(ae.encode(img))), arr(img), atol=1e-6)
    assert ae.reconstruction_error(mm.toy_images()) < 1e-10
    # An image outside the two patterns (left vs right) loses information.
    assert ae.reconstruction_error(torch.tensor([[1.0, 0.0, 1.0, 0.0]])) > 0.2


def test_pca_weights_find_the_best_linear_autoencoder(M):
    torch, mm = M.torch, M.mm
    images = mm.toy_images()
    W = mm.pca_weights(images, 2)
    ae = mm.LinearAutoencoder(W)
    assert tuple(W.shape) == (2, 4)
    np.testing.assert_allclose(arr(W @ W.T), np.eye(2), atol=1e-4)  # unit, perpendicular rows
    assert ae.reconstruction_error(images) < 1e-8                    # same subspace as the patterns
    one = mm.LinearAutoencoder(mm.pca_weights(images, 1))
    assert one.reconstruction_error(images) > 0.1                    # 1 number is too few


# ================================================================== image tokens

def test_quantize_picks_nearest_entry(M):
    torch, mm = M.torch, M.mm
    codebook = torch.tensor([[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]])
    z = torch.tensor([[0.8, 0.3], [0.1, 0.9], [0.1, -0.1]])
    ids, entries = mm.quantize(z, codebook)
    assert ids.tolist() == [1, 2, 0]
    np.testing.assert_array_equal(arr(entries), arr(codebook)[[1, 2, 0]])
    d = ((arr(z)[:, None, :] - arr(codebook)[None]) ** 2).sum(-1)
    assert ids.tolist() == d.argmin(-1).tolist()


def test_straight_through_passes_the_gradient_to_the_encoder(M):
    torch, mm = M.torch, M.mm
    codebook = torch.tensor([[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]])
    z = torch.tensor([[0.8, 0.3], [0.1, 0.9]]).requires_grad_()
    ids, out = mm.quantize_st(z, codebook)
    assert ids.tolist() == [1, 2]
    np.testing.assert_allclose(arr(out), [[1.0, 0.0], [0.0, 1.0]], atol=1e-6)   # forward: the entries
    (out * torch.tensor([[2.0, 3.0], [4.0, 5.0]])).sum().backward()
    np.testing.assert_allclose(arr(z.grad), [[2.0, 3.0], [4.0, 5.0]], atol=1e-6)  # copied straight back


# ================================================================== CLIP

def test_clip_loss_rewards_matching_pairs(M):
    torch, mm = M.torch, M.mm
    imgs = torch.tensor([[1.0, 0.0], [0.0, 1.0]])
    txt = torch.tensor([[0.8, 0.6], [0.6, 0.8]])
    loss, sims = mm.clip_loss(imgs, txt, temperature=1.0)
    np.testing.assert_allclose(arr(sims), [[0.8, 0.6], [0.6, 0.8]], atol=1e-6)
    assert abs(loss.item() - (-math.log(1 / (1 + math.exp(-0.2))))) < 1e-5   # 0.598
    swapped, _ = mm.clip_loss(imgs, torch.tensor([[0.6, 0.8], [0.8, 0.6]]), temperature=1.0)
    assert swapped.item() > loss.item()
    # A lower temperature sharpens: matched pairs cost less.
    sharp, _ = mm.clip_loss(imgs, txt, temperature=0.1)
    assert sharp.item() < loss.item()
    # Length doesn't matter, only direction.
    scaled, _ = mm.clip_loss(imgs * 5, txt * 0.1, temperature=1.0)
    assert abs(scaled.item() - loss.item()) < 1e-5


def test_zero_shot_picks_the_closest_caption(M):
    torch, mm = M.torch, M.mm
    captions = torch.tensor([[0.8, 0.6], [0.6, 0.8], [0.0, 1.0]])     # "cat", "dog", "mat"
    best, scores = mm.zero_shot(torch.tensor([1.0, 0.0]), captions)
    assert best == 0
    np.testing.assert_allclose(arr(scores), [0.8, 0.6, 0.0], atol=1e-6)
    assert mm.zero_shot(torch.tensor([0.0, 5.0]), captions)[0] == 2     # length doesn't matter


# ================================================================== vision-language

def test_vlm_puts_image_tokens_before_text(M):
    torch, mm = M.torch, M.mm
    torch.manual_seed(0)
    vlm = mm.TinyVLM()
    image, ids = torch.randn(4, 4, 3), torch.tensor([1, 2, 3])
    seq = vlm(image, ids)
    assert tuple(seq.shape) == (4 + 3, 8)
    assert torch.allclose(seq[4:], vlm.wte(ids))                     # text tokens unchanged
    assert torch.allclose(seq[:4], vlm.projector(vlm.vision(image)))


# ================================================================== diffusion

def test_add_noise(M):
    torch, mm = M.torch, M.mm
    x0, noise = torch.tensor([2.0, -1.0]), torch.tensor([0.5, 0.5])
    np.testing.assert_allclose(arr(mm.add_noise(x0, 2.0, noise)), [3.0, 0.0])


def test_noise_levels_shrink_to_zero(M):
    s = M.mm.noise_levels(5, 10.0, 0.1)
    assert s[0] == 10.0 and s[-1] == 0.0 and abs(s[-2] - 0.1) < 1e-9
    assert all(a > b for a, b in zip(s, s[1:]))


def test_optimal_denoiser_worked_example(M):
    # 1-D data {-1, +1}, noisy x = 0.5 at sigma = 1: weights 0.269 / 0.731, guess = tanh(0.5).
    torch, mm = M.torch, M.mm
    guess, w = mm.optimal_denoiser(torch.tensor([[0.5]]), 1.0, torch.tensor([[-1.0], [1.0]]))
    np.testing.assert_allclose(arr(w), [[0.2689, 0.7311]], atol=1e-4)
    assert abs(guess.item() - math.tanh(0.5)) < 1e-6


def test_optimal_denoiser_is_the_posterior_mean(M):
    torch, mm = M.torch, M.mm
    data = torch.tensor(mm.TOY_DATA)
    x = torch.tensor([[0.3, -0.7], [5.0, 5.0]])
    guess, w = mm.optimal_denoiser(x, 1.5, data)
    d = arr(data)
    for i, xi in enumerate(arr(x)):
        logp = -((xi - d) ** 2).sum(-1) / (2 * 1.5 ** 2)
        p = np.exp(logp - logp.max())
        p /= p.sum()
        np.testing.assert_allclose(arr(w)[i], p, atol=1e-5)
        np.testing.assert_allclose(arr(guess)[i], p @ d, atol=1e-5)
    # Tiny noise: the guess is the nearest data point. Huge noise: the average of all.
    near, _ = mm.optimal_denoiser(torch.tensor([[1.9, 1.1]]), 0.01, data)
    np.testing.assert_allclose(arr(near), [[2.0, 1.0]], atol=1e-5)
    far, _ = mm.optimal_denoiser(torch.tensor([[0.0, 0.0]]), 1000.0, data)
    np.testing.assert_allclose(arr(far), [d.mean(0)], atol=1e-3)


def test_sampling_turns_noise_into_data(M):
    torch, mm = M.torch, M.mm
    data = torch.tensor(mm.TOY_DATA)
    samples = arr(mm.diffusion_sample(mm.toy_denoiser(data), 8))
    d = arr(data)
    for s in samples:                                   # every sample lands on a data point
        assert np.abs(d - s).sum(-1).min() < 1e-3


# ================================================================== guidance

def test_guidance_scale_interpolates_and_extrapolates(M):
    torch, mm = M.torch, M.mm
    data, labels = torch.tensor(mm.TOY_DATA), mm.TOY_LABELS
    x, sigma = torch.tensor([[0.0, 0.0]]), 2.0
    uncond, _ = mm.optimal_denoiser(x, sigma, data)
    cond, _ = mm.optimal_denoiser(x, sigma, data[2:])
    g = lambda s: arr(mm.guided_denoiser(x, sigma, data, labels, 1, s))   # noqa: E731
    np.testing.assert_allclose(g(0.0), arr(uncond), atol=1e-6)
    np.testing.assert_allclose(g(1.0), arr(cond), atol=1e-6)
    np.testing.assert_allclose(g(3.0), arr(uncond) + 3 * (arr(cond) - arr(uncond)), atol=1e-5)
    assert g(3.0)[0, 1] < g(1.0)[0, 1]                   # pushed further toward "bottom"


def test_guided_sampling_obeys_the_caption(M):
    torch, mm = M.torch, M.mm
    data, labels = torch.tensor(mm.TOY_DATA), mm.TOY_LABELS
    for scale in (1.0, 3.0):
        out = arr(mm.diffusion_sample(lambda x, s: mm.guided_denoiser(x, s, data, labels, 1, scale), 8))
        assert (out[:, 1] < 0).all()                     # caption 1 = the bottom pair


def test_guidance_viz_arrows(M):
    """The guidance page draws u, c and g at noisy x = (1, 0), noise size 1, scale 3."""
    torch, mm = M.torch, M.mm
    data, x = torch.tensor(mm.TOY_DATA), torch.tensor([[1.0, 0.0]])
    u, _ = mm.optimal_denoiser(x, 1.0, data)
    c, _ = mm.optimal_denoiser(x, 1.0, data[2:])                      # caption 1: the bottom row
    g = mm.guided_denoiser(x, 1.0, data, mm.TOY_LABELS, 1, 3.0)
    np.testing.assert_allclose(arr(u)[0], [1.59, 0.13], atol=0.005)
    np.testing.assert_allclose(arr(c)[0], [0.76, -2.0], atol=0.005)
    np.testing.assert_allclose(arr(g)[0], [-0.89, -6.25], atol=0.01)


def test_guided_logits(M):
    torch, mm = M.torch, M.mm
    out = mm.guided_logits(torch.tensor([0.6]), torch.tensor([0.2]), 3.0)
    assert abs(out.item() - 1.4) < 1e-6


# ================================================================== latent diffusion

def test_latent_diffusion_generates_training_images(M):
    torch, mm = M.torch, M.mm
    images = mm.toy_images()
    ae = mm.toy_autoencoder()
    out, z = mm.latent_diffusion_sample(images, ae, 5)
    assert tuple(z.shape) == (5, 2) and tuple(out.shape) == (5, 4)   # diffused in 2-D, not 4-D
    im = arr(images)
    for row in arr(out):
        assert np.abs(im - row).sum(-1).min() < 1e-3


def test_latent_saving():
    assert (512 * 512 * 3) / (64 * 64 * 4) == 48


# ================================================================== diffusion transformer

def test_dit_block_starts_as_identity_and_keeps_shape(M):
    torch, mm = M.torch, M.mm
    torch.manual_seed(0)
    blk = mm.DiTBlock(8)
    x, cond = torch.randn(4, 8), mm.timestep_embedding(0.3, 8)
    assert tuple(cond.shape) == (8,)
    assert torch.allclose(blk(x, cond), x)                   # adaLN-Zero: gates start at 0
    with torch.no_grad():
        blk.ada.bias.copy_(torch.ones(48))                    # open the gates
    y = blk(x, cond)
    assert tuple(y.shape) == (4, 8) and not torch.allclose(y, x)


def test_flow_matching_path_is_a_straight_line(M):
    torch, mm = M.torch, M.mm
    x0, noise = torch.tensor([2.0]), torch.tensor([-1.0])
    assert abs(mm.flow_point(x0, noise, 0.5).item() - 0.5) < 1e-6
    assert torch.allclose(mm.flow_point(x0, noise, 0.0), x0)
    assert torch.allclose(mm.flow_point(x0, noise, 1.0), noise)
    # With one data point the exact velocity is constant: ONE step goes all the way.
    data = torch.tensor([[2.0, -1.0]])
    out = arr(mm.flow_sample(data, 3, n_steps=1))
    np.testing.assert_allclose(out, np.repeat(arr(data), 3, 0), atol=1e-5)


def test_flow_sampling_lands_on_data(M):
    torch, mm = M.torch, M.mm
    data = torch.tensor(mm.TOY_DATA)
    d = arr(data)
    for s in arr(mm.flow_sample(data, 6, n_steps=20)):
        assert np.abs(d - s).sum(-1).min() < 1e-2


# ================================================================== video

def test_spacetime_patches(M):
    torch, mm = M.torch, M.mm
    video = torch.arange(0, 4 * 4 * 6 * 3).float().view(4, 4, 6, 3)   # T=4, H=4, W=6
    tokens = mm.patchify_video(video, 2, 2)
    assert tuple(tokens.shape) == ((4 // 2) * (4 // 2) * (6 // 2), 2 * 2 * 2 * 3)
    v = arr(video)
    first = v[0:2, 0:2, 0:2, :].reshape(-1)                  # frames 0-1, top-left box
    np.testing.assert_array_equal(arr(tokens)[0], first)
    second = v[0:2, 0:2, 2:4, :].reshape(-1)                 # next box to the right
    np.testing.assert_array_equal(arr(tokens)[1], second)
    # One frame at a time (pt = 1) is just image patches of every frame, in order.
    per_frame = mm.patchify_video(video, 1, 2)
    np.testing.assert_array_equal(arr(per_frame)[:6], arr(mm.patchify(video[0], 2)))


# ================================================================== spectrogram

def test_dft_matches_numpy_fft(M):
    torch, mm = M.torch, M.mm
    rng = np.random.default_rng(0)
    x = rng.standard_normal(16).astype(np.float32)
    spec = arr(mm.spectrogram(torch.tensor(x.tolist()), 16))
    np.testing.assert_allclose(spec[0], np.abs(np.fft.rfft(x)), atol=1e-4)


def test_two_tone_spectrogram(M):
    mm = M.mm
    spec = mm.spectrogram(mm.two_tone(), 16)
    assert tuple(spec.shape) == (4, 9)
    assert spec.argmax(dim=-1).tolist() == [2, 2, 5, 5]      # low note, then high note
    # A pure cosine with k cycles puts n/2 = 8 in bin k and ~0 elsewhere.
    np.testing.assert_allclose(arr(spec)[0], [8.0 if k == 2 else 0.0 for k in range(9)], atol=1e-4)


def test_spectrogram_worked_example(M):
    torch, mm = M.torch, M.mm
    spec = arr(mm.spectrogram(torch.tensor([1.0, 0.0, -1.0, 0.0]), 4))
    np.testing.assert_allclose(spec[0], [0.0, 2.0, 0.0], atol=1e-6)


# ================================================================== cross-attention

def test_cross_attention_reads_the_other_sequence(M):
    torch, mm = M.torch, M.mm
    torch.manual_seed(0)
    ca = mm.CrossAttention(4)
    x, mem = torch.randn(3, 4), torch.randn(5, 4)
    out = ca(x, mem)
    assert tuple(out.shape) == (3, 4)                         # one answer per query
    # Every output row is a weighted average of the memory's VALUES.
    scores = arr(ca.q(x)) @ arr(ca.k(mem)).T / 2.0
    w = np.exp(scores - scores.max(-1, keepdims=True))
    w /= w.sum(-1, keepdims=True)
    np.testing.assert_allclose(arr(out), w @ arr(ca.v(mem)), atol=1e-5)
    # Change the memory, the output changes; the queries' own sequence gives no values.
    assert not torch.allclose(ca(x, mem + 1.0), out)


def test_cross_attention_worked_example(M):
    torch, mm = M.torch, M.mm
    w = M.F.softmax(torch.tensor([1.0, 0.0]) / math.sqrt(2), dim=-1)
    out = (w * torch.tensor([10.0, 20.0])).sum()
    assert abs(w[0].item() - 0.67) < 0.01 and abs(out.item() - 13.3) < 0.05
    q = torch.tensor([[1.0, 0.0]])
    k = torch.tensor([[1.0, 0.0], [0.0, 1.0]])
    v = torch.tensor([[10.0], [20.0]])
    assert abs(mm.attention(q, k, v).item() - out.item()) < 1e-5


# ================================================================== speech-to-text

def test_speech_to_text_skeleton(M):
    torch, mm = M.torch, M.mm
    torch.manual_seed(0)
    spec = mm.spectrogram(mm.two_tone(), 16)                 # (4 frames, 9 frequencies)
    model = mm.TinySpeechToText(n_freq=9, n_embd=8, vocab_size=12)
    memory = model.encode(spec)
    assert tuple(memory.shape) == (4, 8)                      # one vector per frame
    logits = model.decode_logits(torch.tensor([0, 3]), memory)
    assert tuple(logits.shape) == (2, 12)                     # next-token scores per text position
    ids = model.transcribe(spec, max_len=6)
    assert ids[0] == 0 and 2 <= len(ids) <= 6
    assert all(0 <= i < 12 for i in ids)
    assert ids == model.transcribe(spec, max_len=6)           # greedy: deterministic


def test_whisper_numbers():
    frames = 30 * 100                                         # 30 s at one frame per 10 ms
    assert frames == 3000 and frames // 2 == 1500             # conv stem halves it


# ================================================================== audio codec

def test_residual_quantization_error_shrinks(M):
    torch, mm = M.torch, M.mm
    x = torch.tensor([[0.8]])
    errors = []
    for levels in (1, 2, 3):
        ids, approx = mm.residual_quantize(x, mm.toy_codebooks(levels))
        assert tuple(ids.shape) == (levels, 1)
        errors.append(abs(approx.item() - 0.8))
    np.testing.assert_allclose(errors, [0.2, 0.05, 0.0125], atol=1e-6)
    ids, approx = mm.residual_quantize(x, mm.toy_codebooks(2))
    assert ids.view(-1).tolist() == [2, 0] and abs(approx.item() - 0.75) < 1e-6


def test_residual_quantization_2d(M):
    torch, mm = M.torch, M.mm
    torch.manual_seed(0)
    z = torch.randn(6, 2)
    books = [torch.randn(4, 2), torch.randn(4, 2) * 0.3]
    ids, approx = mm.residual_quantize(z, books)
    manual = arr(books[0])[ids[0].tolist()] + arr(books[1])[ids[1].tolist()]
    np.testing.assert_allclose(arr(approx), manual, atol=1e-6)


def test_encodec_bitrate():
    assert 75 * 8 * 10 == 6000                               # 75 frames/s, 8 levels, 1024 = 2^10
    assert 16 * 24000 == 384000 and 384000 // 6000 == 64      # raw 16-bit audio at 24 kHz


# ================================================================== text-to-speech

def test_tts_keeps_the_prompt_voice_and_says_the_text(M):
    mm = M.mm
    table = mm.count_tts_table(mm.toy_tts_examples())
    text = [2, 1, 0, 1]
    a = mm.tts_generate(table, text, voice_prompt=[0])
    b = mm.tts_generate(table, text, voice_prompt=[4, 3])
    assert a == [0 * 3 + s for s in text]                    # voice 0 saying the text
    assert b == [1 * 3 + s for s in text]                    # voice 1: the prompt set the voice


# ================================================================== audio generation

def test_delay_pattern(M):
    torch, mm = M.torch, M.mm
    codes = torch.tensor([[1, 2, 3], [4, 5, 6], [7, 8, 9]])
    out = mm.delay_pattern(codes)
    assert out.tolist() == [[1, 2, 3, -1, -1], [-1, 4, 5, 6, -1], [-1, -1, 7, 8, 9]]
    # Column t holds level k of frame t - k: step 2 predicts (3, 5, 7).
    assert out[:, 2].tolist() == [3, 5, 7]


# ================================================================== world models

def test_counted_transition_table(M):
    torch, mm = M.torch, M.mm
    moves = [(0, 1, 1), (0, 1, 1), (0, 1, 0)]                # right from 0: moved, moved, slipped
    P = mm.count_world_model(moves, 3, 2)
    assert abs(P[0, 1, 1].item() - 2 / 3) < 1e-6 and abs(P[0, 1, 0].item() - 1 / 3) < 1e-6
    assert P[2, 0, 2].item() == 1.0                          # never seen: assume it stays put
    np.testing.assert_allclose(arr(P.sum(dim=-1)), np.ones((3, 2)), atol=1e-6)


def test_imagine_and_plan(M):
    mm = M.mm
    P = mm.count_world_model(mm.corridor_moves(), 5, 2)
    assert mm.imagine(P, 0, [1, 1, 0]).tolist() == [0.0, 1.0, 0.0, 0.0, 0.0]
    best, score = mm.plan(P, 0, 4, 4)
    assert best == [1, 1, 1, 1] and abs(score - 1.0) < 1e-6
    best, score = mm.plan(P, 3, 0, 4)
    assert best[:3] == [0, 0, 0] and abs(score - 1.0) < 1e-6
    # A slippery cell: the plan still walks right; the imagined success rate drops to 1/2.
    slippery = mm.count_world_model(mm.corridor_moves(slip_at=1), 5, 2)
    best, score = mm.plan(slippery, 0, 4, 4)
    assert best == [1, 1, 1, 1] and abs(score - 0.5) < 1e-6
    # With one spare step the plan can afford a slip and does better.
    _, spare = mm.plan(slippery, 0, 4, 5)
    assert spare > 0.7


# ================================================================== interactive worlds

def test_interactive_world_matches_the_real_game(M):
    torch, mm = M.torch, M.mm
    dyn = mm.learn_dynamics(mm.record_gameplay())
    frames = mm.play(dyn, mm.token_to_frame(2), [1, 1, 1, 0])
    assert tuple(frames.shape) == (5, 5)                     # first frame + one per key press
    assert [mm.frame_to_token(f) for f in frames] == [2, 3, 4, 4, 3]   # a wall at cell 4
    assert (frames.sum(dim=-1) == 1).all().item()            # exactly one lit pixel per frame


# ================================================================== full-duplex speech

USER = [7, 7, 0, 0, 0, 7, 7, 0, 0, 0]      # the user talks, pauses, interrupts, stops


def test_duplex_streams_have_one_column_per_frame(M):
    mm = M.mm
    s = mm.duplex_generate([1, 2, 3, 4, 5], USER)
    assert tuple(s.shape) == (3, 10)
    assert s[2].tolist() == USER                                     # the user's stream is read in
    assert s[0].tolist() == [0, 0, 1, 2, 3, 0, 0, 4, 5, 0]           # inner monologue
    assert s[1].tolist() == [0, 0, 11, 12, 13, 0, 0, 14, 15, 0]      # the sound of each word


def test_duplex_goes_quiet_when_interrupted(M):
    mm = M.mm
    duplex = mm.duplex_generate([1, 2, 3, 4, 5], USER)
    turns = mm.turn_based_generate([1, 2, 3, 4, 5], USER)
    assert mm.talk_over(duplex) == 0                                 # it listened
    assert mm.talk_over(turns) == 2                                  # talked over frames 5 and 6
    assert mm.first_word(duplex) == 2 and mm.first_word(turns) == 4  # 2 frames = 160 ms sooner
    assert turns[1].tolist() == [0, 0, 0, 0, 11, 12, 13, 14, 15, 0]
    # Every word is still said, just later.
    assert sorted(t for t in duplex[0].tolist() if t) == [1, 2, 3, 4, 5]


def test_duplex_edge_cases(M):
    mm = M.mm
    assert mm.duplex_generate([1, 2], [7, 7, 7]).tolist()[1] == [0, 0, 0]   # never a gap
    assert mm.first_word(mm.duplex_generate([1, 2], [7, 7, 7])) is None
    assert mm.duplex_generate([], [0, 0]).tolist()[0] == [0, 0]            # nothing to say
    assert mm.turn_based_generate([1], [0, 0, 0]).tolist()[1] == [0, 0, 0]  # the user never spoke


def test_moshi_numbers():
    assert 1000 / 80 == 12.5 and 1 + 8 + 8 == 17                      # frames/s; tokens per frame
    assert 2 * 12.5 * 17 == 425 and 80 + 80 == 160                   # 2 s of dialogue; latency ms


# ================================================================== the whole file

def test_every_demo_is_fast(M):
    mm = M.mm
    t0 = time.perf_counter()
    mm.diffusion_sample(mm.toy_denoiser(M.torch.tensor(mm.TOY_DATA)), 8)
    mm.plan(mm.count_world_model(mm.corridor_moves(), 5, 2), 0, 4, 4)
    mm.TinySpeechToText(n_freq=9).transcribe(mm.spectrogram(mm.two_tone(), 16))
    assert time.perf_counter() - t0 < 1.0


MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
TRAIL = {"image-patches", "autoencoder", "image-tokens", "clip", "vision-language", "diffusion",
         "guidance", "latent-diffusion", "diffusion-transformer", "video-generation",
         "spectrogram", "cross-attention", "speech-to-text", "audio-codec", "text-to-speech",
         "audio-generation", "world-models", "interactive-worlds", "full-duplex-speech"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "multimodal.py"), encoding="utf-8") as f:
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
                seen.add(cid)
    assert not stack, f"unclosed: {stack}"
    assert seen == TRAIL


def test_marker_regions_are_short():
    """A page shows each region; keep them readable (<= 8 lines each)."""
    with open(os.path.join(LEARN, "multimodal.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at = {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                assert n - open_at[m.group(2)] - 1 <= 8, f"{m.group(2)} region at line {n} too long"
            else:
                open_at[m.group(2)] = n
