+++
slug = "top-p"
review = "draft"
name = "Also called nucleus sampling: instead of keeping a fixed count of candidates (top-k), keep the smallest set of highest-probability tokens whose probabilities add up to at least p, then sample from just that set. A peaked distribution needs only a couple of tokens to reach p; a flat one needs many — the candidate pool's size adapts to how confident the model is."
code = ["top-p"]

[paper]
title = "The Curious Case of Neural Text Degeneration"
authors = ["Ari Holtzman", "Jan Buys", "Li Du", "Maxwell Forbes", "Yejin Choi"]
venue = "arXiv"
year = 2019
arxiv = "1904.09751"
doi = ""       # VERIFY: this was also published at ICLR 2020; no DOI confirmed from a primary source here.
url = ""

[viz]
primitive = "distribution"
[viz.params]
labels = [",", " a", " thee", " to", " the", " my"]
logits = [6.855, 6.023, 5.992, 5.987, 5.957, 5.826]
controls = ["topp"]

[[cards]]
type = "fact"
front = "Who introduced nucleus (top-p) sampling, and when?"
back = "Holtzman, Buys, Du, Forbes, and Choi, 2019, arguing that always-max (greedy) and fixed-count (top-k) decoding both degrade text quality, and that keeping a probability-mass-based, size-adapting candidate set does better."

[[cards]]
type = "name"
front = "Why call it the \"nucleus\"?"
back = "It's the smallest core of the distribution's probability mass that reaches the threshold p — the handful of tokens actually carrying the model's real opinion, as opposed to the long, low-probability tail sitting outside it."

[[cards]]
type = "formula"
front = "Sort probabilities descending as p_(1) >= p_(2) >= ... . Token ranked i is REMOVED when ▢ > p"
back = "$\\sum_{j < i} p_{(j)} > p$ — remove a token exactly when everything ranked *above* it has already reached the threshold p on its own. The top-ranked token ($i = 1$) is never removed, since the sum over an empty set is 0."

[[cards]]
type = "order"
front = "Put `sample_top_p`'s steps in order: mask removed entries to -inf · sort logits descending · sample from the survivors · softmax · map the sampled rank back to a vocabulary id · cumulative sum"
back = "Sort logits descending → softmax → cumulative sum → mask removed entries to -inf → sample from the survivors → map the sampled rank back to a vocabulary id (`torch.gather`)."

[[cards]]
type = "predict"
front = "Predict: what does top-p sampling reduce to as p -> 1, and as p -> 0?"
back = "As p -> 1: the nucleus has to cover (almost) the whole distribution, so nothing gets removed — same as plain categorical sampling. As p -> 0: only the single top-ranked token can ever satisfy \"nothing above it yet exceeds p\" without being removed, so the nucleus is just that one token — sampling from a set of size 1 always returns it, same result as greedy decoding."

[[cards]]
type = "code"
front = "Implement the core of nucleus sampling: given sorted, already-softmaxed probabilities, decide which ones fall outside the nucleus."
exercise = "top-p-mask"
back = "Cumulative-sum the sorted probabilities, then remove index i when the cumulative sum *before* it already exceeds p — that's the rule that guarantees the top-ranked token is never removed."
+++

## Explain

Top-k always keeps exactly k candidates, no matter how the probabilities are shaped. That's a blunt instrument: if the model is extremely confident (one token towers over the rest), k candidates might include several that are essentially noise; if the model is genuinely unsure (probabilities spread thin across many tokens), k candidates might cut off real contenders. Top-p — nucleus sampling — fixes this by sizing the candidate pool to the *shape* of the distribution instead of a fixed count.

The rule: sort tokens by probability, highest first, and keep adding them to a "nucleus" until their probabilities sum to at least $p$. Stop there; discard everything else. A peaked distribution reaches $p$ in just a token or two; a flat one needs many more before the running sum gets there — so the pool naturally shrinks when the model is confident and grows when it isn't.

