+++
slug = "reading-formulas"
tier = "core"
review = "checked"

why = "Every formula ahead is a few lines of Python in disguise; this page teaches you to read them."
key_points = ["Σ means loop and add up the terms", "A subscript like xᵢ means item number i of x", "Math often counts from 1; Python counts from 0"]

[pretest]
question = "What Python loop does the symbol Σ stand for?"
answer = "A loop that adds each term to a running total."

[mistake]
wrong = "Greek letters like θ or σ are fixed constants, like π, each with one set value to memorize."
right = "Apart from π, they're just variable names: θ can hold any number, like a knob. In code, read it as `theta`."

[paper]
title = "A History of Mathematical Notations"
authors = ["Florian Cajori"]
venue = "Open Court, Chicago, 1928-1929 (2 vols.)"
year = 1928
arxiv = ""
doi = ""
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [
  { id = "n0", label = "Σ" }, { id = "n1", label = "for loop, +=" },
  { id = "n2", label = "xᵢ" }, { id = "n3", label = "x[i]" },
  { id = "n4", label = "√x" }, { id = "n5", label = "math.sqrt(x)" },
  { id = "n6", label = "α, β, θ, σ ..." }, { id = "n7", label = "just a variable name" },
]
edges = [
  { from = "n0", to = "n1" }, { from = "n2", to = "n3" },
  { from = "n4", to = "n5" }, { from = "n6", to = "n7" },
]

[[cards]]
id = "name-mean-formula"
type = "name"
front = "What does Σ mean in a formula?"
back = "Add up the terms — a for loop with a running total."

[[cards]]
id = "predict-math-writes-starting-i"
type = "predict"
front = "Math writes Σ starting at i=1. Where does the equivalent Python loop start?"
back = "At index 0 (or use `i - 1`) — Python counts from 0, this notation from 1."

[[cards]]
id = "order-order-compute-x-hand"
type = "order"
front = "In what order do you compute Σxᵢ by hand?"
items = ["total = 0", "loop i over the range", "add x[i] to total"]
back = "total = 0 → loop i → add x[i], repeating the last two steps for every i."

[[explainers]]
title = "math-as-code (Python version)"
by = "Matt DesLauriers / Experience-Monks"
url = "https://github.com/Experience-Monks/math-as-code/blob/master/PYTHON-README.md"
kind = "article"
note = "Cheat-sheet pairing each math symbol (Σ, Π, hats, norms, ∈) with equivalent code."
+++

## In one sentence
Every formula here is a few lines of Python: Σ is a loop, xᵢ is indexing, and Greek letters are just variable names.

## Picture it
Reading a formula is reading terse code with one-letter names and no comments. Breaks down where: math often counts from 1 and never says a variable's type; real code must spell out both.

## How it works
Read Σ (capital sigma) as "loop and add":
$$\sum_{i=1}^{n} x_i$$
In words: start `total = 0`, let `i` run from 1 (below Σ) to `n` (on top), and add $x_i$ each time. The small $i$ is a subscript: $x_i$ means "item number `i` of `x`". Math usually counts from 1 and Python from 0, so $x_1$ is `x[0]`; forgetting this is the classic formula-to-code bug. A power $x^2$ is `x**2`; a root √x is `math.sqrt(x)`; a fraction $a/b$ is division. Greek letters (α, β, θ, σ, μ, τ, η, ε) are ordinary variable names — read them as `alpha`, `theta`, `sigma`. Papers write a shape as $x \in \mathbb{R}^{C}$: "x is a list of C decimals", our `(C,)`.

## Worked example
`x = [2, 3, 5]` (1-based: x₁=2, x₂=3, x₃=5)
$\sum_{i=1}^{3} x_i$ = 2 + 3 + 5 = 10
As code, `i` runs 0, 1, 2: `total = 0; for i in range(3): total += x[i]` → `total = 10`
```python check
x = [2, 3, 5]
total = 0
for i in range(3):
    total += x[i]
assert total == 10
```

## The name
- **Σ (sigma)**: the capital Greek S, for "sum." Lowercase σ is a different name, often for spread (how far numbers scatter).
- **subscript (xᵢ)**: the small, low index: "x number i".

## Try it
```python
x = [2, 3, 5]
total = 0
for i in range(len(x)):   # Σ over i of x[i]
    total += x[i]
print(total)
```

## Break it
- Loop with `range(1, len(x) + 1)`, math's 1-to-n count, without shifting the index. Which item gets skipped, and what error appears?
