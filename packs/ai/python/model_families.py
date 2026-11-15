"""
model_families.py -- Phase 10, step 50 "Other model families": three famous model shapes that are
not GPT. Each idea is a few readable lines on hand-sized tensors.

Nothing here is trained at scale and no model is loaded. The only learning is the toy GAN: three
numbers (a one-number generator and a two-number critic) moved by hand-written gradient steps, so
every value can be checked by hand. Every function runs in well under a second under real PyTorch
and under minitorch (the numpy torch used in the app). Regions fenced `# <concept:ID>` ...
`# </concept:ID>` are the slices a concept page shows.

  Part 1  BERT   no causal mask: every token sees the whole text; masked-language modelling picks
                 15% of tokens and splits them 80/10/10 into [MASK] / a random token / unchanged
  Part 2  VAE    the encoder gives a mean and a spread per latent number; z = mu + sigma * eps
                 (the reparameterization trick); the loss adds a KL penalty toward a standard normal
  Part 3  GAN    a generator makes fakes, a discriminator scores real vs fake, and they take turns;
                 the toy generator overshoots the real data and swings back

    python packs/ai/python/model_families.py               # real torch
    python packs/ai/python/model_families.py --minitorch   # the numpy torch used in the app

Shapes: T tokens, N examples, k numbers per latent.
"""

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()

import torch  # noqa: E402


# =====================================================================================
# Part 1 -- BERT: an encoder-only Transformer that reads the whole text at once
# =====================================================================================
# Devlin et al. 2018. The blocks are GPT's, minus the causal mask. Pre-training hides words
# (masked-language modelling, MLM) and, in the original paper, also asks whether sentence B
# really follows sentence A (next-sentence prediction; RoBERTa, 2019, dropped it).

SENTENCE = ["the", "cat", "sat", "on", "the", "mat"]
MLM_RATIO = 0.15                 # share of tokens chosen for prediction
MLM_SPLIT = (0.8, 0.1, 0.1)      # of those: [MASK], a random token, left unchanged


def attention_mask(T, causal=True):
    """(T, T) bool; row i, column j is True when token i may look at token j."""
    # <concept:bert>
    everyone = torch.ones(T, T)
    if causal:                                   # GPT (decoder-only): itself and the past
        return torch.tril(everyone) == 1
    return everyone == 1                         # BERT (encoder-only): the whole text
    # </concept:bert>


def sees(mask):
    """How many tokens each row of an attention mask may look at: a list of T ints."""
    return [int(n) for n in mask.long().sum(dim=-1).tolist()]


def mlm_fate(u):
    """What happens to a token chosen for prediction, given a uniform random number u in [0, 1)."""
    # <concept:bert>
    if u < 0.8:
        return "mask"                            # 80%: replaced by [MASK]
    # </concept:bert>
    if u < 0.9:
        return "random"                          # 10%: replaced by a random token
    return "keep"                                # 10%: left as it is, but still predicted


def mlm_counts(n_tokens, ratio=MLM_RATIO, split=MLM_SPLIT):
    """Expected numbers for a text of n_tokens: chosen, then [MASK] / random / unchanged."""
    chosen = n_tokens * ratio
    return {"chosen": round(chosen), "mask": round(chosen * split[0]),
            "random": round(chosen * split[1]), "keep": round(chosen * split[2])}


def mlm_corrupt(ids, mask_id, vocab_size, ratio=MLM_RATIO):
    """ids: (T,) int64. Returns (inputs, chosen): chosen is (T,) bool, True = the model must
    predict the original token there; inputs has each chosen token masked, swapped or kept."""
    chosen = torch.rand(len(ids)) < ratio
    inputs = []
    for tok, pick in zip(ids.tolist(), chosen.tolist()):
        fate = mlm_fate(torch.rand(1).item()) if pick else "keep"
        if fate == "mask":
            tok = mask_id
        elif fate == "random":
            tok = min(int(torch.rand(1).item() * vocab_size), vocab_size - 1)
        inputs.append(tok)
    return torch.tensor(inputs, dtype=torch.long), chosen


