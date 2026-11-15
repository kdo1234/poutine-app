+++
slug = "reward-model"
tier = "core"
review = "checked"
code = ["reward-model"]

why = "To train toward answers people like, you first need a model that scores how much they'd like one."
key_points = ["It is a GPT with a one-number output head", "It learns from pairs: the chosen reply should score higher", "Only score differences matter, turned into a win probability"]

[pretest]
question = "Why ask people 'which of two replies is better?' instead of 'score this from 1 to 10'?"
answer = "People compare more consistently than they score."

[mistake]
wrong = "The reward model knows which replies are correct and scores them by truth."
right = "It only learned which of two replies people picked, so a confident, polished wrong reply can still score high."

[paper]
title = "Deep reinforcement learning from human preferences"
authors = ["Paul F. Christiano", "Jan Leike", "Tom B. Brown", "Miljan Martic", "Shane Legg", "Dario Amodei"]
venue = "Advances in Neural Information Processing Systems (NeurIPS) 30, 2017"
year = 2017
arxiv = "1706.03741"
doi = ""       # VERIFY: no DOI confirmed for the NeurIPS proceedings version.
url = ""

[viz]
primitive = "line"
[viz.params]
[[viz.params.series]]
label = "sigmoid(score gap) = chance the chosen reply wins"
x = [-6.0, -5.5, -5.0, -4.5, -4.0, -3.5, -3.0, -2.5, -2.0, -1.5, -1.0, -0.5, 0.0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0, 5.5, 6.0]
y = [0.002, 0.004, 0.007, 0.011, 0.018, 0.029, 0.047, 0.076, 0.119, 0.182, 0.269, 0.378, 0.5, 0.622, 0.731, 0.818, 0.881, 0.924, 0.953, 0.971, 0.982, 0.989, 0.993, 0.996, 0.998]
[[viz.params.series]]
label = "gap 1 gives 0.73"
x = [1.0, 1.0, -6.0]
y = [0.0, 0.731, 0.731]

[[cards]]
id = "why-collect-replies-better-instead"
type = "why"
front = "Why collect \"which of two replies is better?\" instead of scores out of 10?"
back = "People compare more consistently than they score, and only score gaps matter."

[[cards]]
id = "predict-chosen-rejected-replies-get"
type = "predict"
front = "The chosen and rejected replies get equal scores. What win chance does the model give the chosen one?"
back = "0.5: sigmoid(0) = 0.5, a coin flip."

[[cards]]
id = "shape-batch-b-replies-each"
type = "shape"
front = "A batch of B replies, each T tokens, goes through the reward model. What shape comes out?"
back = "(B,)"

[[explainers]]
title = "Reinforcement Learning from Human Feedback: Reward Modeling"
by = "Nathan Lambert (rlhfbook.com)"
url = "https://rlhfbook.com/c/05-reward-models#training-a-bradley-terry-reward-model"
kind = "article"
note = "Bradley-Terry loss plus a figure of the scalar head read at the final token."

[[explainers]]
title = "RLHF: Reinforcement Learning from Human Feedback (Phase 3.1: Reward model)"
by = "Chip Huyen"
url = "https://huyenchip.com/2023/05/02/rlhf.html#3_1_reward_model"
kind = "article"
note = "Shows the comparison-labelling interface and the −log σ(s_w − s_l) loss in plain terms."
+++

## In one sentence
A reward model reads a whole reply and outputs one score for how much people would like it.

## Picture it
A judge who only ever answers "which of two is better?", yet learns to score anything, as chess ratings come purely from who beat whom. Breaks down where: this judge can be fooled; a reply can score high without being good.

## How it works
People find "which of two replies is better?" easier than scoring out of 10, so the data is pairs: a chosen reply and a rejected one.

The model is the GPT with its `lm_head` swapped for a one-number head, read at the last token, which has seen the whole reply. Training pushes the chosen score above the rejected one:

$$P(\text{chosen wins}) = \sigma(r_{\text{chosen}} - r_{\text{rejected}})$$

In words: σ (sigmoid) turns the score gap into a probability: a gap of 0 gives 50%, a big gap nears 100%. The loss is minus its log, as in cross-entropy. Only gaps matter.

## Worked example
Chosen scores 2.0, rejected 1.0: the gap is 1.
sigmoid(1) = 0.73: "73% chance people prefer the chosen reply". Loss = −log 0.73 = 0.31.
Scores the other way round (gap −1): sigmoid(−1) = 0.27, loss = −log 0.27 = 1.31. The wrong order costs more.
Scores 102 and 101: same gap, same 0.73.
```python check
import math
sig = lambda g: 1 / (1 + math.exp(-g))
assert round(sig(2.0 - 1.0), 2) == 0.73 and round(-math.log(sig(1.0)), 2) == 0.31
assert round(sig(-1.0), 2) == 0.27 and round(-math.log(sig(-1.0)), 2) == 1.31
assert abs(sig(102 - 101) - sig(1.0)) < 1e-12
```

## The name
- **reward**: reinforcement learning's word for "score".
- **sigmoid (σ)**: an S-curve squashing any number into 0 to 1. σ also means spread.
- **Bradley–Terry**: the rule "win chance = sigmoid(score gap)".

## Try it
```python
import preference as pref
chosen, rejected = torch.tensor([2.0, 0.5]), torch.tensor([1.0, 1.5])
print("win chances:", pref.bradley_terry_prob(chosen, rejected))           # pair 2 is in the wrong order
print("loss:", pref.bradley_terry_loss(chosen, rejected).item())
print("add 100:", pref.bradley_terry_prob(chosen + 100, rejected + 100))   # only gaps matter
rm = pref.RewardModel(pref.toy_policy())      # an untrained toy GPT + a one-number head
c, r = pref.toy_preference_pairs()
print("scores for 4 replies:", rm(c).shape)
```

## Break it
- Read the score from the first token instead of the last. What can the score no longer depend on?
- Add 5 to every reward the model outputs. What happens to the loss, and why?

## Exercises

### bradley-terry-loss
Implement the win chance `sigmoid(chosen − rejected)` and the loss: minus the log of that chance, averaged over pairs.

```python
def bradley_terry_prob(reward_a, reward_b):
    ...  # chance that a is preferred over b

def bradley_terry_loss(reward_chosen, reward_rejected):
    ...  # mean of -log(win chance of the chosen reply)
```
```python solution
def bradley_terry_prob(reward_a, reward_b):
    return torch.sigmoid(reward_a - reward_b)

def bradley_terry_loss(reward_chosen, reward_rejected):
    return -torch.log(bradley_terry_prob(reward_chosen, reward_rejected)).mean()
```
```python test
# Equal rewards: a coin flip, and the loss is log 2.
ra, rb = torch.tensor([1.0, 1.0]), torch.tensor([1.0, 1.0])
assert torch.allclose(bradley_terry_prob(ra, rb), torch.tensor([0.5, 0.5]), atol=1e-5)
assert abs(bradley_terry_loss(ra, rb).item() - 0.6931) < 1e-3

# Only the gap matters.
p1 = bradley_terry_prob(torch.tensor([2.0]), torch.tensor([1.0]))
p2 = bradley_terry_prob(torch.tensor([102.0]), torch.tensor([101.0]))
assert torch.allclose(p1, p2, atol=1e-5) and abs(p1.item() - 0.7311) < 1e-3

# The wrong order costs more than the right order.
assert bradley_terry_loss(torch.tensor([1.0]), torch.tensor([2.0])).item() > bradley_terry_loss(torch.tensor([2.0]), torch.tensor([1.0])).item()
```
