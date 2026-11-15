+++
slug = "vector"
review = "draft"
name = "An ordered list of numbers, treated as one object. \"Vector\" comes from Latin vehere, \"to carry\": Hamilton pictured it as the thing that carries one point to another. In GPT-2 every token, every position, every hidden state is a vector — a fixed-length list of floats — and the whole model is arithmetic on vectors."
roots = "Component-wise addition and scaling go back to Grassmann's Ausdehnungslehre (1844), independently of Hamilton."
code = []

[paper]
title = "On Symbolical Geometry"
authors = ["William Rowan Hamilton"]
venue = "Cambridge and Dublin Mathematical Journal, vol. 1"
year = 1846
arxiv = ""
doi = ""       # VERIFY: exact volume/page for Hamilton's first published use of "vector" not confirmed from a primary source.
url = ""       # VERIFY: same as above.

[viz]
primitive = "matrix"
[viz.params]
data = [[0.8, -0.3, 1.1, 0.2, -0.6]]
rowLabels = ["v"]
colLabels = ["0", "1", "2", "3", "4"]
diverging = true
caption = "A vector with 5 components — one row, 5 numbers."

[[cards]]
type = "fact"
front = "Who is credited with the term *vector*, and roughly when?"
back = "William Rowan Hamilton, around 1846, while working out quaternion algebra. Hermann Grassmann independently developed the same component-wise addition and scaling two years earlier (1844), without the name."

[[cards]]
type = "name"
front = "Why \"vector\" — what does the word literally mean?"
back = "From Latin *vehere*, \"to carry.\" Hamilton pictured a vector as the thing that carries (translates) one point to another — not a number, but a displacement."

[[cards]]
type = "formula"
front = "For vectors $u, v \\in \\mathbb{R}^n$ and scalar $c$: $(u + v)_i = ▢$, and $(c \\cdot v)_i = ▢$"
back = "$(u+v)_i = u_i + v_i$ (add component-wise). $(c \\cdot v)_i = c \\cdot v_i$ (scale every component by $c$)."

[[cards]]
type = "shape"
front = "A vector has 4 components. As a PyTorch tensor, what is its `.shape`?"
back = "`(4,)` — a 1-D tensor: one axis, length 4. A single number (a scalar) would be shape `()`; a vector is one level up."

[[cards]]
type = "predict"
front = "You add two vectors of length 4 component-wise, then add a vector of length 5 to the result. What happens?"
back = "It fails: vector addition (and PyTorch's `+`) requires both operands to have the same shape, unless one is being broadcast (a rule you'll meet soon) — a length-4 and a length-5 vector aren't compatible either way."
+++

## Explain

A vector is an ordered list of numbers, treated as a single object: $v = (v_0, v_1, \ldots, v_{n-1})$. "Ordered" matters — $(1, 2)$ and $(2, 1)$ are different vectors, because position carries meaning.

As a PyTorch tensor (the shape/dtype/storage idea you've already met), a vector is simply the 1-D case: shape `(n,)`. A single float is a scalar, shape `()`. Stack many vectors together and you get a matrix, shape `(m, n)` — you'll see that shape show up constantly once GPT-2's data starts moving in batches.

Vectors support two operations that make them useful for more than just storage: **addition** (combine two vectors component by component) and **scalar multiplication** (stretch or shrink every component by the same factor). Both are defined entry-by-entry, so a length-`n` vector only combines with another length-`n` vector.

This is the language GPT-2 is built out of. Every token id will soon become a vector (its *embedding* — coming next). Every position in the sequence gets a vector. Every hidden state flowing through the network, at every layer, is a vector of the same fixed length. "The model" is, mechanically, a long sequence of vector arithmetic: additions, scalings, and (once you reach matrix multiplication) more structured combinations of vectors.

There's no standalone code region for "vector" in the reference file — it isn't a class or a function, just the shape every one of those tensors takes. You'll see it everywhere without ever seeing a line that says `class Vector`.

One more useful intuition, informally: a vector also has a length ("how big is it?") and a direction ("which way does it point?"). You'll get the exact formula for length — the *norm* — much later, once dot products are available to define it precisely.

## Math

**Definition.** A vector of dimension $n$ is an element of $\mathbb{R}^n$: an ordered tuple $v = (v_0, \ldots, v_{n-1})$, $v_i \in \mathbb{R}$.

**Addition.** For $u, v \in \mathbb{R}^n$:

$$(u + v)_i = u_i + v_i$$

Defined only when $u$ and $v$ have the same length $n$ — there is no component to add otherwise.

**Scalar multiplication.** For $c \in \mathbb{R}$, $v \in \mathbb{R}^n$:

$$(c \cdot v)_i = c \cdot v_i$$

Every component is scaled by the same $c$. $c > 1$ stretches $v$, $0 < c < 1$ shrinks it, $c < 0$ flips its direction.

**Shape.** As a tensor, $v \in \mathbb{R}^n$ has shape `(n,)`: one axis, `n` elements along it. Two vectors can only be added directly when their shapes match exactly, `(n,)` and `(n,)` giving `(n,)` back — the rule that, once relaxed a little, becomes broadcasting in a couple of concepts.

## Try it

```python
import lab

u = torch.tensor([0.8, -0.3, 1.1, 0.2, -0.6])
v = torch.tensor([0.1, 0.4, -0.2, 0.0, 0.3])
for c in (0.5, 1.0, 2.0):
    print(f"c={c}: u + c*v = {(u + c * v).tolist()}")
lab.show(u, "u")
```