`sample_top_p` implements this in vocabulary-index space, which needs an extra bookkeeping step you haven't needed before. First it sorts the *logits* (not probabilities) descending with `torch.sort`, getting back both the sorted values and `sorted_idx` — the original vocabulary id each sorted position came from. It runs softmax on the sorted logits to get sorted probabilities, then `torch.cumsum` to get the running total up to (and including) each position. A token gets masked to $-\infty$ if the cumulative total *before* it already passed $p$ — which is a deliberately off-by-one-feeling rule: it guarantees the single top-ranked token is *never* removed, since there's nothing before it to have already exceeded anything. After masking and re-softmaxing, `torch.multinomial` samples a *rank* (a position in the sorted order, not a vocabulary id) — so the last step, `torch.gather(sorted_idx, -1, choice)`, translates that sampled rank back into the real vocabulary id it came from.

On the running example, the top six logits are fairly close together (6.86 down to 5.83), so a threshold like $p = 0.7$ already needs most of them — a flatter, more permissive nucleus than a small fixed $k$ would give you.

## Math

**Nucleus.** Sort probabilities descending, $p_{(1)} \geq p_{(2)} \geq \cdots \geq p_{(V)}$ (from `softmax` of the sorted logits). The nucleus is the smallest prefix whose sum reaches $p$:

$$\text{keep rank } i \iff \sum_{j < i} p_{(j)} \leq p$$

equivalently, `sample_top_p` masks rank $i$ to $-\infty$ exactly when $\sum_{j<i} p_{(j)} > p$ — the sum *excluding* rank $i$ itself, computed as `cumulative - probs` where `cumulative[i]` $= \sum_{j \leq i} p_{(j)}$. Rank 1's excluded-sum is the empty sum, 0, which can never exceed a $p > 0$ — so the top-ranked token always survives, guaranteeing the nucleus is never empty.

**Mapping ranks back to vocabulary ids.** Sorting reindexes the vocabulary: position $i$ in `sorted_logits` corresponds to original vocabulary id `sorted_idx[i]`. Sampling with `torch.multinomial` on the masked, re-softmaxed sorted probabilities returns a rank, `choice: (B, 1)`. `torch.gather(sorted_idx, -1, choice)` looks up `sorted_idx` at position `choice`, row by row — undoing the sort so the function returns an actual vocabulary id, not a rank.

**Shapes.** `logits: (B, V)` → `sorted_logits, sorted_idx: (B, V)` → `probs, cumulative: (B, V)` → `remove: (B, V)` boolean → `choice: (B, 1)` (a rank) → final output `(B, 1)` (a vocabulary id, after `gather`).

## Try it

```python
import gpt2_reference as ref, sft

torch.manual_seed(0)
model, tok = sft.load_pretrained(model_dir=MODEL_DIR)
idx = torch.tensor([tok.encode("ROMEO:\nI love")], dtype=torch.long)

# The nucleus grows or shrinks with p; try 0.1 (tiny) up to 0.9 (almost everything).
for p in (0.1, 0.5, 0.9):
    out = ref.generate(model, idx, 25, top_p=p)
    print(f"p={p}: {tok.decode(out[0].tolist())!r}")
```

## Exercises

### top-p-mask
Implement the core decision rule of nucleus sampling: given a row of probabilities already sorted highest-to-lowest, decide which ones fall outside the top-p nucleus.

```python
def top_p_remove_mask(sorted_probs, p):
    ...  # return a bool tensor: True where the token should be masked out
```
```python solution
def top_p_remove_mask(sorted_probs, p):
    cumulative = torch.cumsum(sorted_probs, dim=-1)
    return (cumulative - sorted_probs) > p
```
```python test
# Three already-sorted probabilities that sum to 1.
probs = torch.tensor([[0.5, 0.3, 0.2]])

mask = top_p_remove_mask(probs, 0.7)
# Cumulative sum BEFORE each entry: [0.0, 0.5, 0.8]. Only 0.8 > 0.7, so only the last is removed.
assert torch.equal(mask, torch.tensor([[False, False, True]]))

# Edge case: p = 0 must still keep the single top-ranked token (its excluded-sum is 0, never > 0).
mask2 = top_p_remove_mask(probs, 0.0)
assert torch.equal(mask2, torch.tensor([[False, True, True]]))

# Edge case: p = 1 (or above) keeps everything.
mask3 = top_p_remove_mask(probs, 1.0)
assert torch.equal(mask3, torch.tensor([[False, False, False]]))
```
