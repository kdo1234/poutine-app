"""
before_transformers.py -- Phase 10, step 49 "Before transformers": the ideas the GPT path skipped
over, each as a few readable lines on hand-sized tensors.

Nothing here is trained and no model is loaded: every weight is set by hand so each number can be
checked with a calculator. Every function runs in well under a second under real PyTorch and under
minitorch (the numpy torch used in the app). Regions fenced `# <concept:ID>` ... `# </concept:ID>`
are the slices a concept page shows.

  Part 1  Entropy     entropy, cross-entropy, KL divergence and perplexity on "the cat sat on the"
  Part 2  word2vec    skip-gram pairs, the negative-sampling score, the analogy (inputs excluded)
  Part 3  CNN         a 2-D convolution by hand: channels, stride, max pooling, receptive field
  Part 4  RNN / LSTM  one tanh step per token, the gradient through time, an LSTM step with gates

    python packs/ai/python/before_transformers.py               # real torch
    python packs/ai/python/before_transformers.py --minitorch   # the numpy torch used in the app

Shapes: H height, W width, k kernel (filter) size, C input channels, O output channels,
T tokens, D numbers per vector.
"""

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


def _t(x):
    """A list (or nested list) of numbers -> a float tensor; a tensor passes through."""
    return torch.tensor(x, dtype=torch.float32) if isinstance(x, (list, tuple)) else x


# =====================================================================================
# Part 1 -- Entropy, cross-entropy, KL divergence, perplexity (natural log: nats)
# =====================================================================================

WORDS = ["mat", "rug", "moon"]
MODEL_GUESS = [0.66, 0.24, 0.10]     # the model's next-word probabilities after "the cat sat on the"
PEOPLE = [0.5, 0.5, 0.0]             # suppose people really write "mat" half the time, "rug" half


# <concept:entropy>
def entropy(p):
    """H(p) = -sum p log p: the average surprise when outcomes really come from p (0 log 0 = 0)."""
    p = _t(p)
    return -(p * p.clamp(min=1e-12).log()).sum()
# </concept:entropy>


def cross_entropy(p, q):
    """The average surprise when outcomes come from p but you expected q (the training loss)."""
    p, q = _t(p), _t(q)
    return -(p * q.clamp(min=1e-12).log()).sum()


# <concept:entropy>
def kl(p, q):
    """KL(p, q) = cross-entropy - entropy: the extra surprise from expecting q. Never below 0."""
    return cross_entropy(p, q) - entropy(p)
# </concept:entropy>


def perplexity(loss):
    """e ** loss: the model is as unsure as a fair pick among this many words."""
    # <concept:entropy>
    return math.exp(float(loss))
    # </concept:entropy>


def bits(nats):
    """Nats (natural log) -> bits (log base 2): divide by log 2."""
    return float(nats) / math.log(2)


# =====================================================================================
# Part 2 -- word2vec: skip-gram with negative sampling (Mikolov et al. 2013)
# =====================================================================================

SENTENCE = "the cat sat on the mat".split()


def skipgram_pairs(words, window=1):
    """Every (centre, neighbour) pair within `window` words: skip-gram's training examples."""
    pairs = []
    for i, w in enumerate(words):
        for j in range(max(0, i - window), min(len(words), i + window + 1)):
            if j != i:
                pairs.append((w, words[j]))
    return pairs


# <concept:word2vec>
def neighbour_prob(centre, other):
    """sigmoid(centre . other): how likely `other` is a real neighbour of `centre`."""
    return torch.sigmoid((_t(centre) * _t(other)).sum())
# </concept:word2vec>


def sgns_loss(centre, context, negatives):
    """Negative sampling: push the real neighbour's probability to 1, the random words' to 0."""
    centre, context, negatives = _t(centre), _t(context), _t(negatives)
    # <concept:word2vec>
    real = torch.sigmoid((centre * context).sum()).log()
    fake = torch.sigmoid(-(negatives @ centre)).log().sum()
    return -(real + fake)
    # </concept:word2vec>


# Hand-made 2-number vectors (not trained): x ~ "royal", y ~ "male minus female", roughly.
TOY_VECTORS = {
    "king": [1.0, 0.4], "queen": [0.8, -0.5], "man": [0.3, 0.5], "woman": [0.35, -0.15],
    "cat": [-0.2, 0.9], "mat": [-0.9, -0.2],
}


def _cosine(a, b):
    """The dot product of the two vectors after scaling each to length 1: direction only."""
    return ((a * b).sum() / ((a * a).sum().sqrt() * (b * b).sum().sqrt())).item()


def analogy(vectors, a, b, c, exclude=True):
    """a is to b as c is to ?: the word pointing most nearly along b - a + c.
    The papers exclude a, b and c from the answers (exclude=True); without that, an input often wins."""
    vecs = {w: _t(v) for w, v in vectors.items()}
    target = vecs[b] - vecs[a] + vecs[c]
    scores = {w: _cosine(v, target) for w, v in vecs.items() if not (exclude and w in (a, b, c))}
    return max(scores, key=scores.get), scores


# =====================================================================================
# Part 3 -- Convolutional networks: one small filter slid over the whole image
# =====================================================================================

EDGE_IMAGE = [[0.0, 0.0, 1.0, 1.0]] * 4          # dark left half, bright right half
EDGE_KERNEL = [[-1.0, 1.0], [-1.0, 1.0]]         # "brighter on the right than on the left?"


