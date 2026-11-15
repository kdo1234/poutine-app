+++
slug = "chain-of-thought"
tier = "core"
review = "draft"
code = ["chain-of-thought"]

# Results checked against the arXiv abstracts on 2026-09-28. Kojima et al. 2022 (arXiv 2205.11916,
# NeurIPS 2022): zero-shot "Let's think step by step" took InstructGPT (text-davinci-002) from 10.4%
# to 40.7% on GSM8K (and 17.7% to 78.7% on MultiArith). Wang et al. 2022 (arXiv 2203.11171, ICLR 2023):
# self-consistency added +17.9% on GSM8K over chain-of-thought prompting.
why = "Asking for the working, by example or with one sentence, makes a model far better at multi-step problems."
key_points = ["Few-shot chain of thought: example answers that show their steps", "Zero-shot: end the prompt with \"Let's think step by step.\"", "Self-consistency: sample several chains, vote on the final answers"]

[pretest]
question = "You add only \"Let's think step by step.\" to math word problems. Can accuracy change much?"
answer = "Yes: one model went from 10.4% to 40.7% (Kojima et al. 2022)."

[mistake]
wrong = "Chain of thought is a special kind of model that reasons."
right = "It's a way of prompting any model: show or ask for the steps. Reasoning models are trained to write them unasked."

[paper]
title = "Chain-of-Thought Prompting Elicits Reasoning in Large Language Models"
authors = ["Jason Wei", "Xuezhi Wang", "Dale Schuurmans", "Maarten Bosma", "Brian Ichter", "Fei Xia", "Ed Chi", "Quoc Le", "Denny Zhou"]
venue = "NeurIPS 2022"
year = 2022
arxiv = "2201.11903"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[1, 0, 0], [0, 1, 0], [0, 1, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]]
rowLabels = ["chain 1", "chain 2", "chain 3", "chain 4", "chain 5", "answer at once"]
colLabels = ["10", "11", "20"]
caption = "3 + 2 × 4 in the offline stand-in. Answering at once it works left to right and says 20. Five sampled chains: two slip to 10, three reach 11, so the vote says 11."

[[cards]]
id = "predict-few-shot-examples-show"
type = "predict"
front = "Your few-shot examples show only final answers, no steps. Will the model write steps?"
back = "Usually not: it copies the format it is shown, so answers only."

[[cards]]
id = "name-self-consistency-vote"
type = "name"
front = "What does self-consistency vote on?"
back = "The final answers of several sampled chains, not their wording."

[[cards]]
id = "why-self-consistency-sample-temperature"
type = "why"
front = "Why does self-consistency sample at a temperature above 0?"
back = "Greedy decoding writes the same chain every time: nothing to vote between."

[[explainers]]
title = "Language Models Perform Reasoning via Chain of Thought"
by = "Jason Wei and Denny Zhou (Google Research)"
url = "https://research.google/blog/language-models-perform-reasoning-via-chain-of-thought/"
kind = "article"
note = "The paper's authors show standard and chain-of-thought prompts side by side on one word problem."

[[explainers]]
title = "Prompt Engineering (Chain-of-Thought, and Self-Consistency Sampling)"
by = "Lilian Weng"
url = "https://lilianweng.github.io/posts/2023-03-15-prompt-engineering/#chain-of-thought-cot"
kind = "article"
note = "Few-shot and zero-shot chain of thought, then self-consistency, each with its paper."

[[explainers]]
title = "Chain-of-Thought Prompting"
by = "DAIR.AI (Prompt Engineering Guide)"
url = "https://www.promptingguide.ai/techniques/cot"
kind = "article"
note = "Short prompts to copy: few-shot with worked answers, then \"Let's think step by step\"."
+++

## In one sentence
Chain-of-thought prompting gets a model to write its working before the answer, by showing worked examples or by asking for steps.

## Picture it
A teacher saying "show your working": each line builds on the one before. Breaks down where: the teacher can't make you think; the prompt only makes step-by-step text likelier.

## How it works
Written steps help because each is more computation that later tokens can read (the reasoning page). Chain of thought (CoT) is how you prompt any model for them:
- **Few-shot CoT** (Wei et al. 2022): the examples' answers show their working, so the reply copies that format.
- **Zero-shot CoT** (Kojima et al. 2022): no examples; end the prompt with "Let's think step by step." On grade-school math, one model went from 10.4% to 40.7%.
- **Self-consistency** (Wang et al. 2022): sample several chains at temperature above 0 and vote on their final answers. On the same problems it added 17.9 points.

Reasoning models are trained to do this unasked.

## Worked example
The cat has 3 toys and gets 2 boxes of 4. The offline stand-in, answering at once, works left to right: (3 + 2) × 4 = 20. Wrong.
With "Let's think step by step." it writes "2 × 4 = 8. 3 + 8 = 11." Right: 11.
Self-consistency: 5 sampled chains, where a step sometimes slips by 1, end 10, 11, 11, 10, 11. The vote: 11, 3 of 5.
Over 200 tries, one chain is right 69% of the time; a vote of 5, 85%.

```python check
import prompting as pr
q = pr.QUESTION
assert (3 + 2) * 4 == 20 and pr.toy_solve(pr.cot_prompt(q))[1] == 20
reply, answer = pr.toy_solve(pr.cot_prompt(q, step_by_step=True))
assert 2 * 4 == 8 and 3 + 8 == 11 and reply.startswith("2 × 4 = 8. 3 + 8 = 11.") and answer == 11
answers, winner = pr.self_consistency(q, 5, seed=1)
assert answers == [10, 11, 11, 10, 11] and winner == 11 and answers.count(11) == 3
assert pr.vote_right_rate(q, 1, trials=200) == 0.69 and pr.vote_right_rate(q, 5, trials=200) == 0.85
```

## The name
- **chain of thought**: the written steps, one link per step.
- **self-consistency**: trust the answer that most separate chains agree on.

## Try it
```python
import prompting as pr
q = pr.QUESTION
print(pr.toy_solve(pr.cot_prompt(q)))                                   # answer at once
print(pr.toy_solve(pr.cot_prompt(q, step_by_step=True)))                # zero-shot CoT
print(pr.toy_solve(pr.cot_prompt(q, exemplars=[pr.EXEMPLAR])))          # few-shot CoT
print(pr.toy_solve(pr.cot_prompt(q, exemplars=[pr.EXEMPLAR], shown_steps=False)))
print(pr.cot_prompt(q, exemplars=[pr.EXEMPLAR]))                        # the prompt itself
print(pr.self_consistency(q, 5, seed=1))
for n in [1, 3, 5, 9]:
    print(n, "chains: vote right", pr.vote_right_rate(q, n))
# Change: slip=0.6 in vote_right_rate. Predict whether voting still helps when most chains slip.
```

## Break it
- Set `slip=0.0`: every chain is right. Predict what voting over 9 chains adds, and what it costs.
