"""
frontier.py -- Phase 7, "Where architectures are heading": four ideas shaping models after the
GPT-2-style transformer, each as a few readable lines on hand-sized numbers.

Nothing here is trained and no model is loaded. Every number can be checked on paper. Regions
fenced `# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

  Part 1  State-space models     one fixed-size state, updated every token; Mamba's "selective"
                                 twist lets each token pick how much to forget and to write
  Part 2  FlashAttention         exact attention computed one tile of keys at a time with a
                                 running max and a running sum (online softmax), so the full
                                 T x T score matrix is never stored
  Part 3  Diffusion language     start from all [MASK]; each step, guess every masked position
          models                 and keep the most confident guesses; context counts from both
                                 sides (a hand-made predictor stands in for the network)
  Part 4  Test-time compute      more samples per question: majority vote and best-of-N with a
                                 perfect or a noisy checker, computed exactly; weighted best-of-N
                                 (add up the checker's scores of identical answers)

    python packs/ai/python/frontier.py               # real torch
    python packs/ai/python/frontier.py --minitorch   # the numpy torch used in the app

Shapes: T sequence length, d vector size, Tq number of queries.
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


# =====================================================================================
# Part 1 -- State-space models: a fixed-size memory (Mamba)
# =====================================================================================
# Like linear attention with a decay, an SSM (state-space model) carries one state and updates
# it every token: state = decay * state + write * input. Mamba (Gu & Dao 2023) makes the step
# size delta depend on the current token ("selective"): decay = exp(-delta), write = 1 - decay.
#   delta = 0  -> decay 1, write 0: keep the memory, ignore this token
#   delta big  -> decay ~0, write ~1: forget, store this token
# x: (T,) or (T, d) inputs; delta: same shape (or broadcastable), one step size per token.

def step_sizes(tokens, w, b):
    """Mamba's delta, computed from each token: a linear layer, then softplus
    (log(1 + e^z), a smooth function that keeps delta positive). tokens: (T, f), w: (f,)."""
    # <concept:state-space-models>
    return torch.log(1 + torch.exp(tokens @ w + b))      # (T,) one step size per token
    # </concept:state-space-models>


def selective_scan(x, delta):
    """Run the state through the sequence. Returns the state after every token, (T,) or (T, d).
    The state never grows: its size is one input's size, however long the sequence."""
    h, states = 0 * x[0], []                              # the whole memory, all zeros
    # <concept:state-space-models>
    for t in range(x.size(0)):
        decay = torch.exp(-delta[t])                      # this token picks its own decay
        h = decay * h + (1 - decay) * x[t]                # keep part of the old, write the new
        states.append(h)
    # </concept:state-space-models>
    return torch.stack(states)


def fixed_scan(x, decay):
    """The same update with ONE decay for every token (an older, non-selective SSM, or linear
    attention's decay): it can't choose what to keep, so everything fades at the same rate."""
    delta = torch.full(tuple(x.shape), -math.log(decay))
    return selective_scan(x, delta)


def code_example():
    """Remember a code: token 1 carries the value 7 and is marked important; three fillers carry
    0 and are not. Columns: [value, important]."""
    return torch.tensor([[7.0, 1.0], [0.0, 0.0], [0.0, 0.0], [0.0, 0.0]])


def code_weights():
    """Hand-picked step-size weights: delta = softplus(24 * important - 12). Important tokens get
    delta ~12 (decay ~0.000006: overwrite), fillers delta ~0.000006 (decay ~0.999994: keep)."""
    return torch.tensor([0.0, 24.0]), -12.0


def memory_numbers(T, d):
    """(numbers a KV cache holds after T tokens, numbers an SSM state holds) for vector size d:
    the cache stores a key and a value per token; the state is one fixed block."""
    return 2 * T * d, d


# =====================================================================================
# Part 2 -- FlashAttention: exact attention in fast memory
# =====================================================================================
# Ordinary attention writes the whole (Tq, T) score matrix to the GPU's big, slow memory (HBM)
# and reads it back for softmax and for the weighted sum. FlashAttention (Dao et al. 2022)
# loads a tile of keys at a time into small, fast memory (SRAM) and keeps, per query, a
# running max m, a running softmax sum and a running weighted sum of values. When a new tile
# raises the max, the old totals are multiplied by exp(old max - new max): the same rescale
# softmax's "subtract the max" trick does, applied late. The answer is exact, not approximate.

def attention(q, k, v):
    """Ordinary scaled dot-product attention: builds all (Tq, T) scores at once."""
    scores = q @ k.T / k.size(1) ** 0.5                   # (Tq, T): the matrix Flash avoids
    return torch.softmax(scores, dim=-1) @ v


