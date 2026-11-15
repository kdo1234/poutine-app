+++
slug = "software-2"
tier = "core"
review = "draft"
code = ["software-2"]

why = "It changes what a programmer does: instead of writing rules, you collect and fix the examples a network learns from."
key_points = ["Software 1.0 is code a person writes", "Software 2.0 is weights found by optimization against data and a goal", "Fix a wrong answer by fixing the examples, not the code"]

[pretest]
question = "A network keeps mislabelling rare photos of foxes. In Software 2.0 terms, how do you fix it?"
answer = "Add more labelled fox photos and train again; you don't write new code."

[mistake]
wrong = "Software 2.0 means nobody writes code any more."
right = "People still write the training code, tools and network skeleton; only the part deciding behaviour is weights found from data."

[source]
title = "Software 2.0"
by = "Andrej Karpathy"
url = "https://karpathy.medium.com/software-2-0-a64152b37c35"
year = 2017

[viz]
primitive = "line"
[viz.params]
axes = { x = "gradient-descent steps", y = "learned program's answer for 100 °C, in °F" }
[[viz.params.series]]
label = "Software 2.0: w × C + b, learned from 5 examples"
x = [0, 1, 2, 3, 5, 10, 20, 50]
y = [0, 78.4, 126.72, 156.74, 187.52, 207.48, 211.62, 212.0]
[[viz.params.series]]
label = "Software 1.0: C × 9/5 + 32, written by hand"
x = [0, 50]
y = [212, 212]

[[cards]]
id = "why-software-2-0-fix"
type = "why"
front = "In Software 2.0, how do you fix cases the network gets wrong?"
back = "Add labelled examples of those cases and train again; no new code."

[[cards]]
id = "predict-5-training-examples-recorded"
type = "predict"
front = "One of 5 training examples is recorded 10° too high. What happens to the learned Celsius-to-Fahrenheit program?"
back = "It changes everywhere: 100 °C now gives 414 °F, not 212."

[[cards]]
id = "code-write-line-step-w"
type = "code"
front = "Write `line_step(w, b, xs, ys, lr)`: one gradient-descent step on the average squared error of `w * x + b`."
exercise = "line-step"
back = "Errors `w*x + b - y`; w minus lr × 2 × mean(err × x); b minus lr × 2 × mean(err)."

[[explainers]]
title = "Andrej Karpathy: Software Is Changing (Again)"
by = "Y Combinator"
url = "https://www.youtube.com/watch?v=LCEmiRjPEtQ"
kind = "video"
note = "Karpathy's 2025 talk revisits Software 1.0 and 2.0, then adds prompts in English as 3.0."
+++

## In one sentence
Software 2.0 is Andrej Karpathy's name for programs whose behaviour lives in a network's weights, found by optimization against examples, not written by hand.

## Picture it
Hiring by tryout, not job description: you show what good work looks like instead of spelling out how. Breaks down where: gradient descent doesn't pick among candidates; it nudges one set of weights.

## How it works
His 2017 essay splits code in two. Software 1.0 is code a person writes. Software 2.0 is weights: you choose a goal and a rough skeleton (the network), and gradient descent searches for weights that meet the goal. The programmer's job becomes curating data: "each labeled example literally programs the final system."

Benefits he lists: a network is mostly matrix multiplies, so it runs in fixed time and memory, suits custom chips, and shrinking it trades accuracy for speed. Costs: it's hard to tell how it works, it can fail oddly, and it silently absorbs biases in its data.

## Worked example
Hand-written: F = C × 9/5 + 32. Learned: w × C + b from 5 examples, C = −2 to 2 (28.4 to 35.6 °F), starting at w = b = 0, learning rate 0.1.
Step 1: each error is minus the answer. The slope for w is 2 × (−18)/5 = −7.2, so w = 0.72; for b, 2 × (−160)/5 = −64, so b = 6.4.
After 200 steps: w = 1.8, b = 32, the hand-written rule; 100 °C gives 212 °F.
Record the last example 10° too high (45.6): the learned rule becomes 3.8 × C + 34, and 100 °C gives 414 °F. The bug is in the data.

