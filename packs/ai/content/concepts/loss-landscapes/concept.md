+++
slug = "loss-landscapes"
tier = "core"
review = "draft"
code = ["loss-landscapes"]

why = "Two minima with the same training loss can test very differently; the flatter one usually holds up better."
key_points = ["Sharpness: how fast the loss rises when the weights move", "Big learning rates and small batches can't settle in sharp minima", "SAM minimizes the worst loss within a small radius"]

[pretest]
question = "Two weight settings both reach training loss 0. One sits in a narrow valley, one in a wide one. Which would you ship?"
answer = "Usually the wide one: small shifts, like new data, barely raise its loss."

[mistake]
wrong = "Sharpness alone tells you how well a model will generalize."
right = "Rescaling weights can make the very same model look sharp or flat (Dinh et al. 2017): sharpness is a strong hint, not a law."

[paper]
title = "On Large-Batch Training for Deep Learning: Generalization Gap and Sharp Minima"
authors = ["Nitish Shirish Keskar", "Dheevatsa Mudigere", "Jorge Nocedal", "Mikhail Smelyanskiy", "Ping Tak Peter Tang"]
venue = "ICLR 2017"
year = 2016
arxiv = "1609.04836"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "the weight w", y = "loss" }
yFromZero = true
[[viz.params.series]]
label = "loss: a sharp basin at w = −1, a flat one at w = 2"
x = [-1.75, -1.625, -1.5, -1.375, -1.25, -1.125, -1.0, -0.875, -0.75, -0.625, -0.5, -0.375, -0.25, -0.125, 0.0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1.0, 1.125, 1.25, 1.375, 1.5, 1.625, 1.75, 1.875, 2.0, 2.125, 2.25, 2.375, 2.5, 2.625, 2.75, 2.875, 3.0, 3.125, 3.25, 3.375, 3.5]
y = [7.031, 6.57, 6.125, 3.516, 1.562, 0.391, 0.0, 0.391, 1.562, 3.445, 3.125, 2.82, 2.531, 2.258, 2.0, 1.758, 1.531, 1.32, 1.125, 0.945, 0.781, 0.633, 0.5, 0.383, 0.281, 0.195, 0.125, 0.07, 0.031, 0.008, 0.0, 0.008, 0.031, 0.07, 0.125, 0.195, 0.281, 0.383, 0.5, 0.633, 0.781, 0.945, 1.125]
points = [
  { x = -1.0, y = 0.0, label = "sharp: nudged by 0.2, loss 1.0" },
  { x = 2.0, y = 0.0, label = "flat: nudged by 0.2, loss 0.02" },
]

[[cards]]
id = "predict-learning-rate-0-1"
type = "predict"
front = "The learning rate is 0.1. Can plain gradient descent settle in a minimum of curvature 50?"
back = "No: the limit is 2 ÷ 50 = 0.04, so it bounces out."

[[cards]]
id = "name-sam-minimize-instead-loss"
type = "name"
front = "What does SAM minimize instead of the loss at the current weights?"
back = "The worst loss within a small radius around them."

[[cards]]
id = "code-write-sharpness-loss-w"
type = "code"
front = "Write `sharpness(loss, w, rho)`: the worst loss on a grid within `rho` of `w`, minus the loss at `w`."
exercise = "sharpness"
back = "Check w − rho … w + rho in even steps, take the maximum loss, subtract loss(w)."

[[explainers]]
title = "loss-landscape: Code for visualizing the loss landscape of neural nets"
by = "Tom Goldstein's group (Li et al.)"
url = "https://github.com/tomgoldstein/loss-landscape"
kind = "code"
note = "The paper's own code and pictures: filter-normalized 1-D and 2-D slices of real networks."
+++

## In one sentence
A loss landscape is the loss as the weights move; minima in wide, flat valleys tend to generalize better than sharp ones.

## Picture it
Parking in an open lot versus a tight garage slot: drift a little and only the slot scrapes. New data is that drift. Breaks down where: rescaling weights can make one model look sharp or flat.

