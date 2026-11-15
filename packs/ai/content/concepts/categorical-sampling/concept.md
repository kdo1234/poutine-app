+++
slug = "categorical-sampling"
tier = "core"
review = "checked"
code = ["categorical-sampling", "greedy-decoding"]

why = "After 'the cat sat on the', the model gives probabilities; this is how one word actually gets chosen."
key_points = ["Greedy always takes the highest-probability token", "Sampling draws a token at random, weighted by probability", "A token with probability 0.1 is picked about 1 time in 10"]

[pretest]
question = "Sampling from mat 0.66, rug 0.24, moon 0.10: will it ever pick moon?"
answer = "Yes, about one time in ten."

[mistake]
wrong = "Sampling picks the most likely word, with a bit of noise mixed in."
right = "It picks each word as often as its probability: mat 66 times in 100, but moon still about 10."

[paper]
title = "Various Techniques Used in Connection with Random Digits"
authors = ["John von Neumann"]
venue = "National Bureau of Standards, Applied Mathematics Series, vol. 12 (Monte Carlo Method)"
year = 1947    # VERIFY: this technique is usually cited from the 1951 NBS symposium volume; some secondary sources date the underlying Los Alamos memo to 1947, which is what the curriculum year reflects, but the exact 1947 primary source is not confirmed here.
arxiv = ""
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "mat: 0 to 0.66", x = [0, 0.66, 0.66, 0, 0], y = [0.8, 0.8, 1.2, 1.2, 0.8] },
  { label = "rug: 0.66 to 0.90", x = [0.66, 0.9, 0.9, 0.66, 0.66], y = [0.8, 0.8, 1.2, 1.2, 0.8] },
  { label = "moon: 0.90 to 1", x = [0.9, 1, 1, 0.9, 0.9], y = [0.8, 0.8, 1.2, 1.2, 0.8] },
  { label = "random u = 0.7 lands in rug", x = [0.7, 0.7], y = [0.5, 1.5] },
]

[[cards]]
id = "predict-sampling-10-000-times"
type = "predict"
front = "Sampling 10,000 times from a token with probability 0.3, about how many times does it come up?"
back = "About 3,000 — long-run frequency matches probability."

[[cards]]
id = "shape-probs-has-shape-b"
type = "shape"
front = "`probs` has shape `(B, V)`. What shape does `torch.multinomial(probs, num_samples=1)` return?"
back = "`(B, 1)` — one sampled token id per row."

[[cards]]
id = "name-always-picking-top-token"
type = "name"
front = "Why is always picking the top token called \"greedy\"?"
back = "Like a greedy algorithm: take the locally-best option now, never reconsider."

[[explainers]]
title = "How to generate text: using different decoding methods for language generation with Transformers"
by = "Patrick von Platen (Hugging Face)"
url = "https://huggingface.co/blog/how-to-generate#sampling"
kind = "article"
note = "Word-tree diagrams contrast greedy (repetitive loops) with sampling from the next-word distribution."

[[explainers]]
title = "Generation configurations: temperature, top-k, top-p, and test time compute"
by = "Chip Huyen"
url = "https://huyenchip.com/2024/01/16/sampling.html#sampling"
kind = "article"
note = "Plain explanation of why models sample instead of always picking the top token."
+++

## In one sentence
Greedy always takes the top-scoring token; sampling instead draws one at random, weighted by each token's probability.

## Picture it
A prize wheel with unequal slot sizes: a token at 33% wins a third of spins, not always and not never. Breaks down where: the slots are redrawn after every token, since the next probabilities depend on what was just picked.

## How it works
Greedy decoding uses argmax ("the position of the largest value"): `torch.argmax(logits, dim=-1, keepdim=True)` gives the top token's id. No randomness, so the same prompt always gives the same text, and it can get stuck repeating one phrase. Sampling uses `torch.multinomial(probs, num_samples=1)` ("multinomial" means drawing from many weighted options). For each row of a `(B, V)` batch of probabilities it draws one token id, so both return shape `(B, 1)`. Sampling needs a random-number generator; fixing its seed (starting value) makes the draws repeat.

## Worked example
Lay mat 0.66, rug 0.24, moon 0.10 end to end from 0 to 1: running totals 0.66, 0.90, 1.0.
So mat covers 0 to 0.66, rug 0.66 to 0.90, moon 0.90 to 1.
Draw a random number between 0 and 1, say `u = 0.7`: it lands in rug's stretch, so it picks rug.
Greedy would say mat every time; sampling says mat about 66% of the time.
```python check
labels, probs = ["mat", "rug", "moon"], [0.66, 0.24, 0.10]
cum = [sum(probs[:i + 1]) for i in range(3)]
assert [round(c, 2) for c in cum] == [0.66, 0.9, 1.0]
u = 0.7
picked = next(i for i, c in enumerate(cum) if u <= c)
assert labels[picked] == "rug"
```

## The name
- **categorical**: a distribution over a fixed set of labeled outcomes, no order between them.
- **decoding**: choosing output tokens — unrelated to the tokenizer's `decode` or a Transformer "decoder."
- **greedy**: locally-best-now, never reconsidered — the classic algorithms sense.

## Try it
```python
import lab, torch, torch.nn.functional as F
prompt = lab.snapshot("next-token")["prompts"][0]
labels = [t["token"] for t in prompt["top"][:6]]
logits = torch.tensor([[t["logit"] for t in prompt["top"][:6]]])
probs = F.softmax(logits, dim=-1)
draws = [labels[torch.multinomial(probs, 1)[0].item()] for _ in range(30)]
print("greedy always picks:", repr(labels[0]))
print("30 categorical draws:", draws)
```

## Break it
- Keep sampling but pin the seed — does the sequence of draws stay the same across runs? Why?
- Feed in a distribution with a zero-probability token — can `multinomial` ever draw it?
