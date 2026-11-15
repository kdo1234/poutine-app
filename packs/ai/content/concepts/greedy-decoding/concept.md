+++
slug = "greedy-decoding"
review = "draft"
name = "The simplest way to turn logits into a token: always take the single highest-scoring one, with no randomness at all. It's called *greedy* in the classic algorithms sense — take the locally best option right now, never look ahead, never reconsider."
roots = "The technique predates the name: Kruskal's 1956 minimum-spanning-tree algorithm (always add the cheapest remaining edge) is an early example of the same 'best choice now' pattern, over a decade before it was formalized as its own idea."
code = ["greedy-decoding"]

[paper]
title = "Matroids and the Greedy Algorithm"
authors = ["Jack Edmonds"]
venue = "Mathematical Programming, vol. 1"
year = 1971
arxiv = ""
doi = "10.1007/BF01584082"
url = ""

[viz]
primitive = "distribution"
[viz.params]
labels = [",", " a", " thee", " to", " the", " my"]
logits = [6.855, 6.023, 5.992, 5.987, 5.957, 5.826]
highlight = 0

[[cards]]
type = "fact"
front = "Who named the *greedy algorithm*, and when?"
back = "Jack Edmonds, in 1971, analyzing when 'always take the locally best option' provably gives a globally optimal answer (matroid theory). The pattern itself is older — Kruskal used it in 1956 — but 1971 is when it got its name."

[[cards]]
type = "name"
front = "Why call this *greedy* decoding?"
back = "It grabs the single best-looking option right now — the highest-scoring token — and never reconsiders or looks ahead, exactly like a greedy algorithm takes the locally best step at each stage."

[[cards]]
type = "formula"
front = "greedy(z) = ▢, for a logits vector z"
back = "$\\arg\\max_i z_i$ — the index of the largest entry."

[[cards]]
type = "shape"
front = "`logits` has shape `(B, V)` — one row of vocabulary scores per sequence in the batch. What shape does `torch.argmax(logits, dim=-1, keepdim=True)` return?"
back = "`(B, 1)`: one chosen token id per row. `keepdim=True` keeps that trailing size-1 axis so the result can be appended straight onto a `(B, T)` sequence of ids later."

[[cards]]
type = "predict"
front = "You run greedy decoding on the same prompt, with the same trained model, twice in a row. Do you ever get two different outputs?"
back = "No. `argmax` is a deterministic function of the logits, and the logits are a deterministic function of the input once the model is in eval mode (no dropout). Same prompt in, same tokens out, every time — which is also its weakness: it can't escape a loop once it starts repeating."

[[cards]]
type = "code"
front = "Implement `greedy_next`: pick the highest-scoring token for every row of a batch of logits."
exercise = "greedy-next"
back = "`torch.argmax(logits, dim=-1, keepdim=True)` — the index of the largest entry in each row, kept as a trailing `(., 1)` axis."
+++

## Explain

Your model's last step is a row of logits: one raw score per vocabulary token, shape `(B, V)`. Something has to turn that row into an actual next token id. The simplest possible rule: **pick the one with the highest score.**

That's greedy decoding. No randomness, no second-guessing — just `torch.argmax` over the vocabulary axis. It's called "greedy" in the algorithms sense you'd use for any other greedy algorithm: take the best-looking option available right now, and never revisit that choice once it's made. Feed a tiny Shakespeare-trained GPT-2 the prompt `"ROMEO:\nI love"` and look at its top few next-token logits: a comma at 6.86, `" a"` at 6.02, `" thee"` at 5.99, and a handful more trailing off from there. Greedy decoding doesn't care how close the runners-up are — it takes the comma, every time.

That "every time" is the important property. Greedy decoding is a pure function of the logits: same input, same output, always. Nothing about it depends on where you are in a generation loop or how many times you've called it before. That determinism is convenient for debugging (you can always reproduce a specific output) but it's also greedy decoding's biggest weakness in practice: once a model starts repeating a phrase, greedy decoding has no way to break out — the repeated phrase's continuation always looks like the single best next choice again, so it loops. Fixing that is exactly why the next few concepts exist: instead of always taking the top score, you'll draw a token at *random*, weighted by how good each option looks.

There's no softmax anywhere in `greedy_next` — it works directly on raw logits. You'll see why that's not a shortcut but exact, in Math.

## Math

**Definition.** For a logits vector $z \in \mathbb{R}^V$:

$$\mathrm{greedy}(z) = \arg\max_i z_i$$

the index of the single largest entry. Applied to a batch, `logits: (B, V)` gives `(B,)` indices — kept as `(B, 1)` here so it lines up with a sequence tensor.

**Why skipping softmax is exact, not approximate.** Softmax is a strictly increasing function of each $z_i$ holding the others fixed: raising $z_i$ raises $e^{z_i}$, which raises its share of the (unchanged) sum of every other term. So softmax never reorders the entries — whichever index has the largest raw logit also has the largest probability:

$$\arg\max_i z_i = \arg\max_i \mathrm{softmax}(z)_i$$

Greedy decoding exploits this directly: it never needs to compute softmax at all, because the ranking it cares about is already sitting in the raw logits.

**Ties.** If two logits are exactly equal for the max, `torch.argmax` deterministically returns the lowest index among them — not a random pick — so greedy decoding stays fully deterministic even in that edge case.

You'll meet one more way to see greedy decoding, later: dialing a "temperature" knob (two concepts from now) all the way toward 0 turns soft, random sampling back into exactly this same argmax pick.

## Try it

```python
import json, gpt2_reference as ref
model = ref.GPT(ref.GPTConfig(**json.load(open(MODEL_DIR + "/config.json"))["model"]))
ref.load_weights(model, MODEL_DIR + "/tiny-gpt2.npz")
tok = ref.Tokenizer.load(MODEL_DIR + "/tokenizer.json")
model.eval()
for prompt in ("ROMEO:\nI love", "ROMEO:\nBut soft"):
    ids = torch.tensor([tok.encode(prompt)], dtype=torch.long)
    logits, _ = model(ids)
    next_id = ref.greedy_next(logits[:, -1, :])
    print(prompt.replace("\n", " "), "->", repr(tok.decode(next_id[0].tolist())))
```

## Exercises

### greedy-next
Implement `greedy_next`, the reference model's rule for picking the next token with no randomness: the index of the largest logit in every row.

```python
def greedy_next(logits):
    ...  # your code
```
```python solution
def greedy_next(logits):
    return torch.argmax(logits, dim=-1, keepdim=True)
```
```python test
import json
import gpt2_reference as ref

with open(f"{MODEL_DIR}/config.json") as f:
    cfg = json.load(f)["model"]
model = ref.GPT(ref.GPTConfig(**cfg))
ref.load_weights(model, f"{MODEL_DIR}/tiny-gpt2.npz")
tok = ref.Tokenizer.load(f"{MODEL_DIR}/tokenizer.json")
model.eval()

ids = tok.encode("ROMEO:\nI love")
idx = torch.tensor([ids], dtype=torch.long)
with torch.no_grad():
    logits, _ = model(idx)
last = logits[:, -1, :]  # (1, V): the real model's scores for the very next token

out = greedy_next(last)
assert out.shape == (1, 1)
assert out.item() == tok.encode(",")[0]  # the single highest-scoring token here is a comma

# Edge case: a batch of two identical rows must pick the same index both times.
batch = torch.cat([last, last], dim=0)  # (2, V)
out2 = greedy_next(batch)
assert out2.shape == (2, 1)
assert out2[0].item() == out2[1].item() == out.item()
```
