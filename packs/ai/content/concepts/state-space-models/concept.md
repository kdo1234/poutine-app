+++
slug = "state-space-models"
tier = "core"
review = "checked"
code = ["state-space-models"]

why = "Attention keeps every token it has read; a fixed-size state reads a million tokens with the memory of ten."
key_points = ["One fixed-size state, updated every token: keep some old, write some new", "Mamba: each token sets its own decay, choosing what to keep", "Memory and time per token stay constant; exact recall is weaker"]

[pretest]
question = "A model must remember a code from the start of a 1,000-token text, in a one-number memory. What must the other tokens do?"
answer = "Leave the memory alone, so they don't overwrite the code."

[mistake]
wrong = "A state-space model remembers everything attention does, only cheaper."
right = "Its state has a fixed size, so it must choose what to keep; recalling a long passage word for word is weaker."

[paper]
title = "Mamba: Linear-Time Sequence Modeling with Selective State Spaces"
authors = ["Albert Gu", "Tri Dao"]
venue = "arXiv preprint"
year = 2023
arxiv = "2312.00752"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
xRange = [1, 4]
[[viz.params.series]]
label = "selective (Mamba): the 7 overwrites, fillers leave the state alone"
x = [1, 2, 3, 4]
y = [7.0, 7.0, 7.0, 7.0]
[[viz.params.series]]
label = "fixed decay 0.5: the 7 fades"
x = [1, 2, 3, 4]
y = [3.5, 1.75, 0.875, 0.4375]

[[cards]]
id = "predict-mamba-layer-filler-token"
type = "predict"
front = "In a Mamba layer, a filler token gets step size Δ = 0. What happens to the state?"
back = "Nothing: decay e⁰ = 1 keeps it all, and 1 − 1 = 0 writes nothing."

[[cards]]
id = "why-hybrid-models-keep-few"
type = "why"
front = "Why do hybrid models keep a few attention layers beside their SSM layers?"
back = "A fixed-size state can't recall long passages exactly; attention keeps every token."

[[cards]]
id = "code-write-scan-x-delta"
type = "code"
front = "Write `scan(x, delta)`: the state after every token, with decay `exp(-delta)` and write `1 - decay`."
exercise = "selective-scan"
back = "Loop over tokens: `decay = torch.exp(-delta[t])`, `h = decay * h + (1 - decay) * x[t]`, collect each `h`, then `torch.stack`."

[[explainers]]
title = "A Visual Guide to Mamba and State Space Models"
by = "Maarten Grootendorst"
url = "https://newsletter.maartengrootendorst.com/p/a-visual-guide-to-mamba-and-state"
kind = "article"
note = "Over 50 illustrations from RNNs to SSMs to Mamba's input-dependent step size and scan."

[[explainers]]
title = "Mamba Explained"
by = "Kola Ayonrinde, The Gradient"
url = "https://thegradient.pub/mamba-explained/"
kind = "article"
note = "Readable intuition: Mamba chooses what to forget when writing; attention chooses when recalling."
+++

## In one sentence
A state-space model (SSM) reads text into one fixed-size memory, the state, updated every token: long texts need no extra memory.

## Picture it
A whiteboard with room for one note: each word may smudge it, replace it or leave it. Breaks down where: numbers make the choice, and smudges can't be undone.

## How it works
As in linear attention, each token updates the state:

```python
state = decay * state + (1 - decay) * x[t]   # x[t]: token t's input
```

Mamba is selective: where older SSMs share one decay, each token computes its own step size Δ (delta), and decay = e^−Δ: near 1 keeps the state, near 0 overwrites it.

Training needn't go token by token: each step just multiplies and adds, so two steps merge into one of the same kind (decay 0.5 twice: 0.25). Merging pairs, then pairs of pairs, like running totals, finds all states in a few rounds (a parallel scan). Generating goes token by token.

The price: a fixed state can't recall long passages exactly; hybrids like Jamba (2024) add attention layers.

