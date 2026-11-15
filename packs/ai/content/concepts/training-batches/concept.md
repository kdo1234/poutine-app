+++
slug = "training-batches"
tier = "core"
review = "checked"
code = ["training-batches"]

why = "Training looks at many short windows of text at once; this is how those windows are cut."
key_points = ["A batch stacks random windows into a (B, T) tensor x", "y is x shifted one token, so one window gives T examples", "Random start positions give fresh examples every step"]

[pretest]
question = "If x is a window of four tokens, what is its target y?"
answer = "The same window shifted one token later."

[mistake]
wrong = "The windows in a batch run in order, so each one continues the story of the one before."
right = "Each window starts at a random spot and stands alone: 'cat sat on the' and a window from far away sit side by side."

[paper]
title = "Improving Language Understanding by Generative Pre-Training"
authors = ["Alec Radford", "Karthik Narasimhan", "Tim Salimans", "Ilya Sutskever"]
venue = "OpenAI technical report"
year = 2018
arxiv = ""
doi = ""
url = ""

[viz]
primitive = "tokens"
[viz.params]
mode = "batch"
tokens = ["The", "cat", "sat", "on", "the", "mat", "."]
blockSize = 3
batchSize = 2

[[cards]]
id = "name-block-size-mean-transformer"
type = "name"
front = "Does `block_size` mean a transformer block, or something else?"
back = "The context length (window size) — unrelated to a transformer block."

[[cards]]
id = "shape-get-batch-data-block"
type = "shape"
front = "`get_batch(data, block_size, batch_size)` returns `x, y`. What shape is each?"
back = "Both `(batch_size, block_size)` — same shape, `y` holding the shifted window."

[[cards]]
id = "predict-if-every-batch-used"
type = "predict"
front = "If every batch used the same fixed start offsets instead of random ones, what would suffer?"
back = "Training quality — the model would only ever see the same handful of windows."

[[explainers]]
title = "Let's build GPT: from scratch, in code, spelled out. (data loader: batches of chunks of data)"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=kCc8FmEb1nY&t=867s"
kind = "video"
note = "Cuts random block_size chunks, stacks x and y, and shows one chunk hides T training examples."

[[explainers]]
title = "Let's reproduce GPT-2 (124M) (let's train: data batches (B,T) → logits (B,T,C))"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=l8pRSuU81PU&t=2750s"
kind = "video"
note = "Builds (B, T) batches from a real token buffer with the view-and-shift trick."
+++

## In one sentence
A batch cuts random fixed-length windows from the token stream: `x` is the window, `y` is the same window shifted one token later.

## Picture it
A stack of flashcards cut from one long scroll of text: each card shows a short window, and its answer is that window nudged one word forward. Breaks down where: real flashcards don't overlap; these windows often share words.

## How it works
Pick `batch_size` random starting positions in the token stream (the training text as one list of ids), leaving room for a window plus one token. At each, slice a `block_size`-long window for the input, and the window one token later for the target. Stack the inputs into a `(B, T)` tensor `x` (`B` = batch_size rows, `T` = block_size columns) and the targets into `y`.

Each `y` row is its `x` row shifted by one, so one window of `T` tokens holds `T` examples: each token's target is the next token, seen with 1, 2, … up to `T` tokens before it. Random starts matter: fixed ones would show the same few windows forever.

## Worked example
`data` = "the cat sat on the mat ." = `[0, 1, 2, 3, 0, 4, 5]` ("." is id 5).
`block_size = 4`, offset 1: `x = [1, 2, 3, 0]` (cat sat on the), `y = [2, 3, 0, 4]` (sat on the mat).
One window, 4 examples: cat → sat · cat sat → on · cat sat on → the · cat sat on the → mat.
```python check
data = [0, 1, 2, 3, 0, 4, 5]
offset, block_size = 1, 4
x = data[offset:offset + block_size]
y = data[offset + 1:offset + 1 + block_size]
assert x == [1, 2, 3, 0] and y == [2, 3, 0, 4]
assert y[:-1] == x[1:] == [2, 3, 0]
examples = [(x[:t + 1], y[t]) for t in range(block_size)]
assert examples == [([1], 2), ([1, 2], 3), ([1, 2, 3], 0), ([1, 2, 3, 0], 4)]
```

## The name
- **block_size**: the context window length (`T`), not a transformer "block".
- **batch**: the examples processed together in one training step.

## Try it
```python
import gpt2_reference as ref

torch.manual_seed(0)
data = torch.arange(0, 20)
x, y = ref.get_batch(data, block_size=4, batch_size=3)
print("x:\n", x)
print("y:\n", y)
print("shift ok:", torch.equal(y[:, :-1], x[:, 1:]))
for t in range(4):                      # row 0 alone holds 4 examples
    print(x[0, :t + 1].tolist(), "->", y[0, t].item())
```

## Break it
- Set `block_size=20` (equal to `len(data)`) — why does `get_batch` now error instead of returning a batch?
