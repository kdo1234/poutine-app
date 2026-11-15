+++
slug = "context-window"
tier = "term"
review = "checked"
code = ["context-window"]

why = "A model's memory span is fixed: with a window of 3, 'on the mat' can't see 'the cat sat'."
key_points = ["The model only sees the last block_size tokens", "Older tokens are cropped before every forward pass", "Positions are counted from the start of the window"]

[pretest]
question = "What happens to tokens older than the context window?"
answer = "They are cropped away; the model cannot see them."

[mistake]
wrong = "The model remembers everything said earlier in a long conversation."
right = "It sees only the last block_size tokens. With 3, 'the cat sat on the mat' becomes 'on the mat': who sat is gone."

[paper]
title = "Language Models are Unsupervised Multitask Learners"
authors = ["Alec Radford", "Jeffrey Wu", "Rewon Child", "David Luan", "Dario Amodei", "Ilya Sutskever"]
venue = "OpenAI (technical report)"
year = 2019
arxiv = ""     # released as an OpenAI report/blog post; not posted to arXiv (confirmed via arXiv API search)
doi = ""
url = "https://cdn.openai.com/better-language-models/language_models_are_unsupervised_multitask_learners.pdf"

[viz]
primitive = "shape"
[viz.params]
op = "index"

[[viz.params.tensors]]
name = "idx"
shape = ["B", "T"]
dims = ["B", "T"]

[[viz.params.tensors]]
name = "idx_cond = idx[:, -block_size:]"
shape = ["B", "block_size"]
dims = ["B", "W"]

[[cards]]
id = "name-call-block-size-window"
type = "name"
front = "Why call `block_size` a \"window\"?"
back = "A fixed span sliding along the sequence — tokens outside it are invisible to the model."

[[cards]]
id = "shape-idx-has-shape-b"
type = "shape"
front = "`idx` has shape `(B, T)` with `T > block_size`. What shape is `idx_cond = idx[:, -block_size:]`?"
back = "`(B, block_size)` — only the most recent tokens survive."

[[cards]]
id = "predict-predict-happens-if-skip"
type = "predict"
front = "Predict: what happens if you skip the crop and feed a too-long `idx` directly?"
back = "It can't run — there's no position row past `block_size` to look up."

[[explainers]]
title = "nanoGPT model.py, generate() crop line"
by = "Andrej Karpathy"
url = "https://github.com/karpathy/nanoGPT/blob/master/model.py#L314"
kind = "code"
note = "The exact one-line crop to block_size used before every forward pass."

[[explainers]]
title = "Context windows"
by = "Anthropic (Claude docs)"
url = "https://platform.claude.com/docs/en/build-with-claude/context-windows"
kind = "docs"
note = "Diagram of turns filling a real product's window; notes output counts too and chat apps drop oldest."
+++

## In one sentence
The model only ever sees the last `block_size` tokens; anything further back is cropped away before every forward pass.

## Picture it
A train window that only shows the last stretch of track: once a station scrolls out of view, it's as if it never existed to the passenger. Breaks down where: a passenger remembers stations already passed; the model keeps no memory at all of cropped tokens.

## How it works
`idx_cond = idx[:, -block_size:]` keeps only the last `block_size` tokens of each row. The crop is required: the position table has only `block_size` rows. Text shorter than that passes through whole. Once generated text grows past `block_size`, each new token pushes the oldest one out: a sliding window. Positions restart too: the window's first token is always position `0`, wherever it sat in the full text. GPT-2's window is 1,024 tokens; today's assistants hold 200,000 to 1 million, and the reply being written counts toward it.

## Worked example
`block_size = 3`; text so far "the cat sat on the mat" = ids `[0, 1, 2, 3, 0, 4]` (the = 0).
Crop keeps the last 3: `[3, 0, 4]` = "on the mat".
"the cat sat" is gone: the model can no longer see who sat.
```python check
block_size = 3
idx = [0, 1, 2, 3, 0, 4]
idx_cond = idx[-block_size:]
assert idx_cond == [3, 0, 4]
```

## The name
- **context window / context length / `block_size`**: all the same limit, by different names.
- **in-context learning**: picking up a task from examples in the prompt. No weight changes; only what's in the window.

## Try it
```python
block_size = 5
idx = torch.arange(12).unsqueeze(0)
for length in (3, 5, 8, 12):
    window = idx[:, :length][:, -block_size:]
    print(length, window.tolist())
```

## Break it
- Make `block_size` bigger — what does the model gain, and what does it cost?
- Feed a prompt shorter than `block_size` — how much of it actually gets cropped?
