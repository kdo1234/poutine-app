+++
slug = "derivative"
review = "draft"
name = "The instantaneous rate of change of a function at a point: how much the output moves per tiny unit of input, right there. Geometrically, it's the slope of the line that just grazes the curve at that point (the *tangent* line). Called a 'derivative' because it's a new function *derived* from the original — pick any x, and f'(x) is the slope of f at that x."
roots = "Informal 'slope at a point' reasoning predates Newton and Leibniz: Fermat's method of adequality (1630s) already located maxima and minima by comparing f(x) to f(x+e) for a small e and looking for where the comparison broke down."
code = []

[paper]
title = "Nova methodus pro maximis et minimis, itemque tangentibus, quae nec fractas nec irrationales quantitates moratur, et singulare pro illis calculi genus"
authors = ["Gottfried Wilhelm Leibniz"]
venue = "Acta Eruditorum, 1684"
year = 1684
arxiv = ""
doi = ""       # historical work: no DOI
url = ""

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "f(x) = x^2", x = [-3, -2.5, -2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2, 2.5, 3], y = [9, 6.25, 4, 2.25, 1, 0.25, 0, 0.25, 1, 2.25, 4, 6.25, 9] },
  { label = "secant through x=1, x=1.5", x = [1, 1.5], y = [1, 2.25] },
]

[[cards]]
type = "fact"
front = "Who published the first systematic treatment of the derivative, and when?"
back = "Gottfried Wilhelm Leibniz, in 1684 (Acta Eruditorum). Newton had worked out an equivalent theory of 'fluxions' earlier, around 1666, but left it unpublished for decades."

[[cards]]
type = "name"
front = "Why call it a 'derivative' rather than just 'slope'?"
back = "'Slope' describes what the number means at one point. 'Derivative' names the whole new function you get by computing that slope at every point — a function *derived* from the original one."

[[cards]]
type = "formula"
front = "f'(x) = ▢"
back = "$\\displaystyle \\lim_{h \\to 0} \\frac{f(x+h) - f(x)}{h}$"

[[cards]]
type = "predict"
front = "For `f(x) = x^2` at `x = 1`, the secant slope through `x=1` and `x=1+h` is `2 + h`. As `h` shrinks toward 0, what does that secant slope approach — and does it matter whether `h` is positive or negative?"
back = "It approaches 2, from either side (h = 0.1 gives 2.1; h = -0.1 gives 1.9). That two-sided agreement is exactly what makes 2 *the* derivative at x=1, not just one estimate among many."

[[cards]]
type = "code"
front = "Implement `derivative_at(f, x, h)`, a numeric estimate of f'(x) using the centered finite-difference formula."
exercise = "central-difference"
back = "`(f(x + h) - f(x - h)) / (2 * h)` — nudge x by h in both directions and divide the change in output by the total input change, 2h."
+++

## Explain

A derivative answers one question: if you nudge a function's input by a tiny amount, how much does the output move, per unit of nudge? That's the function's *slope* at that point — how steep it is, and which way it tilts.

Picture the graph of `f`. Pick a point `x` and a nearby point `x + h`. The straight line through those two points — a *secant* line — has an ordinary slope: rise over run, `(f(x+h) - f(x)) / h`. Shrink `h` toward zero and that secant keeps re-aiming itself, settling toward the *tangent* line: the line that just grazes the curve at `x` and no other nearby point. Its slope settles toward a single number, the derivative, written `f'(x)` or `df/dx`.

This isn't automatic — the secant slopes have to settle down to the *same* number whether `h` approaches 0 from above or below, otherwise the curve has a sharp corner there and no derivative exists at that point (a graph like `|x|` at `x = 0` is the classic example). Everywhere GPT-2's loss surface is smooth, though, this limit exists and is well defined.

