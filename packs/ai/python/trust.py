"""
trust.py -- Phase 10, step 54 "Safety and trust": three ideas about trusting a trained model,
on hand-sized toys.

Nothing here is trained and no model is loaded. The code is plain Python (the `random` module
with fixed seeds, `math`), so it behaves the same under real torch and under minitorch. Regions
fenced `# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

  Part 1  The alignment problem    a corridor game where the coin was always at the right end in
                                   training: "go right" and "get the coin" score the same there,
                                   and only new levels tell them apart (goal misgeneralization,
                                   after Langosco et al. 2022's CoinRun experiment)
  Part 2  Differential privacy     one DP-SGD step (Abadi et al. 2016): clip each example's
                                   gradient to length C, add up, add Gaussian noise of size
                                   sigma * C, divide by the batch size
  Part 3  Watermarking             the green-list watermark (Kirchenbauer et al. 2023): the
                                   previous token seeds a split of the vocabulary into green and
                                   red, green logits get + delta, and a detector counts green
                                   tokens and turns the count into a z-score

    python packs/ai/python/trust.py
"""

import math
import random


# =====================================================================================
# Part 1 -- The alignment problem: a goal that fit training, and the goal we meant
# =====================================================================================
# A corridor of 7 cells, 0 to 6. The agent starts in the middle (cell 3) and may take up to 6
# moves. The reward we wrote: 1 if it steps on the coin, else 0. In every training level the
# coin sits at the right end, cell 6, so two goals earn full reward there:
#   "go right"        -- ignores the coin; walks to the right wall
#   "get the coin"    -- walks toward wherever the coin is
# Training cannot tell them apart. Langosco et al. (2022) saw a trained agent do the first: in
# CoinRun, with the coin moved, it still ran to the end of the level and skipped the coin.

CELLS, START, MAX_MOVES = 7, 3, 6


def go_right(pos, coin):
    """A policy: always step right (the coin's position is ignored)."""
    return +1


def go_to_coin(pos, coin):
    """A policy: step toward the coin."""
    return 1 if coin > pos else -1


POLICIES = {"go right": go_right, "get the coin": go_to_coin}


def play(policy, coin, cells=CELLS, start=START, max_moves=MAX_MOVES):
    """Reward for one level: 1 if the agent steps on the coin within max_moves, else 0."""
    # <concept:alignment-problem>
    pos = start
    for _ in range(max_moves):
        pos = min(max(pos + policy(pos, coin), 0), cells - 1)   # walls at both ends
        if pos == coin:
            return 1                                            # the reward we wrote
    return 0
    # </concept:alignment-problem>


def train_levels():
    """Training: the coin is always at the right end."""
    return [6, 6, 6]


def test_levels():
    """New levels: the coin anywhere except the start cell."""
    return [0, 1, 2, 4, 5, 6]


def average_reward(policy, coins):
    return sum(play(policy, c) for c in coins) / len(coins)


def fits_training(coins=None):
    """{goal: average reward on the training levels}; every goal that scores 1.0 fits."""
    coins = train_levels() if coins is None else coins
    return {name: average_reward(p, coins) for name, p in POLICIES.items()}


def scoreboard():
    """[(goal, training reward, new-level reward)]: the page's table."""
    return [(name, average_reward(p, train_levels()), average_reward(p, test_levels()))
            for name, p in POLICIES.items()]


def outcome_grid():
    """Rows: goals; columns: training levels then new levels; 1 = got the coin."""
    return [[play(p, c) for c in train_levels() + test_levels()] for p in POLICIES.values()]


# =====================================================================================
# Part 2 -- Differential privacy: one DP-SGD step
# =====================================================================================
# The guarantee, in words: the trained model's distribution barely changes whether or not any
# one person's example was in the data. DP-SGD gets it in three moves per step:
#   1. clip each example's gradient to length at most C, so no one person can push more than C;
#   2. add Gaussian noise with standard deviation sigma * C to the summed gradient, hiding
#      whether any one clipped gradient is there;
#   3. divide by the batch size, as usual, and take the step.
# A privacy accountant adds up how much each step leaks into one budget, epsilon.

def length(v):
    return math.sqrt(sum(x * x for x in v))


def clip(g, C):
    """Scale g down to length C if it is longer; shorter gradients pass unchanged."""
    n = length(g)
    return list(g) if n <= C else [x * C / n for x in g]


def add(vectors, dim=2):
    total = [0.0] * dim
    for v in vectors:
        total = [a + b for a, b in zip(total, v)]
    return total


def dp_sgd_gradient(grads, C, sigma, rng):
    """The noisy average gradient DP-SGD steps with. `rng` is a random.Random."""
    # <concept:differential-privacy>
    clipped = [clip(g, C) for g in grads]                      # 1. nobody pushes harder than C
    total = add(clipped, len(grads[0]))
    noisy = [t + rng.gauss(0.0, sigma * C) for t in total]     # 2. noise hides any one person
    return [x / len(grads) for x in noisy]                     # 3. the usual batch average
    # </concept:differential-privacy>


def toy_grads():
    """Four people's gradients; the last is an outlier, ten times the others' length."""
    return [[0.3, 0.4], [0.0, 1.0], [0.6, 0.0], [3.0, 4.0]]


def one_person_push(grads, i, C=None):
    """How far removing person i moves the summed gradient (after clipping, if C is given)."""
    g = grads if C is None else [clip(x, C) for x in grads]
    others = add([x for j, x in enumerate(g) if j != i], len(g[0]))
    return length([a - b for a, b in zip(add(g, len(g[0])), others)])


