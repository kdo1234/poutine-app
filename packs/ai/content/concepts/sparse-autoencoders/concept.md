+++
slug = "sparse-autoencoders"
tier = "core"
review = "checked"
code = ["sparse-autoencoders"]

why = "Superposition hides features in overlapping directions; a sparse autoencoder lists them one by one, to read or turn up."
key_points = ["Encode activations into many more features than numbers, most zero", "Loss: rebuild error plus an L1 penalty on feature strengths", "Each decoder row is one readable feature you can turn up"]

[pretest]
question = "Two different codes rebuild the same activation exactly. How could training prefer the one with fewer features on?"
answer = "Add a small cost for every feature that's on."

[mistake]
wrong = "A sparse autoencoder squeezes activations into fewer numbers, like an ordinary autoencoder."
right = "It widens them: far more features than numbers, most at 0. What's kept small is how many are on, not how many exist."

[paper]
title = "Sparse Autoencoders Find Highly Interpretable Features in Language Models"
authors = ["Hoagy Cunningham", "Aidan Ewart", "Logan Riggs", "Robert Huben", "Lee Sharkey"]
venue = "ICLR 2024"
year = 2023
arxiv = "2309.08600"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
rowLabels = ["cat", "French", "code", "cat + French"]
colLabels = ["unit 1", "unit 2", "unit 3"]
data = [
  [1.0, 0.0, 0.0],
  [0.0, 1.0, 0.0],
  [0.0, 0.0, 1.0],
  [0.5, 0.5, 0.0],
]
caption = "The toy SAE's feature strengths for four activations (2 numbers each). Each feature alone lights one unit. Cat + French lights two at half strength: this toy's encoder is just the dictionary; a trained one separates them better."

[[cards]]
id = "predict-l1-weight-0-codes"
type = "predict"
front = "With the L1 weight at 0, two codes both rebuild an activation exactly: 1 unit on, or 3. Which does the loss prefer?"
back = "Neither: both lose 0. Only the L1 penalty prefers the sparse one."

[[cards]]
id = "why-sparse-autoencoder-wider-input"
type = "why"
front = "Why is a sparse autoencoder wider than its input, not narrower?"
back = "Superposition packs more features than numbers; unpacking them needs more units than numbers."

[[cards]]
id = "code-write-sae-loss-h"
type = "code"
front = "Write `sae_loss(h, f, D, l1)`: rebuild error plus the L1 penalty, each averaged over rows."
exercise = "sae-loss"
back = "`((h - f @ D) ** 2).sum(dim=-1).mean() + l1 * f.abs().sum(dim=-1).mean()`"

[[explainers]]
title = "An Intuitive Explanation of Sparse Autoencoders for LLM Interpretability"
by = "Adam Karvonen"
url = "https://adamkarvonen.github.io/machine_learning/2024/06/11/sae-intuitions.html"
kind = "article"
note = "Plain walkthrough with short PyTorch code, the sparsity-versus-accuracy trade-off, and how features get labelled."

[[explainers]]
title = "Scaling Monosemanticity: Extracting Interpretable Features from Claude 3 Sonnet"
by = "Templeton et al., Anthropic"
url = "https://transformer-circuits.pub/2024/scaling-monosemanticity/index.html"
kind = "article"
note = "Real features shown with the texts and images that light them, plus Golden Gate Bridge steering."

[[explainers]]
title = "Neuronpedia"
by = "Neuronpedia (open source)"
url = "https://www.neuronpedia.org/"
kind = "interactive"
note = "Browse SAE features of open models, see their top activating texts, and try steering yourself."
+++

## In one sentence
A sparse autoencoder (SAE) rewrites a model's activations as many features, mostly zero, so each one tends to mean one thing.

## Picture it
Describing a dish by naming which three of a thousand spices it uses. Breaks down where: the spices come unlabelled; people name each feature from the texts that light it up.

## How it works
Activations are the numbers a model computes at one layer, per token. An SAE's encoder turns each activation's d numbers into m feature strengths, m far bigger than d; a ReLU keeps them at 0 or above. The decoder's rows are the dictionary, one direction per feature; decoding adds them, each times its strength:

```python
def sae_encode(h, E, b):        # E: (m, d) weights, b: (m,) bias; (N, d) -> (N, m)
    return torch.relu(h @ E.T + b)
def sae_loss(h, f, D, l1=0.1):  # rebuild well, AND keep few features on
    return ((h - f @ D) ** 2).sum(dim=-1).mean() + l1 * f.abs().sum(dim=-1).mean()
```

