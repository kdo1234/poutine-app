+++
slug = "hessian-eigenvalues"
tier = "core"
review = "draft"
code = ["hessian-eigenvalues"]

why = "The sharpest curve of the loss caps the learning rate, and training drifts right up to that cap."
key_points = ["An eigenvector: a direction a matrix only stretches, by its eigenvalue", "The top Hessian eigenvalue caps the learning rate at 2 ÷ it", "Hessian-vector products plus power iteration find it from gradients alone"]

[pretest]
question = "A loss curves 10 times more steeply in one direction than in another. Which direction limits the learning rate?"
answer = "The steep one: the learning rate must stay under 2 ÷ its curvature."

[mistake]
wrong = "Gradient descent blows up because the gradient is too big."
right = "It blows up when learning rate × curvature passes 2: each step overshoots further. A tiny gradient on a sharp curve still blows up."

[paper]
title = "Gradient Descent on Neural Networks Typically Occurs at the Edge of Stability"
authors = ["Jeremy M. Cohen", "Simran Kaur", "Yuanzhi Li", "J. Zico Kolter", "Ameet Talwalkar"]
venue = "ICLR 2021"
year = 2021
arxiv = "2103.00065"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "gradient-descent steps from [1, 0]", y = "distance from the bottom" }
series = [
  { label = "lr 0.15: below 2 ÷ 10, shrinks", x = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20], y = [1.0, 0.541, 0.372, 0.267, 0.193, 0.139, 0.101, 0.073, 0.053, 0.038, 0.027] },
  { label = "lr 0.19: just below, shrinks slowly", x = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20], y = [1.0, 0.737, 0.555, 0.426, 0.331, 0.261, 0.208, 0.166, 0.133, 0.107, 0.087] },
  { label = "lr 0.21: just above 0.2, grows", x = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20], y = [1.0, 0.963, 1.071, 1.264, 1.52, 1.835, 2.22, 2.685, 3.249, 3.931, 4.757] },
]
yFromZero = true

[[cards]]
id = "predict-loss-s-top-hessian"
type = "predict"
front = "The loss's top Hessian eigenvalue is 50. What is the largest learning rate plain gradient descent survives?"
back = "Just under 0.04: 2 ÷ 50."

[[cards]]
id = "why-find-top-eigenvalue-hessian"
type = "why"
front = "Why find the top eigenvalue with Hessian-vector products instead of building the Hessian?"
back = "For d weights the Hessian has d × d entries; one product costs two gradients."

[[cards]]
id = "code-write-top-eigenvalue-h"
type = "code"
front = "Write `top_eigenvalue(H, rounds)`: power iteration on a list-of-rows matrix, returning the stretch estimate."
exercise = "top-eigenvalue"
back = "Normalize v, compute H @ v, estimate v · (H @ v), set v = H @ v; repeat."

[[explainers]]
title = "Eigenvectors and eigenvalues | Chapter 14, Essence of linear algebra"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=PFDu9oVAE-g"
kind = "video"
note = "Animates eigenvectors as the directions a matrix only stretches."

[[explainers]]
title = "Why Momentum Really Works"
by = "Gabriel Goh, Distill"
url = "https://distill.pub/2017/momentum/"
kind = "interactive"
note = "Interactive: gradient descent along each eigenvector, and why the largest eigenvalue caps the step size."
+++

## In one sentence
The Hessian's largest eigenvalue is the loss's sharpest curvature, and it caps the learning rate: above 2 ÷ it, gradient descent blows up.

## Picture it
A skateboard in a half-pipe: push too hard and each swing climbs higher until you fly out. Breaks down where: a real loss has millions of directions.

## How it works
An **eigenvector** of a matrix is a direction it only stretches; the stretch is its **eigenvalue** λ. The **Hessian** H holds the loss's second derivatives, how each slope changes; its eigenvalues are curvatures. Along an eigenvector, one step multiplies the distance to the bottom by 1 − lr · λ, so it shrinks only if

$$\text{lr} < \frac{2}{\lambda_{\max}}$$

In words: the sharpest direction sets the speed limit.

H is too big to build, but H @ v costs about two gradients (Pearlmutter 1994), and repeating v ← H @ v finds $\lambda_{\max}$. Cohen et al. (2021): in full-batch training $\lambda_{\max}$ rises to about 2 ÷ lr and hovers there, the **edge of stability**, while the loss still falls.

