+++
slug = "policy-gradient"
tier = "core"
review = "checked"
code = ["policy-gradient"]

why = "You cannot backpropagate through picking a random word; this is how a score still trains the model."
key_points = ["Sample replies from the model and score each one", "Advantage is the score minus the average score", "Raise each reply's log-probability in proportion to its advantage"]

[pretest]
question = "Sampled replies score 3, 1 and 2. Which one becomes less likely?"
answer = "The one scoring 1: it is below the average of 2."

[mistake]
wrong = "Like SFT, the model is shown the right reply and learns to copy it."
right = "It never sees a right reply. It only learns whether its own sampled reply scored above or below average, and shifts probability accordingly."

[paper]
title = "Simple Statistical Gradient-Following Algorithms for Connectionist Reinforcement Learning"
authors = ["Ronald J. Williams"]
venue = "Machine Learning, vol. 8"
year = 1992
arxiv = ""
doi = "10.1007/BF00992696"
url = ""

[viz]
primitive = "line"
[viz.params]
[[viz.params.series]]
label = "P(answer scoring 1.0)"
x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
y = [0.333, 0.434, 0.548, 0.657, 0.744, 0.805, 0.846, 0.875, 0.895, 0.91, 0.922, 0.931, 0.938]
[[viz.params.series]]
label = "P(answer scoring 0.5)"
x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
y = [0.333, 0.311, 0.264, 0.207, 0.157, 0.121, 0.095, 0.078, 0.065, 0.056, 0.049, 0.043, 0.039]
[[viz.params.series]]
label = "P(answer scoring 0.2)"
x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
y = [0.333, 0.255, 0.188, 0.136, 0.099, 0.075, 0.059, 0.047, 0.04, 0.034, 0.03, 0.026, 0.023]
[[viz.params.series]]
label = "expected (average) reward"
x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
y = [0.567, 0.641, 0.718, 0.788, 0.842, 0.88, 0.905, 0.923, 0.936, 0.945, 0.952, 0.958, 0.962]

[[cards]]
id = "why-not-just-backpropagate-reward"
type = "why"
front = "Why not just backpropagate the reward through the model's sampled reply?"
back = "Picking a random token has no slope, and the score comes from outside."

[[cards]]
id = "predict-three-sampled-replies-score"
type = "predict"
front = "Three sampled replies score 3, 1 and 2. Whose probability goes down?"
back = "The one scoring 1: the average is 2, so its advantage is −1."

[[cards]]
id = "bug-training-loss-makes-well"
type = "bug"
front = "Training with this loss makes well-scored replies *less* likely. Fix it?"
exercise = "reinforce-loss"
back = "Negate it: optimizers minimise, so the loss is minus advantage times log-probability."

[[explainers]]
title = "Deep Reinforcement Learning: Pong from Pixels"
by = "Andrej Karpathy"
url = "https://karpathy.github.io/2016/05/31/rl/"
kind = "article"
note = "Famous framing: supervised learning where your own sampled action is the label, weighted by outcome."

[[explainers]]
title = "Part 3: Intro to Policy Optimization"
by = "OpenAI Spinning Up"
url = "https://spinningup.openai.com/en/latest/spinningup/rl_intro3.html#baselines-in-policy-gradients"
kind = "course"
note = "Why subtracting a baseline keeps the gradient unbiased but less noisy."

[[explainers]]
title = "Reinforcement Learning from Human Feedback: Reinforcement Learning"
by = "Nathan Lambert (rlhfbook.com)"
url = "https://rlhfbook.com/c/06-policy-gradients#vanilla-policy-gradient"
kind = "article"
note = "Policy gradient in language-model terms, leading into REINFORCE, RLOO, PPO and GRPO."
+++

## In one sentence
Policy gradient trains a model from scores of its own sampled outputs: well-scored outputs become more likely, poorly scored ones less likely.

## Picture it
Coaching: the coach can't dictate each movement, only say afterwards "that worked, do more of it", grading on a curve. Breaks down where: a coach knows why a play worked; the model only gets a score.

