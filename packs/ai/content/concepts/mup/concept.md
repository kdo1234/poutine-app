+++
slug = "mup"
tier = "core"
review = "draft"
code = ["mup"]

why = "A huge model is too expensive to tune by trial runs; μP lets you tune a small copy instead."
key_points = ["Usually the best learning rate shrinks as a model widens", "μP scales starting sizes and learning rates per layer by width", "Tune a small proxy, then copy its settings to the big model"]

[pretest]
question = "You found the best learning rate for a width-256 model. Is it still the best at width 4096?"
answer = "Usually not, it's too big; under μP, yes."

[mistake]
wrong = "Tune a small model, copy its learning rate to a big one, and it will just work."
right = "Only under μP. Usually the big model's best rate is smaller; the paper's plain copies of small-model settings to BERT diverged."

[paper]
title = "Tensor Programs V: Tuning Large Neural Networks via Zero-Shot Hyperparameter Transfer"
authors = ["Greg Yang", "Edward J. Hu", "Igor Babuschkin", "Szymon Sidor", "Xiaodong Liu", "David Farhi", "Nick Ryder", "Jakub Pachocki", "Weizhu Chen", "Jianfeng Gao"]
venue = "NeurIPS 2021"
year = 2022
arxiv = "2203.03466"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "learning rate, 2^x (μP: the rate at width 256)", y = "toy loss after Adam's first step" }
series = [
  { label = "width 256, and μP at every width", x = [-16, -15, -14, -13, -12, -11, -10, -9, -8, -7], y = [0.992, 0.984, 0.969, 0.938, 0.879, 0.766, 0.562, 0.25, 0.0, 1.0] },
  { label = "width 1024, usual setup", x = [-16, -15, -14, -13, -12, -11, -10, -9], y = [0.969, 0.938, 0.879, 0.766, 0.562, 0.25, 0.0, 1.0] },
  { label = "width 4096, usual setup", x = [-16, -15, -14, -13, -12, -11], y = [0.879, 0.766, 0.562, 0.25, 0.0, 1.0] },
]
points = [
  { x = -8, y = 0.0, label = "best at width 256; under μP, best at every width" },
  { x = -10, y = 0.0, label = "width 1024: best rate 4 times smaller" },
  { x = -12, y = 0.0, label = "width 4096: 16 times smaller" },
]

[[cards]]
id = "predict-under-p-hidden-layer"
type = "predict"
front = "Under μP, a hidden layer's Adam learning rate is 0.01 at width 256. What is it at width 4096?"
back = "0.000625: 0.01 × 256 ÷ 4096, sixteen times smaller."

[[cards]]
id = "why-best-learning-rate-shrink"
type = "why"
front = "Why does the best learning rate shrink as a model widens, in the usual setup?"
back = "Each hidden output adds up width-many Adam moves, each about the learning rate."

[[cards]]
id = "code-write-mup-adam-lrs"
type = "code"
front = "Write `mup_adam_lrs(base_lr, base_width, width)`: μP's Adam learning rate for the input, hidden and output layers."
back = "Input keeps base_lr; hidden and output get base_lr × base_width ÷ width."
exercise = "mup-lrs"

[[explainers]]
title = "The Practitioner's Guide to the Maximal Update Parameterization"
by = "Nolan Dey, Quentin Anthony, Joel Hestness (EleutherAI and Cerebras)"
url = "https://blog.eleuther.ai/mutransfer/"
kind = "article"
note = "Derives each μP rule step by step and shows the best learning rate staying put across widths."

[[explainers]]
title = "microsoft/mup: maximal update parametrization"
by = "Microsoft"
url = "https://github.com/microsoft/mup"
kind = "code"
note = "The authors' PyTorch package: swap in its layers and optimizers, plus plots checking widths line up."
+++

## In one sentence
μP (maximal update parametrization) scales each layer's starting size and learning rate with width, so a small model's tuned settings fit a huge one.

## Picture it
A recipe written per guest: salt scaled to the headcount, so a tasting for 4 works for 400. Breaks down where: dropout and weight decay still don't carry over.

## How it works
Usually, the best learning rate shrinks as a model widens: GPT-3 used 0.0006 at width 768, 0.00012 at 4096. Why: Adam's first step moves every weight by about the learning rate, and a hidden unit adds up width-many moves.

μP builds width into the rules. For Adam: hidden and output layers' learning rates fall like 1 ÷ width, the output layer starts smaller, and attention divides scores by the head size, not its square root. Settings tuned on a 40-million-parameter proxy then beat GPT-3 6.7B's own, for 7% of its training cost.

