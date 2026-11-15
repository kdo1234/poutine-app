+++
slug = "representation-collapse"
tier = "core"
review = "checked"
code = ["representation-collapse"]

why = "Training two views to match sounds sensible, yet its laziest solution scores perfectly and learns nothing."
key_points = ["Matching views alone is solved by one output for everything", "Negatives, as in CLIP, keep different things apart", "Or a slow target copy, or a penalty on small spread"]

[pretest]
question = "An encoder must give two photos of the same cat matching vectors. What's the laziest way to score perfectly?"
answer = "Output the same vector for every photo."

[mistake]
wrong = "A loss of zero means the model has learned the task."
right = "Outputting one vector for everything also gives zero matching loss: a perfect score, and nothing learned."

[paper]
title = "Bootstrap Your Own Latent: A New Approach to Self-Supervised Learning"
authors = ["Jean-Bastien Grill", "Florian Strub", "Florent Altché", "Corentin Tallec", "Pierre H. Richemond", "et al."]
venue = "NeurIPS 2020"
year = 2020
arxiv = "2006.07733"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
xRange = [0, 10]
[[viz.params.series]]
label = "matching loss"
x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
y = [1.0, 0.64, 0.41, 0.262, 0.168, 0.107, 0.069, 0.044, 0.028, 0.018, 0.012]
[[viz.params.series]]
label = "spread of outputs (largest − smallest)"
x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
y = [2.0, 1.6, 1.28, 1.024, 0.819, 0.655, 0.524, 0.419, 0.336, 0.268, 0.215]

[[cards]]
id = "name-representation-collapse"
type = "name"
front = "What is representation collapse?"
back = "The encoder gives every input the same vector, so matching loss is 0."

[[cards]]
id = "predict-collapsed-encoder-scored-clip"
type = "predict"
front = "A collapsed encoder is scored with CLIP's contrastive loss on 2 pairs (temperature 1). Is the loss 0?"
back = "No: every pairing looks equally right, so it's log 2 ≈ 0.69."

[[cards]]
id = "why-byol-s-target-encoder"
type = "why"
front = "Why does BYOL's target encoder get no gradient?"
back = "So the loss can't pull both sides to one answer; the target just drifts slowly."

[[explainers]]
title = "Self-supervised learning: The dark matter of intelligence"
by = "Yann LeCun and Ishan Misra (Meta AI)"
url = "https://ai.meta.com/blog/self-supervised-learning-the-dark-matter-of-intelligence/"
kind = "article"
note = "Diagrams of joint-embedding twins, why they collapse, and contrastive versus non-contrastive fixes."

[[explainers]]
title = "Contrastive Representation Learning (section: BYOL)"
by = "Lilian Weng"
url = "https://lilianweng.github.io/posts/2021-05-31-contrastive/#byol"
kind = "article"
note = "BYOL's online/target networks, predictor and EMA, with the batch-norm debate on why it doesn't collapse."
+++

## In one sentence
Collapse is when an encoder trained only to make two views agree outputs one vector for everything: zero loss, nothing learned.

## Picture it
Twins graded only on matching each other both write "42" on every test: perfect marks, nothing learned. Breaks down where: nobody cheats; gradient descent takes the easiest slope.

## How it works
Train an encoder to give two views of one thing (two crops of a photo) the same vector. One vector for every input makes every pair match: collapse. Fix one, negatives: CLIP's contrastive loss pushes different things apart; one vector for a batch of N scores log N, not 0. Fix two, BYOL (Bootstrap Your Own Latent): the trained ("online") encoder plus a small predictor guesses a target encoder's output. The target gets no gradient ("stop-gradient"); it creeps toward the online encoder by an exponential moving average (EMA):

```python
return decay * target + (1 - decay) * online   # 0.99 old + 0.01 new
```

Unproven, but it works. Fix three, VICReg (variance-invariance-covariance regularization) and Barlow Twins: penalise a small spread of outputs across the batch, the spread in the chart.

## Worked example
Encoder: output = w × input. Each thing x has views x + 0.5 and x − 0.5, so for thing 2: 2.5 and 1.5.
Matching loss = (2.5w − 1.5w)² = w². Start w = 1: loss 1, slope 2w = 2.
One step with lr 0.1: w = 1 − 0.1 × 2 = 0.8, loss 0.64. Every step multiplies w by 0.8.
After 20 steps w ≈ 0.01: things 1, 2 and 3 all come out near 0. Collapsed.
A target copy of w at 1, updated by EMA (decay 0.99): 0.99 × 1 + 0.01 × 0.8 = 0.998.

```python check
import self_supervised as ss
hist = ss.collapse_run(torch.tensor([1.0, 2.0, 3.0]), noise=0.5, w=1.0, lr=0.1, steps=20)
assert abs(hist[1][0] - 0.8) < 1e-6 and abs(hist[1][1] - 0.64) < 1e-6 and abs(hist[0][1] - 1.0) < 1e-6
assert round(hist[20][0], 2) == 0.01 and round(0.8 ** 20, 2) == 0.01
assert max(abs(hist[20][0] * x) for x in (1, 2, 3)) < 0.04
assert abs(ss.ema_update(torch.tensor(1.0), torch.tensor(0.8), 0.99).item() - 0.998) < 1e-6
```

## The name
- **representation**: the vector an encoder gives an input.
- **exponential**: each step keeps 99% of the old value.

## Try it
```python
import self_supervised as ss
for w, loss, spread in ss.collapse_run(torch.tensor([1.0, 2.0, 3.0]), steps=20)[::5]:
    print(f"w {w:.3f}  matching loss {loss:.4f}  spread of outputs {spread:.3f}")
same = ss.collapsed_encoder(torch.zeros(3, 4))            # one vector for 3 inputs
print("matching loss:", ss.matching_loss(same, same).item())
print("contrastive loss:", round(ss.contrastive_loss(same, same).item(), 3))   # log 3
print("spread penalty:", ss.spread_penalty(same).item(), "vs", ss.spread_penalty(torch.tensor([[1.0], [2.0], [3.0]])).item())
# Change: lr=0.4 in collapse_run. Predict how fast w reaches 0.
```

## Break it
- Pass `noise=0.0` to `collapse_run`, so both views are identical: predict the slope, and whether w still shrinks.
- Call `ss.ema_update(target, online, decay=0.0)`: predict what the target becomes, and why BYOL keeps decay near 1.