## How it works
You can't backpropagate through "pick a random token", and the score comes from outside the model. So sample some replies, score them, and compare each score with the average (the **baseline**): that difference is the **advantage**. Raise each reply's **log-probability** (the log of the chance the model writes it; higher means likelier) in proportion to its advantage:
```
advantage = reward - baseline
loss = -(advantage * seq_logprob).mean()
```
Minus log-probability is the cross-entropy loss with the model's own sample as the target: ordinary next-token training, scaled by the advantage (a negative one pushes away). Repeat, and the **expected reward** climbs: the average score over many samples, weighted by each reply's chance.

## Worked example
Four sampled replies score 1, 0, 0, 1. The average (the baseline) is 2 / 4 = 0.5.
Advantages: 1 − 0.5 = +0.5, then −0.5, −0.5, +0.5. Replies 1 and 4 are pushed up; replies 2 and 3 down.
If all four had scored 1, every advantage would be 0: nothing to learn.
Expected reward: a model saying "yes" (score 1) with probability 0.2 and "no" (score 0) with 0.8 expects 0.2 × 1 + 0.8 × 0 = 0.2.
```python check
rewards = [1, 0, 0, 1]
baseline = sum(rewards) / len(rewards)
assert baseline == 0.5
assert [r - baseline for r in rewards] == [0.5, -0.5, -0.5, 0.5]
assert [r - 1.0 for r in [1, 1, 1, 1]] == [0, 0, 0, 0]
assert abs((0.2 * 1 + 0.8 * 0) - 0.2) < 1e-12
```

## The name
- **policy**: the model, seen as a chooser of actions (here, tokens).
- **advantage**: how much better than usual.
- **REINFORCE**: the basic 1992 algorithm.

## Try it
```python
logits = torch.zeros(3, requires_grad=True)       # 3 possible answers, equally likely
reward = torch.tensor([0.0, 0.0, 1.0])            # only answer 2 scores
samples = torch.tensor([2, 0, 1, 2])              # four sampled answers (fixed for the demo)
advantage = reward[samples] - reward[samples].mean()
loss = -(advantage * F.log_softmax(logits, dim=-1)[samples]).mean()
loss.backward()
print("advantages:", advantage.tolist())
print("P before:", F.softmax(logits, dim=-1).tolist())
print("P after one step:", F.softmax(logits - 1.0 * logits.grad, dim=-1).tolist())
```

## Break it
- Set the baseline to 0 and add 10 to every reward. Why is every sampled answer now pushed up, even bad ones?
- Make all four samples score 1. What does the update do, and why?

## Exercises

### reinforce-loss
This REINFORCE loss has a bug: training with it makes well-scored replies *less* likely. Given each sample's reward, a baseline, and each sample's log-probability, return the loss to minimise.

```python
def reinforce_loss(reward, baseline, logprob):
    advantage = reward - baseline
    return (advantage * logprob).mean()
```
```python solution
def reinforce_loss(reward, baseline, logprob):
    advantage = reward - baseline
    return -(advantage * logprob).mean()
```
```python test
reward = torch.tensor([1.0, 0.0, 1.0, 0.0])
logprob = torch.tensor([-1.0, -2.0, -0.5, -3.0])
assert torch.allclose(reinforce_loss(reward, 0.5, logprob), torch.tensor(-0.4375), atol=1e-4)

# Pushing a well-scored sample's log-probability up must LOWER the loss.
assert reinforce_loss(torch.tensor([1.0]), 0.0, torch.tensor([-0.5])).item() < reinforce_loss(torch.tensor([1.0]), 0.0, torch.tensor([-1.0])).item()

# Edge case: every reward equals the baseline, so the loss is exactly zero.
flat = torch.tensor([0.3, 0.3, 0.3])
assert abs(reinforce_loss(flat, 0.3, torch.tensor([-5.0, -0.1, -100.0])).item()) < 1e-6
```
