+++
slug = "in-context-learning"
tier = "core"
review = "draft"
code = ["in-context-learning"]

# Brown et al. 2020 (GPT-3): "no gradient updates or fine-tuning", tasks and demonstrations given
# purely as text. Order sensitivity: Lu et al., "Fantastically Ordered Prompts and Where to Find Them",
# ACL 2022 (arXiv 2104.08786): order alone can swing results from near state of the art to random.
why = "One trained model does thousands of tasks because a few examples in the prompt can say which task you mean."
key_points = ["Examples in the prompt pick the task; the weights never change", "Zero-, one-, few-shot: how many examples the prompt shows", "The examples' order and format can change the answer"]

[pretest]
question = "A prompt shows cat -> cats and dog -> dogs, then mat ->. Do the model's weights change?"
answer = "No: it writes mats by reading the examples; the weights stay untouched."

[mistake]
wrong = "Few-shot examples train the model, so it keeps the new skill for later prompts."
right = "Nothing is stored: the next prompt without the examples gets the old behavior. Only fine-tuning changes the weights."

[paper]
title = "Language Models are Few-Shot Learners"
authors = ["Tom B. Brown", "Benjamin Mann", "Nick Ryder", "Melanie Subbiah", "Jared Kaplan", "Prafulla Dhariwal", "Arvind Neelakantan", "Pranav Shyam", "Girish Sastry", "Amanda Askell", "Sandhini Agarwal", "Ariel Herbert-Voss", "Gretchen Krueger", "Tom Henighan", "Rewon Child", "Aditya Ramesh", "Daniel M. Ziegler", "Jeffrey Wu", "Clemens Winter", "Christopher Hesse", "Mark Chen", "Eric Sigler", "Mateusz Litwin", "Scott Gray", "Benjamin Chess", "Jack Clark", "Christopher Berner", "Sam McCandlish", "Alec Radford", "Ilya Sutskever", "Dario Amodei"]
venue = "NeurIPS 2020"
year = 2020
arxiv = "2005.14165"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[0.4, 0.3, 0.2, 0.1], [0.727, 0.055, 0.036, 0.182], [0.276, 0.021, 0.014, 0.69]]
rowLabels = ["no examples", "mom -> mom", "mom -> mom, cat -> tac"]
colLabels = ["copy", "plural", "upper", "reverse"]
caption = "How well each task fits the prompt, then \"mat ->\", in the offline stand-in (shares of 1). The top row is its weights, which never change; the examples move the best fit to reverse, so it writes tam."

[[cards]]
id = "name-many-examples-shot-prompt"
type = "name"
front = "How many examples does a one-shot prompt contain?"
back = "One: a \"shot\" is one example shown in the prompt."

[[cards]]
id = "predict-few-shot-prompt-got"
type = "predict"
front = "A few-shot prompt got the model reversing words. Next you send \"mat ->\" with no examples. What happens?"
back = "Its old default: nothing was stored, because the weights never changed."

[[cards]]
id = "why-can-swapping-order-few"
type = "why"
front = "Why can swapping the order of two few-shot examples change the answer?"
back = "Models lean on some examples more, often the last, so order shifts which task fits."

[[explainers]]
title = "Prompt Engineering (Few-shot, with tips for example selection and ordering)"
by = "Lilian Weng"
url = "https://lilianweng.github.io/posts/2023-03-15-prompt-engineering/#few-shot"
kind = "article"
note = "Zero-shot vs few-shot, and why example choice, format and order swing results."

[[explainers]]
title = "How does in-context learning work? A framework for understanding the differences from traditional supervised learning"
by = "Sang Michael Xie and Sewon Min (Stanford AI Lab)"
url = "https://ai.stanford.edu/blog/understanding-incontext/"
kind = "article"
note = "The prompt helps the model locate a task it already learned, rather than training it."
+++

## In one sentence
In-context learning: a model picks up a task from examples in its prompt, without any change to its weights.

