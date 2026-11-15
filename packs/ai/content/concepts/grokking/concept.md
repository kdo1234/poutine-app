+++
slug = "grokking"
tier = "core"
review = "draft"
code = ["grokking"]

why = "It shows a model stuck at memorizing can still find the real rule later, and that weight decay helps."
key_points = ["Training accuracy hits 100% early; validation jumps much later", "Weight decay makes the late jump happen", "The grokked network adds numbers as angles on a clock"]

[pretest]
question = "A network gets 100% on its training examples and 0% on held-out ones. Can more training fix held-out accuracy?"
answer = "Sometimes: on small rule-based tasks it can jump to 100% much later."

[mistake]
wrong = "Once training accuracy is 100% and validation is flat, further training can't change anything."
right = "Training loss can still move the weights. In the recorded run, validation went from 0.1% to 99.6% well after training hit 100%."

[paper]
title = "Grokking: Generalization Beyond Overfitting on Small Algorithmic Datasets"
authors = ["Alethea Power", "Yuri Burda", "Harri Edwards", "Igor Babuschkin", "Vedant Misra"]
venue = "arXiv preprint"
year = 2022
arxiv = "2201.02177"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "training step (full batch, AdamW)", y = "accuracy on (a + b) mod 47, recorded run" }
series = [
  { label = "training accuracy", x = [0, 100, 200, 300, 400, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5500, 6000, 6500, 7000, 7500, 8000, 8500, 9000, 9500, 10000, 10500, 11000, 11500, 12000, 12500, 13000, 13500, 14000, 14500, 15000], y = [0.024, 0.312, 0.812, 0.995, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0] },
  { label = "validation accuracy, weight decay 1", x = [0, 100, 200, 300, 400, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5500, 6000, 6500, 7000, 7500, 8000, 8500, 9000, 9500, 10000, 10500, 11000, 11500, 12000, 12500, 13000, 13500, 14000, 14500, 15000], y = [0.014, 0.0, 0.001, 0.001, 0.001, 0.001, 0.0, 0.001, 0.003, 0.008, 0.017, 0.037, 0.067, 0.108, 0.2, 0.329, 0.501, 0.693, 0.831, 0.933, 0.98, 0.996, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0] },
  { label = "validation accuracy, no weight decay", x = [0, 100, 200, 300, 400, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5500, 6000, 6500, 7000, 7500, 8000, 8500, 9000, 9500, 10000, 10500, 11000, 11500, 12000, 12500, 13000, 13500, 14000, 14500, 15000], y = [0.014, 0.0, 0.001, 0.002, 0.002, 0.002, 0.001, 0.001, 0.002, 0.002, 0.002, 0.002, 0.001, 0.001, 0.003, 0.003, 0.002, 0.002, 0.0, 0.001, 0.001, 0.0, 0.0, 0.0, 0.0, 0.001, 0.001, 0.002, 0.002, 0.002, 0.0, 0.002, 0.003, 0.002, 0.002] },
]
points = [
  { x = 300, y = 0.995, label = "step 300: training 99.5%" },
  { x = 8500, y = 0.996, label = "step 8,500: validation 99.6%" },
]

[[cards]]
id = "predict-training-accuracy-100-validation"
type = "predict"
front = "Training accuracy is 100%, validation near 0, on a small arithmetic table. Is further training pointless?"
back = "Not necessarily: validation can jump to 100% much later."

[[cards]]
id = "why-weight-decay-help-network"
type = "why"
front = "Why does weight decay help a network grok?"
back = "Memorizing needs many big weights; decay shrinks them, leaving the cheaper general rule."

[[cards]]
id = "code-write-clock-add-b"
type = "code"
front = "Write `clock_add(a, b, p)`: find (a + b) mod p by adding angles on a clock of p hours."
back = "Score each c by the cosine of angle(a + b) − angle(c); return the best c."
exercise = "clock-add"

[[explainers]]
title = "Do Machine Learning Models Memorize or Generalize?"
by = "Adam Pearce, Asma Ghandeharioun, Nada Hussein, Nithum Thain, Martin Wattenberg, Lucas Dixon (Google PAIR)"
url = "https://pair.withgoogle.com/explorables/grokking/"
kind = "interactive"
note = "Watch a tiny network's weights turn periodic as it groks modular addition."

[[explainers]]
title = "A Mechanistic Interpretability Analysis of Grokking"
by = "Neel Nanda and Tom Lieberum (AI Alignment Forum)"
url = "https://www.alignmentforum.org/posts/N6WM6hs7RQMKDhYjB/a-mechanistic-interpretability-analysis-of-grokking"
kind = "article"
note = "The clock algorithm, found inside a grokked transformer, and the three phases of training."
+++

