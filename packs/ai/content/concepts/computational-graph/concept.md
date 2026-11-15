+++
slug = "computational-graph"
review = "draft"
name = "A diagram of a computation as a directed graph: each node is a value (an input or the result of one operation), and each edge points from an input value into the operation that consumes it. Writing a computation this way makes every intermediate value, and every path a value travels along on its way to the final output, explicit — exactly the bookkeeping the chain rule needs once a computation has more than a couple of steps."
code = []

[paper]
title = "A Simple Automatic Derivative Evaluation Program"
authors = ["Robert E. Wengert"]
venue = "Communications of the ACM, vol. 7, no. 8"
year = 1964
arxiv = ""
doi = "10.1145/355586.364791"
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [
  { id = "a", label = "a", value = 2 },
  { id = "b", label = "b", value = 3 },
  { id = "c", label = "c = a*b", value = 6 },
  { id = "L", label = "L = c+a", value = 8 },
]
edges = [
  { from = "a", to = "c", op = "*" },
  { from = "b", to = "c", op = "*" },
  { from = "c", to = "L", op = "+" },
  { from = "a", to = "L", op = "+" },
]
stepper = "forward"

[[cards]]
type = "fact"
front = "Who published one of the first automatic-differentiation programs built around this graph idea, and when?"
back = "Robert E. Wengert, in 1964, in *A Simple Automatic Derivative Evaluation Program* (Communications of the ACM)."

[[cards]]
type = "name"
front = "In this 'graph', what do the nodes and the edges represent?"
back = "Each node is a value — an input, or the output of one operation. Each edge points from a value it depends on into the operation that consumes it. Following the edges from the inputs to the final output traces exactly how that output was computed."

[[cards]]
type = "formula"
front = "If x affects the output z through two separate intermediate values u and v (both depending on x), dz/dx = ▢"
back = "$\\dfrac{\\partial z}{\\partial u}\\dfrac{\\partial u}{\\partial x} + \\dfrac{\\partial z}{\\partial v}\\dfrac{\\partial v}{\\partial x}$ — sum the chain-rule contribution from *every* path from x to z, not just one."

[[cards]]
type = "predict"
front = "In the graph above, `a` feeds into `L` two ways: through `c`, and directly. If you computed dL/da using only the `a → c → L` path and ignored the direct `a → L` edge, would your answer be too big or too small?"
back = "Too small — you'd be missing the contribution from the direct edge entirely. The correct value sums both paths' contributions (see Math)."

[[cards]]
type = "code"
front = "Implement `graph_partial_da(a, b, h)`: a finite-difference estimate of dL/da for L(a, b) = a*b + a, where `a` appears in the graph twice."
exercise = "graph-partial-check"
back = "Central-difference L with respect to `a` directly, treating it as one function of two inputs — the finite-difference approach doesn't need to know how many paths `a` took to reach `L`, only that changing `a` changes `L`."
+++

## Explain

The chain rule (previous concept) tells you how to differentiate a composition of functions, one link at a time. Once a computation has more than a couple of steps — and GPT-2's loss is a composition of dozens — you need a way to write down *which* values feed into *which* operations before you can apply the chain rule correctly. A computational graph is that bookkeeping: draw every value (inputs and intermediate results alike) as a node, and draw an edge from each value into every operation that uses it.

Take $L(a, b) = a \cdot b + a$. Written as a graph: $a$ and $b$ are input nodes; $c = a \cdot b$ is a node with edges coming in from both $a$ and $b$; $L = c + a$ is the output node, with edges coming in from $c$ *and* from $a$ again. That repeated use of $a$ — once inside $c$, and once directly in the final sum — is exactly the kind of thing a graph makes visible that a linear chain of steps can hide.

Why does the repeat matter? Because $a$ now influences $L$ along two separate paths, and each path contributes its own chain-rule term to $dL/da$. Concretely, at $a=2, b=3$: $c = 6$, $L = 8$. Nudging $a$ up slightly changes $L$ two ways at once — through $c$ (since $c$ depends on $a$) and directly (since $L$ adds $a$ on its own). The correct derivative sums *both* contributions: $\partial L/\partial a = b + 1 = 4$ (worked out in Math). Using only one of the two edges into $L$ would silently drop a term and give the wrong answer.