Training lowers this loss over many activations; the penalty pushes most strengths to exactly 0. A bigger penalty weight: fewer features on, but a worse rebuild; SAEs are judged on both. Anthropic's "Golden Gate Bridge" feature in Claude 3 Sonnet, turned up, put the bridge into almost every answer.

## Worked example
Dictionary (and encoder): the superposition page's cat [0, 1], French [−0.87, −0.5], code [0.87, −0.5].
Encode French, h = [−0.87, −0.5]: dots with the rows −0.5, 1, −0.5; ReLU gives f = [0, 1, 0].
Decode: 1 × French = h, error 0. Penalty 0 + 1 + 0 = 1; times weight 0.1, loss 0.1.
Since cat + French + code = [0, 0], f = [1, 2, 1] also rebuilds h exactly: French plus that zero sum.
But its penalty is 1 + 2 + 1 = 4, loss 0.4: the penalty picks the code with one unit on.

```python check
import interpretability as ip
E, b, D = ip.toy_sae()
h, sparse, dense = ip.two_codes()
assert [round(v, 2) for v in (h @ E.T).tolist()[0]] == [-0.5, 1.0, -0.5] and ip.sae_encode(h, E, b).tolist() == [[0.0, 1.0, 0.0]]
assert torch.allclose(ip.sae_decode(sparse, D), h) and abs(ip.sae_loss(h, sparse, D).item() - 0.1) < 1e-6
assert torch.allclose(D.sum(dim=0), torch.zeros(2), atol=1e-6) and torch.allclose(ip.sae_decode(dense, D), h, atol=1e-6)
assert abs(ip.sae_loss(h, dense, D).item() - 0.4) < 1e-6
```

## The name
- **sparse**: few units on, the rest exactly 0.
- **L1**: a size found by adding up the entries' sizes.
- **dictionary**: the decoder's rows, one per feature.

## Try it
```python
import interpretability as ip
E, b, D = ip.toy_sae()                        # encoder, bias, dictionary: 3 features for 2 numbers
names, h = ip.sae_inputs()                    # cat, French, code, cat + French
for name, row in zip(names, ip.sae_encode(h, E, b).tolist()):
    print(name, [round(v, 2) for v in row])   # feature strengths, mostly 0
h1, sparse, dense = ip.two_codes()            # two exact codes for French
print("loss, sparse vs dense:", ip.sae_loss(h1, sparse, D).item(), ip.sae_loss(h1, dense, D).item())
print("cat, steered to 5:", ip.steer(h[:1], E, b, D, unit=0, value=5.0))
# Change: l1=0.0 in both sae_loss calls. Predict which code wins.
```

## Break it
- Set the bias `b` to 0.6 for every unit: predict how many units light up for cat alone, and what the penalty thinks of that.

## Exercises
### sae-loss
Write `sae_loss(h, f, D, l1)`: rebuild `f @ D`, take the squared error summed over each row's numbers, averaged over rows; add `l1` times the sum of each row's feature sizes, averaged over rows.

```python
def sae_loss(h, f, D, l1):
    ...
```
```python solution
def sae_loss(h, f, D, l1):
    rebuild = ((h - f @ D) ** 2).sum(dim=-1).mean()
    penalty = f.abs().sum(dim=-1).mean()
    return rebuild + l1 * penalty
```
```python test
import interpretability as ip
_, _, D = ip.toy_sae()
h, sparse, dense = ip.two_codes()
assert sae_loss(h, sparse, D, 0.1) is not None
assert abs(sae_loss(h, sparse, D, 0.1).item() - 0.1) < 1e-6, "exact rebuild, one unit at 1: loss = 0.1 x 1"
assert abs(sae_loss(h, dense, D, 0.1).item() - 0.4) < 1e-6, "the penalty counts every unit that's on"
assert abs(sae_loss(h, dense, D, 0.0).item()) < 1e-6, "no penalty: an exact rebuild costs nothing"
# Two rows: a perfect one, and all-zero features for an activation [3, 4] (error 9 + 16 = 25).
h2 = torch.tensor([[0.0, 1.0], [3.0, 4.0]])
f2 = torch.tensor([[1.0, 0.0, 0.0], [0.0, 0.0, 0.0]])
assert abs(sae_loss(h2, f2, D, 1.0).item() - (25 / 2 + 1 / 2)) < 1e-5, "sum within a row, average over rows"
```
