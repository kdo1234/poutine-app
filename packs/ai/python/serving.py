"""
serving.py -- Generating and serving: choosing among drafts, keeping long generation stable,
stretching the context, and serving many users at once, each idea as a few readable lines
on hand-sized numbers.

Nothing here is trained and no model is loaded. "Models" are small hand-written tables of
next-token probabilities, and attention scores are typed in, so every number can be checked
by hand. Every function runs in well under a second under real PyTorch and under minitorch
(the numpy torch used in the app). Regions fenced `# <concept:ID>` ... `# </concept:ID>`
are the slices a concept page shows.

  Part 1  Beam search           keep the k likeliest drafts, extend each, keep the k best again
  Part 2  Attention sinks       a sliding-window cache that keeps the first token stays stable
  Part 3  Long context          slow RoPE's turns (position interpolation, YaRN) to reach further
  Part 4  Continuous batching   finished replies leave and waiting ones join at every step
  Part 5  PagedAttention        the KV cache in fixed-size blocks, found through a block table

    python packs/ai/python/serving.py               # real torch
    python packs/ai/python/serving.py --minitorch   # the numpy torch used in the app

Shapes: T tokens, V vocabulary, d key/value size, k beam width.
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
from torch.nn import functional as F  # noqa: E402


# =====================================================================================
# Part 1 -- Beam search: keep several drafts instead of committing to one token
# =====================================================================================

def table_model(table, vocab):
    """A toy model: `table[last_word]` gives the next word's probabilities ("" = right after the
    prompt). Returns next_logprobs(tokens) -> (V,) log-probabilities over `vocab`."""
    def next_logprobs(tokens):
        row = table[vocab[tokens[-1]] if tokens else ""]
        return torch.tensor([math.log(row[w]) if row.get(w, 0) > 0 else float("-inf") for w in vocab])
    return next_logprobs


BEAM_VOCAB = ["mat", "rug", "moon", ".", "and", ",", "with"]
BEAM_TABLE = {                                   # the page's worked example, after "the cat sat on the"
    "": {"mat": 0.66, "rug": 0.24, "moon": 0.10},
    "mat": {".": 0.30, "and": 0.26, ",": 0.24, "with": 0.20},   # after "mat": many ways to go on
    "rug": {".": 0.90, "and": 0.05, ",": 0.05},                 # after "rug": almost surely "."
    "moon": {".": 0.60, ",": 0.40},
    ".": {".": 1.0}, "and": {".": 1.0}, ",": {".": 1.0}, "with": {".": 1.0},
}


def beam_search(next_logprobs, k, steps, start=()):
    """Keep the k drafts with the highest total log-probability; extend each by every token;
    keep the k best again. Returns [(tokens, total log-probability)], best first."""
    beams = [(tuple(start), 0.0)]                           # (tokens, total log-probability)
    for _ in range(steps):
        # <concept:beam-search>
        grown = []
        for tokens, total in beams:                        # extend every draft by every token
            lp = next_logprobs(tokens)
            grown += [(tokens + (t,), total + lp[t].item()) for t in range(len(lp))]
        beams = sorted(grown, key=lambda b: b[1], reverse=True)[:k]   # keep the k best
        # </concept:beam-search>
    return beams


def greedy(next_logprobs, steps, start=()):
    """Greedy decoding is beam search with k = 1: always the single likeliest next token."""
    return beam_search(next_logprobs, 1, steps, start)[0]


def words(tokens, vocab=BEAM_VOCAB):
    return " ".join(vocab[t] for t in tokens)


# =====================================================================================
# Part 2 -- Attention sinks: softmax must put its weight somewhere
# =====================================================================================

def kept_positions(T, window, n_sink=0):
    """The positions a sliding-window cache still holds after T tokens: the first `n_sink`
    (the sinks) plus the last `window`."""
    # <concept:attention-sinks>
    recent = list(range(max(0, T - window), T))
    sinks = [p for p in range(min(n_sink, T)) if p not in recent]
    # </concept:attention-sinks>
    return sinks + recent


def streaming_attend(scores, values, window, n_sink=0):
    """One query over a cache that has dropped old tokens. scores: (T,); values: (T, d).
    Returns (output (d,), weights (T,)); dropped tokens get weight exactly 0."""
    keep = kept_positions(len(scores), window, n_sink)
    # <concept:attention-sinks>
    gone = torch.tensor([0.0 if p in keep else float("-inf") for p in range(len(scores))])
    w = F.softmax(scores + gone, dim=-1)           # the kept tokens share all the weight
    # </concept:attention-sinks>
    return w @ values, w


# =====================================================================================
# Part 3 -- Long context: turn RoPE's pairs more slowly so longer text looks familiar
# =====================================================================================

def rope_speeds(head_size, base=10000.0):
    """Degrees each pair of a query or key turns per position, fastest pair first (RoPE's usual
    speeds: base ** (-2i / head_size) radians)."""
    return torch.tensor([math.degrees(base ** (-2 * i / head_size)) for i in range(head_size // 2)])


def interpolate(speeds, factor):
    """Position interpolation (Chen et al. 2023): every pair turns `factor` times slower, so
    position factor * p lands on the angle position p had in training."""
    # <concept:long-context>
    return speeds / factor
    # </concept:long-context>


def yarn(speeds, train_len, factor, low=1.0, high=32.0):
    """YaRN's rule for the speeds (Peng et al. 2023): a pair that made fewer than `low` full turns
    in training is slowed like interpolation; one that made more than `high` is left alone,
    because it has already shown every angle; in between, a straight-line blend."""
    # <concept:long-context>
    turns = speeds * train_len / 360.0                             # full turns made in training
    keep = ((turns - low) / (high - low)).clamp(min=0.0, max=1.0)  # 0 = slow down, 1 = leave alone
    return (1 - keep) * speeds / factor + keep * speeds
    # </concept:long-context>


def max_angle(speed, length):
    """The largest angle, in degrees, a pair turning `speed` degrees per position reaches by
    position `length` (before wrapping round past 360)."""
    return speed * length


# =====================================================================================
# Part 4 -- Continuous batching: join and leave the batch at every step
# =====================================================================================

def static_batching(lengths, slots):
    """Requests run in fixed groups of `slots`; a group ends when its longest reply ends, and
    the next group waits until then. `lengths[r]` = tokens request r needs.
    Returns (steps, finish step per request, timeline): timeline[step][slot] is the request
    number (1-based) using that slot at that step, 0 if the slot is empty."""
    steps, done, timeline = 0, {}, []
    for first in range(0, len(lengths), slots):
        group = list(range(first, min(first + slots, len(lengths))))
        longest = max(lengths[r] for r in group)
        for t in range(longest):
            row = [r + 1 if t < lengths[r] else 0 for r in group]
            timeline.append(row + [0] * (slots - len(group)))
        done.update({r: steps + lengths[r] for r in group})
        steps += longest
    return steps, done, timeline


def continuous_batching(lengths, slots):
    """At every step a finished reply leaves at once and a waiting request takes its slot.
    Same return values as static_batching."""
    waiting, slot, left, done, timeline = list(range(len(lengths))), [None] * slots, list(lengths), {}, []
    while waiting or any(r is not None for r in slot):
        # <concept:continuous-batching>
        slot = [waiting.pop(0) if r is None and waiting else r for r in slot]   # newcomers join
        timeline.append([0 if r is None else r + 1 for r in slot])
        for i, r in enumerate(slot):
            if r is not None:
                left[r] -= 1                                    # one new token for every reply
                if left[r] == 0: done[r], slot[i] = len(timeline), None   # finished: slot frees
        # </concept:continuous-batching>
    return len(timeline), done, timeline


def busy_fraction(timeline):
    """Share of slot-steps that did useful work."""
    cells = [c for row in timeline for c in row]
    return sum(1 for c in cells if c) / len(cells)


# =====================================================================================
# Part 5 -- PagedAttention: the KV cache in fixed-size blocks, like pages of memory
# =====================================================================================

class PagedKVCache:
    """One layer's KV cache as a pool of `n_blocks` blocks of `block_size` slots. Each reply
    has a block table: the list of physical blocks holding its tokens, in order. Blocks are
    taken only when needed, from anywhere in the pool, and a forked reply shares its parent's
    blocks until it writes into a shared one (copy on write)."""

    def __init__(self, n_blocks, block_size, d):
        self.block_size = block_size
        self.k = torch.zeros(n_blocks, block_size, d)            # the physical memory
        self.v = torch.zeros(n_blocks, block_size, d)
        self.free = list(range(n_blocks))
        self.refs = [0] * n_blocks                               # how many replies use each block
        self.tables, self.lengths = {}, {}

    def _take(self):
        b = self.free.pop(0)
        self.refs[b] = 1
        return b

    def _copy(self, b):
        new = self._take()
        self.k[new], self.v[new] = self.k[b], self.v[b]
        self.refs[b] -= 1
        return new

    def append(self, seq, k, v):
        """Store one token's key and value (each (d,)) for reply `seq`."""
        table, n = self.tables.setdefault(seq, []), self.lengths.get(seq, 0)
        # <concept:paged-attention>
        if n % self.block_size == 0:              # last block full (or none yet): take any free one
            table.append(self._take())
        elif self.refs[table[-1]] > 1:            # shared with another reply: copy it first
            table[-1] = self._copy(table[-1])
        b, slot = table[-1], n % self.block_size
        self.k[b, slot], self.v[b, slot] = k, v
        # </concept:paged-attention>
        self.lengths[seq] = n + 1

    def gather(self, seq):
        """Reply `seq`'s keys and values in order, (n, d) each, read through its block table."""
        n, table = self.lengths[seq], self.tables[seq]
        k = torch.cat([self.k[b] for b in table], dim=0)[:n]
        v = torch.cat([self.v[b] for b in table], dim=0)[:n]
        return k, v

    def fork(self, parent, child):
        """The child reply starts as a copy of the parent's text: same blocks, nothing copied."""
        self.tables[child], self.lengths[child] = list(self.tables[parent]), self.lengths[parent]
        for b in self.tables[child]:
            self.refs[b] += 1

    def release(self, seq):
        """A finished reply gives its blocks back (a shared block stays until its last user ends)."""
        for b in self.tables.pop(seq):
            self.refs[b] -= 1
            if self.refs[b] == 0:
                self.free.append(b)
        del self.lengths[seq]


