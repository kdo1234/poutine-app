+++
slug = "test-time-compute"
tier = "core"
review = "checked"
code = ["test-time-compute"]

why = "A small model that tries several times and checks its answers can beat a much bigger model answering once."
key_points = ["Spend more compute per question: longer chains or more samples", "Pick by majority vote, or best-of-N with a checker", "Gains shrink as N grows, while cost and waiting grow"]

[pretest]
question = "Each answer is right 60% of the time. With a perfect checker, how often is the best of 3 right?"
answer = "93.6%: it fails only if all three are wrong."

[mistake]
wrong = "Sample enough answers and vote, and you'll always end up right."
right = "Voting amplifies the most common answer. If each is right only 40% of the time, a vote of 3 is right 35%."

[paper]
title = "Scaling LLM Test-Time Compute Optimally can be More Effective than Scaling Model Parameters"
authors = ["Charlie Snell", "Jaehoon Lee", "Kelvin Xu", "Aviral Kumar"]
venue = "arXiv preprint"
year = 2024
arxiv = "2408.03314"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
xRange = [1, 15]
[[viz.params.series]]
label = "majority vote, each answer right 0.6"
x = [1, 3, 5, 7, 9, 11, 13, 15]
y = [0.6, 0.648, 0.683, 0.71, 0.733, 0.753, 0.771, 0.787]
[[viz.params.series]]
label = "majority vote, each answer right 0.4"
x = [1, 3, 5, 7, 9, 11, 13, 15]
y = [0.4, 0.352, 0.317, 0.29, 0.267, 0.247, 0.229, 0.213]
[[viz.params.series]]
label = "best-of-N, noisy checker (passes 90% of right, 20% of wrong), each right 0.6"
x = [1, 3, 5, 7, 9, 11, 13, 15]
y = [0.6, 0.832, 0.865, 0.87, 0.871, 0.871, 0.871, 0.871]

[[cards]]
id = "predict-each-answer-right-40"
type = "predict"
front = "Each answer is right 40% of the time. Does a majority vote over 25 answers help?"
back = "No: voting amplifies the most common answer, here a wrong one."

[[cards]]
id = "why-best-n-noisy-checker"
type = "why"
front = "Why does best-of-N with a noisy checker level off as N grows?"
back = "It nears the share of passing answers that are right; more samples can't fix that."

[[cards]]
id = "code-write-vote-accuracy-p"
type = "code"
front = "Write `vote_accuracy(p, n)`: the chance that more than half of n independent answers are right (n odd)."
exercise = "vote-accuracy"
back = "Sum `comb(n, j) * p**j * (1 - p)**(n - j)` for j from `n // 2 + 1` to n."

[[explainers]]
title = "Scaling test-time compute with open models"
by = "Edward Beeching, Lewis Tunstall, Sasha Rush (Hugging Face)"
url = "https://huggingface.co/spaces/HuggingFaceH4/blogpost-scaling-test-time-compute"
kind = "article"
note = "Plots vote, best-of-N and search as N grows; on math, weighted best-of-N often beats vote and best-of-N."

[[explainers]]
title = "A Visual Guide to Reasoning LLMs"
by = "Maarten Grootendorst"
url = "https://newsletter.maartengrootendorst.com/p/a-visual-guide-to-reasoning-llms"
kind = "article"
note = "Illustrated map of test-time compute: voting, best-of-N, verifier-guided search, then DeepSeek-R1."

[[explainers]]
title = "Why We Think"
by = "Lilian Weng"
url = "https://lilianweng.github.io/posts/2025-05-01-thinking/"
kind = "article"
note = "Thorough survey of thinking longer: chain of thought, parallel sampling, revision, and why it helps."
+++

## In one sentence
Test-time compute is extra work spent per question while answering, such as longer reasoning or many samples, to get more right.

## Picture it
Asking five friends a quiz question; the most common answer wins. Breaks down where: one model's samples share its blind spots, agreeing on wrong answers more than friends would.

## How it works
Spending more at answer time:
- Think longer: longer reasoning chains.
- Majority vote: sample N answers, keep the most common.
- Best-of-N: a checker (verifier or reward model) scores each; keep the best.
- Weighted best-of-N: add up the checker's scores of identical answers; the answer with the top total wins, combining vote and check.

