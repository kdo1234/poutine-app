+++
slug = "generation-verification-gap"
tier = "core"
review = "draft"
code = ["generation-verification-gap"]

why = "It explains where models can teach themselves, like maths and code, and where they can't, like open-ended writing."
key_points = ["Checking an answer is often much cheaper than producing it", "Best-of-N with a good checker turns many tries into a success", "A checker that passes wrong answers caps the gain"]

[pretest]
question = "Is checking a filled-in sudoku easier than solving the sudoku?"
answer = "Much easier: look at each row, column and box once."

[mistake]
wrong = "With enough samples, best-of-N always ends up with a right answer."
right = "Only with a checker that rarely passes wrong answers. Otherwise extra samples mostly find more wrong answers that fool it."

[paper]
title = "Training Verifiers to Solve Math Word Problems"
authors = ["Karl Cobbe", "Vineet Kosaraju", "Mohammad Bavarian", "Mark Chen", "Heewoo Jun", "Lukasz Kaiser", "Matthias Plappert", "Jerry Tworek", "Jacob Hilton", "Reiichiro Nakano", "Christopher Hesse", "John Schulman"]
venue = "arXiv preprint"
year = 2021
arxiv = "2110.14168"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "tries per question (N)", y = "chance best-of-N answers right" }
series = [
  { label = "perfect checker", x = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], y = [0.3, 0.51, 0.657, 0.76, 0.832, 0.882, 0.918, 0.942, 0.96, 0.972, 0.98, 0.986, 0.99, 0.993, 0.995, 0.997] },
  { label = "noisy checker: passes 90% of right, 10% of wrong", x = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], y = [0.27, 0.448, 0.566, 0.643, 0.695, 0.728, 0.751, 0.766, 0.775, 0.782, 0.786, 0.789, 0.791, 0.792, 0.793, 0.793] },
  { label = "no gap: passes right and wrong alike (50%)", x = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], y = [0.15, 0.225, 0.263, 0.281, 0.291, 0.295, 0.298, 0.299, 0.299, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3] },
]
points = [
  { x = 16, y = 0.793, label = "ceiling 0.79: the checker's precision" },
]

[[cards]]
id = "predict-each-try-right-chance"
type = "predict"
front = "Each try is right with chance 0.3; a checker passes 90% of right tries and 10% of wrong. What does best-of-N approach?"
back = "About 0.79: the share of passed tries that are really right."

[[cards]]
id = "name-generation-verification-gap"
type = "name"
front = "What is the generation-verification gap?"
back = "How much better a model checks answers than it produces them."

[[cards]]
id = "code-write-best-n-success"
type = "code"
front = "Write `best_of_n_success(p, n, passes_right, passes_wrong)`: the chance that the first try the checker passes is right."
exercise = "best-of-n-noisy"
back = "(1 − (1 − p·r − (1 − p)·w)ⁿ) × p·r / (p·r + (1 − p)·w)."

[[explainers]]
title = "Asymmetry of verification and verifier's rule"
by = "Jason Wei"
url = "https://www.jasonwei.net/blog/asymmetry-of-verification-and-verifiers-law"
kind = "article"
note = "Examples of tasks easy to check but hard to solve, and why AI conquers those first."

[[explainers]]
title = "P versus NP problem"
by = "Wikipedia"
url = "https://en.wikipedia.org/wiki/P_versus_NP_problem"
kind = "article"
note = "The famous open question behind the intuition: is every quickly checked problem quickly solved?"
+++

## In one sentence
Checking an answer is often far cheaper than producing one; that gap lets a checker turn many tries into right answers.

## Picture it
A sudoku takes an hour to solve and a minute to check. Breaks down where: an essay has no such rule, so judging it is nearly as hard as writing it.

## How it works
A verifier checks answers: unit tests, a proof checker, a trained scorer. Computing's open question P vs NP asks if every quickly checked problem is quickly solved; most think not.

Best-of-N keeps one of N tries the verifier passes. A perfect verifier keeps gaining; a noisy one caps the gain, since more tries also find more wrong answers to fool it. Cobbe et al. (2021): a 6-billion-parameter verifier choosing among 100 maths solutions slightly beat a fine-tuned 175-billion-parameter model; past 400, it did worse.

The gap powers GRPO and limits self-improvement: a model learns from its filtered output only where it checks better than it generates.