## Worked example
Remember a code: the token 7, then three fillers (0). The state is one number, starting at 0.
Fixed decay 0.5: 0.5 × 0 + 0.5 × 7 = 3.5, then 1.75, 0.875, 0.44: the 7 fades.
Selective: the 7 gets a big Δ, decay ≈ 0: state = 0 × 0 + 1 × 7 = 7.
Each filler gets Δ = 0: decay e⁰ = 1, write 1 − 1 = 0, so the state stays 7, 7, 7.
With 64 numbers per token, after 1,000 tokens a KV cache holds 2 × 1,000 × 64 = 128,000 numbers; this toy's state holds 64, one per input number (Mamba keeps 16 per input number: bigger, still fixed).

```python check
import math
import frontier as fr
x = torch.tensor([7.0, 0.0, 0.0, 0.0])
assert torch.allclose(fr.fixed_scan(x, 0.5), torch.tensor([3.5, 1.75, 0.875, 0.4375]), atol=1e-5)
assert 0.5 * 0 + 0.5 * 7 == 3.5 and round(0.4375, 2) == 0.44
assert fr.selective_scan(x, torch.tensor([math.inf, 0.0, 0.0, 0.0])).tolist() == [7.0, 7.0, 7.0, 7.0]
assert math.exp(0) == 1 and 1 - math.exp(0) == 0
assert fr.memory_numbers(1000, 64) == (128000, 64) and 2 * 1000 * 64 == 128000
```

## The name
- **state space**: engineering's term: a hidden state updated step by step.
- **selective**: each token picks its decay.
- **Mamba**: a name, not an abbreviation.

## Try it
```python
import frontier as fr
tokens = fr.code_example()                    # rows [value, important]: 7 (important), 3 fillers
w, b = fr.code_weights()
delta = fr.step_sizes(tokens, w, b)           # each token's own step size, from the token
print("delta:", delta)
print("selective:", fr.selective_scan(tokens[:, 0], delta))
print("fixed 0.5:", fr.fixed_scan(tokens[:, 0], 0.5))
long = torch.cat([tokens, torch.zeros(1000, 2)], dim=0)     # 1,000 more fillers
print("after 1,000 more:", fr.selective_scan(long[:, 0], fr.step_sizes(long, w, b))[-1])
# Change: mark the second filler important. Predict what the state holds after it.
```

## Break it
- Set `b = 0.0`, so fillers get a sizeable Δ too. Predict: does the state still hold 7 after three fillers?

## Exercises
### selective-scan
Write `scan(x, delta)`: start the state at zero, and at each token set `decay = exp(-delta[t])` and `state = decay * state + (1 - decay) * x[t]`. Return every state, stacked.

```python
def scan(x, delta):
    ...
```
```python solution
def scan(x, delta):
    h, states = 0 * x[0], []
    for t in range(x.size(0)):
        decay = torch.exp(-delta[t])
        h = decay * h + (1 - decay) * x[t]
        states.append(h)
    return torch.stack(states)
```
```python test
import math
x = torch.tensor([7.0, 0.0, 0.0, 0.0])
out = scan(x, torch.tensor([math.inf, 0.0, 0.0, 0.0]))
assert out is not None and out.tolist() == [7.0, 7.0, 7.0, 7.0], "a big step overwrites; a step of 0 keeps everything"
half = scan(x, torch.full((4,), math.log(2)))
assert torch.allclose(half, torch.tensor([3.5, 1.75, 0.875, 0.4375]), atol=1e-5), "decay e^-log 2 = 0.5 at every token"

# Vectors: one state per number, and a step of 0 on the first token keeps the starting 0.
xs = torch.tensor([[1.0, 2.0], [3.0, 4.0]])
out = scan(xs, torch.tensor([[0.0, math.inf], [math.inf, 0.0]]))
assert tuple(out.shape) == (2, 2) and out.tolist() == [[0.0, 2.0], [3.0, 2.0]]
```
