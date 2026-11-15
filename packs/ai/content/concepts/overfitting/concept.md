+++
slug = "overfitting"
tier = "core"
review = "checked"
code = ["overfitting", "dropout", "weight-decay"]

why = "A model can memorize its training text and still fail on new text; this is how you catch it."
key_points = ["Validation loss measures fit on text never trained on", "A widening gap between training and validation loss means memorizing", "Weight decay and dropout fight memorization"]

[pretest]
question = "Training loss keeps falling while loss on unseen text rises. What is happening?"
answer = "Overfitting: the model is memorizing instead of generalizing."

[mistake]
wrong = "Lower training loss always means a better model."
right = "Only loss on unseen text tells you. At step 2500 training loss fell to 2.48 while validation loss rose to 2.94."

[paper]
title = "On the Uniform Convergence of Relative Frequencies of Events to Their Probabilities"
authors = ["Vladimir N. Vapnik", "Alexey Ya. Chervonenkis"]
venue = "Theory of Probability & Its Applications, 16(2), 264-280"
year = 1971
arxiv = ""
doi = "10.1137/1116025"
url = "https://doi.org/10.1137/1116025"

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "train loss (real recorded run)", x = [0, 250, 500, 750, 1000, 1250, 1500, 1750, 2000, 2250, 2500], y = [6.2544, 3.5761, 3.197, 3.0076, 2.8438, 2.7439, 2.6451, 2.5824, 2.5354, 2.5104, 2.4787] },
  { label = "val loss (real recorded run)", x = [0, 250, 500, 750, 1000, 1250, 1500, 1750, 2000, 2250, 2500], y = [6.2547, 3.7152, 3.4413, 3.3065, 3.1302, 3.0499, 3.0073, 2.96, 2.9454, 2.9118, 2.9354] },
]

[[cards]]
id = "name-call-overfitting-instead-just"
type = "name"
front = "Why call it \"overfitting\" instead of just \"a bad model\"?"
back = "It fits too well — to training noise, not the real pattern."

[[cards]]
id = "predict-train-loss-keeps-falling"
type = "predict"
front = "Train loss keeps falling but validation loss has risen for a while. What's happening?"
back = "Overfitting — the model is memorizing training data now."

[[cards]]
id = "code-write-generalization-gap-train"
type = "code"
front = "Write `generalization_gap(train_loss, val_loss)`: the gap at every checkpoint."
back = "`val_loss - train_loss`: a growing gap is the overfitting warning."
exercise = "generalization-gap"

[[explainers]]
title = "Train, Test, and Validation Sets"
by = "Jared Wilber and Brent Werness (MLU-Explain, Amazon)"
url = "https://mlu-explain.github.io/train-test-validation/"
kind = "interactive"
note = "Scrollytelling you can drag: shows why data held out from training is needed to catch memorizing."

[[explainers]]
title = "The Bias Variance Tradeoff"
by = "Jared Wilber and Brent Werness (MLU-Explain, Amazon)"
url = "https://mlu-explain.github.io/bias-variance/"
kind = "interactive"
note = "Sliders on model complexity show training error falling while test error turns back up."

[[explainers]]
title = "Overfitting"
by = "Google Machine Learning Crash Course"
url = "https://developers.google.com/machine-learning/crash-course/overfitting/overfitting"
kind = "course"
note = "Clear generalization-curve figure: training loss falls while validation loss rises."
+++

## In one sentence
Overfitting is memorizing the training data instead of learning the pattern, caught by comparing loss on data the model never trained on.

## Picture it
A student who memorizes the answer key instead of the material: perfect on practice questions, lost on the real exam. Breaks down where: a model does both at once, learning real patterns while memorizing quirks.

## How it works
Training loss measures fit to the text you train on; it can keep falling. Validation loss measures fit to text set aside, never trained on: does the learning carry over? Early on, both fall together. Later, training loss keeps dropping while validation loss stalls or climbs: the model is memorizing quirks of its examples, not the real pattern. Two brakes: weight decay (a rubber band pulling every weight toward zero) and dropout, which randomly zeroes some inner numbers during training so none can be relied on alone.

## Worked example
step 2250: train 2.51, val 2.91, gap = 2.91 − 2.51 = 0.40
step 2500: train 2.48, val 2.94, gap = 2.94 − 2.48 = 0.46
Train still falls, but val rises and the gap widens: memorizing has begun.
So keep the weights saved at step 2250 (lowest val, 2.91), not the last ones (2.94). That's early stopping.
```python check
all_val = [6.2547, 3.7152, 3.4413, 3.3065, 3.1302, 3.0499, 3.0073, 2.96, 2.9454, 2.9118, 2.9354]
assert all_val.index(min(all_val)) * 250 == 2250  # best validation loss, the weights to keep
train = [2.5104, 2.4787]
val = [2.9118, 2.9354]
assert train[1] < train[0]          # train keeps falling
assert val[1] > val[0]              # val starts rising
gap = [v - t for v, t in zip(val, train)]
assert gap[1] > gap[0]              # the gap widens
shown = [round(round(v, 2) - round(t, 2), 2) for v, t in zip(val, train)]
assert shown == [0.40, 0.46]        # the gaps as printed above
```

## The name
- **validation / held-out / dev set**: all names for data set aside, never trained on.
- **eval mode**: `model.eval()`, a switch that turns dropout off for measuring or generating.
- **regularization**: any trick (dropout, weight decay) that fights memorization.

## Try it
```python
import lab

steps = [0, 1000, 2000, 2250, 2500]
train = [6.25, 2.84, 2.54, 2.51, 2.48]
val = [6.25, 3.13, 2.95, 2.91, 2.94]
lab.plot(train, xs=steps, label="train")
lab.plot(val, xs=steps, label="val")
print("gap at the end:", round(val[-1] - train[-1], 2))
```

## Break it
- Keep training long after validation loss starts rising — predict: does train loss keep falling anyway?
- Turn dropout off entirely — predict: does the train/val gap grow faster, or slower?

## Exercises
### generalization-gap
Given a history of training losses and held-out losses (one value per checkpoint), compute the generalization gap at each checkpoint.

```python
def generalization_gap(train_loss, val_loss):
    ...  # your code
```
```python solution
def generalization_gap(train_loss, val_loss):
    return val_loss - train_loss
```
```python test
train_loss = torch.tensor([2.0, 1.5, 1.0, 0.7, 0.5])
val_loss = torch.tensor([2.1, 1.6, 1.3, 1.4, 1.6])
gap = generalization_gap(train_loss, val_loss)
assert torch.allclose(gap, torch.tensor([0.1, 0.1, 0.3, 0.7, 1.1]), atol=1e-5)
assert gap[-1] > gap[0]

# Edge case: identical train/val loss (no overfitting at all) gives an exact-zero gap.
gap2 = generalization_gap(torch.tensor([1.0, 1.0]), torch.tensor([1.0, 1.0]))
assert torch.allclose(gap2, torch.zeros(2))
```
