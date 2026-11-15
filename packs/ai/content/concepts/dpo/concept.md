+++
slug = "dpo"
tier = "core"
review = "checked"

why = "It gets most of the benefit of preference training with no reward model and no sampling loop."
key_points = ["Compare how much the model's likelihood of each reply changed", "Push the preferred reply's gain above the rejected one's", "A frozen copy of the starting model acts as the leash"]

[pretest]
question = "Can this method learn from a preferred reply the model itself never wrote?"
answer = "Yes; it learns directly from given pairs of replies."

[mistake]
wrong = "DPO always makes the preferred reply more likely than it was before."
right = "Only the gap between gains matters: the preferred reply can even get less likely, as long as the rejected one drops further."

[paper]
title = "Direct Preference Optimization: Your Language Model is Secretly a Reward Model"
authors = ["Rafael Rafailov", "Archit Sharma", "Eric Mitchell", "Stefano Ermon", "Christopher D. Manning", "Chelsea Finn"]
venue = "Advances in Neural Information Processing Systems (NeurIPS) 36, 2023"
year = 2023
arxiv = "2305.18290"
doi = "10.52202/075280-2338"
url = ""

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "loss, beta = 0.5", x = [-4, -3, -2, -1, 0, 1, 2, 3, 4], y = [2.127, 1.701, 1.313, 0.974, 0.693, 0.474, 0.313, 0.201, 0.127] },
  { label = "loss, beta = 2", x = [-4, -3, -2, -1, 0, 1, 2, 3, 4], y = [8.0, 6.002, 4.018, 2.127, 0.693, 0.127, 0.018, 0.002, 0.0] },
]

[[cards]]
id = "predict-chosen-rejected-replies-both"
type = "predict"
front = "Chosen and rejected replies both gained +1 log-probability over the frozen model. What is the margin?"
back = "Zero: equal gains cancel, so the loss stays at its starting 0.693."

[[cards]]
id = "name-dpo-called-direct"
type = "name"
front = "Why is DPO called \"direct\"?"
back = "The preference pairs train the model itself: no reward model, no sampling loop."

[[cards]]
id = "order-put-dpo-loss-computation"
type = "order"
front = "Put one DPO loss computation in order?"
items = ["log-probability of each reply, now and in the frozen model", "gain = now minus frozen, for each reply", "margin = chosen gain minus rejected gain", "loss = -log sigmoid(beta × margin)"]
back = "Log-probabilities, gains, margin, then -log sigmoid(beta × margin)."

[[explainers]]
title = "Reinforcement Learning from Human Feedback: Direct Alignment Algorithms"
by = "Nathan Lambert (rlhfbook.com)"
url = "https://rlhfbook.com/c/08-direct-alignment#how-dpo-works"
kind = "article"
note = "Implicit reward, beta and the reference model, plus a sketch of 'preference displacement'."

[[explainers]]
title = "Fine-tune Llama 2 with DPO"
by = "Kashif Rasul, Younes Belkada, Leandro von Werra (Hugging Face)"
url = "https://huggingface.co/blog/dpo-trl"
kind = "article"
note = "Practical DPO with TRL: why no reward model or sampling is needed, typical beta 0.1–0.5."

[[explainers]]
title = "Direct Preference Optimization (DPO) explained: Bradley-Terry model, log probabilities, math"
by = "Umar Jamil"
url = "https://www.youtube.com/watch?v=hvGa5Mba4c8"
kind = "video"
note = "Whiteboard derivation from Bradley-Terry to the DPO loss, including how log-probs are computed."
+++

## In one sentence
DPO (direct preference optimization) learns straight from preference pairs: make the preferred reply likelier than the rejected one, with no reward model or sampling.

## Picture it
You get two sample letters, one marked better, and shift your style toward it and away from the other. Breaks down where: you learn only from letters you're shown; unlike RLHF, you never write new ones to try.

## How it works
For each pair, measure each reply's gain: its log-probability under the model now, minus under the frozen SFT model. The margin is the chosen reply's gain minus the rejected reply's gain.

The loss is the reward model's pairwise loss applied to β × margin: 0.693 at the start (margin 0), shrinking as the margin grows. Training raises the chosen reply and lowers the rejected one, relative to where each started. β (beta) sets the push; the frozen copy acts as the KL leash.