## Picture it
Showing a new waiter two orders written the house way; they write the third the same way. Breaks down where: the waiter remembers tomorrow, but the model forgets once the examples leave the prompt.

## How it works
A prompt can hold examples, one `input -> output` per line, then the new input. Predicting the next token continues the pattern: after `cat -> cats`, `dog -> dogs`, `mat ->`, the likeliest text is `mats`.

In-context learning is the ability. The "shot" count is how many examples you show: zero-shot gives only an instruction ("Write the plural."), one-shot one example, few-shot several. GPT-3 (Brown et al. 2020) did many tasks this way, sometimes nearly matching fine-tuned models.

Fine-tuning changes the weights, and the change stays. Here only the prompt changes: drop the examples and the old behavior returns. It is fragile: the examples' order and format can swing accuracy.

## Worked example
The offline stand-in (not a real model) knows four tasks, weighted copy 0.4, plural 0.3, upper 0.2, reverse 0.1.
No examples, `mat ->`: copy is highest, so it writes "mat".
One shot, `mom -> mom`: copy and reverse fit; each misfit multiplies by 0.1: plural 0.03, upper 0.02. Copy's 0.4 still wins: "mat".
Add `cat -> tac`: copy misfits, 0.4 × 0.1 = 0.04; reverse keeps 0.1 and wins: "tam".
Afterwards the weights are still 0.4, 0.3, 0.2, 0.1.

```python check
import prompting as pr
weights = {"copy": 0.4, "plural": 0.3, "upper": 0.2, "reverse": 0.1}
assert pr.PRIORS == weights and pr.MISS == 0.1
assert pr.complete(pr.few_shot_prompt([], "mat")) == "mat"
one = pr.few_shot_prompt([("mom", "mom")], "mat")
s = pr.task_scores(one)
assert round(0.3 * 0.1, 2) == 0.03 and round(0.2 * 0.1, 2) == 0.02
assert abs(s["plural"] / s["copy"] - 0.03 / 0.4) < 1e-9 and abs(s["upper"] / s["copy"] - 0.02 / 0.4) < 1e-9
assert abs(s["reverse"] / s["copy"] - 0.1 / 0.4) < 1e-9 and pr.complete(one) == "mat"
few = pr.few_shot_prompt([("mom", "mom"), ("cat", "tac")], "mat")
s = pr.task_scores(few)
assert round(0.4 * 0.1, 2) == 0.04 and abs(s["copy"] / s["reverse"] - 0.04 / 0.1) < 1e-9 and pr.complete(few) == "tam"
assert pr.PRIORS == weights
```

## The name
- **shot**: one example in the prompt; zero-, one- and few-shot count them.
- **in-context**: learned from the context (the prompt), not from training; nothing is kept.

## Try it
```python
import prompting as pr
examples = [("mom", "mom"), ("cat", "tac")]
for k in range(3):                                             # zero-, one-, two-shot
    p = pr.few_shot_prompt(examples[:k], "mat")
    print(k, "examples:", pr.complete(p), {t: round(s, 2) for t, s in pr.task_scores(p).items()})
print("weights afterwards:", pr.PRIORS)
tuned = pr.fine_tune_toy(pr.PRIORS, examples)                  # the contrast: change the weights
print("fine-tuned, no examples:", pr.complete(pr.few_shot_prompt([], "mat"), tuned))
mixed = [("cat", "cats"), ("dog", "DOG")]                      # two examples that disagree
print([pr.complete(pr.few_shot_prompt(m, "mat"), recency=2) for m in (mixed, mixed[::-1])])
# Change: recency=1 (every example counts the same). Predict whether the order still matters.
```

## Break it
- Set `pr.MISS = 1.0`, so a task that gets an example wrong loses nothing. Predict what the examples can still teach.
- Give only the instruction "Write it backwards." and no examples: predict the stand-in's reply.
