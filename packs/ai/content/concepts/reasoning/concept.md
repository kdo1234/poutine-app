+++
slug = "reasoning"
tier = "core"
review = "checked"
code = ["reasoning"]

why = "Writing steps before answering gives a model more computation per question, which is why reasoning models do it."
key_points = ["Each generated token is one full pass through the network", "Written steps stay in context for later tokens to use", "Spending more tokens when answering is called test-time compute"]

[pretest]
question = "Does writing 30 thinking tokens before a one-token answer give the model more computation?"
answer = "Yes: 31 passes through the network instead of 1."

[mistake]
wrong = "The written steps show exactly how the model worked out its answer."
right = "They are ordinary generated tokens that later tokens can read; the final answer can still ignore or contradict them."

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
data = [[0, 0, 0, 0, 0, 0, 0, 0, 1], [1, 1, 1, 1, 1, 1, 1, 1, 1]]
rowLabels = ["answer at once", "steps, then answer"]
colLabels = ["12 × 10", "+", "12 × 3", "=", "120", "+", "36", "=", "156"]
caption = "Prompt: 12 × 13 =. Each filled cell is one written token, so one full pass through the network. Answering at once: 1 pass. Steps first: 9 passes, and each later pass can read the steps before it."

[[cards]]
id = "predict-reply-writes-30-step"
type = "predict"
front = "A reply writes 30 step tokens before its one-token answer. How many passes through the network does it get?"
back = "31: every generated token is one full pass through all the blocks."

[[cards]]
id = "predict-each-sampled-chain-right"
type = "predict"
front = "Each sampled chain is right 60% of the time. Is a majority vote over 3 chains right more often than one chain?"
back = "Yes: 0.648 versus 0.6. More answer-time compute, better odds."

[[cards]]
id = "name-called-test-time-compute"
type = "name"
front = "Why is it called \"test-time\" compute?"
back = "It is spent when the model answers, not while it trains."

[[explainers]]
title = "Deep Dive into LLMs like ChatGPT — chapter \"models need tokens to think\""
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=7xTGNNLPyMI&t=6416s"
kind = "video"
note = "Works a word problem both ways: answer-first fails because each token gets fixed computation."

[[explainers]]
title = "Why We Think — Computation as a Resource"
by = "Lilian Weng"
url = "https://lilianweng.github.io/posts/2025-05-01-thinking/#computation-as-a-resource"
kind = "article"
note = "Thorough survey of why thinking tokens add compute, plus faithfulness of chains."

[[explainers]]
title = "A Visual Guide to Reasoning LLMs"
by = "Maarten Grootendorst"
url = "https://newsletter.maartengrootendorst.com/p/a-visual-guide-to-reasoning-llms"
kind = "article"
note = "40+ drawings of test-time compute: majority voting, best-of-N, verifiers, DeepSeek-R1."
+++

## In one sentence
A reasoning model writes intermediate steps before its answer; every written token is another pass through the network, so hard questions get more computation.

## Picture it
Multiplying 47 × 38 on paper instead of in your head: each line holds a partial result you build on. Breaks down where: the model's paper is its own output, so a confident wrong step gets built on too.

## How it works
A GPT spends the same fixed work on every token: one trip through all its blocks. Answer at once: one trip. Write steps first: many trips, and each step stays in the context for later tokens to attend to.

Chain of thought (Wei et al. 2022) prompted for steps with worked examples. Reasoning models like DeepSeek-R1 (2025) are trained with RL (next page) to write long steps unprompted. Spending more tokens at answer time, in longer chains or several chains (separate attempts) plus a vote, is test-time compute.

## Worked example
Answer "156" straight away: 1 token, so 1 pass through the network.
Write 8 step tokens first ("12 × 10", "+", "12 × 3", "=", "120", "+", "36", "="; count each chunk as one token): 8 + 1 = 9 passes.
Vote over 3 chains, each right with chance 0.6 (wrong ones disagree):
All right: 0.6 × 0.6 × 0.6 = 0.216. Exactly two right (3 choices for the wrong one): 3 × 0.6 × 0.6 × 0.4 = 0.432.
Majority right: 0.216 + 0.432 = 0.648, better than 0.6 for one chain.
```python check
import modern_llms as ml
steps = ["12 × 10", "+", "12 × 3", "=", "120", "+", "36", "="]
assert len(steps) == 8 and len(steps) + 1 == 9
assert round(0.6 ** 3, 3) == 0.216 and round(3 * 0.6 * 0.6 * 0.4, 3) == 0.432
assert round(0.216 + 0.432, 3) == 0.648
assert abs(ml.majority_accuracy(0.6, 3) - 0.648) < 1e-9
```

## The name
- **reasoning / thinking**: generated text before the answer. Same architecture, no separate logic engine.
- **test-time compute**: work spent while answering; "test time" means use time, not an exam.

## Try it
```python
import modern_llms as ml
for n in [1, 3, 9, 27]:
    print(n, "chains: majority right", round(ml.majority_accuracy(0.6, n), 3))
print("vote:", ml.majority_vote(["156", "146", "156"]))
```

## Break it
- Make each chain right only 40% of the time — does voting over more chains still help? Why?
- Force the answer as the very first token — how many passes of computation does it get?