```python check
import framings as fr
xs, ys = fr.EXAMPLES_C, fr.EXAMPLES_F
assert xs == [-2, -1, 0, 1, 2] and [round(y, 1) for y in ys] == [28.4, 30.2, 32.0, 33.8, 35.6]
assert round(sum(-y * x for x, y in zip(xs, ys)), 6) == -18 and round(sum(-y for y in ys), 6) == -160
assert round(2 * -18 / 5, 6) == -7.2 and round(2 * -160 / 5, 6) == -64
w, b = fr.fit_line(xs, ys, 1); assert abs(w - 0.72) < 1e-9 and abs(b - 6.4) < 1e-9
w, b = fr.fit_line(xs, ys, 200); assert abs(w - 1.8) < 1e-9 and abs(b - 32) < 1e-9 and abs(w * 100 + b - 212) < 1e-6
bad = fr.with_bad_example(ys); w, b = fr.fit_line(xs, bad, 200)
assert round(bad[4], 1) == 45.6 and abs(w - 3.8) < 1e-6 and abs(b - 34) < 1e-6 and abs(w * 100 + b - 414) < 1e-4
assert [round(fr.learned_program(xs, ys, s)(100), 2) for s in (0, 1, 2, 3, 5, 10, 20, 50)] == [0, 78.4, 126.72, 156.74, 187.52, 207.48, 211.62, 212.0]
```

## The name
- **2.0**: a version number for a new way to program, not a product.
- **program**: here, the weights. Data and optimization "compile" into them.

## Try it
```python
import framings as fr
for steps in [1, 10, 50, 200]:
    w, b = fr.fit_line(fr.EXAMPLES_C, fr.EXAMPLES_F, steps)
    print(f"{steps:3d} steps: F = {w:.3f} * C + {b:.3f}, 100 C -> {w * 100 + b:.1f} F")
print("hand-written, 100 C ->", fr.to_fahrenheit(100))
bad = fr.learned_program(fr.EXAMPLES_C, fr.with_bad_example(fr.EXAMPLES_F, error=10.0))
print("one bad example, 100 C ->", round(bad(100), 1))
# Change: error=10.0 to -5.0. Predict the answer for 100 C before running.
```

## Break it
- Call `fr.fit_line(fr.EXAMPLES_C, fr.EXAMPLES_F, 50, lr=0.6)`: predict whether w still settles at 1.8.

## Exercises
### line-step
Write `line_step(w, b, xs, ys, lr)`: one gradient-descent step for the program `w * x + b` on examples `xs`, `ys`. Each error is `w * x + b - y`; the slope for `w` is 2 times the average of error × x, for `b` 2 times the average error. Return the new `(w, b)`.

```python
def line_step(w, b, xs, ys, lr):
    ...
```
```python solution
def line_step(w, b, xs, ys, lr):
    n = len(xs)
    err = [w * x + b - y for x, y in zip(xs, ys)]
    return w - lr * 2 * sum(e * x for e, x in zip(err, xs)) / n, b - lr * 2 * sum(err) / n
```
```python test
xs, ys = [-2, -1, 0, 1, 2], [28.4, 30.2, 32.0, 33.8, 35.6]
w, b = line_step(0.0, 0.0, xs, ys, 0.1)
assert abs(w - 0.72) < 1e-9 and abs(b - 6.4) < 1e-9, "the worked example's first step"
assert line_step(1.8, 32.0, xs, [1.8 * x + 32 for x in xs], 0.1) == (1.8, 32.0), "no error: nothing moves"
w, b = line_step(0.0, 0.0, [3.0], [6.0], 0.5)
assert abs(w - 18.0) < 1e-9 and abs(b - 6.0) < 1e-9, "one example"
w, b = 0.0, 0.0
for _ in range(200):
    w, b = line_step(w, b, xs, ys, 0.1)
assert abs(w - 1.8) < 1e-6 and abs(b - 32) < 1e-6, "repeated steps find the rule"
```