## In one sentence
Grokking: a network trained long after memorizing its training examples suddenly generalizes, jumping from chance to perfect on held-out ones.

## Picture it
Cramming a times table by rote, then, weeks later, seeing the pattern: suddenly any product is easy. Breaks down where: nothing clicks at once inside; the rule builds up slowly, and only the accuracy looks sudden.

## How it works
Power and colleagues (2022) trained small transformers on arithmetic tables mod 97 (keep the remainder after dividing by 97, like hours on a clock), holding half of each table out. For division, training accuracy neared 100% within 1,000 steps; validation stayed near chance, reaching 100% only near a million. Weight decay helped most. Nanda and colleagues (2023) looked inside a model grokking addition: it puts numbers on a clock as angles and adds the angles, using a few waves. That circuit grows slowly beside the memorized answers; weight decay then removes the memorizing, which needs bigger weights, and validation jumps.

## Worked example
Recorded run: (a + b) mod 47, half of the 2,209-pair table (1,104 pairs) for training, AdamW with weight decay 1.
Step 300: training 99.5%, validation 0.1%, worse than the 2.1% (1 in 47) of guessing.
Validation reaches 50% at step 6,000 and 99.6% at step 8,500, about 28 times later.
Weight decay 0: training is 100% by step 300; validation is still 0.2% at step 15,000.
The clock: 30 + 40 = 70 = 47 + 23, so the angles for 30 and 40 add up to the angle for 23.
```python check
import generalization as g
s = g.GROK_STEPS
assert 47 * 47 == 2209 and int(0.5 * 2209) == 1104 and round(100 / 47, 1) == 2.1
i = s.index(300)
assert g.GROK_TRAIN_ACC[i] == 0.995 and g.GROK_VAL_ACC[i] == 0.001
assert g.first_step_at(s, g.GROK_TRAIN_ACC) == 300
assert g.first_step_at(s, g.GROK_VAL_ACC, 0.5) == 6000 and g.GROK_VAL_ACC[s.index(6000)] == 0.501
assert g.first_step_at(s, g.GROK_VAL_ACC) == 8500 and g.GROK_VAL_ACC[s.index(8500)] == 0.996
assert round(8500 / 300) == 28
assert g.first_step_at(s, g.GROK_TRAIN_ACC_NO_DECAY, 1.0) == 300 and g.GROK_VAL_ACC_NO_DECAY[-1] == 0.002
assert g.first_step_at(s, g.GROK_VAL_ACC_NO_DECAY, 0.05) is None
assert 30 + 40 == 47 + 23 and g.clock_add(30, 40, 47) == 23
```

## The name
- **grok**: from Heinlein's 1961 novel *Stranger in a Strange Land*: to understand completely.
- **mod**: short for modulo, the remainder after dividing.

## Try it
```python
import lab
import generalization as g
s = g.GROK_STEPS
print("training reaches 99% at step", g.first_step_at(s, g.GROK_TRAIN_ACC))
print("validation reaches 99% at step", g.first_step_at(s, g.GROK_VAL_ACC))
print("without weight decay:", g.first_step_at(s, g.GROK_VAL_ACC_NO_DECAY))
lab.plot(g.GROK_VAL_ACC, xs=s, label="validation accuracy, weight decay 1")
for a, b in [(30, 40), (46, 1), (5, 7)]:
    print(f"clock: ({a} + {b}) mod 47 = {g.clock_add(a, b, 47)}")
# Change: clock_add(a, b, 47, k=5), a clock that turns 5 hours per number. Predict: still right?
```

## Break it
- Run `g.clock_add(25, 0, 48, k=2)`, a 48-hour clock turning 2 hours per number: predict whether it answers 25.

## Exercises
### clock-add
Write `clock_add(a, b, p)` without using `%`: one hour is the angle `w = 2 * math.pi / p`. Score every answer `c` in `0 .. p - 1` by `math.cos(w * (a + b) - w * c)`, which is 1 when the angles line up, and return the best `c`.

```python
import math

def clock_add(a, b, p):
    ...
```
```python solution
import math

def clock_add(a, b, p):
    w = 2 * math.pi / p
    scores = [math.cos(w * (a + b) - w * c) for c in range(p)]
    return scores.index(max(scores))
```
```python test
assert clock_add(30, 40, 47) == 23, "the worked example: 70 = 47 + 23"
assert clock_add(0, 0, 47) == 0, "zero"
assert clock_add(46, 1, 47) == 0, "wraps round to 0"
assert all(clock_add(a, b, 7) == (a + b) % 7 for a in range(7) for b in range(7)), "the whole table"
```
