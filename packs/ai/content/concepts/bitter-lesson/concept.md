+++
slug = "bitter-lesson"
tier = "core"
review = "draft"
code = ["bitter-lesson"]

why = "It's the bet behind today's giant models: build methods that get better with more computation."
key_points = ["Search and learning keep improving as computation grows", "Hand-built knowledge helps early, then stops improving", "An argument from history, and critics dispute how far it goes"]

[pretest]
question = "A hand-written rule scores 88% today. A learner scores 64% but improves with more data and compute. Which wins in 10 years?"
answer = "Usually the learner: the rule stays at 88%."

[mistake]
wrong = "The bitter lesson says human knowledge and clever design are useless."
right = "It says methods that scale with computation win in the long run; the knowledge worth building in is how to search and learn."

[source]
title = "The Bitter Lesson"
by = "Rich Sutton"
url = "https://www.cs.utexas.edu/~eunsol/courses/data/bitter_lesson.pdf"   # a full copy; the original, http://www.incompleteideas.net/IncIdeas/BitterLesson.html, is served over http only
year = 2019

[viz]
primitive = "line"
[viz.params]
axes = { x = "labelled examples the learner has seen", y = "share of test points right" }
yFromZero = false
[[viz.params.series]]
label = "general learner: copy the nearest example's label"
x = [10, 30, 100, 300, 1000, 3000]
y = [0.6375, 0.77, 0.8725, 0.9325, 0.9525, 0.9725]
[[viz.params.series]]
label = "hand-built rule: \"it's roughly a circle\""
x = [10, 3000]
y = [0.885, 0.885]

[[cards]]
id = "predict-compute-doubles-every-2"
type = "predict"
front = "Compute doubles every 2 years. A clever trick makes your method 8 times as efficient. How long until a plain method catches up?"
back = "About 6 years: 8 is three doublings, 2 years each."

[[cards]]
id = "why-methods-built-human-knowledge"
type = "why"
front = "Why did methods built on human knowledge keep losing, according to the bitter lesson?"
back = "They helped early but couldn't use growing computation; search and learning could."

[[cards]]
id = "code-write-nearest-label-point"
type = "code"
front = "Write `nearest_label(point, examples, labels)`: the label of the example closest to `point`."
exercise = "nearest-label"
back = "Compute each squared distance, take the index of the smallest, return that label."

[[explainers]]
title = "Bitter lesson"
by = "Wikipedia"
url = "https://en.wikipedia.org/wiki/Bitter_lesson"
kind = "article"
note = "The essay's argument, its examples, and how it has been received and argued over since."

[[explainers]]
title = "A Better Lesson"
by = "Rodney Brooks"
url = "https://rodneybrooks.com/a-better-lesson/"
kind = "article"
note = "A roboticist's reply a week later: much of deep learning's success still rests on human-designed structure."
+++

## In one sentence
The bitter lesson: across AI's history, general methods that use more computation, search and learning, beat methods built on human knowledge.

## Picture it
Tuning a bicycle by hand against an engine that doubles in power every two years: the bicycle leads at first; the engine wins. Breaks down where: nothing guarantees computation keeps getting cheaper, and some built-in ideas still help.

## How it works
Rich Sutton's 2019 essay reads 70 years of AI research. Chess, 1997: massive search beat the world champion, not programmed chess wisdom. Go, 20 years later: search plus learning by playing itself. Speech and vision: learned statistics replaced hand-coded knowledge.

Why: computation keeps getting exponentially cheaper. Hand-built knowledge helps early, then plateaus; methods that use more computation keep improving. The scaling-laws page measures this: loss falls smoothly as compute grows.

It's an argument from history, not a proof. Critics answer that built-in structure still does much of the work, and that data and energy aren't free.

## Worked example
Points in a square are "in" when inside a 5-petalled flower. A person's rule, "roughly a circle", gets 354 of 400 test points right: 88.5%, forever.
A learner copies the label of the nearest example it has seen: 10 examples 63.75%, 100 87.25%, 300 93.25%, 1,000 95.25%.
Its work grows too: with 1,000 examples, each answer measures 1,000 distances.
Compute doubling every 2 years: 20 years is 10 doublings, 2¹⁰ = 1,024 times more. A trick worth 4 times the compute buys 2 doublings: 4 years.

```python check
import big_ideas as bi
assert bi.accuracy(bi.circle_rule) == 0.885 and 0.885 * 400 == 354 and len(bi.test_points()) == 400
assert [bi.learner_accuracy(n) for n in (10, 100, 300, 1000)] == [0.6375, 0.8725, 0.9325, 0.9525]
assert bi.learner_accuracy(100) < bi.accuracy(bi.circle_rule) < bi.learner_accuracy(300)
assert 2 ** 10 == 1024 and bi.years_for(1024) == 20.0 and bi.years_for(4) == 4.0
assert [bi.learner_accuracy(n) for n in (30, 3000)] == [0.77, 0.9725]   # the chart's other dots
```

## The name
- **bitter**: researchers' own hard-won knowledge kept losing, which is hard to accept.
- **general method**: one that keeps improving with more computation: search or learning.

## Try it
```python
import big_ideas as bi
print("hand-built circle rule:", bi.accuracy(bi.circle_rule))
for n in [10, 30, 100, 300, 1000]:
    print(f"nearest-example learner, {n:4d} examples:", bi.learner_accuracy(n))
for factor in [4, 8, 1000]:
    print(f"a trick worth {factor} times the compute buys {bi.years_for(factor):.0f} years")
# Change: n to 3000. Predict whether the learner reaches 100%, and why it can't quite.
```

## Break it
- Give the learner only 30 examples: predict whether it beats the circle rule yet.

## Exercises
### nearest-label
Write `nearest_label(point, examples, labels)`: `point` is `(x, y)`, `examples` a list of `(x, y)` pairs, `labels` their labels. Return the label of the example closest to `point` (smallest squared distance). This is the whole learner in the worked example.

```python
def nearest_label(point, examples, labels):
    ...
```
```python solution
def nearest_label(point, examples, labels):
    x, y = point
    d = [(ex - x) ** 2 + (ey - y) ** 2 for ex, ey in examples]
    return labels[d.index(min(d))]
```
```python test
examples, labels = [(0.0, 0.0), (1.0, 1.0), (-1.0, 0.5)], ["in", "out", "edge"]
assert nearest_label((0.1, -0.1), examples, labels) == "in"
assert nearest_label((0.9, 0.8), examples, labels) == "out"
assert nearest_label((-2.0, 0.0), examples, labels) == "edge", "far away still has a nearest example"
assert nearest_label((5.0, 5.0), [(4.0, 4.0)], [True]) is True, "one example: always its label"
assert nearest_label((0.0, 0.9), [(0.0, 0.0), (0.0, 1.0)], [0, 1]) == 1, "compare both coordinates"
```
