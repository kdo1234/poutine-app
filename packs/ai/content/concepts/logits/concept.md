+++
slug = "logits"
tier = "term"
review = "checked"
code = ["logits", "weight-tying"]

why = "The last step turns each final vector into a score for every word, like mat 2, rug 1."
key_points = ["A linear layer maps each final vector to one score per token", "Logits can be any real number, not probabilities yet", "GPT-2 reuses the embedding table here (weight tying)"]

[pretest]
question = "Are logits probabilities?"
answer = "No; they are raw scores that softmax turns into probabilities."

[mistake]
wrong = "A negative logit means the model rules that word out."
right = "Negative just means lower. Softmax still gives it a share: logits mat 1, rug −1 give rug about 0.12."

[paper]
title = "Application of the Logistic Function to Bio-Assay"
authors = ["Joseph Berkson"]
venue = "Journal of the American Statistical Association"
year = 1944
arxiv = ""
doi = "10.1080/01621459.1944.10500699"
url = "https://doi.org/10.1080/01621459.1944.10500699"

[viz]
bespoke = "logit-lens"

[[cards]]
id = "name-call-raw-pre-softmax"
type = "name"
front = "Why call a raw pre-softmax score a *logit*?"
back = "A 1944 statistics word, reused loosely: any raw score before softmax."

[[cards]]
id = "shape-lm-head-weight-v"
type = "shape"
front = "lm_head.weight is (V, C). What shape are the logits for x: (B, T, C)?"
back = "(B, T, V) — one raw score per position per vocabulary entry."

[[cards]]
id = "predict-wte-lm-head-share"
type = "predict"
front = "wte and lm_head share one tied (V, C) matrix. If training updates lm_head's weight, does wte change too?"
back = "Yes — they're the same tensor in memory, not a copy."

[[explainers]]
title = "Transformers, the tech behind LLMs | Deep Learning Chapter 5 (Unembedding)"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=wjZofJX0v4M&t=1222s"
kind = "video"
note = "Animates the unembedding matrix turning the last vector into one score per vocabulary word."

[[explainers]]
title = "interpreting GPT: the logit lens"
by = "nostalgebraist (LessWrong)"
url = "https://www.lesswrong.com/posts/AcKRB8wDpdaN6v6ru/interpreting-gpt-the-logit-lens"
kind = "article"
note = "Original logit lens: applies the unembedding at every layer to watch GPT-2's guess sharpen."
+++

## In one sentence
Logits are the raw scores the last linear layer gives every vocabulary token, before softmax turns them into probabilities.

## Picture it
Like judges' raw scores before they're turned into vote shares: any real number, bigger meaning "more favored," nothing normalized yet. Breaks down where: unlike judges, nothing guarantees these scores mean anything until training shapes them to.

## How it works
A linear layer, `lm_head` (language-model head), turns each position's final `C`-sized vector into `V` scores, one per vocabulary token. Each score is the dot product of that vector with the token's row, so it can be big, small or negative. GPT-2 uses weight tying: `lm_head` shares one `(V, C)` table with `wte`, the embedding table. The same rows turn ids into vectors on the way in and vectors into scores on the way out. Softmax comes next.

```python
self.lm_head = nn.Linear(config.n_embd, config.vocab_size, bias=False)
self.wte.weight = self.lm_head.weight     # weight tying: one shared (V, C) matrix
logits = self.lm_head(x)                  # (B, T, C) -> (B, T, V)
```

## Worked example
Final vector at the last "the": `h = [2, 1]` (C = 2).
`lm_head` rows (V = 3): mat `[1, 0]`, rug `[0, 1]`, moon `[0.05, 0]`.
logits = `h` dotted with each row = mat 2, rug 1, moon 0.1: the scores softmax turned into 0.66, 0.24, 0.10.
```python check
W = torch.tensor([[1.0, 0.0], [0.0, 1.0], [0.05, 0.0]])
h = torch.tensor([2.0, 1.0])
logits = h @ W.T
assert torch.allclose(logits, torch.tensor([2.0, 1.0, 0.1]))
```

## The name
- **logit**: a 1944 statistics word; here it just means "a raw score that feeds softmax."
- **unembedding / lm_head**: the layer turning vectors into logits — in GPT-2, the embedding table read backwards.

## Try it
```python
V, C = 6, 4
lm_head = nn.Linear(C, V, bias=False)
h = torch.randn(1, 3, C)          # (B, T, C): 3 toy hidden states
logits = lm_head(h)
print("logits shape (B, T, V):", tuple(logits.shape))
print("row 0 logits:", [round(v, 2) for v in logits[0, 0].tolist()])
print("range (not a probability yet):", logits.min().item(), logits.max().item())
# Change: use h * 10. Predict: do the logits grow 10 times too?
```

## Break it
- Untie `lm_head` from `wte` (give it its own matrix): predict how many extra numbers GPT-2 small gains, with V = 50,257 and C = 768.
