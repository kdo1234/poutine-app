+++
slug = "rlhf"
tier = "core"
review = "checked"
code = ["kl-divergence"]

why = "This is how chat models learned to be helpful: optimize for human preferences without drifting into nonsense."
key_points = ["Sample replies, score them with the reward model, reinforce better ones", "A clip limits how far each update moves the model", "A penalty keeps outputs close to the original fine-tuned model"]

[pretest]
question = "Without a leash, what happens when training keeps maximizing a learned reward model's score?"
answer = "The model finds odd text that fools the scorer."

[mistake]
wrong = "During RLHF, people read and rate every reply the model writes."
right = "People label pairs once, to train the reward model; during RL, the reward model scores the thousands of sampled replies."

[paper]
title = "Training Language Models to Follow Instructions with Human Feedback"
authors = ["Long Ouyang", "et al."]
venue = "Advances in Neural Information Processing Systems 35 (NeurIPS 2022)"
year = 2022
arxiv = "2203.02155"
doi = ""
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [
  { id = "prompt", label = "prompt" },
  { id = "tuned", label = "tuned model" },
  { id = "reply", label = "its reply" },
  { id = "rm", label = "reward model" },
  { id = "kl", label = "KL vs frozen" },
  { id = "score", label = "score − 0.1×KL" },
  { id = "ppo", label = "PPO update" },
  { id = "next", label = "next round" },
]
edges = [
  { from = "prompt", to = "tuned" },
  { from = "tuned", to = "reply" },
  { from = "reply", to = "rm" },
  { from = "reply", to = "kl" },
  { from = "rm", to = "score" },
  { from = "kl", to = "score" },
  { from = "score", to = "ppo", op = "clip ±20%" },
  { from = "ppo", to = "next", op = "repeat" },
]

[[cards]]
id = "predict-tuned-model-s-next"
type = "predict"
front = "The tuned model's next-token probabilities exactly match the frozen SFT model's. What is the KL penalty?"
back = "Zero: KL is 0 only when the two distributions match."

[[cards]]
id = "predict-drop-kl-penalty-keep"
type = "predict"
front = "Drop the KL penalty and keep training against the reward model. What do the replies turn into?"
back = "Odd text the reward model happens to score highly: reward hacking."

[[cards]]
id = "order-put-rlhf-pipeline-order"
type = "order"
front = "Put the RLHF pipeline in order?"
items = ["SFT on example chats", "train a reward model on preference pairs", "PPO against the reward model, with a KL leash"]
back = "SFT, then a reward model, then PPO with a KL leash."

[[explainers]]
title = "Illustrating Reinforcement Learning from Human Feedback (RLHF)"
by = "Nathan Lambert, Louis Castricato, Leandro von Werra, Alex Havrilla (Hugging Face)"
url = "https://huggingface.co/blog/rlhf#rlhf-lets-take-it-step-by-step"
kind = "article"
note = "The canonical three-stage diagrams, including the loop: reward score minus λ × KL, then PPO update."

[[explainers]]
title = "Reinforcement Learning from Human Feedback: Regularization"
by = "Nathan Lambert (rlhfbook.com)"
url = "https://rlhfbook.com/c/15-regularization#kl-divergence-in-rl-optimization"
kind = "article"
note = "Focused explanation of the KL leash and why it stops reward hacking."
+++

## In one sentence
RLHF (reinforcement learning from human feedback) turns the SFT model into an assistant: sample replies, score them with the reward model, make better ones likelier.

## Picture it
A new hire revises drafts for a manager's scores, on a mentor's leash: improve, but stay close to how you wrote on day one. Breaks down where: the "manager" is a learned model that can be fooled; that's why the leash exists.

## How it works
Sample replies, score them with the reward model, and apply policy gradient so above-average replies get likelier. Two leashes stop it drifting too far.

PPO (proximal policy optimization) caps each step: once a token's probability has moved about 20% this round, it stops pushing.

A KL (Kullback-Leibler) penalty charges for drift: how far the next-token probabilities have moved from the frozen SFT model's. Unleashed, the model finds odd text that fools the reward model: "reward hacking".

## Worked example
Frozen SFT model: "yes" 0.5, "no" 0.5. Tuned model: "yes" 0.8, "no" 0.2.
KL adds up, over each possible token, tuned × log(tuned ÷ frozen): 0.8 × log(0.8 ÷ 0.5) + 0.2 × log(0.2 ÷ 0.5)
   = 0.8 × 0.470 + 0.2 × (−0.916) = 0.376 − 0.183 = 0.193
Penalty with weight 0.1: 0.1 × 0.193 ≈ 0.019 off the score. Unchanged model: KL = 0.
PPO: in a good reply, a token whose probability doubled (ratio new ÷ old = 2.0) counts as 1.2, not 2.0.
```python check
import math
kl = 0.8 * math.log(0.8 / 0.5) + 0.2 * math.log(0.2 / 0.5)
assert round(math.log(1.6), 3) == 0.470 and round(math.log(0.4), 3) == -0.916
assert round(0.8 * 0.470, 3) == 0.376 and round(0.2 * -0.916, 3) == -0.183
assert round(kl, 3) == 0.193 and round(0.1 * kl, 3) == 0.019
assert 0.5 * math.log(0.5 / 0.5) + 0.5 * math.log(0.5 / 0.5) == 0
ratio, advantage = 2.0, 1.0
assert min(ratio * advantage, min(max(ratio, 0.8), 1.2) * advantage) == 1.2
```

## The name
- **RLHF**: the whole pipeline (SFT, reward model, PPO), not one algorithm.
- **proximal**: "stay close".
- **KL divergence**: how different two probability lists are; 0 when they match.
- **alignment**: the goal; RLHF is one method.

## Try it
```python
import preference as pref
frozen = torch.log(torch.tensor([0.5, 0.5]))
for p_yes in [0.5, 0.6, 0.8, 0.99]:
    tuned = torch.log(torch.tensor([p_yes, 1 - p_yes]))
    print("P(yes) =", p_yes, " KL =", round(pref.kl_divergence(tuned, frozen).item(), 3))
print("PPO clips ratios", torch.tensor([0.5, 1.0, 2.0]).clamp(0.8, 1.2))
```

## Break it
- Set the KL weight to 0 — what does the model do once it finds text the reward model overrates, and why?
- Widen PPO's clip from 20% to 1000% — what can one unlucky batch now do to the model?
