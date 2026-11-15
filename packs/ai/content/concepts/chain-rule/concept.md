+++
slug = "chain-rule"
tier = "core"
review = "checked"

why = "A GPT is many steps chained together; the chain rule links their slopes into one."
key_points = ["The slope of chained steps is the product of each step's slope", "Evaluate the outer slope at the inner step's output", "One factor per step, multiplied from output back to input"]

[pretest]
question = "If step A triples a change and step B doubles it, what does A then B do?"
answer = "Multiplies it by six: the rates multiply."

[mistake]
wrong = "The slope of f(g(x)) is f's slope times g's slope, both taken at x."
right = "Take f's slope at g's output. At x = 2, u = 7, so use f'(7) = 14, not f'(2) = 4."

[paper]
title = "Unpublished manuscript, November 1676"
authors = ["Gottfried Wilhelm Leibniz"]
venue = "Unpublished"       # VERIFY: Leibniz's earliest known use of the chain rule is usually dated to an unpublished 1676 manuscript; no contemporary published title or venue exists, and the exact archival reference is not confirmed from a primary source here.
year = 1676
arxiv = ""
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "x: 2 → 2.01, moved 0.01", x = [0, 0.01], y = [3, 3] },
  { label = "u: 7 → 7.03, moved 0.03 (×3)", x = [0, 0.03], y = [2, 2] },
  { label = "h: 49 → 49.42, moved 0.42 (×14)", x = [0, 0.42], y = [1, 1] },
]

[[cards]]
id = "name-call-chain-rule"
type = "name"
front = "Why call it the *chain* rule?"
back = "Each step's own rate links to the next, multiplied one per step."

[[cards]]
id = "why-multiplying-local-slopes-give"
type = "why"
front = "Why does multiplying two local slopes give the slope of the whole chain?"
back = "Rates multiply through steps, like miles-per-gallon times gallons-per-hour."

[[cards]]
id = "order-order-compute-d-dx"
type = "order"
front = "What order do you compute d/dx[f(g(x))] at a point x?"
items = ["evaluate u = g(x)", "evaluate f'(u)", "multiply f'(u) by g'(x)"]
back = "Evaluate g(x) first, then f'(u), then multiply by g'(x)."

[[explainers]]
title = "Visualizing the chain rule and product rule | Chapter 4, Essence of calculus"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=YG15m2VwSjA"
kind = "video"
note = "Stacked number lines show a tiny nudge in x stretched by each step in turn."

[[explainers]]
title = "Calculus on Computational Graphs: Backpropagation"
by = "Christopher Olah"
url = "https://colah.github.io/posts/2015-08-Backprop/"
kind = "article"
note = "Graph diagrams: multiply slopes along each path, add across paths; bridges straight into backprop."
+++

## In one sentence
The chain rule says rates multiply through a chain: the slope of steps chained together is the product of each step's own slope.

## Picture it
Gears turning gears: if A turns B 3 times as fast, and B turns C 2 times as fast, A turns C 6 times as fast. Breaks down where: a gear's ratio never changes; a step's slope depends on the value passing through it, so measure it there.

## How it works
Chain two steps: an inner step $u = g(x)$, then an outer step $f(u)$, so the whole chain is $h(x) = f(g(x))$. A tick mark means "slope of": $f'(u)$ is f's slope at u.

$$h'(x) = f'(g(x)) \cdot g'(x)$$

In words: the outer step's slope, measured at the inner step's output, times the inner step's slope. Each step adds one factor; multiply them from the output back to the input.

## Worked example
g(x) = 3x + 1, f(u) = u², x = 2. Forward: u = g(2) = 7, then h = f(7) = 49
g' = 3 everywhere: x up by 1 makes 3x + 1 go up by 3
f'(u) = 2u (like w² on the gradient page), so f'(7) = 14
h'(2) = f'(7)·g'(2) = 14·3 = 42
Follow one nudge: x 2 → 2.01 moves u 7 → 7.03 (×3), then h 49 → 49.42 (×14)
h moved 0.42 = 42 × 0.01, as the rule says
```python check
def g(x): return 3 * x + 1
def f(u): return u ** 2
x = 2
u = g(x)
h_prime = (2 * u) * 3
assert h_prime == 42
assert f(g(x)) == 49
assert round(g(2.01), 2) == 7.03 and round(f(g(2.01)), 2) == 49.42
assert round(f(g(2.01)) - f(g(2)), 2) == 0.42 == round(42 * 0.01, 2)
```

## The name
- **chain rule**: not the "chain rule of probability" (a sentence's probability as a product) — same name, different idea.

## Try it
```python
def g(x): return 3 * x + 1
def f(u): return u ** 2

def d(fn, x, h=1e-4):
    return (fn(x + h) - fn(x - h)) / (2 * h)

for x in (0.0, 2.0, 5.0):
    direct = d(lambda t: f(g(t)), x)
    chained = d(f, g(x)) * d(g, x)
    print(f"x={x}: direct={direct:.2f} chained={chained:.2f}")
```

## Break it
- Make the inner step do nothing, g(x) = x — predict: does the chain rule still multiply, and by what?
- Add a third step to the chain — predict: how many factors get multiplied now?

## Exercises
### chain-rule-check
Implement `chain_rule_check(f, g, x, h=1e-4)`, returning two finite-difference estimates of `d/dx[f(g(x))]`: one computed directly on the composed function, and one computed as the chain-rule product of two separate derivatives.

```python
def chain_rule_check(f, g, x, h=1e-4):
    ...  # your code: return (direct, via_chain)
    # direct: central difference of the composed function f(g(x))
    # via_chain: f'(g(x)) * g'(x), each factor its own central difference
```
```python solution
def chain_rule_check(f, g, x, h=1e-4):
    def d(fn, at):
        return (fn(at + h) - fn(at - h)) / (2 * h)

    composed = lambda t: f(g(t))
    direct = d(composed, x)

    u = g(x)
    via_chain = d(f, u) * d(g, x)
    return direct, via_chain
```
```python test
f = lambda u: u ** 2
g = lambda x: 3 * x + 1

direct, via_chain = chain_rule_check(f, g, 2.0)
assert abs(direct - 42.0) < 1e-2
assert abs(via_chain - 42.0) < 1e-2
assert abs(direct - via_chain) < 1e-2

# Edge case: a constant inner function never changes, so the composition's derivative is 0.
const_g = lambda x: 5.0
direct0, via_chain0 = chain_rule_check(f, const_g, 3.0)
assert abs(direct0 - 0.0) < 1e-2
assert abs(via_chain0 - 0.0) < 1e-2
```
