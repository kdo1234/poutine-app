+++
slug = "lr-schedule"
tier = "core"
review = "draft"
code = ["lr-schedule"]

why = "Big steps at the start blow training up; at the end they bounce around the minimum. A schedule avoids both."
key_points = ["Warmup ramps the learning rate up from near 0", "Adam's first steps are full-size and its estimates noisy", "Cosine decay lowers it smoothly so training settles"]

[pretest]
question = "Adam's very first step: does a parameter with a tiny gradient move less than one with a huge gradient?"
answer = "No: both move the full learning rate."

[mistake]
wrong = "Warmup means the model trains on easy examples first."
right = "Warmup only ramps the learning rate up; the batches are the same random text from step 1."

[paper]
title = "SGDR: Stochastic Gradient Descent with Warm Restarts"
authors = ["Ilya Loshchilov", "Frank Hutter"]
venue = "ICLR 2017"
year = 2016
arxiv = "1608.03983"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
fn = "lr-cosine-warmup"
xRange = [0, 100]
controls = ["warmup"]
axes = { x = "training progress, %", y = "learning rate, in thousandths" }
[viz.params.fnParams]
warmup = 5
totalSteps = 100
maxLr = 3
minLr = 0.3

[[cards]]
id = "predict-warmup-100-steps-peak"
type = "predict"
front = "Warmup is 100 steps to a peak of 0.003, and step s gets peak × (s + 1) / 100. What is step 24's rate?"
back = "0.00075: a quarter of the peak."

[[cards]]
id = "why-warm-up-instead-starting"
type = "why"
front = "Why warm up instead of starting at the peak learning rate?"
back = "Adam's early size estimates are noisy; full-size first steps from random weights can blow up."

[[cards]]
id = "name-cosine-describe-cosine-decay"
type = "name"
front = "What does \"cosine\" describe in cosine decay?"
back = "The rate falls along half a cosine wave: flat, then steep, then flat."

[[explainers]]
title = "Learning Rate Scheduling"
by = "Dive into Deep Learning (Zhang, Lipton, Li, Smola)"
url = "https://d2l.ai/chapter_optimization/lr-scheduler.html"
kind = "article"
note = "Trains one network under factor, cosine and warmup schedules and compares the curves."

[[explainers]]
title = "Let's reproduce GPT-2 (124M)"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=l8pRSuU81PU"
kind = "video"
note = "Writes GPT-2's warmup-plus-cosine schedule by hand while reproducing the model's training."
+++

## In one sentence
A learning-rate schedule changes the step size during training: up from near 0 (warmup), then slowly down (decay).

## Picture it
Driving: pull out of the driveway slowly, speed up on the highway, slow down to park. Breaks down where: the schedule is fixed before the trip; it never looks at the road, the loss.

## How it works
During warmup the rate climbs in a straight line from nearly 0 to its peak. Why: the weights are random and Adam's averages rest on few gradients. Its first step moves every parameter by the full learning rate, whatever the gradient, and such steps can knock training off course.

After warmup the rate follows half a cosine wave down to a minimum. Big steps travel fast; small steps at the end settle into a valley instead of bouncing across it. GPT-2's reference code warms up for 100 steps to 0.003, then decays to 0.0003 by step 2000.

## Worked example
Step 0: 0.003 × 1/100 = 0.00003. Step 49: 0.003 × 50/100 = 0.0015. Step 99: the peak, 0.003.
Step 1050, halfway through the decay, where the cosine part is 0.5: 0.0003 + 0.5 × 0.0027 = 0.00165.
Step 2000 and after: 0.0003.
Adam's first step at 0.003: gradients of 0.001 and of 50 both move 0.003.
```python check
import gpt2_reference as ref
import training_start as ts
tc = ref.TrainConfig()
assert (tc.learning_rate, tc.warmup_steps, tc.max_steps, tc.min_lr) == (3e-3, 100, 2000, 3e-4)
want = {0: 0.00003, 49: 0.0015, 99: 0.003, 1050: 0.00165, 2000: 0.0003, 2500: 0.0003}
for step, lr in want.items():
    assert abs(ref.get_lr(step, tc) - lr) < 1e-12
    assert abs(ts.warmup_cosine(step, 3e-3, 100, 2000, 3e-4) - lr) < 1e-12
assert abs(0.0003 + 0.5 * 0.0027 - 0.00165) < 1e-12
assert all(abs(abs(ts.adam_first_step(g, 3e-3)) - 0.003) < 1e-7 for g in (0.001, 50.0))
assert abs(ref.get_lr(24, tc) - 0.00075) < 1e-12                       # the predict card
```

## The name
- **warmup**: the starting ramp; nothing heats up.
- **decay**: the slow lowering afterwards; not weight decay, which shrinks weights.
- **schedule**: the learning rate as a function of the step, set in advance.

## Try it
```python
import gpt2_reference as ref
import training_start as ts
tc = ref.TrainConfig()
for step in [0, 49, 99, 500, 1050, 1500, 2000]:
    print(f"step {step:4d}: lr {ref.get_lr(step, tc):.5f}")
first = [ts.adam_first_step(g, tc.learning_rate) for g in (0.001, 50.0)]
print("Adam's first step for gradients 0.001 and 50:", first)
# Change: tc.warmup_steps = 1. Predict step 0's learning rate.
```

## Break it
- Set `tc.min_lr = tc.learning_rate`: predict the shape of the whole schedule.
