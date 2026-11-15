+++
slug = "catastrophic-forgetting"
tier = "core"
review = "draft"
code = ["catastrophic-forgetting"]

why = "Every fine-tune risks it: a model taught one new skill can quietly lose others it had."
key_points = ["The new task's gradient ignores the old task's loss", "Replay: mix old data back in", "EWC pins important weights; LoRA and low learning rates change less"]

[pretest]
question = "You fine-tune a chat model on medical notes only, with no chat data mixed in. What tends to happen to its general chat skills?"
answer = "They get worse: the same weights are pulled toward the new data."

[mistake]
wrong = "Forgetting only happens when the new task contradicts the old one."
right = "Here one set of weights solves both tasks, yet training on B alone still raises A's loss from 0 to 2.25."

[paper]
title = "Overcoming catastrophic forgetting in neural networks"
authors = ["James Kirkpatrick", "Razvan Pascanu", "Neil Rabinowitz", "Joel Veness", "Guillaume Desjardins", "Andrei A. Rusu", "et al."]
venue = "PNAS"
year = 2017
arxiv = "1612.00796"
doi = "10.1073/pnas.1611835114"
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "steps of training on task B", y = "task A's loss" }
series = [
  { label = "B alone: A is forgotten", x = [0, 1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 30, 40], y = [0.0, 0.36, 0.922, 1.383, 1.705, 1.914, 2.045, 2.175, 2.223, 2.248, 2.25, 2.25, 2.25] },
  { label = "replay, A and B mixed", x = [0, 1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 30, 40], y = [0.0, 0.09, 0.23, 0.335, 0.389, 0.401, 0.385, 0.313, 0.231, 0.091, 0.033, 0.004, 0.0] },
  { label = "EWC, strength 10", x = [0, 1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 30, 40], y = [0.0, 0.36, 0.13, 0.113, 0.075, 0.054, 0.037, 0.019, 0.009, 0.002, 0.0, 0.0, 0.0] },
]
yFromZero = true

[[cards]]
id = "predict-fine-tune-lora-instead"
type = "predict"
front = "You fine-tune with LoRA instead of every weight. Compared with full fine-tuning, does the model forget more or less?"
back = "Less, but it also learns less of the new task."

[[cards]]
id = "why-ewc-weigh-pull-each"
type = "why"
front = "Why does EWC weigh its pull on each weight by that weight's importance?"
back = "Unimportant weights stay free for the new task; important ones keep the old."

[[cards]]
id = "code-write-ewc-penalty-w"
type = "code"
front = "Write `ewc_penalty(w, anchor, importance, strength)`: EWC's pull back toward the old weights."
exercise = "ewc-penalty"
back = "strength ÷ 2 × the sum of importance × (w − anchor)² over the weights."

[[explainers]]
title = "Enabling Continual Learning in Neural Networks"
by = "Google DeepMind"
url = "https://deepmind.google/discover/blog/enabling-continual-learning-in-neural-networks/"
kind = "article"
note = "The EWC authors explain the idea in plain words, with its link to how brains consolidate memories."

[[explainers]]
title = "Catastrophic interference"
by = "Wikipedia"
url = "https://en.wikipedia.org/wiki/Catastrophic_interference"
kind = "article"
note = "The history from McCloskey and Cohen's 1989 experiments, and the families of fixes."
+++

## In one sentence
Catastrophic forgetting: training a network on a new task erases skills from an old one, because both live in the same weights.

## Picture it
Retuning a shared radio for a new station: each knob you turn for it detunes the old one. Breaks down where: a network has spare knobs; the fixes find them.

## How it works
The new task's gradient sees only the new loss, so nothing stops it moving weights the old task needs (McCloskey and Cohen 1989). Fixes in use:
- **Replay**: mix some old data into the new training; the most common fix.
- **EWC** (elastic weight consolidation, Kirkpatrick et al. 2017): pull each weight back toward its old value, harder the more the old task needs it. That importance is the Fisher information: how much the old outputs move when the weight moves, squared.
- **Change less**: freeze layers, lower the learning rate, or train LoRA. Biderman et al. (2024): LoRA learns less than full fine-tuning, and forgets less.