# <concept:cnn>
def conv2d(image, kernel, stride=1):
    """(H, W) image, (k, k) kernel -> ((H - k) // stride + 1, (W - k) // stride + 1).
    Each output number is a dot product: the kernel times the square under it, summed."""
    image, kernel = _t(image), _t(kernel)
    k = kernel.size(0)
    return torch.stack([torch.stack([(image[i:i + k, j:j + k] * kernel).sum()
                                     for j in range(0, image.size(1) - k + 1, stride)])
                        for i in range(0, image.size(0) - k + 1, stride)])
# </concept:cnn>


def conv_layer(image, kernels, stride=1):
    """(C, H, W) image, (O, C, k, k) kernels -> (O, H', W'): each output channel adds up one
    filter per input channel. The same O * C * k * k weights are used at every position."""
    image, kernels = _t(image), _t(kernels)
    return torch.stack([sum(conv2d(image[c], kern[c], stride) for c in range(image.size(0)))
                        for kern in kernels])


def max_pool(x, size=2):
    """Keep the biggest number in each size x size square (stride = size): a smaller map."""
    x = _t(x)
    return torch.stack([torch.stack([x[i:i + size, j:j + size].max()
                                     for j in range(0, x.size(1) - size + 1, size)])
                        for i in range(0, x.size(0) - size + 1, size)])


def receptive_field(layers, k=3):
    """How many pixels wide one output sees after `layers` stacked k x k convolutions (stride 1)."""
    return 1 + layers * (k - 1)


def conv_weights(c_in, c_out, k):
    """Weights in one convolution layer (no bias): one k x k filter per (input, output) channel pair."""
    return c_out * c_in * k * k


# =====================================================================================
# Part 4 -- RNNs and LSTMs: one fixed-size memory, updated one token at a time
# =====================================================================================

# <concept:rnn-lstm>
def rnn_step(h, x, W, U, b):
    """h_t = tanh(W h_{t-1} + U x_t + b): the new memory from the old memory and one token."""
    return torch.tanh(W @ h + U @ x + b)
# </concept:rnn-lstm>


def run_rnn(xs, W, U, b, h):
    """Read the tokens in order. Step t needs step t - 1's answer, so no two steps run at once."""
    states = []
    # <concept:rnn-lstm>
    for x in xs:
        h = rnn_step(h, x, W, U, b)
        states.append(h)
    return torch.stack(states)
    # </concept:rnn-lstm>


def scalar_rnn(xs, w=0.5, u=1.0):
    """The one-number RNN of the page: h = tanh(w * h + u * x), starting from h = 0."""
    h, hs = 0.0, []
    for x in xs:
        h = math.tanh(w * h + u * x)
        hs.append(h)
    return hs


def memory_gradient(hs, w=0.5):
    """How much h at the last step changes per unit change of h at the first step:
    the product of w * (1 - h_t ** 2) over the steps in between (the chain rule through time)."""
    g = 1.0
    for h in hs[1:]:
        g *= w * (1 - h * h)
    return g


def lstm_step(h, c, x, p):
    """One LSTM step. `p` holds (W, U, b) for each gate: f forget, i input, o output, and g the
    candidate. The cell c is updated by a sum, keep some old plus add some new: no squash in the way."""
    def z(name):
        W, U, b = p[name]
        return W @ h + U @ x + b
    f, i, o = torch.sigmoid(z("f")), torch.sigmoid(z("i")), torch.sigmoid(z("o"))
    g = torch.tanh(z("g"))
    c = f * c + i * g
    return o * torch.tanh(c), c


def remember_first_params():
    """Hand-set one-number LSTM gates: the forget gate stays open (sigmoid(6) ~ 0.998), the input
    gate opens only for a 1 (sigmoid(8x - 4)), and the candidate is tanh(2x)."""
    one = lambda v: torch.tensor([[float(v)]])
    vec = lambda v: torch.tensor([float(v)])
    return {"f": (one(0), one(0), vec(6)), "i": (one(0), one(8), vec(-4)),
            "o": (one(0), one(0), vec(4)), "g": (one(0), one(2), vec(0))}


def run_lstm(xs, p):
    """Read one-number tokens with a one-number LSTM; return every cell value."""
    h, c, cells = torch.zeros(1), torch.zeros(1), []
    for x in xs:
        h, c = lstm_step(h, c, torch.tensor([float(x)]), p)
        cells.append(c.item())
    return cells


if __name__ == "__main__":
    print("entropy of the model's guess:", round(entropy(MODEL_GUESS).item(), 3), "nats")
    ce = cross_entropy(PEOPLE, MODEL_GUESS).item()
    print("cross-entropy", round(ce, 3), "= entropy", round(entropy(PEOPLE).item(), 3),
          "+ KL", round(kl(PEOPLE, MODEL_GUESS).item(), 3), "; perplexity", round(perplexity(ce), 2))
    print("skip-gram pairs:", skipgram_pairs(SENTENCE)[:4])
    print("king - man + woman:", analogy(TOY_VECTORS, "man", "king", "woman")[0],
          "(inputs allowed:", analogy(TOY_VECTORS, "man", "king", "woman", exclude=False)[0] + ")")
    print("edge filter:", conv2d(EDGE_IMAGE, EDGE_KERNEL).tolist())
    print("RNN memory of a 1:", [round(h, 3) for h in scalar_rnn([1, 0, 0, 0])])
    print("LSTM cell:", [round(c, 3) for c in run_lstm([1, 0, 0, 0], remember_first_params())])
