+++
slug = "top-k"
review = "draft"
name = "Before sampling, throw away every token except the k highest-scoring ones (set their logits to -infinity, so softmax gives them probability exactly 0). Sample from whatever's left. \"Top\" = highest-scoring; \"k\" = however many you decide to keep."
code = ["top-k"]

[paper]
title = "Hierarchical Neural Story Generation"
authors = ["Angela Fan", "Mike Lewis", "Yann Dauphin"]
venue = "arXiv"
year = 2018
arxiv = "1805.04833"
doi = "10.18653/v1/p18-1082"
url = ""

[viz]
primitive = "distribution"
[viz.params]
labels = [",", " a", " thee", " to", " the", " my"]
logits = [6.855, 6.023, 5.992, 5.987, 5.957, 5.826]
controls = ["topk"]

[[cards]]
type = "fact"
front = "Who introduced top-k sampling for text generation, and when?"
back = "Fan, Lewis, and Dauphin, 2018, in a paper on generating stories — restricting sampling to a fixed-size candidate pool, instead of the full vocabulary, to avoid the long tail of very-low-probability (often nonsensical) tokens."

[[cards]]
type = "name"
front = "Why \"top-k\"?"
back = "Keep only the *top* k highest-scoring tokens as candidates; everything outside that fixed-size shortlist is discarded before sampling even runs."

[[cards]]
type = "formula"
front = "Let z_(k) be the k-th largest entry of logits z. top-k masking sets z_i' = ▢"
back = "$z_i' = z_i$ if $z_i \\geq z_{(k)}$, else $z_i' = -\\infty$ — keep anything at or above the k-th-largest value, discard the rest."

[[cards]]
type = "shape"
front = "`logits` has shape `(B, V)`. `torch.topk(logits, k)` returns `values` of shape `(B, k)`. After `kth_best = values[:, -1:]` (shape `(B, 1)`), how does `logits.masked_fill(logits < kth_best, float(\"-inf\"))` compare a `(B, V)` tensor against a `(B, 1)` one?"
back = "Broadcasting: `kth_best`'s single column is compared against every one of the `V` columns of `logits`, as if it were repeated `V` times — the same broadcasting rule you already know from arithmetic, here used in a comparison."

[[cards]]
type = "predict"
front = "Predict: what does top-k sampling reduce to as k -> 1, and as k -> V (the full vocabulary)?"
back = "As k -> 1: only the single highest-scoring token survives, so sampling from it is forced to pick that token — identical to greedy decoding. As k -> V (or beyond): nothing gets masked out, so top-k has no effect and you're back to plain categorical sampling over the whole vocabulary."

[[cards]]
type = "code"
front = "Implement `apply_top_k`: keep only the k highest logits in each row, and set the rest to -infinity."
exercise = "apply-top-k"
back = "`torch.topk` gets the k highest values per row; the smallest of those is the cutoff; `masked_fill` sends everything strictly below the cutoff to `-inf`."
+++

## Explain

Categorical sampling can pick *any* token with nonzero probability — including ones the model rates very low, out in the long tail of a 512-token (or, for real GPT-2, 50,257-token) vocabulary. Individually those tail tokens are each unlikely, but there are so many of them that their combined probability isn't always negligible, and picking even one can make generated text derail into nonsense. Top-k sampling's fix: before sampling, throw the tail away entirely.

`apply_top_k(logits, k)` keeps only the k highest-scoring entries in each row and sets everything else to $-\infty$. Concretely: `torch.topk(logits, k)` returns the k largest values (sorted, highest first); the smallest of those — the k-th best — becomes a cutoff, `kth_best`; anything strictly below that cutoff gets `masked_fill`'d to $-\infty$. You've already seen exactly what $-\infty$ does at softmax time, from the causal mask: $e^{-\infty} = 0$, so a masked-out token gets *exactly* zero probability, not just a small one.

On the running example — `"ROMEO:\nI love"`, top logits from 6.86 down to 5.83 across six real candidates — setting $k=3$ keeps only the comma, `" a"`, and `" thee"`; the other three (`" to"`, `" the"`, `" my"`) become impossible regardless of how close their scores were to the cutoff. Notice that top-k doesn't care about temperature at all — it only compares logits to each other. In the reference model's `sample_next`, temperature is applied first (reshaping the whole distribution), and top-k runs on the *already-scaled* logits, cutting the candidate pool down before softmax and sampling ever run.

One sharp edge, worth knowing: the cutoff comparison is `<` the k-th best, not `<=`. If two tokens are exactly tied at the cutoff value, both survive — so top-k can occasionally keep slightly more than k candidates.

## Math

**Masking rule.** Let $z_{(k)}$ denote the k-th largest entry of $z \in \mathbb{R}^V$ (so $z_{(1)} \geq z_{(2)} \geq \cdots$). Top-k masking produces:

$$z_i' = \begin{cases} z_i & z_i \geq z_{(k)} \\ -\infty & z_i < z_{(k)} \end{cases}$$

Sampling then proceeds on $z'$ exactly as in categorical sampling: `probs = F.softmax(z', dim=-1)`, then `torch.multinomial(probs, num_samples=1)`. Because softmax sends $e^{-\infty} \to 0$, every masked entry gets probability exactly 0 — the surviving $k$ (or occasionally slightly more, on a tie) entries have their relative proportions unchanged and simply get renormalized among themselves.

**Shapes.** `logits: (B, V)` in. `torch.topk(logits, k)` returns `values: (B, k)` (and indices, unused here). `kth_best = values[:, -1:]` has shape `(B, 1)` — the smallest of the k kept values, one per row. The comparison `logits < kth_best` broadcasts `(B, 1)` against `(B, V)`, producing a `(B, V)` boolean mask, and `masked_fill` returns `(B, V)` — same shape as the input, with everything outside the top-k set to $-\infty$.

## Try it

```python
import gpt2_reference as ref, sft

torch.manual_seed(0)
model, tok = sft.load_pretrained(model_dir=MODEL_DIR)
idx = torch.tensor([tok.encode("ROMEO:\nI love")], dtype=torch.long)

# Shrink the candidate pool: k=1 is greedy, k=None samples the full vocabulary.
for k in (1, 3, None):
    out = ref.generate(model, idx, 25, top_k=k)
    print(f"k={k}: {tok.decode(out[0].tolist())!r}")
```

## Exercises

### apply-top-k
Implement `apply_top_k`, which keeps only the k highest logits in each row of a batch and masks the rest to `-inf`.

```python
def apply_top_k(logits, k):
    ...  # your code
```
```python solution
def apply_top_k(logits, k):
    k = min(k, logits.size(-1))
    values, _ = torch.topk(logits, k)
    kth_best = values[:, -1:]
    return logits.masked_fill(logits < kth_best, float("-inf"))
```
```python test
logits = torch.tensor([[5.0, 4.0, 3.0, 2.0, 1.0]])

# Only the top 2 (5.0, 4.0) survive; everything else becomes -inf.
out = apply_top_k(logits, 2)
assert torch.equal(out, torch.tensor([[5.0, 4.0, float("-inf"), float("-inf"), float("-inf")]]))

# Edge case: k >= vocab size masks nothing at all.
out2 = apply_top_k(logits, 10)
assert torch.equal(out2, logits)

# Edge case: a tie exactly at the cutoff keeps BOTH copies (the comparison is strict "<").
tied = torch.tensor([[5.0, 3.0, 3.0, 1.0]])
out3 = apply_top_k(tied, 2)
assert torch.equal(out3, torch.tensor([[5.0, 3.0, 3.0, float("-inf")]]))
```
