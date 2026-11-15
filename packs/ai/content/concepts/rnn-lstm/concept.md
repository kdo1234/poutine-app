+++
slug = "rnn-lstm"
tier = "core"
review = "draft"
code = ["rnn-lstm"]

why = "Before 2017, language models read one token at a time; attention won by seeing every token at once."
key_points = ["One fixed-size memory h, updated with every token", "Steps run in order, and gradients fade through many steps", "An LSTM's cell is updated by addition, with gates, so memory lasts"]

[pretest]
question = "To compute an RNN's memory after token 100, what must it finish first?"
answer = "Its memory after token 99, and so on back."

[mistake]
wrong = "An LSTM remembers everything it has read."
right = "Its memory is still fixed-size; the gates only choose what to keep, so a long text gets squeezed."

[paper]
title = "Long Short-Term Memory"
authors = ["Sepp Hochreiter", "Jürgen Schmidhuber"]
venue = "Neural Computation, vol. 9, no. 8, pp. 1735-1780"
year = 1997
arxiv = ""
doi = "10.1162/neco.1997.9.8.1735"
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "tokens read (a 1, then 0s)", y = "memory of the 1" }
series = [
  { label = "RNN: h = tanh(0.5 × h + x)", x = [1, 2, 3, 4, 5, 6], y = [0.762, 0.363, 0.18, 0.09, 0.045, 0.022] },
  { label = "LSTM cell, forget gate 0.998", x = [1, 2, 3, 4, 5, 6], y = [0.947, 0.944, 0.942, 0.94, 0.937, 0.935] },
]

[[cards]]
id = "predict-rnn-has-read-1"
type = "predict"
front = "An RNN has read 1,000 tokens. How big is its memory, compared with after 10 tokens?"
back = "The same size: one fixed vector h."

[[cards]]
id = "why-can-t-rnn-trained"
type = "why"
front = "Why can't an RNN be trained on every position of a text at once, as a transformer is?"
back = "Each step needs the previous step's memory, so steps run in order."

[[cards]]
id = "code-write-rnn-xs-w"
type = "code"
front = "Write `rnn(xs, W, U, h)`: apply `h = tanh(W @ h + U @ x)` for each token, and stack every state."
back = "Loop over `xs`: `h = torch.tanh(W @ h + U @ x)`, append `h`, then `torch.stack`."
exercise = "rnn-by-hand"

[[explainers]]
title = "Understanding LSTM Networks"
by = "Christopher Olah"
url = "https://colah.github.io/posts/2015-08-Understanding-LSTMs/"
kind = "article"
note = "The classic diagrams: the cell state as a conveyor belt, and each gate in turn."

[[explainers]]
title = "The Unreasonable Effectiveness of Recurrent Neural Networks"
by = "Andrej Karpathy"
url = "https://karpathy.github.io/2015/05/21/rnn-effectiveness/"
kind = "article"
note = "Character-level RNNs writing Shakespeare and code, plus what single memory cells learned to track."
+++

## In one sentence
An RNN (recurrent neural network) reads one token at a time into a fixed-size memory; an LSTM adds gates so it lasts.

## Picture it
Reading a book with one sticky note, rewritten after every word. Breaks down where: the note is a vector rewritten by learned weights, and an RNN can't flip back; attention can.

## How it works
Each token updates the memory:

$$h_t = \tanh(W h_{t-1} + U x_t)$$

In words: squash(weights × old memory + weights × this token); tanh squashes each number into −1 to 1. W and U serve every step.

Step t needs step t − 1's answer, so training can't do all positions at once. Backprop through many steps multiplies factors below 1: early tokens' gradients vanish.

An LSTM keeps a cell c, updated by addition: c = f ⊙ c + i ⊙ g, g being new content. Gates between 0 and 1 (sigmoids) choose what to forget (f), write (i) and show (o). With f near 1, memory and gradients survive. Attention (2017) replaced both.