def reserved_waste(lengths, max_len):
    """Slots wasted when every reply reserves room for `max_len` tokens up front."""
    return sum(max_len - n for n in lengths)


def paged_waste(lengths, block_size):
    """Slots wasted with blocks: only the unfilled end of each reply's last block."""
    return sum(-n % block_size for n in lengths)


# =====================================================================================

def main():
    print("== Beam search on the worked example's table")
    model = table_model(BEAM_TABLE, BEAM_VOCAB)
    toks, lp = greedy(model, 2)
    print(f"  greedy:    {words(toks)!r}  p = {math.exp(lp):.3f}")
    for toks, lp in beam_search(model, 2, 2):
        print(f"  beam of 2: {words(toks)!r}  p = {math.exp(lp):.3f}")

    print("== Attention sinks: one query, first token scored 3, the rest 0")
    scores = torch.tensor([3.0, 0.0, 0.0, 0.0, 0.0])
    values = torch.tensor([[0.0], [5.0], [1.0], [2.0], [3.0]])
    for label, n_sink in [("window of 3", 0), ("sink + window of 3", 1)]:
        out, w = streaming_attend(scores, values, window=3, n_sink=n_sink)
        print(f"  {label}: weights {[round(x, 2) for x in w.tolist()]}  output {out.item():.2f}")

    print("== Long context: RoPE speeds (degrees per position), trained on 2,048 tokens, x4")
    speeds = rope_speeds(8)
    print("  speeds:      ", [round(s, 3) for s in speeds.tolist()])
    print("  interpolated:", [round(s, 3) for s in interpolate(speeds, 4).tolist()])
    print("  YaRN:        ", [round(s, 3) for s in yarn(speeds, 2048, 4).tolist()])

    print("== Continuous batching: replies of 2, 6, 3, 2 tokens, 2 slots")
    for name, fn in [("static", static_batching), ("continuous", continuous_batching)]:
        steps, done, timeline = fn([2, 6, 3, 2], 2)
        print(f"  {name}: {steps} steps, {busy_fraction(timeline):.0%} busy, finish steps {done}")

    print("== PagedAttention: blocks of 4 slots")
    cache = PagedKVCache(n_blocks=6, block_size=4, d=2)
    for t in range(6):
        cache.append("A", torch.tensor([float(t), 0.0]), torch.tensor([0.0, float(t)]))
    print("  A's block table:", cache.tables["A"], " keys:", tuple(cache.gather("A")[0].shape))
    print("  waste for a 6-token reply: reserved 16 ->", reserved_waste([6], 16), " paged ->", paged_waste([6], 4))


if __name__ == "__main__":
    main()