## Worked example
Solve: find 391's factors by dividing by 2, 3, 4, …: 16 divisions until 17 works. Check 17 × 23 = 391: one multiplication.
Best-of-4, each try right with chance 0.3, perfect checker: all four wrong 0.7⁴ ≈ 0.24, so 1 − 0.24 = 0.76.
A noisy checker passes 90% of right tries and 10% of wrong: passed and right 0.3 × 0.9 = 0.27; passed but wrong 0.7 × 0.1 = 0.07.
A passed try is right 0.27 / 0.34 ≈ 0.79 of the time. Some try of four passes: 1 − 0.66⁴ ≈ 0.81, so 0.81 × 0.79 ≈ 0.64.
Sixteen tries: 0.997 with the perfect checker, still 0.79 with the noisy one: its ceiling.
A checker that passes right and wrong tries alike (no gap) tends to 0.3: no better than one try.
```python check
import self_improvement as si
assert si.find_factors(391) == (17, 23, 16) and si.check_factors(391, 17, 23) == (True, 1)
assert round(0.7 ** 4, 2) == 0.24 and round(si.best_of_n_success(0.3, 4), 2) == 0.76
assert round(0.3 * 0.9, 2) == 0.27 and round(0.7 * 0.1, 2) == 0.07 and round(0.27 + 0.07, 2) == 0.34
assert round(0.27 / 0.34, 2) == 0.79 and round(si.checker_cap(0.3, 0.9, 0.1), 2) == 0.79
assert round(1 - 0.66 ** 4, 2) == 0.81 and round(si.best_of_n_success(0.3, 4, 0.9, 0.1), 2) == 0.64
assert round(si.best_of_n_success(0.3, 16), 3) == 0.997 and round(si.best_of_n_success(0.3, 16, 0.9, 0.1), 2) == 0.79
assert round(si.checker_cap(0.3, 0.5, 0.5), 6) == 0.3 and round(si.best_of_n_success(0.3, 64, 0.5, 0.5), 3) == 0.3
```

## The name
- **generation-verification gap**: how much better a model checks answers than writes them (Song et al. 2024).
- **verifier**: a checker of answers.

## Try it
```python
import self_improvement as si
a, b, divisions = si.find_factors(391)
print(f"solve: {a} x {b} after {divisions} divisions;  check: {si.check_factors(391, a, b)}")
for n in [1, 4, 16, 64]:
    perfect = si.best_of_n_success(0.3, n)
    noisy = si.best_of_n_success(0.3, n, passes_right=0.9, passes_wrong=0.1)
    played = si.simulate_best_of_n(0.3, n, 0.9, 0.1)   # the same, with seeded coin flips
    print(f"best of {n:2d}: perfect {perfect:.3f}  noisy {noisy:.3f}  (coin flips: {played:.3f})")
print("the noisy checker's ceiling:", round(si.checker_cap(0.3, 0.9, 0.1), 3))
# Change: passes_wrong to 0.3, a worse checker. Predict the new ceiling first.
```

## Break it
- Make the checker pass right and wrong tries alike (`passes_right = passes_wrong = 0.5`). Predict best-of-64's chance, then check.

## Exercises

### best-of-n-noisy
Write `best_of_n_success(p, n, passes_right, passes_wrong)`. Each of `n` tries is right with chance `p`; the checker passes a right try with chance `passes_right` and a wrong one with `passes_wrong`. Best-of-n answers with the first passed try, or gives no answer if none passes. Return the chance its answer is right.

```python
def best_of_n_success(p, n, passes_right, passes_wrong):
    ...
```
```python solution
def best_of_n_success(p, n, passes_right, passes_wrong):
    right_pass = p * passes_right              # right, and passed
    wrong_pass = (1 - p) * passes_wrong        # wrong, but passed
    some_pass = 1 - (1 - right_pass - wrong_pass) ** n
    return some_pass * right_pass / (right_pass + wrong_pass)
```
```python test
assert abs(best_of_n_success(0.3, 4, 1.0, 0.0) - (1 - 0.7 ** 4)) < 1e-9, "a perfect checker"
assert abs(best_of_n_success(0.3, 4, 0.9, 0.1) - 0.6434) < 1e-3, "the worked example"
assert abs(best_of_n_success(0.3, 1, 0.9, 0.1) - 0.27) < 1e-9, "one try: right and passed"
assert abs(best_of_n_success(0.3, 500, 0.9, 0.1) - 0.27 / 0.34) < 1e-6, "the ceiling is the precision"
assert abs(best_of_n_success(0.3, 500, 0.5, 0.5) - 0.3) < 1e-6, "no gap, no gain"
assert best_of_n_success(1.0, 3, 1.0, 1.0) == 1.0, "edge case: every try right"
```