def flash_attention(q, k, v, tile=2):
    """Same output as attention(q, k, v). Queries are split into tiles too, as real kernels do,
    so only a (tile, tile) block of scores exists at any moment."""
    return torch.cat([flash_rows(q[i:i + tile], k, v, tile) for i in range(0, q.size(0), tile)], dim=0)


def flash_rows(q, k, v, tile=2):
    """Attention for a few queries, one tile of keys at a time. Per query it keeps 2 numbers
    (the running max m and the running sum) plus the running output row."""
    d = k.size(1)
    m = torch.full((q.size(0), 1), float("-inf"))          # running max score, per query
    total = torch.zeros(q.size(0), 1)                      # running sum of exp(score - m)
    acc = torch.zeros(q.size(0), v.size(1))                # running weighted sum of values
    for j in range(0, k.size(0), tile):
        # <concept:flash-attention>
        s = q @ k[j:j + tile].T / d ** 0.5                 # (Tq, tile): this tile's scores only
        new_m = torch.maximum(m, s.max(dim=-1, keepdim=True).values)
        fix = torch.exp(m - new_m)                         # shrink the old totals to the new max
        p = torch.exp(s - new_m)
        total = total * fix + p.sum(dim=-1, keepdim=True)  # running softmax sum
        acc, m = acc * fix + p @ v[j:j + tile], new_m      # running weighted sum of values
        # </concept:flash-attention>
    return acc / total


def running_example_scores():
    """The running example as 1-number keys for a query q = [1] (so each score is the key):
    moon 0.1 and rug 1 in the first tile, mat 2 in the second. Values = one-hot rows, so the
    attention output IS the softmax weights: mat 0.66, rug 0.24, moon 0.10."""
    q = torch.tensor([[1.0]])
    k = torch.tensor([[0.1], [1.0], [2.0]])                # moon, rug, mat
    v = torch.tensor([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]])
    return q, k, v


def scores_stored(T, tile, method):
    """Largest block of scores held at once for T queries and T keys: all T * T for ordinary
    attention (kept in slow memory), one tile * tile block for FlashAttention (in fast memory)."""
    return T * T if method == "standard" else tile * tile


# =====================================================================================
# Part 3 -- Diffusion language models: text by un-masking
# =====================================================================================
# A masked diffusion model (LLaDA, Nie et al. 2025) starts from a fixed-length row of [MASK]
# tokens. Each step a bidirectional model guesses every masked position with a confidence;
# the most confident guesses are kept and the rest stay masked for the next step. Here a
# hand-made predictor stands in for the network: each position's confidence is a base value
# plus a boost for every known neighbour, on EITHER side.

def unmask_example():
    """Question: "Where did the cat sit?" A 5-token answer, with the hand-made predictor's
    confidence in each word when nothing else is known yet."""
    words = ["it", "sat", "on", "the", "mat"]
    base = torch.tensor([0.6, 0.5, 0.3, 0.2, 0.4])
    return words, base


def confidences(known, base, boost=0.2):
    """known: (T,) 1.0 where the word is un-masked, else 0.0. Masked positions get base + boost
    per known neighbour; known positions are pushed far down so they are never picked again."""
    # <concept:diffusion-language-models>
    left = torch.cat([torch.zeros(1), known[:-1]])         # 1 if the word to the left is known
    right = torch.cat([known[1:], torch.zeros(1)])         # 1 if the word to the right is known
    return base + boost * (left + right) - 10 * known      # context from both sides raises it
    # </concept:diffusion-language-models>


def unmask(base, per_step=2, boost=0.2):
    """Un-mask `per_step` positions per step, most confident first, until none are masked.
    Returns one (positions un-masked, confidences of the still-masked positions) per step."""
    known, steps = torch.zeros(base.size(0)), []
    while known.sum().item() < base.size(0):
        conf = confidences(known, base, boost)
        n = min(per_step, base.size(0) - int(known.sum().item()))
        # <concept:diffusion-language-models>
        pick = torch.topk(conf, n).indices                 # the n most confident masked positions
        known[pick] = 1.0                                  # keep them; the rest stay [MASK]
        # </concept:diffusion-language-models>
        seen = [round(c, 2) if c > -5 else 0.0 for c in conf.tolist()]
        steps.append((sorted(pick.tolist()), seen))
    return steps


def show_steps(words, steps):
    """The answer after each step, with [MASK] where a word is still hidden."""
    known, rows = set(), []
    for picked, _ in steps:
        known.update(picked)
        rows.append(" ".join(w if i in known else "[MASK]" for i, w in enumerate(words)))
    return rows


