+++
slug = "distillation"
tier = "core"
review = "checked"
code = ["distillation"]

why = "Small, cheap models get much of a big model's skill by copying it; this is how."
key_points = ["The student learns to match the teacher's next-token probabilities", "A higher temperature makes the teacher's near misses visible", "Cheaper: fine-tune the student on answers the teacher wrote"]

[pretest]
question = "Which teaches a student more: the teacher's single answer, or its full spread of probabilities?"
answer = "The full spread: near misses show which answers are similar."

[mistake]
wrong = "Distilling at a high temperature makes the student answer more randomly."
right = "The temperature only softens the targets during training, so 'rug' shows up; the student later generates at whatever temperature you pick."

[paper]
title = "Distilling the Knowledge in a Neural Network"
authors = ["Geoffrey Hinton", "Oriol Vinyals", "Jeff Dean"]
venue = "NIPS 2014 Deep Learning Workshop"
year = 2015
arxiv = "1503.02531"
doi = ""
url = ""

[viz]
primitive = "distribution"
[viz.params]
labels = ["mat", "rug", "moon"]
logits = [2.0, 1.0, 0.1]
controls = ["temperature"]

[[cards]]
id = "predict-student-copies-teacher-s"
type = "predict"
front = "Student A copies the teacher's whole spread; student B only its top answer. Which learns that rug is closer to mat than moon?"
back = "A: the near-miss probabilities say which wrong answers are similar."

[[cards]]
id = "predict-teacher-logits-mat-rug"
type = "predict"
front = "Teacher logits for mat, rug, moon are 2, 1, 0.1. Raise the temperature from 1 to 4. What happens to moon's probability?"
back = "It rises: higher temperature flattens the spread toward even."

[[cards]]
id = "order-order-were-deepseek-r1"
type = "order"
front = "In what order were DeepSeek-R1's small models made?"
items = ["train the big R1 model with RL", "R1 writes many worked answers", "fine-tune a small model on those answers (SFT)"]
back = "RL on big R1, then R1 writes answers, then SFT a small model."

[[explainers]]
title = "Large Transformer Model Inference Optimization — Distillation"
by = "Lilian Weng"
url = "https://lilianweng.github.io/posts/2023-01-10-inference-optimization/#distillation"
kind = "article"
note = "Concise section: soft targets, temperature, and distillation results for transformers like DistilBERT."

[[explainers]]
title = "Knowledge Distillation Tutorial"
by = "PyTorch"
url = "https://docs.pytorch.org/tutorials/beginner/knowledge_distillation_tutorial.html"
kind = "code"
note = "Runnable teacher-student code with temperature and the T² scaling of the soft-target loss."
+++

## In one sentence
Distillation trains a small student model to copy a big teacher's whole spread of next-token probabilities, not just its top pick.

## Picture it
A tutor who says "probably mat, maybe rug, surely not moon" teaches more than an answer key saying "mat": you learn a rug is like a mat. Breaks down where: the small student can't hold all the teacher knows; it copies what fits.

## How it works
Run the teacher on some text, like "the cat sat on the"; its next-token probabilities are the "soft targets". Divide both models' logits by the same temperature τ above 1 so near misses show, then train the student with cross-entropy toward the whole spread. Multiply the loss by τ² (τ × τ) so the learning signal doesn't shrink as τ grows.

A cheaper version: the teacher writes answers and the student is fine-tuned on them with SFT. DeepSeek-R1's small models learned to reason this way.

## Worked example
Teacher logits after "the cat sat on the": mat 2, rug 1, moon 0.1 (the softmax page's numbers).
τ = 1: `e^z` ≈ 7.39, 2.72, 1.11, sum ≈ 11.2 → 0.66, 0.24, 0.10.
τ = 2: halve the logits to 1, 0.5, 0.05 → 2.72, 1.65, 1.05, sum 5.42 → 0.50, 0.30, 0.19.
The one correct label says 1, 0, 0: it hides that rug is a nearer miss than moon.
```python check
import math
e1 = [math.exp(x) for x in [2, 1, 0.1]]
assert [round(x, 2) for x in e1] == [7.39, 2.72, 1.11] and round(sum(e1), 1) == 11.2
assert [round(x / sum(e1), 2) for x in e1] == [0.66, 0.24, 0.1]
e2 = [math.exp(x / 2) for x in [2, 1, 0.1]]
assert [round(x, 2) for x in e2] == [2.72, 1.65, 1.05] and round(sum(e2), 2) == 5.42
assert [round(x / sum(e2), 2) for x in e2] == [0.5, 0.3, 0.19]
```

## The name
- **distillation**: from chemistry: boil off the bulk, keep the essence. Nothing is boiled; the student is a separate, smaller network.
- **soft targets**: the teacher's whole spread, small wrong-answer probabilities included.

## Try it
```python
import modern_llms as ml
teacher = torch.tensor([[2.0, 1.0, 0.1]])
students = {"copies the spread": teacher.clone(), "flat": torch.zeros(1, 3),
            "top answer only": torch.tensor([[5.0, -5.0, -5.0]])}
for name, student in students.items():
    print(name, round(ml.distillation_loss(student, teacher, temperature=2.0).item(), 3))
```

## Break it
- Set the temperature to 0.1 — what happens to the near-miss information the student sees?
- Train the student only on the teacher's top token — what can it never learn about the wrong answers?