# =====================================================================================
# Part 2 -- VAE: an autoencoder whose latent is a small cloud, not a point
# =====================================================================================
# Kingma & Welling 2013. The encoder outputs a mean mu and a spread sigma for each latent number;
# z is drawn from that bell curve and decoded. Drawing z as mu + sigma * eps, with the randomness
# eps drawn separately, keeps z a plain sum, so gradients reach mu and sigma (reparameterization).
# The KL penalty pulls every cloud toward the standard normal (mean 0, spread 1), so the whole
# latent space is filled and any draw from torch.randn decodes to something sensible.

def sample_latent(mu, sigma, eps):
    """mu, sigma, eps: (N, k). One latent draw per example: mu + sigma * eps."""
    # <concept:vae>
    return mu + sigma * eps                      # eps ~ randn: gradients still reach mu, sigma
    # </concept:vae>


def kl_to_standard_normal(mu, sigma):
    """KL divergence from the bell curve (mu, sigma) to the standard normal, summed over the last
    dimension. 0 exactly when mu = 0 and sigma = 1."""
    # <concept:vae>
    per_number = 0.5 * (mu ** 2 + sigma ** 2 - 1 - 2 * torch.log(sigma))
    return per_number.sum(dim=-1)                # one penalty per example
    # </concept:vae>


def vae_loss(x, x_hat, mu, sigma):
    """Mean over the batch of (squared rebuild error + KL penalty). x, x_hat: (N, D); mu, sigma: (N, k)."""
    rebuild = ((x_hat - x) ** 2).sum(dim=-1)
    return (rebuild + kl_to_standard_normal(mu, sigma)).mean()


def kl_curve(sigmas, mu=0.0):
    """The KL penalty of one latent number with mean mu, for each spread in `sigmas` (floats)."""
    s = torch.tensor([float(v) for v in sigmas])
    return kl_to_standard_normal(torch.full((len(s), 1), float(mu)), s.view(-1, 1)).tolist()


# =====================================================================================
# Part 3 -- GAN: a generator and a discriminator trained against each other
# =====================================================================================
# Goodfellow et al. 2014. The discriminator is a yes/no classifier: P(real). Its loss is
# cross-entropy with label 1 for real data and 0 for fakes. The generator's loss is the
# cross-entropy of its fakes with label 1: it improves when the discriminator is fooled.
# The toy is 1-D: real data is the number 3, the generator outputs one learnable number b
# (it ignores its noise), and the discriminator is sigmoid(w * x + c).

def discriminator(x, w, c):
    """P(real) for each number in x."""
    return torch.sigmoid(w * x + c)


def d_loss(d_real, d_fake):
    """The discriminator's loss: call real things real (1) and fakes fake (0)."""
    # <concept:gan>
    return -(torch.log(d_real) + torch.log(1 - d_fake)).mean()
    # </concept:gan>


def g_loss(d_fake):
    """The generator's loss: it wants its fakes called real."""
    # <concept:gan>
    return -torch.log(d_fake).mean()             # small when the critic is fooled
    # </concept:gan>


def toy_gan(steps=200, lr=0.2, b=0.0, w=0.0, c=0.0, real=3.0):
    """Alternate one discriminator step and one generator step, by plain gradient descent on
    three numbers. Returns [(b, w, c)] for steps 0..steps: b is the generator's fake."""
    history = [(b, w, c)]
    for _ in range(steps):
        wc = torch.tensor([w, c], requires_grad=True)
        loss = d_loss(discriminator(torch.tensor([real]), wc[0], wc[1]),
                      discriminator(torch.tensor([b]), wc[0], wc[1]))
        loss.backward()
        w, c = w - lr * wc.grad[0].item(), c - lr * wc.grad[1].item()    # the critic's turn
        fake = torch.tensor([b], requires_grad=True)
        g_loss(discriminator(fake, w, c)).backward()
        b = b - lr * fake.grad[0].item()                                 # the generator's turn
        history.append((b, w, c))
    return history


def main():
    print("GPT sees:", sees(attention_mask(6)), " BERT sees:", sees(attention_mask(6, causal=False)))
    print("1,000 tokens under MLM:", mlm_counts(1000))
    print("KL for mu=1, sigma=0.5:", round(kl_to_standard_normal(torch.tensor([1.0]), torch.tensor([0.5])).item(), 3))
    print("toy GAN fake every 40 steps:", [round(h[0], 2) for h in toy_gan()[::40]])


if __name__ == "__main__":
    main()
