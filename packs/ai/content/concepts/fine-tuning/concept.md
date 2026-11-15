+++
slug = "fine-tuning"
tier = "core"
review = "checked"

why = "Every assistant starts as a pretrained model that is then trained a little more on narrower data."
key_points = ["Start from trained weights and continue training on new data", "Use a smaller learning rate and fewer steps", "Moving shared weights can erase old skills (catastrophic forgetting)"]

[pretest]
question = "Fine-tune a model for many steps only on legal contracts. What happens to its other skills?"
answer = "They fade: shared weights drift toward the new data."

[mistake]
wrong = "Fine-tuning adds the new skill on top, so everything the model knew before stays untouched."
right = "It moves the same shared weights: in the example, w drifts from 1 to 2.5 and the old-data loss climbs from 0 to 2.25."

[paper]
title = "Universal Language Model Fine-tuning for Text Classification"
authors = ["Jeremy Howard", "Sebastian Ruder"]
venue = "ACL 2018"
year = 2018
arxiv = "1801.06146"
doi = "10.18653/v1/P18-1031"
url = ""

[viz]
primitive = "line"
[viz.params]
[[viz.params.series]]
label = "loss on the new, narrow data"
x = [0, 1, 2, 3, 4, 5, 6]
y = [4.0, 1.0, 0.25, 0.063, 0.016, 0.004, 0.001]
[[viz.params.series]]
label = "loss on the old data (forgetting)"
x = [0, 1, 2, 3, 4, 5, 6]
y = [0.0, 1.0, 2.25, 3.063, 3.516, 3.754, 3.876]

[[cards]]
id = "why-fine-tuning-need-far"
type = "why"
front = "Why does fine-tuning need far less data than training from scratch?"
back = "It starts from weights that already know language; it only nudges them."

[[cards]]
id = "predict-fine-tune-chatbot-many"
type = "predict"
front = "You fine-tune a chatbot for many steps on legal contracts only. What happens to its poetry?"
back = "It gets worse: shared weights drift toward contracts (catastrophic forgetting)."

[[cards]]
id = "name-called-fine-tuning"
type = "name"
front = "Why is it called *fine*-tuning?"
back = "Small adjustments to already-trained weights, instead of training from scratch."

[[explainers]]
title = "Finetuning Large Language Models"
by = "Sebastian Raschka"
url = "https://magazine.sebastianraschka.com/p/finetuning-large-language-models"
kind = "article"
note = "Compares frozen features, training only the last layers, and training all layers, with measured accuracy."
+++

## In one sentence
Fine-tuning keeps training an already-trained model on a smaller, narrower dataset, so it specialises without starting from scratch.

## Picture it
A trained chef taking a short course in one cuisine: they keep their knife skills and add new dishes. Breaks down where: push the course too long or too hard and the model overwrites old skills, which chefs rarely do.

## How it works
Load the trained weights instead of random ones, then run the same training loop on the new data, usually with a smaller learning rate and fewer steps.

The risk is **catastrophic forgetting**: the same weights serve the old skills and the new one, so moving them toward the new data can move them away from the old. Mixing old data back in helps.

Which weights may change is a dial: only a new final layer, the last few layers, or every weight (full fine-tuning); the rest stay frozen (locked). More unlocked: more learned, and more forgotten.

## Worked example
One knob `w`, pretrained to `w = 1` (best for the old data). The new data's loss is `(w − 3)²`; like `w²` (slope `2w`), its slope is `2(w − 3)`.
Step 1, learning rate 0.25: `w = 1 − 0.25 × 2 × (1 − 3) = 1 + 1 = 2`.
Step 2: `w = 2 − 0.25 × 2 × (2 − 3) = 2 + 0.5 = 2.5`.
New-data loss `(w − 3)²`: 4 → 1 → 0.25. Old-data loss `(w − 1)²`: 0 → 1 → 2.25.
Better at the new task, worse at the old one: forgetting.
```python check
w, lr, ws = 1.0, 0.25, [1.0]
for _ in range(2):
    w = w - lr * 2 * (w - 3)
    ws.append(w)
assert ws == [1.0, 2.0, 2.5]
assert [(v - 3) ** 2 for v in ws] == [4.0, 1.0, 0.25]
assert [(v - 1) ** 2 for v in ws] == [0.0, 1.0, 2.25]
```

## The name
- **fine-tuning**: the same training, shorter, on narrower data, starting from trained weights.
- **catastrophic forgetting**: no crash; old skills quietly fade as shared weights move.

## Try it
```python
w, lr = 1.0, 0.25                # pretrained: the old data's best is w = 1
for step in range(1, 5):
    slope = 2 * (w - 3)          # the new, narrow data wants w = 3
    w = w - lr * slope
    print(f"step {step}: w = {w:.3f}   new loss = {(w - 3) ** 2:.3f}   old loss = {(w - 1) ** 2:.3f}")
```

## Break it
- Set `lr = 0.05`. How much is forgotten after 4 steps, and what does that cost on the new data?
- Add the old data's slope `2 * (w - 1)` to `slope`, mixing old data back in. Where does `w` settle, and why?
