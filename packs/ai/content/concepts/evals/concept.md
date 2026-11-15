+++
slug = "evals"
tier = "core"
review = "checked"
code = ["evals"]

why = "\"It scores 85%\" means little until you know the questions, the scoring rule, and how much the score wobbles."
key_points = ["A benchmark is fixed questions plus a scoring rule", "Compare scores only with the same prompts, settings and rule", "Check the standard error; leaked or saturated tests mislead"]

[pretest]
question = "Model A scores 80% on 100 questions, model B 83%. Is B clearly better?"
answer = "No: each score can wobble about 4 points by luck."

[mistake]
wrong = "A higher benchmark score always means a more capable model."
right = "Only with the same questions, prompts and scoring, a gap bigger than the wobble, and no test questions leaked into training."

[paper]
title = "Measuring Massive Multitask Language Understanding"
authors = ["Dan Hendrycks", "Collin Burns", "Steven Basart", "Andy Zou", "Mantas Mazeika", "Dawn Song", "Jacob Steinhardt"]
venue = "ICLR 2021"
year = 2020
arxiv = "2009.03300"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
xRange = [50, 1000]
[[viz.params.series]]
label = "a model at 80%: top of its likely range (+2 standard errors)"
x = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]
y = [0.913, 0.88, 0.857, 0.846, 0.84, 0.836, 0.833, 0.83, 0.828, 0.827, 0.825]
[[viz.params.series]]
label = "bottom of its likely range (-2 standard errors)"
x = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]
y = [0.687, 0.72, 0.743, 0.754, 0.76, 0.764, 0.767, 0.77, 0.772, 0.773, 0.775]
[[viz.params.series]]
label = "a rival's 83%: inside that range until about 700 questions"
x = [50, 1000]
y = [0.83, 0.83]

[[cards]]
id = "predict-80-100-questions-has"
type = "predict"
front = "80% on 100 questions has a standard error of 0.04. What is it on 400 questions?"
back = "0.02: four times the questions halves the wobble."

[[cards]]
id = "name-pass-k-measure-code"
type = "name"
front = "What does pass@k measure for a code benchmark?"
back = "The chance that at least one of k tries passes the tests."

[[cards]]
id = "code-write-pass-k-n"
type = "code"
front = "Write `pass_at_k(n, c, k)`: from n tries with c passing, the chance at least one of k passes."
exercise = "pass-at-k"
back = "`1 - comb(n - c, k) / comb(n, k)`, or 1.0 when n - c < k."

[[explainers]]
title = "A statistical approach to model evaluations"
by = "Anthropic"
url = "https://www.anthropic.com/research/statistical-approach-to-model-evals"
kind = "article"
note = "Error bars for eval scores: standard errors, grouped questions, paired comparisons, and how many questions you need."

[[explainers]]
title = "The LLM Evaluation Guidebook"
by = "Hugging Face (OpenEvals, Clémentine Fourrier)"
url = "https://huggingface.co/spaces/OpenEvals/evaluation-guidebook"
kind = "docs"
note = "Practical guide from running the Open LLM Leaderboard: metrics, judges, contamination, pitfalls."

[[explainers]]
title = "Your AI Product Needs Evals"
by = "Hamel Husain"
url = "https://hamel.dev/blog/posts/evals/"
kind = "article"
note = "How a real product builds evals: unit tests, model judges, and reading failures by hand."
+++

## In one sentence
An eval (evaluation) scores a model's answers to fixed questions with a fixed rule, so models compare fairly.

## Picture it
A school exam: one paper, one marking scheme. Breaks down where: a student who saw the paper aces it without learning; so does a model trained on leaked questions.

## How it works
Rules: exact match, multiple-choice accuracy, a judge (person or model), or, for code, pass@k: the chance at least one of k tries passes. MMLU (Massive Multitask Language Understanding): four-option questions in 57 subjects; guessing scores 25%.

Compare scores only with the same prompts and settings. Leaked test questions (contamination) inflate them. Near 100% for every top model, a benchmark is saturated: it can't separate them. A score from N questions wobbles by luck:

$$\mathrm{SE} = \sqrt{\frac{p(1-p)}{N}}$$

In words: the standard error (SE) of accuracy p shrinks as N grows; a score usually lands within 2 SE of true skill. Comparing two models? Average their per-question differences on shared questions: difficulty cancels, shrinking the gap's error bar.

