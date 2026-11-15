"""
multimodal.py -- Phase 5, the "Beyond text" trail: how image, video, speech, sound and
world models work, each idea as a few readable lines on hand-sized tensors.

Nothing here is trained and no model is loaded. Where a real system learns something, this
file either computes the best possible answer directly from a handful of examples (the
diffusion denoiser, the autoencoder, the world model's transition table) or uses random,
untrained weights to show only shapes and data flow (the vision encoder, the diffusion
transformer block, the speech-to-text skeleton). Every function runs in well under a second
under real PyTorch and under minitorch (the numpy torch used in the app). Regions fenced
`# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

  Part 1  Image patches          cut an (H, W, 3) image into squares; each square is a token
  Part 2  Autoencoder            squeeze through a narrow middle, rebuild (weights computed, not trained)
  Part 3  Image tokens           replace a vector by its nearest codebook entry (vector quantization)
  Part 4  CLIP                   the contrastive loss: matching image/caption pairs point the same way
  Part 5  Vision-language        image patches become extra "words" in front of the text
  Part 6  Diffusion              add noise; the EXACT best denoiser for a tiny dataset; sample
  Part 7  Guidance               push past "with the prompt" away from "without it"
  Part 8  Latent diffusion       encode -> diffuse in the small space -> decode once
  Part 9  Diffusion transformer  a DiT block over latent patches; flow matching's straight path
  Part 10 Video                  spacetime patches from a (T, H, W, 3) clip
  Part 11 Spectrogram            a hand-written Fourier transform (cos/sin tables, no FFT library)
  Part 12 Cross-attention        queries from one sequence, keys and values from another
  Part 13 Speech-to-text         spectrogram -> encoder -> decoder with cross-attention -> text ids
  Part 14 Audio codec            residual quantization: quantize, then quantize what's left over
  Part 15 Text-to-speech         predict audio tokens one at a time; the voice prompt sets the voice
  Part 16 Audio generation       the codebook "delay" pattern and guidance on logits
  Part 17 World models           count a transition table from example moves; plan by imagining
  Part 18 Interactive worlds     the next frame from the current frame plus the player's action
  Part 19 Full-duplex speech     text + own audio + user audio, one step per 80 ms frame: interruptible

    python packs/ai/python/multimodal.py               # real torch
    python packs/ai/python/multimodal.py --minitorch   # the numpy torch used in the app

Shapes: H height, W width, P patch size, N tokens (patches), C channels, D data dimensions,
M training examples, K codebook entries, T time (frames or tokens), F frequencies, V vocabulary.
"""

import itertools
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()

import torch  # noqa: E402
import torch.nn as nn  # noqa: E402
from torch.nn import functional as F  # noqa: E402


def attention(q, k, v, causal=False):
    """Plain single-head attention (the same maths as gpt2_reference.py).
    q: (Tq, d); k: (Tk, d); v: (Tk, dv) -> (Tq, dv)."""
    scores = q @ k.T / math.sqrt(q.size(-1))                       # (Tq, Tk)
    if causal:
        Tq, Tk = scores.shape
        scores = scores.masked_fill(torch.tril(torch.ones(Tq, Tk)) == 0, float("-inf"))
    return F.softmax(scores, dim=-1) @ v


def layer_norm(x, eps=1e-5):
    """LayerNorm without learned scale and shift (DiT supplies its own from the condition)."""
    mean = x.mean(dim=-1, keepdim=True)
    var = x.var(dim=-1, keepdim=True, unbiased=False)
    return (x - mean) / (var + eps).sqrt()


# =====================================================================================
# Part 1 -- Image patches: an image is an (H, W, 3) tensor; cut it into P x P squares
# =====================================================================================

