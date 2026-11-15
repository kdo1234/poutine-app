+++
slug = "superposition"
tier = "core"
review = "checked"
code = ["superposition"]

why = "A model tracks far more ideas than it has numbers per token; superposition is how they fit."
key_points = ["Each feature is a direction; a vector adds up its features", "More features than numbers means their directions overlap a little", "Fine while features are rarely on together; common ones can't share"]

[pretest]
question = "Can 2 numbers hold 3 separate on/off facts, each readable on its own?"
answer = "Yes, if the facts are rarely on at the same time."

[mistake]
wrong = "Each number inside a model stands for one idea, like a \"cat\" number."
right = "Ideas are directions spread across many numbers; with more ideas than numbers they overlap, so one number mixes several ideas."

[paper]
title = "Toy Models of Superposition"
authors = ["Nelson Elhage", "Tristan Hume", "Catherine Olsson", "Nicholas Schiefer", "Tom Henighan", "Shauna Kravec", "Zac Hatfield-Dodds", "Robert Lasenby", "Dawn Drain", "Carol Chen", "Roger Grosse", "Sam McCandlish", "Jared Kaplan", "Dario Amodei", "Martin Wattenberg", "Christopher Olah"]
venue = "Transformer Circuits Thread"
year = 2022
arxiv = "2209.10652"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
equalAspect = true
[[viz.params.series]]
label = "drop from cat's tip onto French's line, at a right angle"
x = [0.0, 0.433]
y = [1.0, 0.25]
[[viz.params.arrows]]
from = [0.0, 0.0]
to = [0.0, 1.0]
label = "cat [0, 1]"
[[viz.params.arrows]]
from = [0.0, 0.0]
to = [-0.866, -0.5]
label = "French"
[[viz.params.arrows]]
from = [0.0, 0.0]
to = [0.866, -0.5]
label = "code"
[[viz.params.arrows]]
from = [0.0, 0.0]
to = [0.433, 0.25]
label = "cat reads -0.5 on French; ReLU: 0"
dashed = true

[[cards]]
id = "predict-cat-french-code-share"
type = "predict"
front = "Cat, French and code share 2 numbers, 120° apart. Only cat is on. What does French read back, after the ReLU?"
back = "0: the raw reading is −0.5, and the ReLU cuts it."

[[cards]]
id = "why-can-rare-features-share"
type = "why"
front = "Why can rare features share dimensions when common ones can't?"
back = "Rare features seldom fire together, so their overlaps seldom collide."

[[cards]]
id = "code-write-worst-leak-w"
type = "code"
front = "Write `worst_leak(W)`: the largest size of a dot product between two different feature directions."
exercise = "worst-leak"
back = "Loop over pairs i != j and keep the largest `abs((W[i] @ W[j]).item())`."

[[explainers]]
title = "How might LLMs store facts: Superposition"
by = "3Blue1Brown (Grant Sanderson)"
url = "https://www.3blue1brown.com/lessons/mlp#superposition"
kind = "article"
note = "Lesson and video section showing why high dimensions hold far more nearly perpendicular directions than dimensions."

[[explainers]]
title = "Toy Models of Superposition"
by = "Elhage et al., Anthropic"
url = "https://transformer-circuits.pub/2022/toy_model/index.html"
kind = "article"
note = "Figures show features packing into 2D as triangles and pentagons once they become rare enough."
+++

## In one sentence
Superposition stores more features than a vector has numbers, each as a direction; they overlap a little, fine while they're rarely on together.

## Picture it
Three people sharing two phone lines: each is heard clearly while they rarely talk at once. Breaks down where: nobody takes turns; each voice leaks a little into the other lines.

## How it works
A feature is something an input may have: "mentions a cat", "is French", "is code". Each gets a direction. A vector stores the sum of its features' directions; a dot product with its direction reads it back.

```python
def embed(x, W):       # x: (n,) feature strengths; W: (n, d), one direction per feature
    return x @ W       # (d,): the directions, added up
def read_back(h, W):   # dot with each direction; ReLU drops negative leaks
    return torch.relu(h @ W.T)
```