## Worked example
3 shared weights, prediction w · x. Task A: x = [1, 1, 0] → 2. Task B: x = [1, 0, 1] → −2. w = [0, 2, −2] solves both.
Learn A from zeros: w = [1, 1, 0]. Then B alone: its gradient points along [1, 0, 1], so w slides to [−0.5, 1, −1.5].
B is solved (−0.5 − 1.5 = −2), but A now gets −0.5 + 1 = 0.5: A's loss (0.5 − 2)² = 2.25, up from 0.
Replay (A and B mixed): w ends at [0, 2, −2], both losses 0.
EWC: A's importance is x² = [1, 1, 0], so w₃ is free: w ends at [1, 1, −3], both losses 0.
```python check
import training_theory as tt
assert tt.predict([0, 2, -2], tt.TASK_A[0][0]) == 2 and tt.predict([0, 2, -2], tt.TASK_B[0][0]) == -2
w_a, w_b, a_loss = tt.sequential("plain")
assert [round(x, 4) for x in w_a] == [1.0, 1.0, 0.0] and [round(x, 4) for x in w_b] == [-0.5, 1.0, -1.5]
assert round(tt.predict(w_b, tt.TASK_A[0][0]), 4) == 0.5 and round(a_loss[-1], 4) == 2.25
assert round(tt.task_loss(w_a, tt.TASK_A), 6) == 0 and round(tt.task_loss(w_b, tt.TASK_B), 6) == 0
_, w_r, r_loss = tt.sequential("replay")
assert [round(x, 4) for x in w_r] == [0.0, 2.0, -2.0] and round(r_loss[-1], 6) == 0 and round(tt.task_loss(w_r, tt.TASK_B), 6) == 0
_, w_e, e_loss = tt.sequential("ewc")
assert tt.fisher(tt.TASK_A) == [1.0, 1.0, 0.0] and [round(x, 4) for x in w_e] == [1.0, 1.0, -3.0]
assert round(e_loss[-1], 6) == 0 and round(tt.task_loss(w_e, tt.TASK_B), 6) == 0
```

## The name
- **catastrophic**: sudden and large, not a slow fade.
- **elastic**: springs pulling weights home, stiffer on important ones.

## Try it
```python
import training_theory as tt
for strategy in ["plain", "replay", "ewc"]:
    w_a, w_b, a_loss = tt.sequential(strategy)
    print(f"{strategy:6s}: w after B {[round(x, 2) for x in w_b]}, B's loss {tt.task_loss(w_b, tt.TASK_B):.3f}")
    print("        A's loss during B:", [round(a_loss[i], 2) for i in (0, 2, 5, 20, 299)])
print("A's importance per weight (Fisher):", tt.fisher(tt.TASK_A))
# Change: tt.sequential("ewc", strength=0.1). Predict A's final loss: nearer 0 or 2.25?
```

## Break it
- Run `tt.TASK_A[0] = ([1.0, 1.0, 1.0], 2.0)` first, so A uses every weight: predict whether EWC still keeps A's loss at 0.

## Exercises
### ewc-penalty
Write `ewc_penalty(w, anchor, importance, strength)`: all lists of the same length except `strength`, a number. Return `strength / 2` times the sum of `importance[i] * (w[i] - anchor[i]) ** 2`.

```python
def ewc_penalty(w, anchor, importance, strength):
    ...
```
```python solution
def ewc_penalty(w, anchor, importance, strength):
    return strength / 2 * sum(f * (a - a0) ** 2 for f, a, a0 in zip(importance, w, anchor))
```
```python test
anchor, fisher = [1.0, 1.0, 0.0], [1.0, 1.0, 0.0]
assert ewc_penalty([-0.5, 1.0, -1.5], anchor, fisher, 10) == 11.25, "B alone moved w1, which A needs"
assert ewc_penalty([1.0, 1.0, -3.0], anchor, fisher, 10) == 0, "moving only the free weight costs nothing"
assert ewc_penalty([-0.5, 1.0, -1.5], anchor, fisher, 0) == 0, "strength 0: plain training"
assert ewc_penalty([2.0, 0.0], [0.0, 0.0], [0.5, 2.0], 1) == 1.0, "importance weighs each weight"
```
