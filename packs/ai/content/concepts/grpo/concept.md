+++
slug = "grpo"
tier = "core"
review = "checked"

why = "This is how models learned long step-by-step reasoning: reward right answers a program can check."
key_points = ["Sample a group of answers to one problem and check each", "Score each answer against its own group's average", "Rewards come from a program, so there is no scorer to fool"]

[pretest]
question = "All four answers in a group are right. How much does the model learn from that group?"
answer = "Nothing: every answer equals the group average."

[mistake]
wrong = "GRPO checks and rewards each reasoning step as the model writes it."
right = "Only the final answer is checked; every token of a right answer's chain gets the same push, wobbly steps included."

[paper]
title = "DeepSeekMath: Pushing the Limits of Mathematical Reasoning in Open Language Models"
authors = ["Zhihong Shao", "Peiyi Wang", "Qihao Zhu", "Runxin Xu", "Junxiao Song", "Xiao Bi", "Haowei Zhang", "Mingchuan Zhang", "Y. K. Li", "Y. Wu", "Daya Guo"]
venue = "arXiv preprint"      # VERIFY: a formal peer-reviewed venue (if any) not confirmed from primary sources.
year = 2024
arxiv = "2402.03300"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[1, 0, 0, 1], [1, -1, -1, 1]]
rowLabels = ["reward (checked)", "advantage"]
colLabels = ["\"156\"", "\"146\"", "\"165\"", "\"156\""]
diverging = true
caption = "Four attempts at 12 × 13. Group average 0.5: right answers pushed up, wrong ones pushed down."

[[cards]]
id = "predict-all-four-answers-group"
type = "predict"
front = "All four answers in a group are right (rewards 1, 1, 1, 1). What are their advantages?"
back = "All zero: nothing is above or below the group average, so nothing is learned."

[[cards]]
id = "name-group-relative-mean-grpo"
type = "name"
front = "What does \"group relative\" mean in GRPO?"
back = "Each answer is judged against its own group's average, not a learned critic."

[[cards]]
id = "shape-group-g-answers-gives"
type = "shape"
front = "A group of G answers gives rewards of shape (G,). What shape are the advantages?"
back = "(G,)"

[[explainers]]
title = "Deep Dive into LLMs like ChatGPT — chapter \"reinforcement learning\""
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=7xTGNNLPyMI&t=8082s"
kind = "video"
note = "Plain intuition: sample many solutions, check which reach the answer, make those likelier."

[[explainers]]
title = "Advanced Understanding of Group Relative Policy Optimization (GRPO) in DeepSeekMath"
by = "Hugging Face LLM Course (Shirin Yamani)"
url = "https://huggingface.co/learn/llm-course/chapter12/3b"
kind = "course"
note = "Step-by-step numeric example: group mean, std, advantages, clipped update, KL."

[[explainers]]
title = "RLHF Book — Group Relative Policy Optimization (GRPO)"
by = "Nathan Lambert"
url = "https://rlhfbook.com/c/06-policy-gradients#group-relative-policy-optimization-grpo"
kind = "article"
note = "Places GRPO beside REINFORCE, RLOO and PPO; clear on what the group baseline replaces."
+++

## In one sentence
GRPO (group relative policy optimization) samples several answers to one problem, checks each, and makes the above-average ones likelier. It trains reasoning models.

## Picture it
Grading on a curve among students who all answered the same question: no outside "typical score" needed. Breaks down where: if everyone scores the same, the curve says nothing, so that group teaches nothing.

## How it works
Use problems a program can check (a math result, code that must pass tests): each answer scores 1 or 0, with no reward model to fool.

Sample a group of answers to one problem. Each answer's advantage is its reward minus the group average, divided by the group's spread (standard deviation, as in LayerNorm). Above average: made likelier. Below: less likely. Then update with PPO's clip and a KL leash, as in RLHF.

The group average replaces PPO's learned "critic" (a second network predicting typical scores), saving memory. DeepSeek-R1 learned long step-by-step answers this way.

## Worked example
Group of 4 rewards: 1, 0, 0, 1. Average 0.5; every reward is 0.5 away from it, so spread 0.5.
Right answers: (1 − 0.5) ÷ 0.5 = +1. Wrong answers: (0 − 0.5) ÷ 0.5 = −1.
Only one right, 1, 0, 0, 0: average 0.25, spread √((0.75² + 3 × 0.25²) ÷ 4) = √0.1875 = 0.433.
Right: 0.75 ÷ 0.433 = +1.73. Wrong: −0.25 ÷ 0.433 = −0.58. A rare success gets a big push.
All right, 1, 1, 1, 1: every advantage is 0.
```python check
import preference as pref
a = pref.group_advantages(torch.tensor([1.0, 0.0, 0.0, 1.0]))
assert [round(x, 2) for x in a.tolist()] == [1.0, -1.0, -1.0, 1.0]
r = torch.tensor([1.0, 0.0, 0.0, 0.0])
assert round(r.mean().item(), 2) == 0.25 and round(r.std(unbiased=False).item(), 3) == 0.433
assert (0.75 ** 2 + 3 * 0.25 ** 2) / 4 == 0.1875 and round(0.1875 ** 0.5, 3) == 0.433
assert round(0.75 / 0.433, 2) == 1.73 and round(-0.25 / 0.433, 2) == -0.58
assert [round(x, 2) for x in pref.group_advantages(r).tolist()] == [1.73, -0.58, -0.58, -0.58]
assert pref.group_advantages(torch.ones(4)).tolist() == [0.0, 0.0, 0.0, 0.0]
```

## The name
- **group relative**: the baseline is the group's own average, not a learned critic.
- **verifiable reward**: a program checks the answer. RLVR is RL from verifiable rewards.

## Try it
```python
import preference as pref
for rewards in [[1., 0., 0., 1.], [1., 0., 0., 0.], [1., 1., 1., 1.], [0., 0., 0., 0.]]:
    print(rewards, "advantages", pref.group_advantages(torch.tensor(rewards)))
```

## Break it
- Shrink the group to a single answer — why can nothing be learned from it?
- Swap the answer checker for a learned reward model — what new way can the model get high scores without being right?

## Exercises

### group-advantages
Implement `group_advantages`: turn a group's rewards into advantages, each reward minus the group average, divided by the group's spread (plus a small `eps`).

```python
def group_advantages(rewards, eps=1e-4):
    ...  # your code
```
```python solution
def group_advantages(rewards, eps=1e-4):
    mean = rewards.mean()
    std = rewards.std(unbiased=False)
    return (rewards - mean) / (std + eps)
```
```python test
# Half right, half wrong: right answers get +1, wrong ones -1, averaging to zero.
rewards = torch.tensor([1.0, 1.0, 0.0, 0.0])
adv = group_advantages(rewards)
assert (adv[:2] > 0).all() and (adv[2:] < 0).all()
assert torch.isclose(adv.mean(), torch.tensor(0.0), atol=1e-5)
assert abs(adv[0].item() - 1.0) < 1e-3

# A rare success gets a bigger push than a common one.
assert group_advantages(torch.tensor([1.0, 0.0, 0.0, 0.0]))[0].item() > adv[0].item()

# Edge case: every answer gets the SAME reward -- nothing in the group to learn from.
same = torch.tensor([1.0, 1.0, 1.0])
assert torch.allclose(group_advantages(same), torch.zeros(3), atol=1e-8)
```
