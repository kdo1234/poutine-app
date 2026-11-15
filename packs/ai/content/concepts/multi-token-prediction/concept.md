+++
slug = "multi-token-prediction"
tier = "term"
review = "checked"
code = ["multi-token-prediction"]

# Also: DeepSeek-AI, "DeepSeek-V3 Technical Report", arXiv 2412.19437 (Dec 2024) — one extra token,
# predicted by a small chained module; used in training, and optionally for speculative decoding.
why = "Asking the model to guess several words ahead makes it plan, and gives more to learn from each text."
key_points = ["Extra heads predict tokens two and three steps ahead", "Their losses are added to the usual next-token loss", "Afterward the extra heads can draft tokens for faster generation"]

[pretest]
question = "In a 6-token text, how many targets does the head predicting three tokens ahead get?"
answer = "Three: the last three positions have nothing three ahead."

[mistake]
wrong = "An MTP model writes three tokens per step, so it generates three times faster."
right = "It still generates one token at a time; the extra heads only add training targets, unless they're reused as drafters for speculative decoding."

[paper]
title = "Better & Faster Large Language Models via Multi-token Prediction"
authors = ["Fabian Gloeckle", "Badr Youbi Idrissi", "Baptiste Rozière", "David Lopez-Paz", "Gabriel Synnaeve"]
venue = "ICML 2024"
year = 2024
arxiv = "2404.19737"
doi = ""
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [
  { id = "h", label = "hidden state at \"cat\"" },
  { id = "h1", label = "head 1 → \"sat\"" },
  { id = "h2", label = "head 2 → \"on\"" },
  { id = "h3", label = "head 3 → \"the\"" },
]
edges = [{ from = "h", to = "h1" }, { from = "h", to = "h2" }, { from = "h", to = "h3" }]

[[cards]]
id = "predict-6-token-text-3"
type = "predict"
front = "A 6-token text and 3 heads. How many training targets does head 3 get?"
back = "3: the last three positions have no token three ahead."

[[cards]]
id = "shape-hidden-states-b-t"
type = "shape"
front = "Hidden states (B, T, C), vocabulary V, three heads. What shape are each head's logits?"
back = "(B, T, V), one tensor per head."

[[cards]]
id = "name-multi-token-prediction-head"
type = "name"
front = "In multi-token prediction, what is a *head*?"
back = "An output layer predicting one future token; not an attention head."

[[explainers]]
title = "Multi-Token Prediction (MTP) (LLM Architecture Gallery)"
by = "Sebastian Raschka"
url = "https://sebastianraschka.com/llm-architecture-gallery/mtp/"
kind = "article"
note = "Figure comparing next-token and multi-token training; covers reuse as a speculative-decoding drafter."
+++

## In one sentence
Multi-token prediction (MTP) trains extra heads to guess the tokens two and three steps ahead, so each position teaches the model more.

## Picture it
A chess coach asking for your next three moves, not just the next: you have to plan. Breaks down where: each guess is graded separately; generation still picks one token at a time.

## How it works
The usual output head predicts the next token. MTP adds heads for the tokens after that, all reading the same hidden state. Each head's targets are the text shifted by its distance; the cross-entropy losses are summed. To lower them, the hidden state must carry what comes further ahead.

A 2024 Meta study found this helps larger models most, especially on code. DeepSeek-V3 instead chains one small extra block after the model, which also reads the next token's embedding. After training, extra heads can be dropped, or draft tokens for speculative decoding: DeepSeek-V3's are accepted 85–90% of the time, about 1.8 times faster.

## Worked example
Text: "the cat sat on the mat", 6 tokens at positions 0–5.
At position 1 ("cat"): head 1's target is "sat", head 2's is "on", head 3's is "the".
Head d has a target only where a token d steps ahead exists: head 1 at 5 positions, head 2 at 4, head 3 at 3.
Targets in total: 5 + 4 + 3 = 12, versus 5 from next-token prediction alone.

```python check
tokens = "the cat sat on the mat".split()
assert [tokens[1 + d] for d in (1, 2, 3)] == ["sat", "on", "the"]
counts = [len(tokens) - d for d in (1, 2, 3)]
assert counts == [5, 4, 3] and sum(counts) == 12
```

## The name
- **multi-token**: several targets per position in training, not several tokens out per step.
- **head**: an output layer, not an attention head.

## Try it
```python
import modern_llms as ml
tokens = "the cat sat on the mat".split()
for d in [1, 2, 3]:
    print(f"head {d}:", [f"{tokens[t]}→{tokens[t + d]}" for t in range(len(tokens) - d)])
torch.manual_seed(0)
heads = ml.MultiTokenHeads(n_embd=4, vocab_size=6, n_future=3)
ids = torch.tensor([[0, 1, 2, 3, 0, 4]], dtype=torch.long)
print("summed loss of 3 heads:", round(ml.mtp_loss(heads(torch.randn(1, 6, 4)), ids).item(), 3))
# Change: n_future=4. Predict how many (token → target) pairs head 4 gets.
```

## Break it
- In `mtp_loss`, use `idx[:, 1:]` as every head's target. What is head 2 learning now, and why is it wasted?
