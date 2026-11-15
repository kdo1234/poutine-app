+++
slug = "parallel-decoding"
tier = "core"
review = "checked"
code = ["parallel-decoding"]

why = "Answering 20 separate questions one token at a time costs 20 passes; parallel decoding needs one."
key_points = ["Autoregressive: one pass per token, each seeing the ones before", "Parallel: every output position predicted in the same pass", "Positions can't see each other's picks, so answers can contradict"]

[pretest]
question = "Each word is chosen alone, 50/50: \"thank\" or \"many\", then \"you\" or \"thanks\". How often is the pair mixed?"
answer = "Half the time: \"thank thanks\" and \"many you\" are 25% each."

[mistake]
wrong = "Predicting all tokens at once gives the same text as one at a time, just faster."
right = "Each position is chosen without seeing the others, so \"thank you\" or \"many thanks\" can come out as \"thank thanks\"."

[paper]
title = "Non-Autoregressive Neural Machine Translation"
authors = ["Jiatao Gu", "James Bradbury", "Caiming Xiong", "Victor O. K. Li", "Richard Socher"]
venue = "ICLR 2018"
year = 2017
arxiv = "1711.02281"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[0.25, 0.25], [0.25, 0.25]]
rowLabels = ["thank", "many"]
colLabels = ["you", "thanks"]
caption = "Parallel: each word picked alone, so every pair gets 0.5 × 0.5. The real translator only says \"thank you\" or \"many thanks\" (0.5 each)."

[[cards]]
id = "predict-20-token-answer-many"
type = "predict"
front = "A 20-token answer: how many model passes autoregressively, and how many in parallel?"
back = "20 one way, 1 the other."

[[cards]]
id = "why-can-parallel-decoding-turn"
type = "why"
front = "Why can parallel decoding turn \"thank you\" / \"many thanks\" into \"thank thanks\"?"
back = "Each position is picked alone, never seeing the other positions' picks."

[[cards]]
id = "name-non-autoregressive-mean"
type = "name"
front = "What does \"non-autoregressive\" mean?"
back = "Outputs aren't fed back in; every position comes from the same pass."

[[explainers]]
title = "Fully-parallel text generation for neural machine translation"
by = "James Bradbury (Salesforce Research)"
url = "https://www.salesforce.com/blog/fully-parallel-text-generation-for-neural-machine-translation/"
kind = "article"
note = "Animations contrast word-by-word and all-at-once decoding; explains fertility as a plan shared by positions."
+++

## In one sentence
Parallel decoding predicts every output position in one pass instead of one token per pass: faster, but no position sees another.

## Picture it
Two people each fill one blank of "___ ___" at once, without talking; one may write "thank", the other "thanks". Breaks down where: people could agree beforehand; positions can't, though both read the same input.

## How it works
Autoregressive generation runs the model once per token, each seeing the ones before: twenty tokens, twenty passes.

A non-autoregressive model predicts every output position in the same pass. One pass, however long the answer.

The cost: each position is picked alone, so a pair's chance is the two multiplied, as if unrelated. When the input has two good answers, the positions can mix them. Fixes: learn from one teacher model's outputs, so each input has one answer (distillation), or redo the least sure positions in a few more passes. For independent questions, like "is it spam?" and "which language?", nothing is lost.

## Worked example
Translating "merci" (French for "thanks"), the real translator says "thank you" half the time and "many thanks" the other half.
Position 1 alone: thank 0.5, many 0.5. Position 2 alone: you 0.5, thanks 0.5.
Parallel, each pair is a product: 0.5 × 0.5 = 0.25 for all four pairs.
So "thank thanks" + "many you" = 0.25 + 0.25 = 0.5: half the outputs are mixed.
Autoregressive: after "thank", "you" gets 0.5 ÷ 0.5 = 1, so it never mixes.

```python check
import decisions as dm
joint = dm.translator_joint()
assert torch.allclose(dm.parallel_pair_probs(joint), torch.full((2, 2), 0.25))
assert abs(dm.mixed_chance(joint) - 0.5) < 1e-6 and 0.25 + 0.25 == 0.5
assert torch.allclose(dm.autoregressive_pair_probs(joint), joint) and 0.5 / 0.5 == 1
```

## The name
- **non-autoregressive**: not feeding its own output back in.
- **multimodality problem**: Gu et al.'s name for mixing two good answers; nothing to do with images.

## Try it
```python
import decisions as dm
joint = dm.translator_joint()                   # rows: thank, many; columns: you, thanks
print("real pairs:\n", joint)
print("parallel pairs:\n", dm.parallel_pair_probs(joint))
print("autoregressive pairs:\n", dm.autoregressive_pair_probs(joint))
print("mixed outputs:", dm.mixed_chance(joint))
print("passes for 20 tokens:", dm.model_runs(20, parallel=False), "vs", dm.model_runs(20, parallel=True))
# Change: joint to torch.tensor([[0.9, 0.0], [0.0, 0.1]]). Predict the mixed share.
```

## Break it
- Make the two words unrelated: `joint = torch.tensor([[0.15, 0.35], [0.15, 0.35]])`. Predict whether parallel and autoregressive pairs still differ.