You rarely take that limit by hand. Two workhorses instead: symbolic differentiation rules (algebra that turns a formula for `f` directly into a formula for `f'` — you'll see this for specific building blocks later) and *finite differences* — literally picking a small but nonzero `h` and computing the secant slope directly, as a numerical estimate. Finite differences never give the exact answer, but they need nothing beyond arithmetic, which makes them the right first tool here.

The version below, evaluating `f` on both sides of `x`, is the *central* difference. It's noticeably more accurate than evaluating only at `x` and `x + h` (see Math) for the same `h`, at the cost of one extra function call.

Every weight in GPT-2 is a single number, and training asks the same question about each one: if this weight moved slightly, would the loss go up or down, and by how much? That's a derivative of the loss with respect to one weight. Bundling *all* of those derivatives together, one per weight, is the very next concept: the gradient.

## Math

**Definition.**

$$f'(x) = \lim_{h \to 0} \frac{f(x+h) - f(x)}{h}$$

**Worked example: $f(x) = x^2$.** Expand the difference quotient algebraically before taking the limit:

$$\frac{f(x+h)-f(x)}{h} = \frac{(x+h)^2 - x^2}{h} = \frac{2xh + h^2}{h} = 2x + h \;\xrightarrow[h \to 0]{}\; 2x$$

So $f'(x) = 2x$. At $x=1$ that's $2$ — matching the secant slopes in Explain, which were converging toward 2 from both sides.

**Estimating without a limit: finite differences.** Two ways to approximate $f'(x)$ for a small but nonzero $h$:

$$\text{forward difference: } \frac{f(x+h) - f(x)}{h} \qquad \text{central difference: } \frac{f(x+h) - f(x-h)}{2h}$$

The forward difference only looks ahead, so it inherits an error roughly proportional to $h$. The central difference looks equally far in both directions; the errors from overshooting on the right and undershooting on the left largely cancel, leaving an error roughly proportional to $h^2$ — much smaller once $h$ is small. Checking the $x^2$ example: central difference at $x=1$ gives exactly $\frac{(1+h)^2 - (1-h)^2}{2h} = \frac{4h}{2h} = 2$ for *any* $h \neq 0$ — no error at all, because $x^2$'s curvature is perfectly symmetric. Less symmetric functions still benefit, just not perfectly.

**Choosing $h$ in floating point.** Too large an $h$ and the estimate is inaccurate because the function has curved noticeably over that range (truncation error). Too small an $h$ and `f(x+h) - f(x-h)` subtracts two nearly identical floats, losing most of their precision (cancellation error). A value like $h = 10^{-4}$ is a common balance for float32 work — small enough to track real curvature, large enough that the subtraction doesn't wash out.

## Try it

```python
def f(x):
    return x ** 2

def central_diff(f, x, h):
    return (f(x + h) - f(x - h)) / (2 * h)

x0 = 3.0
# Shrink h and watch the estimate converge to the true derivative, f'(3) = 6.
for h in (1.0, 0.1, 0.01, 0.0001):
    print(f"h={h:<8} central diff = {central_diff(f, x0, h):.6f}")
print("true derivative f'(3) = 2*3 =", 2 * x0)
```

## Exercises

### central-difference
Implement `derivative_at(f, x, h=1e-4)`, estimating `f'(x)` with the centered finite-difference formula.

```python
def derivative_at(f, x, h=1e-4):
    ...  # your code
```
```python solution
def derivative_at(f, x, h=1e-4):
    return (f(x + h) - f(x - h)) / (2 * h)
```
```python test
f = lambda x: x ** 2
approx = derivative_at(f, 3.0)
assert abs(approx - 6.0) < 1e-3  # f'(x) = 2x, so f'(3) = 6

# Edge case: a point where the true derivative is exactly zero.
g = lambda x: x ** 3
approx0 = derivative_at(g, 0.0)
assert abs(approx0 - 0.0) < 1e-3

# A much coarser h gives a noticeably worse estimate. (Using g = x^3 here, not f = x^2:
# the central difference of a pure quadratic like x^2 is exact for every h, so it can't
# show the error growing — g's error grows like h^2, per the Math section.)
coarse = derivative_at(g, 3.0, h=1.0)
assert abs(coarse - 27.0) > 0.5
```