## Worked example
Toy: one hidden unit, inputs ±1, whose output should rise by exactly 1. Adam's first step moves each weight by the learning rate.
Width 256 at rate 2⁻⁸: the output moves 256 × 2⁻⁸ = 1, loss (1 − 1)² = 0. Width 4096 at 2⁻⁸: moves 16, loss 225.
Usual setup: best rates 2⁻⁸, 2⁻¹⁰, 2⁻¹² at widths 256, 1024, 4096: 4 times smaller per 4 times the width.
μP uses base rate × 256 ÷ width, so base 2⁻⁸ is best at all three widths.
The paper's proxy had width 256, GPT-3 6.7B width 4096: hidden learning rates divided by 16.
```python check
import scaling_training as st
assert st.first_step_change(256, 2 ** -8) == 1.0 and st.loss_after_step(256, 2 ** -8) == 0.0
assert st.first_step_change(4096, 2 ** -8) == 16.0 and st.loss_after_step(4096, 2 ** -8) == 225.0
assert [st.best_lr(n) for n in (256, 1024, 4096)] == [2 ** -8, 2 ** -10, 2 ** -12]
assert [st.best_lr(n, mup=True) for n in (256, 1024, 4096)] == [2 ** -8] * 3
assert (st.MUP_PROXY_WIDTH, st.MUP_TARGET_WIDTH) == (256, 4096)
lrs = st.mup_adam_lrs(0.01, 256, 4096)
assert lrs["hidden"] * 16 == 0.01 and lrs["input"] == 0.01 and abs(lrs["hidden"] - 0.000625) < 1e-15
assert st.GPT3_LR == {768: 6.0e-4, 4096: 1.2e-4}
for n, first in [(256, -16), (1024, -16), (4096, -16)]:   # the chart
    ys = [round(st.loss_after_step(n, 2.0 ** k), 3) for k in range(first, -3)]
    assert min(ys) == 0.0 and ys[:3] == {256: [0.992, 0.984, 0.969], 1024: [0.969, 0.938, 0.879], 4096: [0.879, 0.766, 0.562]}[n]
assert round(st.loss_after_step(256, 2.0 ** -7), 3) == 1.0 and round(st.loss_after_step(4096, 2.0 ** -11), 3) == 1.0
```

## The name
- **parametrization**: the per-layer rules for starting size and learning rate as width grows.
- **maximal update**: every layer learns as much as it can without blowing up, at any width.
- **μTransfer**: tune small, copy to big.

## Try it
```python
import math
import scaling_training as st
for width in [256, 1024, 4096]:
    moved = st.first_step_change(width, 2 ** -8)        # Adam's first step at rate 2^-8
    usual, mup = st.best_lr(width), st.best_lr(width, mup=True)
    print(f"width {width}: output moves {moved:.0f}; best rate 2^{math.log2(usual):.0f}, "
          f"μP base rate 2^{math.log2(mup):.0f}")
print("μP rates at width 4096, tuned at 256:", st.mup_adam_lrs(0.01, 256, 4096))
# Change: widths to [64, 16384]. Predict the usual best rate at each.
```

## Break it
- Give the hidden layer μP's rate but keep the output layer's usual one: predict which layer now moves too far at width 4096.

## Exercises
### mup-lrs
Write `mup_adam_lrs(base_lr, base_width, width)`: the rates were tuned at `base_width`. Return a dict with keys `"input"`, `"hidden"` and `"output"`: the input layer keeps `base_lr`; the hidden and output layers get `base_lr × base_width ÷ width`.

```python
def mup_adam_lrs(base_lr, base_width, width):
    ...
```
```python solution
def mup_adam_lrs(base_lr, base_width, width):
    shrink = base_width / width
    return {"input": base_lr, "hidden": base_lr * shrink, "output": base_lr * shrink}
```
```python test
r = mup_adam_lrs(0.01, 256, 4096)
assert set(r) == {"input", "hidden", "output"}
assert r["input"] == 0.01 and abs(r["hidden"] - 0.000625) < 1e-12 and abs(r["output"] - 0.000625) < 1e-12
same = mup_adam_lrs(0.003, 512, 512)
assert same == {"input": 0.003, "hidden": 0.003, "output": 0.003}, "at the base width: the usual rates"
small = mup_adam_lrs(0.01, 256, 64)
assert abs(small["hidden"] - 0.04) < 1e-12, "narrower than the base: bigger rates"
```