GPT-2's actual graph is far bigger than this toy example — thousands of nodes, values reused across many attention heads and layers — but the principle is identical: every value is a node, every path from an early value to the final loss contributes its own chain-rule term, and correctly computing a gradient means summing over *every* path, not just one. The next concept, backpropagation, is the systematic algorithm for doing exactly that sum, for every node in the graph, in a single efficient pass.

## Math

**Setup.** $L(a, b) = a \cdot b + a$, built from two elementary operations: $c = a \cdot b$, then $L = c + a$.

**The subtlety: $a$ has two paths to $L$.** Path 1 goes through $c$: $a \to c \to L$. Path 2 is direct: $a \to L$. The multivariable chain rule says to sum the contribution of every path from $a$ to $L$:

$$\frac{\partial L}{\partial a} = \underbrace{\frac{\partial L}{\partial c} \cdot \frac{\partial c}{\partial a}}_{\text{path through } c} + \underbrace{\frac{\partial L}{\partial a}\bigg|_{\text{direct}}}_{\text{direct path}}$$

Computing each local piece: $\partial L/\partial c = 1$ (since $L = c + a$), $\partial c/\partial a = b$ (since $c = a \cdot b$), and the direct term is $1$ (the coefficient of $a$ in $L = c + a$, treating $c$ as fixed for this term). So:

$$\frac{\partial L}{\partial a} = (1)(b) + 1 = b + 1$$

At $a=2, b=3$: $\partial L/\partial a = 3 + 1 = 4$. (And $\partial L/\partial b$ has only one path, through $c$: $\partial L/\partial b = \partial L/\partial c \cdot \partial c/\partial b = 1 \cdot a = a = 2$.)

**Check against a direct formula.** Expanding $L(a,b) = ab + a$ directly and differentiating with respect to $a$ (treating $b$ as a constant, exactly like a partial derivative): $\partial L/\partial a = b + 1$ — the same answer, confirming that summing the two graph paths gives the right result.

**General rule.** If $x$ reaches an output $z$ through any number of intermediate values $u_1, \ldots, u_k$ (each itself depending on $x$, possibly through further steps), then

$$\frac{\partial z}{\partial x} = \sum_{i=1}^{k} \frac{\partial z}{\partial u_i} \cdot \frac{\partial u_i}{\partial x}$$

— one term per path, all summed together. A value used only once contributes only one term, recovering the ordinary chain rule from the previous concept as a special case.

## Try it

```python
def L(a, b):
    c = a * b
    return c + a

def d_da(a, b, h=1e-4):
    return (L(a + h, b) - L(a - h, b)) / (2 * h)

# b=0 kills the a->c->L path entirely, leaving only the direct a->L edge (dL/da -> 1).
for a, b in ((2.0, 3.0), (2.0, 0.0), (2.0, -5.0)):
    print(f"a={a}, b={b}: dL/da = {d_da(a, b):.3f}  (expect b+1 = {b + 1})")
```

## Exercises

### graph-partial-check
Implement `graph_partial_da(a, b, h=1e-4)`: a central-difference estimate of `dL/da` for `L(a, b) = a*b + a`.

```python
def graph_partial_da(a, b, h=1e-4):
    ...  # your code
```
```python solution
def graph_partial_da(a, b, h=1e-4):
    def L(a, b):
        c = a * b
        return c + a
    return (L(a + h, b) - L(a - h, b)) / (2 * h)
```
```python test
# L(a, b) = a*b + a. dL/da = b + 1 (the a->c->L path contributes b, the direct a->L path contributes 1).
result = graph_partial_da(2.0, 3.0)
assert abs(result - 4.0) < 1e-3

# Edge case: b = 0 kills the a->c->L path entirely, leaving only the direct edge, so dL/da = 1.
result0 = graph_partial_da(2.0, 0.0)
assert abs(result0 - 1.0) < 1e-3
```