def patchify(image, P):
    """(H, W, 3) -> (N, P * P * 3) with N = (H / P) * (W / P), patches in reading order
    (left to right, then top to bottom). Each row is one patch flattened: one "token"."""
    H, W, ch = image.shape
    # <concept:image-patches>
    grid = image.reshape(H // P, P, W // P, P, ch)         # split both axes into (count, P)
    grid = grid.permute(0, 2, 1, 3, 4)                     # (rows, cols, P, P, 3)
    return grid.reshape(-1, P * P * ch)                    # (N, P*P*3): one row per patch
    # </concept:image-patches>


def unpatchify(patches, H, W, P, ch=3):
    """The exact inverse of patchify: (N, P * P * 3) -> (H, W, 3)."""
    grid = patches.reshape(H // P, W // P, P, P, ch).permute(0, 2, 1, 3, 4)
    return grid.reshape(H, W, ch)


class PatchEmbed(nn.Module):
    """ViT's front door: flatten each patch, a linear layer turns it into a C-vector, and a
    learned position vector per patch says where it came from (patches have no order)."""

    def __init__(self, P, n_embd, n_patches, ch=3):
        super().__init__()
        self.P = P
        self.proj = nn.Linear(P * P * ch, n_embd)
        self.pos = nn.Parameter(torch.randn(n_patches, n_embd) * 0.02)

    def forward(self, image):                              # (H, W, 3) -> (N, C)
        # <concept:image-patches>
        return self.proj(patchify(image, self.P)) + self.pos    # a token vector per patch
        # </concept:image-patches>


# =====================================================================================
# Part 2 -- Autoencoder: squeeze through a narrow middle, then rebuild
# =====================================================================================
# A real autoencoder is trained so that decode(encode(x)) is close to x. For a LINEAR
# autoencoder the best possible weights are known in closed form (Baldi & Hornik 1989): the
# top principal directions of the data. So nothing is trained: pca_weights computes them.

def pca_weights(data, k, iters=200):
    """The k strongest directions in `data` (M, D), found by power iteration: repeatedly
    multiply a vector by data.T @ data and rescale; it turns toward the strongest direction.
    Then remove that direction and repeat. Returns W: (k, D), rows of length 1."""
    C = data.T @ data                                          # (D, D)
    rows = []
    for i in range(k):
        v = torch.ones(C.size(0)) + 0.1 * torch.arange(0, C.size(0)).float() * (i + 1)
        for _ in range(iters):
            for r in rows:                                     # stay away from found directions
                v = v - (v * r).sum() * r
            v = C @ v
            v = v / (v * v).sum().sqrt()
        rows.append(v)
    return torch.stack(rows)


class LinearAutoencoder:
    """encode: (M, D) -> (M, k), decode: (M, k) -> (M, D), with decode = encode transposed.
    W: (k, D) with orthonormal rows (hand-set, or from pca_weights)."""

    def __init__(self, W):
        self.W = W

    # <concept:autoencoder>
    def encode(self, x):               # (M, D) -> (M, k): k numbers describe each input
        return x @ self.W.T

    def decode(self, z):               # (M, k) -> (M, D): rebuild from the description
        return z @ self.W
    # </concept:autoencoder>

    def reconstruction_error(self, x):
        """Mean squared difference between x and decode(encode(x)): 0 = rebuilt exactly."""
        return ((self.decode(self.encode(x)) - x) ** 2).mean().item()


# Two hand-set "patterns" for 2 x 2 grey images, flattened to 4 numbers
# (top-left, top-right, bottom-left, bottom-right). Any image that is a mix of these two is
# described EXACTLY by 2 numbers instead of 4.
BRIGHTNESS = [0.5, 0.5, 0.5, 0.5]        # every pixel the same
TOP_VS_BOTTOM = [0.5, 0.5, -0.5, -0.5]   # top brighter than bottom


def toy_autoencoder():
    return LinearAutoencoder(torch.tensor([BRIGHTNESS, TOP_VS_BOTTOM]))


# =====================================================================================
# Part 3 -- Image tokens: vector quantization (nearest codebook entry)
# =====================================================================================

def quantize(z, codebook):
    """z: (N, d) vectors; codebook: (K, d). Each vector is replaced by its nearest codebook
    entry. Returns (ids (N,), the entries (N, d)). The ids are the image's tokens."""
    # <concept:image-tokens>
    diff = z.view(z.size(0), 1, -1) - codebook.view(1, codebook.size(0), -1)  # (N, K, d)
    dist = (diff * diff).sum(dim=-1)                   # (N, K) squared distances
    ids = dist.argmin(dim=-1)                          # (N,) the nearest entry: a token id
    return ids, codebook[ids]                          # look the entries back up
    # </concept:image-tokens>


def quantize_st(z, codebook):
    """quantize, made trainable by the straight-through trick (van den Oord et al. 2017).
    Snapping to the nearest entry is a jump with no useful gradient, so the forward pass uses
    the entries while the backward pass copies the decoder's gradient straight onto z:
    z + (entries - z).detach() equals the entries, yet its gradient with respect to z is 1."""
    ids, entries = quantize(z, codebook)
    return ids, z + (entries - z).detach()


# =====================================================================================
# Part 4 -- CLIP: contrastive loss over a batch of image and caption vectors
# =====================================================================================

def unit(x):
    """Rescale each row to length 1, so a dot product is the cosine of the angle."""
    return x / (x * x).sum(dim=-1, keepdim=True).sqrt()


def clip_loss(image_vecs, text_vecs, temperature=0.1):
    """image_vecs, text_vecs: (N, d); row i of each belongs together. Every image scores
    every caption; cross-entropy wants the matching one (the diagonal) to win, in both
    directions (image -> caption and caption -> image). Returns (loss, similarities (N, N))."""
    # <concept:clip>
    sims = unit(image_vecs) @ unit(text_vecs).T        # (N, N): cosine of every pair
    logits = sims / temperature                        # sharpen the differences
    target = torch.arange(0, sims.size(0))             # pair i matches caption i
    loss = (F.cross_entropy(logits, target) + F.cross_entropy(logits.T, target)) / 2
    # </concept:clip>
    return loss, sims


def zero_shot(image_vec, caption_vecs):
    """Zero-shot classification with a trained CLIP: no classifier is trained. Score one image
    vector (d,) against one caption per class, e.g. "a photo of a cat", "a photo of a dog",
    caption_vecs: (n_classes, d). Returns (the best caption's index, the cosine scores)."""
    scores = unit(caption_vecs) @ unit(image_vec.view(1, -1)).view(-1)    # (n_classes,)
    return scores.argmax().item(), scores


# =====================================================================================
# Part 5 -- Vision-language: image patches become "words" the language model reads
# =====================================================================================

class TinyVLM(nn.Module):
    """LLaVA's recipe with random weights (shapes only): a vision encoder turns patches into
    vectors, a projector maps them to the language model's width, and they go in front of
    the text's token embeddings. The language model then reads one sequence."""

    def __init__(self, P=2, n_patches=4, d_vision=6, n_embd=8, vocab_size=10):
        super().__init__()
        self.vision = PatchEmbed(P, d_vision, n_patches)          # stand-in for CLIP's encoder
        self.projector = nn.Linear(d_vision, n_embd)              # vision width -> text width
        self.wte = nn.Embedding(vocab_size, n_embd)               # the LLM's token table

    def forward(self, image, text_ids):                           # -> (N + T, n_embd)
        # <concept:vision-language>
        image_tokens = self.projector(self.vision(image))        # (N, C): patches as "words"
        text_tokens = self.wte(text_ids)                          # (T, C): ordinary words
        return torch.cat([image_tokens, text_tokens], dim=0)      # one sequence for the LLM
        # </concept:vision-language>


# =====================================================================================
# Part 6 -- Diffusion: add noise, learn to remove it, generate from pure noise
# =====================================================================================
# Noise: `torch.randn` draws "Gaussian" (bell-curve) random numbers: mostly near 0, rarely
# far. Noising a data point x0 at noise level sigma is just x0 + sigma * noise.
#
# A diffusion model is trained to guess the clean x0 from a noisy x. For a small, known
# dataset the BEST possible guess can be written down directly: a weighted average of the
# data points, weighting each by how likely it is to have produced x at this noise level
# (a softmax over minus squared distances). So nothing is trained here: optimal_denoiser
# is what a perfectly trained network would output. (That also means it can only ever
# regenerate the training points; real networks are imperfect, which lets them blend.)

TOY_DATA = [[-2.0, 1.0], [2.0, 1.0], [-1.0, -2.0], [1.0, -2.0]]   # four 2-D "images"
TOY_LABELS = [0, 0, 1, 1]                                         # two captions: 0 top, 1 bottom


def add_noise(x0, sigma, noise):
    """The forward process: bury the data under noise of size sigma."""
    # <concept:diffusion>
    return x0 + sigma * noise
    # </concept:diffusion>


def noise_levels(n_steps=12, sigma_max=10.0, sigma_min=0.02):
    """Noise sizes from big to small (evenly spaced on a log scale), then 0: the path back."""
    ratio = (sigma_min / sigma_max) ** (1 / (n_steps - 1))
    return [sigma_max * ratio ** i for i in range(n_steps)] + [0.0]


def optimal_denoiser(x, sigma, data):
    """The exact best guess of the clean point, E[x0 | x], for noisy points x: (B, D) and a
    dataset data: (M, D). Returns (guesses (B, D), weights (B, M))."""
    diff = x.view(x.size(0), 1, -1) - data.view(1, data.size(0), -1)   # (B, M, D)
    dist = (diff * diff).sum(dim=-1)                                   # (B, M)
    # <concept:diffusion>
    weights = F.softmax(-dist / (2 * sigma ** 2), dim=-1)             # nearer = likelier
    return weights @ data, weights                                     # weighted average
    # </concept:diffusion>


def diffusion_sample(denoise, n_samples, dim=2, sigmas=None, seed=0):
    """Start from pure noise and undo it step by step. denoise(x, sigma) -> clean guess.
    Each step jumps to the guess, then puts back a smaller share of the current noise
    (sigma_next / sigma). A deterministic sampler (DDIM / Euler). Returns the final (B, D)."""
    sigmas = noise_levels() if sigmas is None else sigmas
    torch.manual_seed(seed)
    x = sigmas[0] * torch.randn(n_samples, dim)                        # pure noise
    # <concept:diffusion>
    for sigma, sigma_next in zip(sigmas[:-1], sigmas[1:]):
        guess = denoise(x, sigma)                                      # best clean guess
        x = guess + (sigma_next / sigma) * (x - guess)                 # keep less noise
    # </concept:diffusion>
    return x


def toy_denoiser(data):
    return lambda x, sigma: optimal_denoiser(x, sigma, data)[0]


# =====================================================================================
# Part 7 -- Guidance: the prompt-strength knob (classifier-free guidance)
# =====================================================================================

def guided_denoiser(x, sigma, data, labels, label, scale):
    """Two guesses: one knowing the caption (only that caption's data), one not (all data).
    Guidance starts from the uncaptioned guess and moves `scale` times the difference.
    scale 0 = ignore the caption, 1 = plain conditional, > 1 = exaggerate the caption."""
    mask = torch.tensor([lab == label for lab in labels])
    # <concept:guidance>
    uncond, _ = optimal_denoiser(x, sigma, data)               # "without the prompt"
    cond, _ = optimal_denoiser(x, sigma, data[mask])           # "with the prompt"
    return uncond + scale * (cond - uncond)                    # push further along the gap
    # </concept:guidance>


def guided_logits(cond_logits, uncond_logits, scale):
    """The same knob for token models (MusicGen, image-token models): mix next-token logits."""
    return uncond_logits + scale * (cond_logits - uncond_logits)


# =====================================================================================
# Part 8 -- Latent diffusion: diffuse in the autoencoder's small space
# =====================================================================================

def toy_images():
    """Four 2 x 2 grey images (flattened to 4 pixels), each a mix of the two patterns, so
    the toy autoencoder describes each EXACTLY with 2 numbers."""
    ae = toy_autoencoder()
    return ae.decode(torch.tensor(TOY_DATA) + torch.tensor([4.0, 0.0]))


def latent_diffusion_sample(images, ae, n_samples, seed=0):
    """Encode the dataset once, run diffusion on the small latents, decode the result once.
    images: (M, 4 pixels); returns (generated images (B, 4), their latents (B, 2))."""
    # <concept:latent-diffusion>
    latents = ae.encode(images)                                # (M, 2): 2 numbers, not 4
    z = diffusion_sample(toy_denoiser(latents), n_samples, dim=latents.size(1), seed=seed)
    return ae.decode(z), z                                     # decode only at the very end
    # </concept:latent-diffusion>


# =====================================================================================
# Part 9 -- Diffusion transformer (DiT) and flow matching
# =====================================================================================

def timestep_embedding(t, dim):
    """The noise level as a vector: sines and cosines at several speeds (like GPT's fixed
    position encodings), so the block knows how noisy its input is."""
    half = dim // 2
    freqs = [math.exp(-math.log(1000.0) * i / half) for i in range(half)]
    return torch.tensor([math.sin(t * f) for f in freqs] + [math.cos(t * f) for f in freqs])


class DiTBlock(nn.Module):
    """One DiT block with "adaLN-Zero" (Peebles & Xie 2022), random init (shapes only).
    A transformer block over latent patches whose LayerNorm scale and shift, and a gate on
    each branch, are computed from the condition (noise level + caption). The gates start
    at zero, so a new block passes its input through unchanged."""

    def __init__(self, n_embd):
        super().__init__()
        self.q, self.k, self.v = (nn.Linear(n_embd, n_embd) for _ in range(3))
        self.mlp_in, self.mlp_out = nn.Linear(n_embd, 4 * n_embd), nn.Linear(4 * n_embd, n_embd)
        self.ada = nn.Linear(n_embd, 6 * n_embd)             # condition -> 6 modulation vectors
        with torch.no_grad():
            self.ada.weight.copy_(torch.zeros(6 * n_embd, n_embd))
            self.ada.bias.copy_(torch.zeros(6 * n_embd))

    def forward(self, x, cond):                               # x: (N, C) patches, cond: (C,)
        C = x.size(-1)
        m = self.ada(cond)                                    # (6C,)
        shift1, scale1, gate1 = m[:C], m[C:2 * C], m[2 * C:3 * C]
        shift2, scale2, gate2 = m[3 * C:4 * C], m[4 * C:5 * C], m[5 * C:]
        # <concept:diffusion-transformer>
        h = layer_norm(x) * (1 + scale1) + shift1             # the condition steers the norm
        x = x + gate1 * attention(self.q(h), self.k(h), self.v(h))   # every patch sees all
        h = layer_norm(x) * (1 + scale2) + shift2
        x = x + gate2 * self.mlp_out(F.relu(self.mlp_in(h)))
        # </concept:diffusion-transformer>
        return x


def flow_point(x0, noise, t):
    """Flow matching's path: a straight line from data (t = 0) to noise (t = 1)."""
    # <concept:diffusion-transformer>
    return (1 - t) * x0 + t * noise
    # </concept:diffusion-transformer>


def optimal_velocity(x, t, data):
    """The exact best direction along the straight path (noise - x0, averaged over which
    data point could have produced x at time t). x: (B, D), data: (M, D) -> (B, D)."""
    diff = x.view(x.size(0), 1, -1) - (1 - t) * data.view(1, data.size(0), -1)
    weights = F.softmax(-(diff * diff).sum(dim=-1) / (2 * t ** 2), dim=-1)   # (B, M)
    x0_guess = weights @ data
    return (x - x0_guess) / t                                   # noise - x0, given x


def flow_sample(data, n_samples, n_steps=10, seed=0):
    """Walk from noise (t = 1) back to data (t = 0) in equal steps against the velocity."""
    torch.manual_seed(seed)
    x = torch.randn(n_samples, data.size(1))
    for i in range(n_steps):
        t, dt = 1 - i / n_steps, 1 / n_steps
        x = x - dt * optimal_velocity(x, t, data)
    return x


# =====================================================================================
# Part 10 -- Video: spacetime patches
# =====================================================================================

def patchify_video(video, pt, P):
    """(T, H, W, 3) -> (N, pt * P * P * 3): each token is a small box that is P x P pixels
    wide and pt frames long. N = (T / pt) * (H / P) * (W / P)."""
    T, H, W, ch = video.shape
    # <concept:video-generation>
    boxes = video.reshape(T // pt, pt, H // P, P, W // P, P, ch)   # split time, rows, cols
    boxes = boxes.permute(0, 2, 4, 1, 3, 5, 6)                     # (t, row, col, pt, P, P, 3)
    return boxes.reshape(-1, pt * P * P * ch)                      # one row per spacetime box
    # </concept:video-generation>


# =====================================================================================
# Part 11 -- Spectrogram: which frequencies are loud at each moment
# =====================================================================================
# A discrete Fourier transform (DFT) asks, for each frequency k, "how much does this chunk
# of sound look like a wave that completes k cycles in the chunk?" It is a dot product with
# a cosine wave and with a sine wave (the sine catches waves that are shifted in time).
# Written as two (F, n) matrices of cos and sin values, it is just two matrix multiplies.

def dft_matrices(n):
    """cos and sin tables: row k is a wave with k cycles over n samples, k = 0 .. n/2."""
    ks = range(n // 2 + 1)
    cos = [[math.cos(2 * math.pi * k * j / n) for j in range(n)] for k in ks]
    sin = [[math.sin(2 * math.pi * k * j / n) for j in range(n)] for k in ks]
    return torch.tensor(cos), torch.tensor(sin)


def spectrogram(signal, frame):
    """signal: (L,) samples. Cut into non-overlapping frames of `frame` samples (real systems
    overlap them and taper the edges) and measure each frequency's strength per frame.
    Returns (n_frames, frame // 2 + 1): time down, frequency across."""
    cos, sin = dft_matrices(frame)
    # <concept:spectrogram>
    frames = signal.view(-1, frame)                      # (n_frames, frame): moments in time
    re = frames @ cos.T                                  # (n_frames, F): match with cosines
    im = frames @ sin.T                                  # (n_frames, F): match with sines
    return (re * re + im * im).sqrt()                    # strength of each frequency
    # </concept:spectrogram>


def two_tone(frame=16, n_frames=4, k1=2, k2=5):
    """A synthetic signal: a low note (k1 cycles per frame) for the first half, then a high
    note (k2 cycles per frame) for the second half."""
    samples = []
    for f in range(n_frames):
        k = k1 if f < n_frames // 2 else k2
        samples += [math.cos(2 * math.pi * k * j / frame) for j in range(frame)]
    return torch.tensor(samples)


# =====================================================================================
# Part 12 -- Cross-attention: read a different sequence's notes
# =====================================================================================

class CrossAttention(nn.Module):
    """Queries come from x (the text being written); keys and values come from memory (the
    encoder's output). No causal mask: every text position may read all of the memory."""

    def __init__(self, n_embd):
        super().__init__()
        self.q = nn.Linear(n_embd, n_embd, bias=False)
        self.k = nn.Linear(n_embd, n_embd, bias=False)
        self.v = nn.Linear(n_embd, n_embd, bias=False)

    def forward(self, x, memory):                          # (Tq, C), (Tk, C) -> (Tq, C)
        # <concept:cross-attention>
        q = self.q(x)                                      # questions: from the decoder
        k, v = self.k(memory), self.v(memory)              # labels and contents: from the encoder
        return attention(q, k, v)                          # (Tq, C): one answer per query
        # </concept:cross-attention>


# =====================================================================================
# Part 13 -- Speech-to-text: an encoder reads sound, a decoder writes text
# =====================================================================================

class TinySpeechToText(nn.Module):
    """Whisper's shape with random weights (shapes only, the output is gibberish ids).
    Encoder: spectrogram frames -> vectors, self-attention over all of them (no mask).
    Decoder: a small GPT over the text so far, plus cross-attention into the encoder."""

    def __init__(self, n_freq, n_embd=8, vocab_size=12):
        super().__init__()
        self.inp = nn.Linear(n_freq, n_embd)                        # one frame -> a vector
        self.enc_q, self.enc_k, self.enc_v = (nn.Linear(n_embd, n_embd) for _ in range(3))
        self.wte = nn.Embedding(vocab_size, n_embd)
        self.dec_q, self.dec_k, self.dec_v = (nn.Linear(n_embd, n_embd) for _ in range(3))
        self.cross = CrossAttention(n_embd)
        self.lm_head = nn.Linear(n_embd, vocab_size)

    def encode(self, spec):                                         # (frames, F) -> (frames, C)
        h = self.inp(spec)
        return h + attention(self.enc_q(h), self.enc_k(h), self.enc_v(h))

    def decode_logits(self, ids, memory):                           # (T,) ids -> (T, V)
        h = self.wte(ids)
        h = h + attention(self.dec_q(h), self.dec_k(h), self.dec_v(h), causal=True)
        h = h + self.cross(h, memory)                               # read the sound
        return self.lm_head(h)

    def transcribe(self, spec, start_id=0, end_id=1, max_len=6):
        """Greedy decoding: encode the sound ONCE, then pick the top token repeatedly."""
        # <concept:speech-to-text>
        memory = self.encode(spec)                    # the whole clip, read once
        ids = [start_id]
        while len(ids) < max_len:
            logits = self.decode_logits(torch.tensor(ids), memory)
            next_id = logits[-1].argmax().item()      # most likely next text token
            ids.append(next_id)
        # </concept:speech-to-text>
            if next_id == end_id:
                break
        return ids


# =====================================================================================
# Part 14 -- Audio codec: residual vector quantization (RVQ)
# =====================================================================================

def residual_quantize(z, codebooks):
    """z: (N, d); codebooks: a list of (K, d). Quantize, then quantize the leftover with the
    next codebook, and so on. Returns (ids (levels, N), the summed approximation (N, d))."""
    # <concept:audio-codec>
    leftover, approx, ids = z, torch.zeros(z.shape), []
    for codebook in codebooks:                        # coarse first, then finer and finer
        level_ids, entries = quantize(leftover, codebook)
        ids.append(level_ids)
        approx = approx + entries                     # add this level's correction
        leftover = leftover - entries                 # what is still missing
    # </concept:audio-codec>
    return torch.stack(ids), approx


def toy_codebooks(levels=3, step=1.0):
    """1-D codebooks {-1, 0, 1} * step, each level 4 times finer than the last."""
    return [torch.tensor([[-1.0], [0.0], [1.0]]) * (step / 4 ** i) for i in range(levels)]


# =====================================================================================
# Part 15 -- Text-to-speech: audio tokens predicted one at a time
# =====================================================================================
# A toy codec has 2 voices x 3 sounds = 6 audio tokens: token = voice * 3 + sound.
# The "model" is a next-token table counted from example (text, audio) pairs:
# table[previous audio token, current text symbol] -> counts of the next audio token.

N_SOUNDS = 3


def count_tts_table(examples, n_text=N_SOUNDS, n_audio=2 * N_SOUNDS):
    """examples: [(text symbols, audio tokens)] of equal length. Returns (n_audio, n_text,
    n_audio) counts: after audio token a, while saying text symbol s, how often came b."""
    table = torch.zeros(n_audio, n_text, n_audio)
    for text, audio in examples:
        for i in range(1, len(audio)):
            table[audio[i - 1], text[i], audio[i]] += 1
    return table


def tts_generate(table, text, voice_prompt):
    """Continue the voice prompt's audio tokens, one per text symbol, always taking the most
    frequent next token. The text says WHAT to say; the prompt's last token says WHO."""
    # <concept:text-to-speech>
    audio = list(voice_prompt)                         # a short sample of the voice
    for symbol in text:
        counts = table[audio[-1], symbol]              # what followed, in the examples
        audio.append(counts.argmax().item())           # the likeliest next audio token
    return audio[len(voice_prompt):]                   # only the new speech
    # </concept:text-to-speech>


def toy_tts_examples():
    """Each voice says each sound after each other sound of the SAME voice."""
    examples = []
    for voice in (0, 1):
        for a in range(N_SOUNDS):
            for b in range(N_SOUNDS):
                examples.append(([a, b], [voice * N_SOUNDS + a, voice * N_SOUNDS + b]))
    return examples


# =====================================================================================
# Part 16 -- Audio generation: several codebooks at once, and the prompt-strength knob
# =====================================================================================

def delay_pattern(codes, pad=-1):
    """MusicGen's trick for predicting several codebook levels per step: shift level k right
    by k steps. codes: (levels, T) -> (levels, T + levels - 1). At step t the model predicts
    level 0 of frame t, level 1 of frame t - 1, ... so each finer level sees the coarser one."""
    L, T = codes.shape
    # <concept:audio-generation>
    rows = [[pad] * k + codes[k].tolist() + [pad] * (L - 1 - k) for k in range(L)]
    return torch.tensor(rows)                          # (levels, T + levels - 1)
    # </concept:audio-generation>


# =====================================================================================
# Part 17 -- World models: learn "what happens next if I do this", then plan by imagining
# =====================================================================================
# A corridor of 5 cells; actions 0 = left, 1 = right. The world model is a table of
# next-state probabilities COUNTED from a handful of example moves (s, a, s_next).

def count_world_model(moves, n_states, n_actions):
    """moves: [(state, action, next_state)]. Returns P: (S, A, S) with P[s, a] the fraction
    of times each next state followed. Never-seen (s, a) pairs are assumed to stay put."""
    # <concept:world-models>
    counts = torch.zeros(n_states, n_actions, n_states)
    for s, a, s_next in moves:
        counts[s, a, s_next] += 1                              # tally what happened
    # </concept:world-models>
    for s in range(n_states):
        for a in range(n_actions):
            if counts[s, a].sum().item() == 0:
                counts[s, a, s] = 1.0                          # unknown: assume nothing moves
    return counts / counts.sum(dim=-1, keepdim=True)


def imagine(P, start, actions):
    """Roll the model forward without touching the world: a (S,) vector of where we might
    be, pushed through the table once per action."""
    belief = torch.zeros(P.size(0))
    belief[start] = 1.0
    # <concept:world-models>
    for a in actions:
        belief = belief @ P[:, a, :]                           # where we might be next
    # </concept:world-models>
    return belief


def plan(P, start, goal, horizon):
    """Try every action sequence of length `horizon` in imagination; score each by the
    chance of being at the goal at the end; return the best sequence and its score."""
    best, best_score = None, -1.0
    for actions in itertools.product(range(P.size(1)), repeat=horizon):
        score = imagine(P, start, actions)[goal].item()
        if score > best_score + 1e-9:
            best, best_score = list(actions), score
    return best, best_score


def corridor_moves(slip_at=None):
    """Example moves in the 5-cell corridor (walls at both ends). If slip_at is set, one extra
    recorded move from that cell going right failed and stayed put (a slippery floor)."""
    moves = []
    for s in range(5):
        moves.append((s, 0, max(s - 1, 0)))
        moves.append((s, 1, min(s + 1, 4)))
    if slip_at is not None:
        moves.append((slip_at, 1, slip_at))
    return moves


# =====================================================================================
# Part 18 -- Interactive worlds: the next frame from the current frame plus an action
# =====================================================================================
# A "screen" is a row of 5 pixels with one lit (the player). Genie-style models tokenize
# frames, then predict the next frame's tokens from past frames plus the player's action.
# Here a frame's token is simply the lit pixel's position, and the dynamics table is
# counted from recorded gameplay, exactly like the world model above.

def frame_to_token(frame):
    return frame.argmax().item()


def token_to_frame(token, width=5):
    frame = torch.zeros(width)
    frame[token] = 1.0
    return frame


def record_gameplay(width=5):
    """(frame, action, next frame) triples from someone playing the real game."""
    return [(token_to_frame(s, width), a, token_to_frame(s2, width))
            for s, a, s2 in corridor_moves()]


def learn_dynamics(recordings, width=5, n_actions=2):
    """Frames -> tokens, then count transitions: the world model of Part 17 on pixels."""
    return count_world_model([(frame_to_token(f), a, frame_to_token(f2))
                              for f, a, f2 in recordings], width, n_actions)


def play(P, first_frame, actions):
    """Generate the game frame by frame as the player presses keys: nothing but the model."""
    frames = [first_frame]
    # <concept:interactive-worlds>
    for a in actions:                                    # the player's key press
        token = frame_to_token(frames[-1])               # current frame -> token
        next_token = P[token, a].argmax().item()         # predicted next token
        frames.append(token_to_frame(next_token, first_frame.numel()))  # -> pixels
    # </concept:interactive-worlds>
    return torch.stack(frames)


# =====================================================================================
# Part 19 -- Full-duplex speech: listen while talking (Moshi)
# =====================================================================================
# Moshi (Defossez et al. 2024) models a conversation as parallel token streams, one step per
# 80 ms frame: its own text (the "inner monologue"), its own audio tokens, and the user's audio
# tokens, which arrive from the microphone. It reads the user's stream every frame, even while
# it talks, so it can hear an interruption and go quiet. There are no turns to take.
#
# The toy replaces the transformer with a hand-written rule that a real model LEARNS from
# recorded conversations: while the user is quiet, say the next word of the planned reply;
# while the user talks, stay quiet and listen. Tokens: text PAD = "no new word this frame";
# audio SILENCE = a quiet frame; any other user token is speech; word w sounds like audio 10 + w.

FRAME_MS = 80                   # one frame of Moshi's codec (Mimi): 12.5 frames per second
PAD = 0
SILENCE = 0


def duplex_generate(reply, user_audio):
    """reply: the text ids the model means to say (1, 2, ...). user_audio: the user's audio
    tokens, one per frame. Returns (3, T): the model's text, the model's audio and the user's
    audio, one column per 80 ms frame."""
    text, audio, said = [], [], 0
    # <concept:full-duplex-speech>
    for heard in user_audio:                            # one 80 ms frame at a time
        talk = heard == SILENCE and said < len(reply)   # user quiet, words left: speak
        word = reply[said] if talk else PAD             # the text comes first: inner monologue
        text.append(word)
        audio.append(10 + word if talk else SILENCE)    # then the sound of that word
        said += int(talk)
    # </concept:full-duplex-speech>
    return torch.tensor([text, audio, list(user_audio)])   # 3 streams, one column per frame


def turn_based_generate(reply, user_audio, wait=2):
    """The older pipeline, half duplex like a walkie-talkie: after the user has spoken, wait
    until they have been quiet for `wait` frames, then say the whole reply WITHOUT listening,
    even if the user starts talking again. Same streams as duplex_generate."""
    text, audio, said, quiet, spoke, started = [], [], 0, 0, False, False
    for heard in user_audio:
        talk = started and said < len(reply)
        text.append(reply[said] if talk else PAD)
        audio.append(10 + reply[said] if talk else SILENCE)
        said += int(talk)
        spoke = spoke or heard != SILENCE
        quiet = quiet + 1 if heard == SILENCE else 0
        started = started or (spoke and quiet >= wait)     # end of turn detected
    return torch.tensor([text, audio, list(user_audio)])


def talk_over(streams):
    """Frames where the model and the user make sound at the same time."""
    return int(((streams[1] != SILENCE).float() * (streams[2] != SILENCE).float()).sum().item())


def first_word(streams):
    """The frame in which the model starts to speak (None if it never does)."""
    for t, tok in enumerate(streams[1].tolist()):
        if tok != SILENCE:
            return t
    return None


# =====================================================================================

def main():
    torch.manual_seed(0)
    print("== Image patches: a 4 x 4 x 3 image in 2 x 2 patches")
    image = torch.arange(0, 48).float().view(4, 4, 3)
    patches = patchify(image, 2)
    print("  patches:", tuple(patches.shape), " round trip exact:",
          torch.equal(unpatchify(patches, 4, 4, 2), image))

    print("== Autoencoder: 4 pixels -> 2 numbers -> 4 pixels")
    ae = toy_autoencoder()
    img = torch.tensor([[3.0, 3.0, 1.0, 1.0]])
    print("  code:", ae.encode(img).tolist(), " rebuilt:", ae.decode(ae.encode(img)).tolist())
    print("  left-vs-right image error:", ae.reconstruction_error(torch.tensor([[1.0, 0.0, 1.0, 0.0]])))

    print("== Image tokens")
    ids, _ = quantize(torch.tensor([[0.8, 0.3], [0.1, 0.9]]), torch.tensor([[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]]))
    print("  ids:", ids.tolist())

    print("== CLIP")
    imgs = torch.tensor([[1.0, 0.0], [0.0, 1.0]])
    loss, _ = clip_loss(imgs, torch.tensor([[0.8, 0.6], [0.6, 0.8]]), temperature=1.0)
    swapped, _ = clip_loss(imgs, torch.tensor([[0.6, 0.8], [0.8, 0.6]]), temperature=1.0)
    print(f"  loss matched {loss.item():.3f}  vs swapped captions {swapped.item():.3f}")

    print("== Vision-language")
    print("  sequence:", tuple(TinyVLM()(torch.randn(4, 4, 3), torch.tensor([1, 2, 3])).shape))

    print("== Diffusion: exact denoiser on 4 points")
    data = torch.tensor(TOY_DATA)
    samples = diffusion_sample(toy_denoiser(data), 6)
    print("  samples:", [[round(v, 2) for v in row] for row in samples.tolist()])

    print("== Guidance: caption 1 ('bottom'), scales 0, 1, 3")
    labels = TOY_LABELS
    for s in (0.0, 1.0, 3.0):
        out = diffusion_sample(lambda x, sg: guided_denoiser(x, sg, data, labels, 1, s), 6)
        print(f"  scale {s}: bottom row share", (out[:, 1] < 0).float().mean().item())

    print("== Latent diffusion")
    imgs, z = latent_diffusion_sample(toy_images(), ae, 3)
    print("  latents", tuple(z.shape), "images", tuple(imgs.shape))

    print("== DiT block (gates start at 0: identity)")
    blk = DiTBlock(8)
    x = torch.randn(4, 8)
    print("  unchanged:", torch.allclose(blk(x, timestep_embedding(0.5, 8)), x))
    print("  flow matching samples:", [[round(v, 2) for v in r] for r in flow_sample(data, 3).tolist()])

    print("== Video: 4 frames of 4 x 4, boxes of 2 frames x 2 x 2")
    print("  tokens:", tuple(patchify_video(torch.randn(4, 4, 4, 3), 2, 2).shape))

    print("== Spectrogram of a low note then a high note (rows = frames)")
    spec = spectrogram(two_tone(), 16)
    print("  loudest frequency per frame:", spec.argmax(dim=-1).tolist())

    print("== Cross-attention")
    print("  out:", tuple(CrossAttention(8)(torch.randn(3, 8), torch.randn(5, 8)).shape))

    print("== Speech-to-text (random weights: gibberish ids, right shapes)")
    print("  ids:", TinySpeechToText(n_freq=9).transcribe(spec))

    print("== Residual quantization of 0.8")
    ids, approx = residual_quantize(torch.tensor([[0.8]]), toy_codebooks())
    print("  ids per level:", ids.view(-1).tolist(), " approx:", round(approx.item(), 4))

    print("== Text-to-speech")
    table = count_tts_table(toy_tts_examples())
    print("  voice 0:", tts_generate(table, [2, 1, 0], [0]), " voice 1:", tts_generate(table, [2, 1, 0], [3]))

    print("== Delay pattern")
    print("  ", delay_pattern(torch.tensor([[1, 2, 3], [4, 5, 6]])).tolist())

    print("== World model: plan from cell 0 to cell 4")
    P = count_world_model(corridor_moves(slip_at=1), 5, 2)
    print("  P(move right from cell 1):", round(P[1, 1, 2].item(), 3), " plan:", plan(P, 0, 4, 4))

    print("== Interactive world")
    dyn = learn_dynamics(record_gameplay())
    print("  ", [frame_to_token(f) for f in play(dyn, token_to_frame(2), [1, 1, 1, 0])])

    print("== Full duplex: the user interrupts at frames 5-6")
    user = [7, 7, 0, 0, 0, 7, 7, 0, 0, 0]
    duplex, turns = duplex_generate([1, 2, 3, 4, 5], user), turn_based_generate([1, 2, 3, 4, 5], user)
    print("  duplex:", duplex[1].tolist(), " talks over the user:", talk_over(duplex))
    print("  turns: ", turns[1].tolist(), " talks over the user:", talk_over(turns))


if __name__ == "__main__":
    main()