With 3 features in 2 numbers, the best spread is 120° apart. Each leaks −0.5 into the others' readings; a ReLU cuts that to 0. Two on at once blur each other; rare features seldom are. Allow directions 85°–95° apart, each leaking under 0.09, and how many fit grows exponentially with the count of numbers: thousands of numbers hold far more features.

## Worked example
Directions: cat [0, 1], French [−0.87, −0.5], code [0.87, −0.5].
Cat alone: h = [0, 1]. Dots: cat 0 × 0 + 1 × 1 = 1, French 0 × (−0.87) + 1 × (−0.5) = −0.5, code −0.5. ReLU: [1, 0, 0], exact.
Cat and French: h = [0 − 0.87, 1 − 0.5] = [−0.87, 0.5]. Dots: cat 0.5, French 0.87 × 0.87 − 0.25 ≈ 0.5, code −1. ReLU: [0.5, 0.5, 0], both at half.
Each feature on 5% of the time: average squared error 0.004; storing only cat and French costs 0.05, about 13 times more.
On 50% of the time, superposition loses: 0.56 against 0.5.

```python check
import interpretability as ip
W = ip.spread_directions(3)
assert [[round(v, 2) for v in r] for r in W.tolist()] == [[0.0, 1.0], [-0.87, -0.5], [0.87, -0.5]]
assert [round(v, 2) for v in (ip.embed(torch.tensor([1.0, 0.0, 0.0]), W) @ W.T).tolist()] == [1.0, -0.5, -0.5]
assert [round(v, 2) for v in ip.read_back(ip.embed(torch.tensor([1.0, 0.0, 0.0]), W), W).tolist()] == [1.0, 0.0, 0.0]
assert round(0.87 * 0.87 - 0.25, 1) == 0.5 and [round(v, 2) for v in ip.read_back(ip.embed(torch.tensor([1.0, 1.0, 0.0]), W), W).tolist()] == [0.5, 0.5, 0.0]
assert round(ip.expected_error(W, 0.05), 3) == 0.004 and round(ip.expected_error(ip.keep_two(), 0.05), 2) == 0.05
assert round(0.05 / ip.expected_error(W, 0.05)) == 13 and round(ip.expected_error(W, 0.5), 2) == 0.56
```

## The name
- **superposition**: from physics: waves add up yet stay separable; here, directions in one vector.
- **feature**: a property a direction stands for, not one of the numbers.

## Try it
```python
import interpretability as ip
W = ip.spread_directions(3)                    # cat, French, code: 3 directions in 2 numbers
print(ip.interference(W))                      # dot products: 1 with itself, -0.5 with the others
for on in ([1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [1.0, 1.0, 1.0]):
    print(on, "->", ip.read_back(ip.embed(torch.tensor(on), W), W))
for p in (0.05, 0.5):                          # how often each feature is on
    print(p, ip.expected_error(W, p), ip.expected_error(ip.keep_two(), p))
print("closest of 50 random directions, degrees:", ip.min_angle(2), ip.min_angle(10000))
# Change: p to 0.3, then 0.9. Predict which layout wins each time.
```

## Break it
- Turn all three features on at once: predict what `read_back` returns, and why.

## Exercises
### worst-leak
Write `worst_leak(W)`: the largest size (ignoring the sign) of the dot product between two *different* feature directions, the rows of `W`. This is the worst interference.

```python
def worst_leak(W):
    ...
```
```python solution
def worst_leak(W):
    n = W.shape[0]
    return max(abs((W[i] @ W[j]).item()) for i in range(n) for j in range(n) if i != j)
```
```python test
import interpretability as ip
assert abs(worst_leak(ip.spread_directions(3)) - 0.5) < 1e-6, "120 degrees apart: each leaks 0.5"
assert worst_leak(torch.tensor([[1.0, 0.0], [0.0, 1.0]])) == 0.0, "at right angles: no leak"
assert abs(worst_leak(ip.spread_directions(4)) - 1.0) < 1e-6, "4 in 2 numbers: two point opposite ways"
assert worst_leak(torch.tensor([[0.0, 1.0], [0.0, -0.5]])) == 0.5, "ignore the sign"
```