## How it works
Sharpness is curvature, the Hessian's top eigenvalue. New data shifts the landscape slightly, so a minimum that survives small nudges tends to generalize (Hochreiter and Schmidhuber 1997). Large batches settle in sharper minima (Keskar et al. 2016); small batches' noise, and any basin sharper than 2 ÷ lr, push training toward flatter ones. Dinh et al. (2017) objected: scaling one layer up and the next down keeps the function but changes the sharpness. **SAM** (sharpness-aware minimization, Foret et al. 2020) minimizes the worst loss within a small radius: step uphill, take the gradient there, apply it at home.

## Worked example
Sharp basin: loss 25(w + 1)², curvature 50. Flat basin: loss 0.5(w − 2)², curvature 1. Both bottom out at 0.
Nudge each by 0.2: sharp 25 × 0.04 = 1.0, flat 0.5 × 0.04 = 0.02, 50 times less. Those are SAM's worst-within-0.2 losses.
lr 0.05 is above 2 ÷ 50 = 0.04: in the sharp basin each step multiplies the distance by 1 − 0.05 × 50 = −1.5, so from w = −0.9 it bounces out and settles at w = 2.
At lr 0.01 the factor is 0.5: it settles at w = −1.
SAM at w = −0.9, radius 0.2: the slope at −0.7 is 15, three times the slope 5 at home.
```python check
import training_theory as tt
assert round(tt.nudged_loss(-1, 50, 0.2), 6) == 1.0 and round(tt.nudged_loss(2, 1, 0.2), 6) == 0.02
assert round(tt.worst_nearby(-1.0, 0.2), 6) == 1.0 and round(tt.worst_nearby(2.0, 0.2), 6) == 0.02
assert tt.two_basins(-1.0) == 0 and tt.two_basins(2.0) == 0 and tt.max_stable_lr(50) == 0.04
assert tt.step_factor(0.05, 50) == -1.5 and tt.step_factor(0.01, 50) == 0.5
assert round(tt.descend(-0.9, 0.05), 3) == 2.0 and round(tt.descend(-0.9, 0.01), 3) == -1.0
assert round(tt.basin_slope(-0.9), 6) == 5 and round(tt.basin_slope(-0.7), 6) == 15
assert round(tt.sam_step(-0.9, 0.01, 0.2), 6) == -1.05
```

## The name
- **landscape**: the loss as height over the weights.
- **flat / sharp minimum**: a wide or narrow valley floor, possibly equally deep.

## Try it
```python
import training_theory as tt
for lr in [0.01, 0.039, 0.041, 0.05]:
    w = tt.descend(-0.9, lr)
    print(f"lr {lr}: from w = -0.9, settles at {w:.3f} ({tt.which_basin(w)} basin)")
for at in [-1.0, 2.0]:
    worst = tt.worst_nearby(at, 0.2)
    print(f"w = {at}: loss {tt.two_basins(at):.2f}, SAM's worst within 0.2: {worst:.2f}")
# Change: start at -1.1 instead of -0.9. Predict where lr 0.05 sends it.
```

## Break it
- Set `tt.SHARP_CURV = 10` before the loop: predict whether lr 0.05 still escapes the sharp basin.

## Exercises
### sharpness
Write `sharpness(loss, w, rho, points=21)`: check `points` evenly spaced weights from `w - rho` to `w + rho`, take the highest loss among them, and subtract `loss(w)`.

```python
def sharpness(loss, w, rho, points=21):
    ...
```
```python solution
def sharpness(loss, w, rho, points=21):
    grid = [w - rho + 2 * rho * i / (points - 1) for i in range(points)]
    return max(loss(x) for x in grid) - loss(w)
```
```python test
sharp = lambda w: 25 * (w + 1) ** 2
flat = lambda w: 0.5 * (w - 2) ** 2
assert abs(sharpness(sharp, -1.0, 0.2) - 1.0) < 1e-9, "sharp basin: 25 x 0.2^2"
assert abs(sharpness(flat, 2.0, 0.2) - 0.02) < 1e-9, "flat basin: 0.5 x 0.2^2"
assert sharpness(flat, 2.0, 0.0) == 0, "radius 0: no sharpness"
assert abs(sharpness(lambda w: 3 * w, 1.0, 0.5) - 1.5) < 1e-9, "a slope, not a basin: still counts"
```