## Worked example
A coding task, 5 tries, 2 pass. Of the 10 possible pairs of tries, 3 are both failures.
pass@2 = 1 − 3/10 = 0.7; pass@1 = 1 − 3/5 = 0.4 (3 of 5 tries fail), just the pass rate.
80% on 100 questions: SE = √(0.8 × 0.2 / 100) = √0.0016 = 0.04. That's 80% ± 8 points at 2 SE: a rival's 83% isn't clearly better.
Paired: on the same 100 questions, B alone is right on 5, A alone on 2. The differences B − A average 0.03.
Their variance is 0.07 − 0.03² ≈ 0.069 (average square minus squared average): SE = √(0.069 / 100) ≈ 0.026, half the unpaired √(0.04² + 0.038²) ≈ 0.055.
With 30% of questions leaked, 60% skill scores 0.3 + 0.7 × 0.6 = 0.72.

```python check
import math
import interpretability as ip
assert math.comb(5, 2) == 10 and math.comb(3, 2) == 3 and math.comb(3, 1) == 3
assert abs(ip.pass_at_k(5, 2, 2) - 0.7) < 1e-12 and abs(ip.pass_at_k(5, 2, 1) - 0.4) < 1e-12
assert abs(0.8 * 0.2 / 100 - 0.0016) < 1e-12 and abs(ip.standard_error(0.8, 100) - 0.04) < 1e-12
gap, se = ip.paired_standard_error(*ip.two_models())
assert abs(gap - 0.03) < 1e-12 and abs(se - math.sqrt((0.07 - 0.03 ** 2) / 100)) < 1e-12 and round(0.07 - 0.03 ** 2, 3) == 0.069
assert round(se, 3) == 0.026 and round(ip.standard_error(0.83, 100), 3) == 0.038 and round(ip.unpaired_standard_error(0.8, 0.83, 100), 3) == 0.055
assert abs(ip.contaminated_score(0.6, 0.3) - 0.72) < 1e-12
```

## The name
- **benchmark**: a surveyor's mark in stone, a fixed point to measure from.
- **pass@k**: "pass at k": passes within k tries.

## Try it
```python
import interpretability as ip
answers, gold = ip.toy_benchmark()            # ["4", " paris", "rug", "seven", "Blue"] vs the answer key
print("exact match, strict:", ip.exact_match(answers, gold, normalize=False))
print("exact match, ignoring case and spaces:", ip.exact_match(answers, gold))
for k in (1, 2, 5):                           # 5 tries, 2 pass
    print("pass@", k, ip.pass_at_k(5, 2, k))
for n in (100, 400, 14000):
    print(n, "questions: 80% +/-", round(2 * ip.standard_error(0.8, n), 3))
print("B - A on the same 100, paired (gap, SE):", ip.paired_standard_error(*ip.two_models()))
# Change: n=10, c=1, k=10 in pass_at_k. Predict the answer.
```

## Break it
- Score `["Mat", "mat."]` against `["mat", "mat"]` with `exact_match`: predict both rules' scores, and whether "mat." deserves the point.

## Exercises
### pass-at-k
Write `pass_at_k(n, c, k)`: out of `n` tries, `c` passed. Picking `k` of the tries at random, what's the chance at least one passes? `math.comb(n, k)` counts the ways to pick `k` of `n`.

```python
import math

def pass_at_k(n, c, k):
    ...
```
```python solution
import math

def pass_at_k(n, c, k):
    if n - c < k:                  # not enough failures to fill all k picks
        return 1.0
    return 1.0 - math.comb(n - c, k) / math.comb(n, k)
```
```python test
assert abs(pass_at_k(5, 2, 1) - 0.4) < 1e-12, "pass@1 is just the pass rate c / n"
assert abs(pass_at_k(5, 2, 2) - 0.7) < 1e-12, "1 - (pairs that both fail) / (all pairs)"
assert pass_at_k(5, 4, 2) == 1.0, "only 1 failure: any 2 picks include a pass"
assert pass_at_k(5, 0, 3) == 0.0, "nothing passed"
assert pass_at_k(10, 1, 10) == 1.0
assert pass_at_k(10, 3, 1) < pass_at_k(10, 3, 5) < pass_at_k(10, 3, 8), "more tries, more chances"
```
