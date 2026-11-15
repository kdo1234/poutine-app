+++
slug = "attention-sinks"
tier = "core"
review = "checked"
code = ["attention-sinks"]

why = "Without it, a chatbot that keeps only recent text falls apart the moment the first token leaves."
key_points = ["Softmax must give its weight somewhere, even with nothing to read", "The first token, seen by every query, becomes the dump", "Keep it in a sliding-window cache and generation stays stable"]

[pretest]
question = "A chat's cache keeps only the last 1,000 tokens. What goes wrong once the very first token is dropped?"
answer = "The attention it held spreads onto other tokens, and the output turns to nonsense."

[mistake]
wrong = "The first token gets the most attention because it is the most important word."
right = "It's a dump: queries with nothing to read park their weight there. Even a meaningless first token, like a line break, becomes the sink."

[paper]
title = "Efficient Streaming Language Models with Attention Sinks"
authors = ["Guangxuan Xiao", "Yuandong Tian", "Beidi Chen", "Song Han", "Mike Lewis"]
venue = "ICLR 2024"
year = 2023
arxiv = "2309.17453"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[0.83, 0.04, 0.04, 0.04, 0.04], [0.0, 0.0, 0.33, 0.33, 0.33], [0.87, 0.0, 0.04, 0.04, 0.04]]
rowLabels = ["whole text cached", "window of 3", "first token + window of 3"]
colLabels = ["the (1st)", "cat", "sat", "on", "the"]
caption = "One query's weights (the last \"the\"). Drop the first token and its big share spreads over the rest."

[[cards]]
id = "predict-query-gives-first-token"
type = "predict"
front = "A query gives the first token 0.87 of its weight. A sliding window drops that token. What happens to the others?"
back = "They share its 0.87: each weight grows about eightfold and the output shifts."

[[cards]]
id = "why-first-token-become-attention"
type = "why"
front = "Why does the *first* token become the attention sink?"
back = "The causal mask lets every query see it, so every query can dump there."

[[cards]]
id = "name-called-attention-sink"
type = "name"
front = "Why is it called an attention *sink*?"
back = "Spare attention drains into it, like water down a sink, adding little to the output."

[[explainers]]
title = "Attention Sinks in LLMs for endless fluency"
by = "Tom Aarsen (Hugging Face community blog)"
url = "https://huggingface.co/blog/tomaarsen/attention-sinks"
kind = "article"
note = "Plots show window attention failing once the first tokens leave, and four sinks fixing it."

[[explainers]]
title = "Attention Is Off By One"
by = "Evan Miller"
url = "https://www.evanmiller.org/attention-is-off-by-one.html"
kind = "article"
note = "Why softmax forces every head to attend somewhere, and a variant that may sum below 1."

[[explainers]]
title = "streaming-llm: Efficient Streaming Language Models with Attention Sinks"
by = "MIT Han Lab (Xiao et al.)"
url = "https://github.com/mit-han-lab/streaming-llm"
kind = "code"
note = "The authors' code, with a demo of a chat streaming on with a sink-plus-window cache."
+++

## In one sentence
Models park spare attention on the first token, an attention sink; keeping it in a sliding-window KV cache keeps long generation stable.

## Picture it
A tip jar: every guest must spend all their coins, so those with nothing to buy tip. Remove the jar and the coins land on the goods nearby. Breaks down where: nobody built the jar; training made the first token one.


## How it works
Softmax weights always sum to 1, so a query with nothing worth reading must still put its weight somewhere. Training picks a harmless dump: the first token, which the causal mask lets every query see. It takes a big share while its value adds little.

For endless chat, a sliding-window cache keeps only recent tokens' keys and values. Once it drops the first token, that share spreads onto the rest, and the text turns to nonsense. StreamingLLM (Xiao et al. 2023) keeps the first 4 tokens plus the window: stable over millions of tokens.


## Worked example
The last "the" in "the cat sat on the" scores the first "the" 3 and every other token 0.
Cache the first token plus the last 3 (the, sat, on, the): e³ ≈ 20.1, so the first gets 20.1 ÷ 23.1 ≈ 0.87, the others 1 ÷ 23.1 ≈ 0.043 each.
Values, one number each: first "the" 0 (a sink's value is usually tiny), then sat 1, on 2, the 3. Output: 0.043 × (1 + 2 + 3) ≈ 0.26.
A plain window of 3 drops the first "the": sat, on, the get 1/3 each, and the output jumps to 6 ÷ 3 = 2.

```python check
import math, serving as sv
e3 = math.exp(3)
assert round(e3, 1) == 20.1 and round(e3 + 3, 1) == 23.1 and round(e3 / (e3 + 3), 2) == 0.87 and round(1 / (e3 + 3), 3) == 0.043
assert round(6 / (e3 + 3), 2) == 0.26
scores, values = torch.tensor([3.0, 0.0, 0.0, 0.0, 0.0]), torch.tensor([[0.0], [9.0], [1.0], [2.0], [3.0]])
out, w = sv.streaming_attend(scores, values, window=3, n_sink=1)
assert round(w[0].item(), 2) == 0.87 and w[1].item() == 0 and round(out.item(), 2) == 0.26
out, w = sv.streaming_attend(scores, values, window=3)
assert w[0].item() == 0 and abs(out.item() - 2.0) < 1e-5
```

## The name
- **sink**: where spare attention drains away.
- **StreamingLLM**: LLM means large language model; it streams endless text using sinks plus a window.


## Try it
```python
import serving as sv
scores = torch.tensor([3.0, 0.0, 0.0, 0.0, 0.0])            # the first token scores 3, the rest 0
values = torch.tensor([[0.0], [5.0], [1.0], [2.0], [3.0]])  # one number per token
for window, sinks in [(5, 0), (3, 0), (3, 1)]:
    out, w = sv.streaming_attend(scores, values, window, n_sink=sinks)
    print(f"window {window}, sinks {sinks}:", [round(x, 2) for x in w.tolist()], "output", round(out.item(), 2))
# Change: score the first token 0 like the rest. Predict whether dropping it still matters as much.
```

## Break it
- Give the first token the value 10 instead of 0. Predict the output with the sink kept, and why real sinks carry small values.
- Keep 1 sink but a window of 1. What can the query still read?