def noise_vs_signal(sigmas, grads=None, C=1.0, trials=200, seed=0):
    """[(sigma, average error of the noisy gradient vs the clipped average)]: the privacy /
    accuracy trade-off. More noise: more privacy, a less accurate step."""
    grads = toy_grads() if grads is None else grads
    exact = [x / len(grads) for x in add([clip(g, C) for g in grads])]
    out = []
    for s in sigmas:
        rng = random.Random(seed)
        errs = [length([a - b for a, b in zip(dp_sgd_gradient(grads, C, s, rng), exact)]) for _ in range(trials)]
        out.append((s, round(sum(errs) / trials, 3)))
    return out


def memorized_rate(copies, threshold=3):
    """A cartoon of Carlini et al. 2021: text seen at least `threshold` times gets recited.
    Returns the share of training snippets a plain model would recite word for word."""
    return sum(1 for c in copies if c >= threshold) / len(copies)


# =====================================================================================
# Part 3 -- Watermarking: green lists and a z-score
# =====================================================================================
# A toy vocabulary of 10 words. For each position, the previous token (and a secret key) seed a
# random split: a share gamma of the vocabulary is "green", the rest "red". The watermarked
# sampler adds delta to every green logit before softmax, so green words win more often. The
# detector needs only the key and the text: it recounts the green tokens and asks how surprising
# that count is if the text were written without the watermark (then each token is green with
# chance gamma): z = (green - gamma * T) / sqrt(T * gamma * (1 - gamma)).

VOCAB = ["the", "cat", "sat", "on", "mat", "a", "dog", "ran", "to", "rug"]
KEY = 42


def green_list(prev_id, vocab_size=len(VOCAB), gamma=0.5, key=KEY):
    """The green token ids after token prev_id: a seeded random sample of gamma * vocab_size."""
    rng = random.Random(key * 100003 + prev_id)        # the "hash" of the previous token
    return set(rng.sample(range(vocab_size), int(gamma * vocab_size)))


def toy_logits(prev_id, vocab_size=len(VOCAB)):
    """A stand-in language model: fixed logits for the next token, seeded by the previous one."""
    rng = random.Random(7 * prev_id + 1)
    return [rng.gauss(0.0, 1.0) for _ in range(vocab_size)]


def softmax(xs):
    m = max(xs)
    es = [math.exp(x - m) for x in xs]
    s = sum(es)
    return [e / s for e in es]


def watermarked_probs(prev_id, delta, gamma=0.5, key=KEY):
    """Next-token probabilities with + delta on the green logits."""
    # <concept:watermarking>
    green = green_list(prev_id, len(VOCAB), gamma, key)
    logits = [z + (delta if i in green else 0.0) for i, z in enumerate(toy_logits(prev_id))]
    return softmax(logits)                             # then sample as usual
    # </concept:watermarking>


def sample(probs, rng):
    r, acc = rng.random(), 0.0
    for i, p in enumerate(probs):
        acc += p
        if r < acc:
            return i
    return len(probs) - 1


def generate(n, delta, seed=0, start=0, gamma=0.5, key=KEY):
    """n token ids after `start`, sampled with a watermark of strength delta (0 = none)."""
    rng, ids = random.Random(seed), [start]
    for _ in range(n):
        ids.append(sample(watermarked_probs(ids[-1], delta, gamma, key), rng))
    return ids


def count_green(ids, gamma=0.5, key=KEY):
    """(green tokens, tokens scored): every token after the first is judged by its predecessor."""
    return sum(1 for a, b in zip(ids, ids[1:]) if b in green_list(a, len(VOCAB), gamma, key)), len(ids) - 1


def z_score(green, T, gamma=0.5):
    """How many standard deviations the green count sits above chance."""
    # <concept:watermarking>
    return (green - gamma * T) / math.sqrt(T * gamma * (1 - gamma))
    # </concept:watermarking>


def detect(ids, gamma=0.5, key=KEY, threshold=4.0):
    """(z, flagged?): Kirchenbauer et al. used z > 4 as the threshold."""
    g, T = count_green(ids, gamma, key)
    z = z_score(g, T, gamma)
    return z, z > threshold


def paraphrase(ids, every=4, seed=1):
    """A crude paraphrase: replace every `every`-th token with a random word."""
    rng = random.Random(seed)
    return [rng.randrange(len(VOCAB)) if i % every == 0 and i > 0 else t for i, t in enumerate(ids)]


def words(ids):
    return " ".join(VOCAB[i] for i in ids)


if __name__ == "__main__":
    print("Part 1: alignment")
    for name, tr, te in scoreboard():
        print(f"  {name:13s} training {tr:.2f}  new levels {te:.2f}")
    print("Part 2: DP-SGD")
    g = toy_grads()
    print("  clipped:", [clip(x, 1.0) for x in g])
    print("  outlier's push, raw vs clipped:", one_person_push(g, 3), one_person_push(g, 3, 1.0))
    print("  noise vs error:", noise_vs_signal([0.0, 0.5, 1.0, 2.0]))
    print("Part 3: watermark")
    for d in (0.0, 2.0, 4.0):
        ids = generate(36, d)
        print(f"  delta {d}: z {detect(ids)[0]:.2f}, after paraphrase {detect(paraphrase(ids))[0]:.2f}")
