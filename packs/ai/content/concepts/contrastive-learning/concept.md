+++
slug = "contrastive-learning"
tier = "core"
review = "draft"
code = ["contrastive-learning"]

why = "CLIP, sentence encoders and the vectors behind embedding search all learn this way, with no labels."
key_points = ["Each anchor must pick its partner out of the batch", "InfoNCE: softmax over similarities, cross-entropy with the partner as the right class", "More negatives make a harder test; without them everything collapses"]

[pretest]
question = "Contrastive learning uses no labels. Where do the right answers come from?"
answer = "Pairs that make themselves: two crops of one photo, or a photo and its caption."

[mistake]
wrong = "Contrastive learning needs someone to label what each picture shows."
right = "The pairs make themselves: two crops of one photo belong together, and every other photo in the batch is a negative."

[paper]
title = "Representation Learning with Contrastive Predictive Coding"
authors = ["Aaron van den Oord", "Yazhe Li", "Oriol Vinyals"]
venue = "arXiv preprint"
year = 2018
arxiv = "1807.03748"
doi = ""
url = ""

[viz]
primitive = "distribution"
[viz.params]
labels = ["positive (0.8)", "negative (0)", "negative (−1)"]
logits = [0.8, 0.0, -1.0]
controls = ["temperature"]

[[cards]]
id = "why-infonce-really-just-cross"
type = "why"
front = "Why is InfoNCE really just cross-entropy?"
back = "It's a softmax over candidates, and the positive is the right class."

[[cards]]
id = "predict-same-encoder-but-batch"
type = "predict"
front = "Same encoder, but the batch grows from 8 pairs to 128. Does the InfoNCE loss rise or fall?"
back = "Rises: each anchor must now beat 127 negatives instead of 7."

[[cards]]
id = "code-write-info-nce-sims"
type = "code"
front = "Write `info_nce(sims, temperature)`: index 0 of `sims` is the positive; return −log of its softmax share."
exercise = "info-nce"
back = "`-torch.log(torch.softmax(sims / temperature, dim=0)[0])`"

[[explainers]]
title = "Contrastive Representation Learning (section: InfoNCE)"
by = "Lilian Weng"
url = "https://lilianweng.github.io/posts/2021-05-31-contrastive/#infonce"
kind = "article"
note = "The losses side by side, then SimCLR, large batches, hard negatives and sentence embeddings."

[[explainers]]
title = "Advancing Self-Supervised and Semi-Supervised Learning with SimCLR"
by = "Ting Chen and Geoffrey Hinton (Google Research)"
url = "https://research.google/blog/advancing-self-supervised-and-semi-supervised-learning-with-simclr/"
kind = "article"
note = "The authors' post: two augmented views of one image pulled together, with the pipeline diagram."
+++

## In one sentence
Contrastive learning trains an encoder to give matching pairs similar vectors and the rest of the batch different ones, without labels.

## Picture it
A police lineup: the witness must pick the real suspect from several stand-ins. Breaks down where: the stand-ins are the batch's other examples, and one may secretly match.

## How it works
Each anchor has one positive, its partner, and many negatives. InfoNCE (info noise-contrastive estimation) scores every candidate by similarity s, the dot product of length-1 vectors, divided by a temperature τ:

$$L = -\log \frac{e^{s_{+}/\tau}}{\sum_j e^{s_j/\tau}}$$

In words: softmax over the candidates, then cross-entropy with the positive as the right class. More negatives make a harder test, so bigger batches help. SimCLR (simple framework for contrastive learning) pairs two random crops or recolourings of one photo. CLIP pairs a photo with its caption; sentence encoders pair a sentence with itself, run twice with different dropout; embedding-search vectors train alike. Without negatives, everything collapses to one vector.

## Worked example
Anchor (1, 0); positive (0.8, 0.6); negatives (0, 1) and (−1, 0); all length 1, τ = 1.
Similarities 0.8, 0 and −1; exponentials 2.23, 1 and 0.37; sum 3.59.
Positive's share 2.23 / 3.59 = 0.62, so loss = −log 0.62 = 0.48. Pure guessing: log 3 = 1.10.
Drop the (−1, 0) negative: loss 0.37, an easier test.
τ = 0.5 doubles every gap: share 0.81, loss 0.21.

```python check
import math, representation as rep
a = torch.tensor([1.0, 0.0])
c = torch.tensor([[0.8, 0.6], [0.0, 1.0], [-1.0, 0.0]])
assert [round(v, 2) for v in rep.similarities(a, c).tolist()] == [0.8, 0.0, -1.0]
assert [round(math.exp(v), 2) for v in (0.8, 0.0, -1.0)] == [2.23, 1.0, 0.37]
assert round(math.exp(0.8) + 1 + math.exp(-1), 2) == 3.59 and round(rep.positive_share(a, c), 2) == 0.62
assert round(rep.info_nce(a, c).item(), 2) == 0.48 and round(rep.guessing_loss(3), 2) == 1.10
assert round(rep.info_nce(a, c[:2]).item(), 2) == 0.37
assert round(rep.positive_share(a, c, 0.5), 2) == 0.81 and round(rep.info_nce(a, c, 0.5).item(), 2) == 0.21
```

## The name
- **positive / negative**: the partner, and the stand-ins it must beat; not a number's sign.
- **InfoNCE**: telling the real partner from "noise"; "info" for the information a pair shares.

## Try it
```python
import math, representation as rep
anchor = torch.tensor([1.0, 0.0])
cands = torch.tensor([[0.8, 0.6], [0.0, 1.0], [-1.0, 0.0]])   # row 0 is the positive
for t in (1.0, 0.5, 0.1):
    print(f"temperature {t}: loss {rep.info_nce(anchor, cands, t).item():.3f}")
torch.manual_seed(0)
for n in (2, 8, 32):                          # in-batch negatives: n - 1 per anchor
    a, b = rep.two_views(torch.randn(n, 8), noise=0.3)
    print(f"batch {n}: loss {rep.batch_info_nce(a, b, 0.5).item():.2f}  guessing {math.log(n):.2f}")
# Change: noise=1.0. Predict whether the loss moves toward guessing.
```

## Break it
- Set the temperature to 100: predict the loss, given every candidate's share heads toward 1/3.
- Pass `a` with every row identical to `batch_info_nce(a, a)`: predict the loss, and why a collapsed encoder can't beat guessing.

## Exercises
### info-nce
Write `info_nce(sims, temperature)`. `sims` is a 1-D tensor of similarities; index 0 is the positive, the rest are negatives. Return −log of the positive's softmax share after dividing by the temperature.

```python
def info_nce(sims, temperature=1.0):
    ...
```
```python solution
def info_nce(sims, temperature=1.0):
    shares = torch.softmax(sims / temperature, dim=0)
    return -torch.log(shares[0])
```
```python test
import math
loss = info_nce(torch.tensor([0.8, 0.0, -1.0]))
assert loss is not None and abs(float(loss) - 0.4791) < 1e-3, "the worked example: 0.48"
assert abs(float(info_nce(torch.tensor([0.8, 0.0, -1.0]), 0.5)) - 0.2064) < 1e-3, "divide by the temperature"
# Edge case: all scores equal is pure guessing, log k.
assert abs(float(info_nce(torch.tensor([0.3, 0.3, 0.3, 0.3]))) - math.log(4)) < 1e-5
# Edge case: a positive far ahead costs almost nothing.
assert float(info_nce(torch.tensor([1.0, -1.0]), 0.01)) < 1e-6
```