## Worked example
One-number RNN: h = tanh(0.5 × h + x), from h = 0. Tokens 1, 0, 0.
h₁ = tanh(1) = 0.76, h₂ = tanh(0.38) = 0.36, h₃ = tanh(0.18) = 0.18: the 1 fades.
How much h₃ moves per nudge to h₁: 0.5 × (1 − 0.36²) × 0.5 × (1 − 0.18²) = 0.43 × 0.48 ≈ 0.21.
LSTM with forget gate 0.998 (a sigmoid of 6): the cell keeps 99.8% per step, 0.95 → 0.94 after three 0s.
```python check
import math
import before_transformers as bt
hs = bt.scalar_rnn([1, 0, 0])
assert [round(h, 2) for h in hs] == [0.76, 0.36, 0.18]
assert round(math.tanh(1), 2) == 0.76 and round(0.5 * hs[0], 2) == 0.38 and round(0.5 * hs[1], 2) == 0.18
assert round(0.5 * (1 - hs[1] ** 2), 2) == 0.43 and round(0.5 * (1 - hs[2] ** 2), 2) == 0.48
assert round(bt.memory_gradient(hs), 2) == 0.21
x = torch.tensor(0.0, requires_grad=True)
h3 = torch.tanh(0.5 * torch.tanh(0.5 * (x + math.tanh(1)) + 0) + 0)
h3.backward()
assert round(x.grad.item(), 2) == 0.21
assert round(1 / (1 + math.exp(-6)), 3) == 0.998
cells = bt.run_lstm([1, 0, 0, 0], bt.remember_first_params())
assert round(cells[0], 2) == 0.95 and round(cells[-1], 2) == 0.94
```

## The name
- **recurrent**: the same step recurs, fed its own output.
- **hidden state**: the memory h, neither input nor output.
- **long short-term memory**: short-term memory made to last.

## Try it
```python
import before_transformers as bt
tokens = [1, 0, 0, 0, 0, 0]
hs = bt.scalar_rnn(tokens, w=0.5)
print("RNN memory:", [round(h, 3) for h in hs])
print("gradient, last step per first:", bt.memory_gradient(hs, w=0.5))
print("LSTM cell: ", [round(c, 3) for c in bt.run_lstm(tokens, bt.remember_first_params())])
# Change: w=0.9. Predict: does the RNN remember longer? Does the gradient still shrink?
```

## Break it
- Set the forget gate's bias from 6 to 0 in `bt.remember_first_params()`: predict how fast the LSTM cell now forgets.

## Exercises
### rnn-by-hand
Write `rnn(xs, W, U, h)`: for each token `x` in `xs`, in order, set `h = tanh(W @ h + U @ x)`. Return every state, stacked into one tensor.

```python
def rnn(xs, W, U, h):
    ...
```
```python solution
def rnn(xs, W, U, h):
    states = []
    for x in xs:
        h = torch.tanh(W @ h + U @ x)
        states.append(h)
    return torch.stack(states)
```
```python test
import math
W, U = torch.tensor([[0.5]]), torch.tensor([[1.0]])
xs = torch.tensor([[1.0], [0.0], [0.0]])
out = rnn(xs, W, U, torch.zeros(1))
assert out is not None and tuple(out.shape) == (3, 1), "one state per token"
assert torch.allclose(out[:, 0], torch.tensor([0.7616, 0.3634, 0.1797]), atol=1e-4), "the 1 fades: tanh(1), tanh(0.38), ..."
# Two numbers of memory, and a starting memory that isn't zero: W mixes the two.
W2, U2 = torch.tensor([[0.0, 1.0], [1.0, 0.0]]), torch.tensor([[0.0], [0.0]])
out2 = rnn(torch.tensor([[5.0]]), W2, U2, torch.tensor([0.5, -0.5]))
assert torch.allclose(out2[0], torch.tensor([math.tanh(-0.5), math.tanh(0.5)]), atol=1e-5), "the step must use the old h"
```
