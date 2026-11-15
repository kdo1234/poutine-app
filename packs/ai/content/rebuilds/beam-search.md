+++
id = "beam-search"
phase = 2
title = "Beam search"
pages = ["autoregressive-generation", "beam-search"]
hints = [
  "Start with one draft: no tokens, total log-probability 0.",
  "Each step, extend every draft by every token, adding that token's log-probability to the draft's total.",
  "Sort all the extended drafts by their total, highest first, and keep the top k.",
]
+++

From memory, write `beam_search(next_logprobs, k, steps)`. `next_logprobs(tokens)` takes a tuple of token ids and returns a (V,) tensor of log-probabilities for the next token. Keep the k likeliest drafts, judged by their total log-probability, for `steps` tokens. Return a list of `(tokens, total)` pairs, best first, with `tokens` a tuple.

```python
def beam_search(next_logprobs, k, steps):
    # Return [(tokens tuple, total log-probability)], best first.
    pass
```
```python solution
def beam_search(next_logprobs, k, steps):
    beams = [((), 0.0)]
    for _ in range(steps):
        grown = []
        for tokens, total in beams:
            lp = next_logprobs(tokens)
            grown += [(tokens + (t,), total + lp[t].item()) for t in range(len(lp))]
        beams = sorted(grown, key=lambda b: b[1], reverse=True)[:k]
    return beams
```
```python test
import itertools, math
import serving as sv
model = sv.table_model(sv.BEAM_TABLE, sv.BEAM_VOCAB)   # after "the cat sat on the"
got = beam_search(model, 2, 2)
assert got is not None, "return a list of (tokens, total) pairs"
assert [sv.words(t) for t, _ in got] == ["rug .", "mat ."], \
    f"'rug .' (0.24 x 0.90) beats 'mat .' (0.66 x 0.30); got {[sv.words(t) for t, _ in got]}"
assert abs(got[0][1] - math.log(0.24 * 0.90)) < 1e-4, "a draft's total is the sum of its tokens' log-probabilities"
assert all(isinstance(t, tuple) for t, _ in got), "tokens should be a tuple"
assert beam_search(model, 1, 2)[0][0] == sv.greedy(model, 2)[0], "k = 1 is greedy: 'mat .'"
# k = V keeps every draft, so the result is the true best V pairs, found by trying all of them.
V = len(sv.BEAM_VOCAB)
every = []
for pair in itertools.product(range(V), repeat=2):
    every.append((pair, model(())[pair[0]].item() + model(pair[:1])[pair[1]].item()))
best = sorted(every, key=lambda b: b[1], reverse=True)[:V]
assert [t for t, _ in beam_search(model, V, 2)] == [t for t, _ in best], "rank drafts by their whole total, not the newest token"
assert beam_search(model, 3, 0) == [((), 0.0)], "0 steps: just the empty draft"
```