# =====================================================================================
# Part 4 -- Test-time compute: thinking longer to answer better
# =====================================================================================
# Sample n answers to one yes/no-style question, each right with probability p, independently.
# Majority vote is right when more than half are right (a tie counts as half right).
# Best-of-N asks a checker (a verifier or reward model) which answers pass and picks one of the
# passing answers at random (any answer if none pass). A perfect checker passes exactly the
# right ones, so best-of-N fails only if all n are wrong: 1 - (1 - p) ** n.

def majority_vote_accuracy(p, n):
    """Chance the majority of n independent answers is right (exact, from the binomial)."""
    # <concept:test-time-compute>
    right = lambda j: math.comb(n, j) * p ** j * (1 - p) ** (n - j)   # exactly j of n right
    win = sum(right(j) for j in range(n // 2 + 1, n + 1))              # more than half right
    tie = right(n // 2) if n % 2 == 0 else 0.0                         # even n: a coin flip
    return win + tie / 2
    # </concept:test-time-compute>


def best_of_n_accuracy(p, n, pass_right=1.0, pass_wrong=0.0):
    """Chance best-of-n picks a right answer, when the checker passes each right answer with
    probability pass_right and each wrong one with pass_wrong (exact: sums over how many
    answers are right and how many of each kind pass)."""
    b = lambda n_, j, q: math.comb(n_, j) * q ** j * (1 - q) ** (n_ - j)
    total = 0.0
    for k in range(n + 1):                                 # k right answers among n
        for a in range(k + 1):                             # a right answers pass the checker
            for w in range(n - k + 1):                     # w wrong answers pass the checker
                pick = a / (a + w) if a + w else k / n     # none pass: pick any answer
                total += b(n, k, p) * b(k, a, pass_right) * b(n - k, w, pass_wrong) * pick
    return total


def perfect_checker_accuracy(p, n):
    """Best-of-n with a perfect checker: wrong only when all n answers are wrong."""
    # <concept:test-time-compute>
    return 1 - (1 - p) ** n
    # </concept:test-time-compute>


def checker_ceiling(p, pass_right, pass_wrong):
    """Where a noisy checker levels off as n grows: the share of PASSING answers that are right.
    More samples can't beat it; only a better checker (or model) can."""
    return p * pass_right / (p * pass_right + (1 - p) * pass_wrong)


def weighted_best_of_n(answers, scores):
    """Weighted best-of-N: add up the checker's scores of identical answers and return the answer
    with the biggest total. All scores equal is a majority vote; one answer each is plain best-of-N."""
    totals = {}
    for answer, score in zip(answers, scores):
        totals[answer] = totals.get(answer, 0.0) + score
    return max(totals, key=totals.get)


def simulate_vote(p, n, trials=2000):
    """Monte Carlo check of majority_vote_accuracy (odd n): draw trials x n answers, each right
    with chance p, and count how often more than half are right."""
    right = (torch.rand(trials, n) < p).float().sum(dim=-1)
    return (right > n / 2).float().mean().item()


# =====================================================================================
# Demo
# =====================================================================================

def main():
    torch.manual_seed(0)
    print("== State-space model: remember the 7")
    tokens = code_example()
    w, b = code_weights()
    print("  selective:", [round(v, 2) for v in selective_scan(tokens[:, 0], step_sizes(tokens, w, b)).tolist()])
    print("  fixed 0.5:", [round(v, 2) for v in fixed_scan(tokens[:, 0], 0.5).tolist()])
    print("  numbers held after 1000 tokens (d = 64): KV cache %d, state %d" % memory_numbers(1000, 64))

    print("== FlashAttention: tile by tile, same answer")
    q, k, v = running_example_scores()
    print("  weights (flash):", [round(x, 2) for x in flash_attention(q, k, v, tile=2)[0].tolist()])
    q, k, v = torch.randn(8, 4), torch.randn(8, 4), torch.randn(8, 4)
    print("  same as ordinary attention:", torch.allclose(attention(q, k, v), flash_attention(q, k, v, 3), atol=1e-5))

    print("== Diffusion language model: un-masking")
    words, base = unmask_example()
    for row in show_steps(words, unmask(base)):
        print("  ", row)

    print("== Test-time compute")
    for n in (1, 3, 5, 9, 25):
        print(f"  n={n:2d}: vote {majority_vote_accuracy(0.6, n):.3f}, perfect checker "
              f"{perfect_checker_accuracy(0.6, n):.3f}, noisy checker {best_of_n_accuracy(0.6, n, 0.9, 0.2):.3f}")
    print("  noisy checker ceiling:", round(checker_ceiling(0.6, 0.9, 0.2), 3))


if __name__ == "__main__":
    main()
