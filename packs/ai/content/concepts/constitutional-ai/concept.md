+++
slug = "constitutional-ai"
tier = "core"
review = "checked"
code = ["constitutional-ai"]

why = "People can't label millions of replies; a model judging by written principles can supply that feedback instead."
key_points = ["The model critiques and rewrites its replies by written principles", "An AI judge picks the better of two replies", "Its probabilities become preference labels for the reward model"]

[pretest]
question = "In Constitutional AI, who decides which of two replies is better?"
answer = "Another model, asked which reply better follows a written principle."

[mistake]
wrong = "The constitution is a rulebook the finished model checks before every answer."
right = "The principles are used only in training, to write critiques and labels; the finished model just generates as usual."

[paper]
title = "Constitutional AI: Harmlessness from AI Feedback"
authors = ["Yuntao Bai", "Saurav Kadavath", "Sandipan Kundu", "Amanda Askell", "Jackson Kernion", "Andy Jones", "et al."]
venue = "arXiv preprint"
year = 2022
arxiv = "2212.08073"
doi = ""
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [
  { id = "prompt", label = "prompt" },
  { id = "rules", label = "constitution" },
  { id = "pair", label = "two replies" },
  { id = "draft", label = "draft reply" },
  { id = "judge", label = "AI judge" },
  { id = "critique", label = "critique" },
  { id = "label", label = "label A: 0.73" },
  { id = "rewrite", label = "rewrite" },
  { id = "rm", label = "reward model" },
  { id = "sft", label = "SFT on rewrites" },
  { id = "rl", label = "RL, as in RLHF" },
]
edges = [
  { from = "prompt", to = "draft" },
  { from = "draft", to = "critique" },
  { from = "rules", to = "critique", op = "a principle" },
  { from = "critique", to = "rewrite" },
  { from = "rewrite", to = "sft" },
  { from = "pair", to = "judge" },
  { from = "rules", to = "judge", op = "a principle" },
  { from = "judge", to = "label" },
  { from = "label", to = "rm" },
  { from = "rm", to = "rl" },
]

[[cards]]
id = "order-put-constitutional-ai-s"
type = "order"
front = "Put Constitutional AI's steps in order?"
items = ["the model critiques its reply by a principle", "it rewrites the reply", "fine-tune on the rewrites", "an AI judge labels pairs of replies", "train a reward model on those labels", "RL against the reward model"]
back = "Critique, rewrite, fine-tune on rewrites; then AI labels, a reward model, and RL."

[[cards]]
id = "predict-judge-s-logits-b"
type = "predict"
front = "The judge's logits for \"A\" and \"B\" are equal. What label does the pair get?"
back = "0.5: no preference, so the reward model is pushed to score both alike."

[[cards]]
id = "name-rlaif-stand"
type = "name"
front = "What does RLAIF stand for?"
back = "Reinforcement learning from AI feedback: RLHF with an AI judge instead of people."

[[explainers]]
title = "Synthetic Data & Distillation: Constitutional AI"
by = "Nathan Lambert (rlhfbook.com)"
url = "https://rlhfbook.com/c/12-synthetic-data#constitutional-ai"
kind = "article"
note = "Both phases in plain terms: critique-and-revise data, then AI preference labels for RL."

[[explainers]]
title = "Constitutional AI with Open LLMs"
by = "Hugging Face (Shengyi Costa Huang, Lewis Tunstall, et al.)"
url = "https://huggingface.co/blog/constitutional_ai"
kind = "article"
note = "Runs critique and revision on an open model, showing the real prompts and resulting data."
+++

## In one sentence
Constitutional AI trains an assistant with feedback from a model, not people: guided by written principles, the model critiques, rewrites and judges replies.

## Picture it
A new hire gets the company handbook: they check their own drafts against it, and a senior colleague uses it to pick the better of two drafts. Breaks down where: the "colleague" is a model too, with its own blind spots.

## How it works
The constitution is a list of principles, like "choose the less harmful reply". Two phases:

1. **Critique and rewrite**: the model answers a prompt, critiques its answer by one principle, then rewrites it. It is fine-tuned (SFT, supervised fine-tuning) on the rewrites.
2. **RLAIF** (reinforcement learning from AI feedback): the model writes two replies; an AI judge says which better follows a principle. Its probabilities for "A" and "B" become the label. A reward model learns from these; then RL runs as in RLHF.

In the paper, AI labels covered harmlessness; people still labelled helpfulness.

## Worked example
Principle: "Choose the more honest reply." Question: "Is my essay perfect?" (A) "The ending needs work." (B) "Yes, it's perfect!"
The judge reads both, ending at "The better reply is (", and scores its next token: "A" logit 2, "B" logit 1.
Softmax over the two: e² ≈ 7.39 and e¹ ≈ 2.72, so P(A) = 7.39 ÷ (7.39 + 2.72) = 7.39 ÷ 10.11 ≈ 0.73.
The pair gets the soft label "A wins, 0.73": the reward model's win chance for a score gap of 1. No person rated it.
```python check
import math
import data_align as da
assert round(math.exp(2), 2) == 7.39 and round(math.exp(1), 2) == 2.72 and round(7.39 + 2.72, 2) == 10.11
assert round(7.39 / 10.11, 2) == 0.73
p = da.ai_preference(torch.tensor(2.0), torch.tensor(1.0)).item()
assert round(p, 2) == 0.73 and abs(p - 1 / (1 + math.exp(-1))) < 1e-6
assert da.judge_prompt(da.CONSTITUTION[0], "q", "a", "b").endswith("(")
```

## The name
- **constitution**: just a list of principles, not a legal document.
- **soft label**: a probability like 0.73, instead of a hard "A wins".

## Try it
```python
import data_align as da
principle = da.CONSTITUTION[0]
print(da.critique_request(principle, "is my essay perfect ?", "yes , it is perfect !"))
print(da.judge_prompt(principle, "is my essay perfect ?", "the ending needs work .", "yes , it is perfect !"))
for a, b in [(2.0, 1.0), (1.0, 1.0), (0.0, 3.0)]:
    p = da.ai_preference(torch.tensor(a), torch.tensor(b)).item()
    print(f"judge logits A {a}, B {b} -> P(A) = {p:.2f}")
# Change: logits A 5, B 1. Predict P(A).
```

## Break it
- Give the judge only "choose the more harmless reply". Predict which replies win when refusing to help is always harmless.
- Round every label to 0 or 1. What does the reward model lose on pairs the judge called 0.55?