If each answer is right with chance p, independently, a perfect checker fails only when all N are wrong: 1 − (1 − p)^N. A noisy checker levels off: more samples can't fix its mistakes. Snell et al. (2024): on questions a small model sometimes solves, this can beat a 14 times bigger model. Samples cost tokens and time.

## Worked example
Each answer is right with chance 0.6; a vote of 3 is right 0.648 (reasoning page).
Vote of 5, at least 3 right (10 ways to choose which 3, 5 ways for 4): 10 × 0.6³ × 0.4² + 5 × 0.6⁴ × 0.4 + 0.6⁵ ≈ 0.346 + 0.259 + 0.078 ≈ 0.68.
Two more samples bought only 0.03 more: diminishing returns.
Best of 3, perfect checker: wrong only if all 3 are wrong: 1 − 0.4 × 0.4 × 0.4 = 0.936.
Right only 0.4 of the time: vote of 3 = 0.4³ + 3 × 0.4² × 0.6 = 0.064 + 0.288 = 0.352, worse than one answer.

```python check
import math
import frontier as fr
parts = [10 * 0.6 ** 3 * 0.4 ** 2, 5 * 0.6 ** 4 * 0.4, 0.6 ** 5]
assert [round(v, 3) for v in parts] == [0.346, 0.259, 0.078] and math.comb(5, 3) == 10 and math.comb(5, 4) == 5
assert round(sum(parts), 2) == 0.68 and abs(fr.majority_vote_accuracy(0.6, 5) - sum(parts)) < 1e-12
assert abs(fr.majority_vote_accuracy(0.6, 3) - 0.648) < 1e-12 and round(0.68 - 0.648, 2) == 0.03
assert abs(fr.perfect_checker_accuracy(0.6, 3) - 0.936) < 1e-12 and abs(fr.best_of_n_accuracy(0.6, 3) - 0.936) < 1e-12
assert round(0.4 ** 3, 3) == 0.064 and round(3 * 0.4 ** 2 * 0.6, 3) == 0.288 and abs(fr.majority_vote_accuracy(0.4, 3) - 0.352) < 1e-12
```

## The name
- **test time**: when the model is used, not trained; not an exam.
- **best-of-N**: the best of N samples, by the checker.

## Try it
```python
import frontier as fr
for n in [1, 3, 5, 9, 25]:
    vote = fr.majority_vote_accuracy(0.6, n)
    perfect = fr.perfect_checker_accuracy(0.6, n)
    noisy = fr.best_of_n_accuracy(0.6, n, pass_right=0.9, pass_wrong=0.2)
    print(f"N={n:2d}: vote {vote:.3f}, perfect checker {perfect:.3f}, noisy checker {noisy:.3f}")
print("noisy checker's ceiling:", fr.checker_ceiling(0.6, 0.9, 0.2))
answers, scores = [12, 12, 12, 15, 14, 14], [0.1, 0.1, 0.1, 0.9, 0.8, 0.8]    # 6 samples, checker's scores
best = answers[scores.index(max(scores))]
print("vote:", fr.weighted_best_of_n(answers, [1] * 6), "best-of-N:", best, "weighted:", fr.weighted_best_of_n(answers, scores))
# Change: p = 0.4 instead of 0.6. Predict which method still improves with N.
```

## Break it
- Set `pass_wrong=0.9`, a checker that passes almost anything. Predict the noisy checker's accuracy at every N.

## Exercises
### vote-accuracy
Write `vote_accuracy(p, n)`: each of `n` answers (n odd) is right with chance `p`, independently. Return the chance that more than half are right.

```python
def vote_accuracy(p, n):
    ...
```
```python solution
import math

def vote_accuracy(p, n):
    return sum(math.comb(n, j) * p ** j * (1 - p) ** (n - j) for j in range(n // 2 + 1, n + 1))
```
```python test
result = vote_accuracy(0.6, 1)
assert result is not None and abs(result - 0.6) < 1e-9, "one answer: the vote is that answer"
assert abs(vote_accuracy(0.6, 3) - 0.648) < 1e-9, "3 answers: 2 or 3 right"
assert abs(vote_accuracy(0.6, 5) - 0.68256) < 1e-9
assert abs(vote_accuracy(0.4, 3) - 0.352) < 1e-9, "below 0.5, voting makes things worse"
# A coin flip stays a coin flip, and a sure answer stays sure.
assert abs(vote_accuracy(0.5, 7) - 0.5) < 1e-9 and abs(vote_accuracy(1.0, 9) - 1.0) < 1e-9
```