## Worked example
Log-probabilities are negative; nearer 0 is likelier. Chosen reply: frozen −10, now −8 → gain +2. Rejected reply: frozen −9, now −10 → gain −1.
Margin = 2 − (−1) = 3. With β = 0.5: β × margin = 1.5.
Loss = −log(sigmoid(1.5)) = −log(0.818) = 0.201, down from −log(sigmoid(0)) = −log(0.5) = 0.693 at the start.
Another pair: chosen −10 → −11 (gain −1), rejected −9 → −13 (gain −4). Margin = −1 − (−4) = 3 again, loss 0.201 again.
Yet the chosen reply got less likely: only the gap is trained.
```python check
import math
gain_c, gain_r = -8 - (-10), -10 - (-9)
assert (gain_c, gain_r) == (2, -1)
margin = gain_c - gain_r
assert margin == 3 and 0.5 * margin == 1.5
sig = 1 / (1 + math.exp(-1.5))
assert round(sig, 3) == 0.818 and round(-math.log(sig), 3) == 0.201
assert round(-math.log(0.5), 3) == 0.693
gain_c2, gain_r2 = -11 - (-10), -13 - (-9)
assert (gain_c2, gain_r2) == (-1, -4) and gain_c2 - gain_r2 == 3 and -11 < -10
import preference as pref
loss2, margin2 = pref.dpo_loss(torch.tensor([-11.0]), torch.tensor([-13.0]), torch.tensor([-10.0]), torch.tensor([-9.0]), beta=0.5)
assert margin2.item() == 3 and round(loss2.item(), 3) == 0.201
```

## The name
- **direct**: no separate reward model and no RL sampling loop; the pairs train the model itself.
- **preference optimization**: trained on "A beat B" pairs, not on example answers.

## Try it
```python
import preference as pref
frozen_c, frozen_r = torch.tensor([-10.0]), torch.tensor([-9.0])
for now_c, now_r in [(-10.0, -9.0), (-8.0, -10.0), (-11.0, -13.0), (-12.0, -8.0)]:
    loss, margin = pref.dpo_loss(torch.tensor([now_c]), torch.tensor([now_r]), frozen_c, frozen_r, beta=0.5)
    print("chosen", now_c, "rejected", now_r, "margin", margin.item(), "loss", round(loss.item(), 3))
```

## Break it
- Drop the frozen model and use raw log-probabilities — how can the model now shrink the loss without learning the preference?
- Set β to 0 — why does the loss never move from 0.693?

## Exercises

### dpo-loss
Implement `dpo_loss`: given the four already-summed reply log-probabilities, return `(loss, margin)`: the margin averaged over the batch, and the DPO loss on it.

```python
def dpo_loss(pi_chosen, pi_rejected, ref_chosen, ref_rejected, beta=0.5):
    ...  # your code
```
```python solution
def dpo_loss(pi_chosen, pi_rejected, ref_chosen, ref_rejected, beta=0.5):
    margin = (pi_chosen - ref_chosen) - (pi_rejected - ref_rejected)
    loss = -torch.log(torch.sigmoid(beta * margin)).mean()
    return loss, margin.mean()
```
```python test
import math

# Untrained policy: pi == ref everywhere, so every margin is exactly 0.
pi_c = torch.tensor([-5.0, -3.0])
pi_r = torch.tensor([-5.0, -3.0])
loss, margin = dpo_loss(pi_c, pi_r, pi_c, pi_r, beta=0.5)
assert torch.isclose(margin, torch.tensor(0.0), atol=1e-5)
assert torch.isclose(loss, torch.tensor(math.log(2.0)), atol=1e-4)   # -log(sigmoid(0)) = log 2

# The worked example: gains +2 and -1, margin 3, loss 0.201.
loss1, margin1 = dpo_loss(torch.tensor([-8.0]), torch.tensor([-10.0]), torch.tensor([-10.0]), torch.tensor([-9.0]))
assert torch.isclose(margin1, torch.tensor(3.0)) and abs(loss1.item() - 0.2014) < 1e-3

# Edge case: beta=0 erases the signal -- loss is log(2) however far the policy moved.
loss0, _ = dpo_loss(torch.tensor([-1.0]), torch.tensor([-9.0]), torch.tensor([-5.0]), torch.tensor([-5.0]), beta=0.0)
assert torch.isclose(loss0, torch.tensor(math.log(2.0)), atol=1e-4)

# Moving TOWARD the rejected reply (negative margin) costs more than the start.
loss_bad, margin_bad = dpo_loss(torch.tensor([-9.0]), torch.tensor([-1.0]),
                                 torch.tensor([-5.0]), torch.tensor([-5.0]), beta=0.5)
assert margin_bad.item() < 0 and loss_bad.item() > math.log(2.0)
```