## Worked example
Loss ½ wᵀHw with H = [[5.5, 4.5], [4.5, 5.5]]. H @ [1, 1] = [10, 10]: eigenvalue 10. H @ [1, −1] = [1, −1]: eigenvalue 1.
Limit: lr < 2 ÷ 10 = 0.2. The gradient is H @ w, so at lr 0.15 a step from [1, 1] lands at [1, 1] − 0.15 × [10, 10] = [−0.5, −0.5]: overshoots, but shrinks.
At lr 0.25 the factor is 1 − 0.25 × 10 = −1.5: [−1.5, −1.5], growing every step. The flat direction shrinks either way (0.85, 0.75).
Power iteration from [1, 0], using only H @ v from two gradients: estimates 5.5, 9.91, 9.999, then 10.
```python check
import training_theory as tt
H = tt.H_EXAMPLE
assert tt.matvec(H, [1, 1]) == [10.0, 10.0] and tt.matvec(H, [1, -1]) == [1.0, -1.0]
assert tt.max_stable_lr(10) == 0.2
assert [round(x, 6) for x in tt.gd_step([1.0, 1.0], 0.15)] == [-0.5, -0.5]
assert [round(x, 6) for x in tt.gd_step([1.0, 1.0], 0.25)] == [-1.5, -1.5] and tt.step_factor(0.25, 10) == -1.5
assert round(tt.step_factor(0.15, 1), 6) == 0.85 and round(tt.step_factor(0.25, 1), 6) == 0.75
est, v = tt.top_eigenvalue(tt.quadratic_loss, [0.3, -0.2], rounds=4)
assert [round(est[0], 2), round(est[1], 2), round(est[2], 3), round(est[3], 2)] == [5.5, 9.91, 9.999, 10.0]
assert tt.gd_run([1.0, 0.0], 0.21, 20)[-1] > 1 > tt.gd_run([1.0, 0.0], 0.19, 20)[-1]
```

## The name
- **Hessian**: after the German mathematician Otto Hesse.
- **eigen**: German for "own": the matrix's own directions.
- **edge of stability**: training right at the learning-rate limit.

## Try it
```python
import training_theory as tt
H = tt.H_EXAMPLE
print("H @ [1, 1] =", tt.matvec(H, [1, 1]), "  H @ [1, -1] =", tt.matvec(H, [1, -1]))
est, v = tt.top_eigenvalue(tt.quadratic_loss, [0.3, -0.2], rounds=5)
print("power iteration on H @ v:", [round(e, 3) for e in est], "direction", [round(x, 3) for x in v])
print("learning-rate limit 2 / lambda_max =", round(tt.max_stable_lr(est[-1]), 4))
for lr in [0.15, 0.19, 0.21]:
    print(f"lr {lr}: distance after 20 steps {tt.gd_run([1.0, 0.0], lr, 20)[-1]:.4f}")
# Change: lr 0.199 and 0.201 with 200 steps. Predict which one still shrinks.
```

## Break it
- Pass `eps=1.0` to `tt.hvp`: for this quadratic loss, predict whether the power-iteration estimates change at all.

## Exercises
### top-eigenvalue
Write `top_eigenvalue(H, rounds)`: `H` is a square matrix as a list of rows. Start from v = [1, 0, 0, …]; each round, scale v to length 1, compute `Hv = H @ v`, record the estimate v · Hv, then set v = Hv. Return the last estimate.

```python
def top_eigenvalue(H, rounds):
    ...
```
```python solution
def top_eigenvalue(H, rounds):
    v, lam = [1.0] + [0.0] * (len(H) - 1), 0.0
    for _ in range(rounds):
        size = sum(x * x for x in v) ** 0.5
        v = [x / size for x in v]
        Hv = [sum(h * x for h, x in zip(row, v)) for row in H]
        lam = sum(a * b for a, b in zip(v, Hv))
        v = Hv
    return lam
```
```python test
H = [[5.5, 4.5], [4.5, 5.5]]
assert top_eigenvalue(H, 1) == 5.5, "one round from [1, 0]: just H[0][0]"
assert abs(top_eigenvalue(H, 10) - 10) < 1e-6, "converges to the top eigenvalue, 10"
assert abs(top_eigenvalue([[2.0, 1.0, 0.0], [1.0, 2.0, 0.0], [0.0, 0.0, 1.0]], 40) - 3) < 1e-6, "3 x 3"
assert top_eigenvalue([[4.0]], 3) == 4.0, "a 1 x 1 matrix"
```
