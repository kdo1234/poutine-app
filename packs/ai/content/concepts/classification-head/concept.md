+++
slug = "classification-head"
tier = "core"
review = "checked"
code = ["classification-head"]

why = "Asked \"where is the cat?\", a model should pick mat, rug or moon, not any of 50,257 tokens."
key_points = ["Swap the vocabulary-sized head for a few scores, one per allowed answer", "Yes/no: one logit through a sigmoid; pick one: softmax over options", "A score in a range: a sigmoid stretched between its ends"]

[pretest]
question = "A model must answer \"is this spam?\". How many output numbers does its head need?"
answer = "One logit; a sigmoid turns it into the chance of yes."

[mistake]
wrong = "Limiting the answers to a fixed menu makes the model right."
right = "It makes every answer valid, not correct: \"moon\" is on the menu, and the head can still pick it."

[paper]
title = "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding"
authors = ["Jacob Devlin", "Ming-Wei Chang", "Kenton Lee", "Kristina Toutanova"]
venue = "NAACL 2019"
year = 2018
arxiv = "1810.04805"
doi = ""
url = ""

[viz]
primitive = "distribution"
[viz.params]
labels = ["on the mat", "on the rug", "on the moon"]
logits = [2.0, 1.0, 0.1]
highlight = 0

[[cards]]
id = "name-small-last-layer-called"
type = "name"
front = "Why is the small last layer called a classification \"head\"?"
back = "It sits on top of the network and is swapped per task; the body stays."

[[cards]]
id = "predict-pick-head-over-mat"
type = "predict"
front = "A pick-one head over mat, rug and moon gets a very strange input. Can it answer \"sofa\"?"
back = "No: it only has scores for its three options."

[[cards]]
id = "shape-state-vector-h-has"
type = "shape"
front = "The state vector h has shape (768,). What shape is W for a 4-option pick-one head?"
back = "(4, 768): one row, so one logit, per option."

[[explainers]]
title = "Chapter 6: Finetuning for Text Classification (section 6.5, Adding a classification head)"
by = "Sebastian Raschka (LLMs-from-scratch)"
url = "https://github.com/rasbt/LLMs-from-scratch/blob/main/ch06/01_main-chapter-code/ch06.ipynb"
kind = "code"
note = "Swaps GPT-2's vocabulary head for a 2-class Linear layer and explains why the last token."

[[explainers]]
title = "Behind the pipeline (section: Model heads: Making sense out of numbers)"
by = "Hugging Face LLM Course"
url = "https://huggingface.co/learn/llm-course/chapter2/2"
kind = "course"
note = "Diagram of shared body plus swappable head; logits to softmax probabilities in a few lines."

[[explainers]]
title = "A Visual Guide to Using BERT for the First Time"
by = "Jay Alammar"
url = "https://jalammar.github.io/a-visual-guide-to-using-bert-for-the-first-time/"
kind = "article"
note = "Illustrates a tiny classifier reading BERT's single sentence vector for sentiment."
+++

## In one sentence
A classification head replaces the vocabulary-sized output with a few scores, one per allowed answer, so the model picks from a fixed menu.

## Picture it
A multiple-choice form instead of a blank page: you tick a box and can't write in the margins. Breaks down where: the form guarantees a valid tick, not a right one.

## How it works
The network still reads the input into one vector h, taken at the last position, as the reward model did. Then, instead of `lm_head`'s V scores, a small head answers:

```python
def yes_no(h, w):                          # one logit through a sigmoid -> P(yes)
    return torch.sigmoid(h @ w)
def pick_one(h, W):                        # one logit per option, softmax over just those
    return torch.softmax(W @ h, dim=-1)
def score(h, w, lo, hi):                   # a sigmoid stretched over the range [lo, hi]
    return lo + (hi - lo) * torch.sigmoid(h @ w)
```

`h @ w` is a dot product, one logit; `W @ h` gives one logit per row of `W`. The chance of no is 1 minus the chance of yes, so yes/no needs just one logit. BERT (Bidirectional Encoder Representations from Transformers, 2018) made this the standard recipe: pretrain one network, then fine-tune a new small head for each task.

## Worked example
The vector at the last "the": h = [2, 1].
"Is an animal mentioned?", w = [1, −1]: logit 2 − 1 = 1, sigmoid(1) = 0.73.
"Where is the cat?", rows mat [1, 0], rug [0, 1], moon [0.05, 0]: logits 2, 1, 0.1 → 0.66, 0.24, 0.10.
"How calm, 0 to 10?", w = [0.5, −1]: logit 1 − 1 = 0, sigmoid(0) = 0.5, so 0 + 10 × 0.5 = 5.
Size: GPT-2's `lm_head` holds 768 × 50,257 ≈ 38.6 million weights; a yes/no head on the same 768-number vector needs 768.

```python check
import math
import decisions as dm
h, w = dm.example_state(), dm.example_heads()
assert round(1 / (1 + math.exp(-1)), 2) == 0.73 and round(dm.yes_no(h, w["animal"]).item(), 2) == 0.73
assert [round(p, 2) for p in dm.pick_one(h, w["where"]).tolist()] == [0.66, 0.24, 0.1]
assert abs(dm.score(h, w["calm"], 0.0, 10.0).item() - 5.0) < 1e-6
assert 768 * 50257 == 38_597_376 and round(768 * 50257 / 1e6, 1) == 38.6
```

## The name
- **head**: the small last layer on top of a network; swap heads, keep the body.
- **classification**: sorting an input into one of a fixed set of classes, here the allowed answers.

## Try it
```python
import decisions as dm
h = torch.tensor([2.0, 1.0])                              # the vector at the last "the"
W = torch.tensor([[1.0, 0.0], [0.0, 1.0], [0.05, 0.0]])  # rows: mat, rug, moon
w_calm = torch.tensor([0.5, -1.0])
print("animal?", dm.yes_no(h, torch.tensor([1.0, -1.0])).item())
print("where?", dm.pick_one(h, W), "calm:", dm.score(h, w_calm, 0.0, 10.0).item())
odd = torch.tensor([-30.0, 40.0])                         # a very strange state
print("still on the menu:", dm.pick_one(odd, W), dm.score(odd, w_calm, 0.0, 10.0).item())
# Change: the "animal?" weights to [1, 1]. Predict P(yes).
```

## Break it
- Drop the sigmoid from `score` and use the raw logit times 10: predict what the strange state's "calm" answer becomes.
- Answer yes/no with two logits and a softmax instead: predict how P(yes) compares with sigmoid of their difference.
