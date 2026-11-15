+++
slug = "parameter"
tier = "core"
review = "checked"
code = ["parameter"]

why = "A GPT is billions of adjustable numbers; training is just turning them until 'mat' becomes likely."
key_points = ["A model is a function whose behaviour is set by parameters", "Training repeats: guess, measure the error, nudge every parameter slightly", "Hyperparameters are chosen by hand; parameters are learned"]

[pretest]
question = "Do a model's parameters start at good values or random ones?"
answer = "Random ones; training nudges them toward useful values."

[mistake]
wrong = "Programmers type in the parameter values by hand, like settings in a config file."
right = "Nobody types them: they start random and training nudges each one, like w going 1 → 2 → 3 until the guess hits 6."

[paper]
title = "On the Mathematical Foundations of Theoretical Statistics"
authors = ["Ronald A. Fisher"]
venue = "Philosophical Transactions of the Royal Society A, vol. 222"
year = 1922
arxiv = ""
doi = "10.1098/rsta.1922.0009"
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [
  [0.02, -0.01, 0.03],
  [-0.04, 0.01, -0.02],
  [0.00, 0.02, -0.03],
  [0.01, -0.02, 0.02],
]
diverging = true
caption = "A tiny weight matrix — each of these 12 numbers is a knob training can nudge."

[[cards]]
id = "name-separates-parameter-hyperparameter-like"
type = "name"
front = "What separates a parameter from a hyperparameter like `block_size`?"
back = "A parameter is learned by training; a hyperparameter is chosen by hand beforehand."

[[cards]]
id = "why-model-starts-random-parameters"
type = "why"
front = "A model starts with random parameters. Does its first guess tend to be good or useless?"
back = "Useless — random knobs give near-random guesses; training is what makes them useful."

[[cards]]
id = "shape-weight-tensor-has-shape"
type = "shape"
front = "A weight tensor has shape `(4,)`. Wrapping it in `nn.Parameter(...)`: does the shape change?"
back = "No. Wrapping only marks it as learnable; the shape stays `(4,)`."

[[explainers]]
title = "But what is a neural network? | Deep learning chapter 1"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=aircAruvnKk&t=694s"
kind = "video"
note = "Counts a small network's 13,002 weights and biases as 'knobs and dials' training must set."

[[explainers]]
title = "Gradient descent, how neural networks learn | Deep Learning Chapter 2"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=IHZwWFHWa-w"
kind = "video"
note = "Animated ball rolling downhill shows how every knob is nudged to lower the error."
+++

## In one sentence
A model is a rule that turns input into output, with knobs: the parameters. Learning means guess, measure how wrong, nudge every knob, repeat.

## Picture it
Tuning a shower: turn the knob, feel the water, turn it a little more toward "better", repeat until it's right. Breaks down where: a model has millions of knobs, tuned all at once, from one measurement.

## How it works
Every parameter starts as a small random number. Not all zeros: knobs that start identical get identical nudges and stay copies. `predict(input, knobs)` uses today's knob values to make a guess. Training compares it with the right answer, then nudges each knob a little in whichever direction would have made the guess better, and repeats. In PyTorch, wrapping a tensor in `nn.Parameter` marks it as learnable.

Hyperparameters like `block_size` and `batch_size` are different: chosen once, by hand, never learned. "A 7-billion-parameter model" has 7 billion learnable numbers.

## Worked example
Model: `guess = w × x`, one knob `w`. Input `x = 2`, right answer 6.
Start `w = 1`: guess 2, error `6 − 2 = 4`. Too low.
So nudge `w` up to 2: guess 4, error `6 − 4 = 2`. Closer.
`w = 3` would give guess 6, error 0.
```python check
x, target = 2, 6
guess1, guess2 = 1 * x, 2 * x
error1, error2 = target - guess1, target - guess2
assert (guess1, error1) == (2, 4)
assert (guess2, error2) == (4, 2)
assert error2 < error1
assert 3 * x == target
```

## The name
- **parameters / weights**: the same learned numbers; a "bias" is a parameter that gets added rather than multiplied.
- **hyperparameter**: anything picked by hand before training, never learned.

## Try it
```python
x, target = 2.0, 6.0
w = 1.0
rate = 0.1  # @slider 0.05..1.2 step 0.05
for _ in range(4):
    guess = w * x
    error = target - guess
    w += rate * error  # nudge the knob toward less error
    print(f"w={w:.2f} guess={guess:.2f} error={error:.2f}")
```

## Break it
- Drag `rate` up to 1.2 — does `w` settle down, or swing further away each step? What happens at exactly 1.0?
