+++
slug = "eval-statistics"
tier = "core"
review = "draft"
code = ["eval-statistics"]

why = "Most \"model B beats model A\" claims rest on a few points; error bars tell luck from progress."
key_points = ["Bootstrap: resample your questions to see how much the score wobbles", "Linked questions and sampled answers widen the error bar", "Test many variants and one wins by luck: retest it"]

[pretest]
question = "You try 20 prompt wordings that are all equally good. Will one of them look clearly better?"
answer = "Probably: about two times in three, one beats the rest by luck."

[mistake]
wrong = "Five questions about one passage give five times the evidence of one question."
right = "They rise and fall together, so they count as fewer independent questions; resample whole passages, and the error bar widens."

[paper]
title = "Adding Error Bars to Evals: A Statistical Approach to Language Model Evaluations"
authors = ["Evan Miller"]
venue = "arXiv preprint"
year = 2024
arxiv = "2411.00640"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "prompt variants tried, all equally good", y = "chance one looks better by luck" }
[[viz.params.series]]
label = "each checked at the usual 5% bar: 1 - 0.95^m"
x = [1, 2, 5, 10, 15, 20, 30, 40]
y = [0.05, 0.098, 0.226, 0.401, 0.537, 0.642, 0.785, 0.871]
[[viz.params.series]]
label = "bar split among them, 5% / m each (Bonferroni)"
x = [1, 2, 5, 10, 15, 20, 30, 40]
y = [0.05, 0.049, 0.049, 0.049, 0.049, 0.049, 0.049, 0.049]

[[cards]]
id = "predict-test-20-equally-good"
type = "predict"
front = "You test 20 equally good prompt variants, each at a 5% false-alarm rate. Chance one \"wins\"?"
back = "About 64%: 1 − 0.95²⁰."

[[cards]]
id = "why-resample-whole-passages-not"
type = "why"
front = "Why resample whole passages, not single questions, when several questions share a passage?"
back = "Their scores move together, so they're fewer independent pieces of evidence."

[[cards]]
id = "code-write-bootstrap-ci-scores"
type = "code"
front = "Write `bootstrap_ci(scores, reps, seed)`: the middle 95% of `reps` resampled average scores."
exercise = "bootstrap-ci"
back = "Draw n scores with `rng.choice`, `reps` times; sort the averages; take the 2.5% and 97.5% points."

[[explainers]]
title = "Bootstrapping Main Ideas!!!"
by = "StatQuest with Josh Starmer"
url = "https://www.youtube.com/watch?v=Xz0x-8-cgaQ"
kind = "video"
note = "Draws the resample-with-replacement loop by hand, then reads an interval off the histogram."

[[explainers]]
title = "p-hacking: What it is and how to avoid it!"
by = "StatQuest with Josh Starmer"
url = "https://www.youtube.com/watch?v=HDCOUXE3HMM"
kind = "video"
note = "Why trying many things until one looks significant fools you, and how to guard against it."

[[explainers]]
title = "Significant"
by = "xkcd (Randall Munroe)"
url = "https://xkcd.com/882/"
kind = "article"
note = "The many-comparisons trap in one comic: twenty jelly bean colours, one 'linked' to acne."
+++

## In one sentence
Eval statistics put honest error bars on a score, so you can tell a real gap between models from luck.

## Picture it
Reshuffling a deck: deal 100 cards from your 100 questions, putting each back, score them, and repeat 1,000 times. The spread of those scores is your error bar. Breaks down where: it only reshuffles the questions you have.

## How it works
1. Bootstrap (Efron 1979): the middle 95% of the resampled scores is the interval. It works for any metric; for plain accuracy it roughly matches ±2 SE.
2. Clusters: questions about one passage rise and fall together, so resample whole passages. Miller (2024) found one benchmark's error bar over 3 times wider.
3. Paired tests: only questions where the models disagree carry evidence. If they're equally good, each is a coin flip.
4. Sampling noise: above temperature 0, one answer per question is itself a coin toss. Average several samples per question.
5. Many comparisons: try 20 prompt variants and one looks best by luck. Retest the winner on fresh questions.

## Worked example
Scores 1, 1, 0, 1, 0 average 0.6. A resample picks questions 1, 3, 3, 5, 2: scores 1, 0, 0, 0, 1, average 0.4.
100 questions in 20 passages of 5, each passage all right or all wrong: really 20 data points. At 0.8, SE = √(0.16 / 20) ≈ 0.089, not 0.04.
Paired: B alone is right on 5 questions, A alone on 2. Equally good models split 7 coin flips at least that unevenly with chance 2 × 29/128 ≈ 0.45: no evidence.
A question right on 3 of 5 samples scores 0.6, not a lucky 1 or unlucky 0.
20 useless variants, each at a 5% false-alarm rate: 1 − 0.95²⁰ ≈ 0.64 that one "wins".

```python check
import math, random
import eval_stats as es
s = [1, 1, 0, 1, 0]
assert es.mean(s) == 0.6 and es.mean([s[i - 1] for i in (1, 3, 3, 5, 2)]) == 0.4
lumpy, groups = [v for v in [1] * 16 + [0] * 4 for _ in range(5)], [g for g in range(20) for _ in range(5)]
assert es.mean(lumpy) == 0.8 and round(es.naive_se(lumpy), 3) == 0.04
assert round(es.clustered_se(lumpy, groups), 3) == 0.089 and abs(es.clustered_se(lumpy, groups) - math.sqrt(0.16 / 20)) < 1e-12
a, b = [0] * 5 + [1] * 2 + [1] * 70 + [0] * 23, [1] * 5 + [0] * 2 + [1] * 70 + [0] * 23
assert es.disagreements(a, b) == (5, 2) and math.comb(7, 5) + math.comb(7, 6) + 1 == 29
assert abs(es.sign_test(a, b) - 2 * 29 / 128) < 1e-12 and round(es.sign_test(a, b), 2) == 0.45
assert es.mean([1, 0, 1, 1, 0]) == 0.6
assert round(es.false_win_chance(20), 2) == 0.64
assert [round(es.false_win_chance(m), 3) for m in (1, 2, 5, 10, 15, 20, 30, 40)] == [0.05, 0.098, 0.226, 0.401, 0.537, 0.642, 0.785, 0.871]
assert all(round(es.false_win_chance(m, 0.05 / m), 3) in (0.05, 0.049) for m in (1, 2, 5, 10, 15, 20, 30, 40))
```

## The name
- **bootstrap**: "pulling yourself up by your bootstraps": the data estimates its own wobble.

## Try it
```python
import eval_stats as es
a, b, passages = es.toy_eval()         # two made-up models, 100 questions in 20 passages of 5
print("A", es.mean(a), "95%:", es.bootstrap_ci(a), "whole passages:", es.bootstrap_ci(a, groups=passages))
print("B", es.mean(b), "95%:", es.bootstrap_ci(b))
print("B - A per question:", es.bootstrap_ci(es.diffs(a, b)), "sign test:", round(es.sign_test(a, b), 3))
probs = es.toy_probs()                  # each question's chance of a right sampled answer
print("run-to-run wobble, 1 vs 5 samples:", round(es.run_to_run_sd(probs, 1), 3), round(es.run_to_run_sd(probs, 5), 3))
for m in (1, 5, 20):                    # m variants, all truly 70% accurate
    print(m, "variants: best score", es.luckiest_variant(m), "false-win chance", round(es.false_win_chance(m), 2))
# Change: reps=100 in bootstrap_ci(a, ...). Predict how much the interval moves.
```

## Break it
- Compare A's and B's separate intervals, then the paired one: predict which says B is better, and why.

## Exercises
### bootstrap-ci
Write `bootstrap_ci(scores, reps, seed)`: make `rng = random.Random(seed)`; `reps` times, draw `len(scores)` scores with `rng.choice(scores)` (with replacement) and average them. Sort the averages and return `(averages[int(0.025 * reps)], averages[reps - 1 - int(0.025 * reps)])`.

```python
import random

def bootstrap_ci(scores, reps, seed):
    ...
```
```python solution
import random

def bootstrap_ci(scores, reps, seed):
    rng = random.Random(seed)
    avgs = sorted(sum(rng.choice(scores) for _ in scores) / len(scores) for _ in range(reps))
    cut = int(0.025 * reps)
    return avgs[cut], avgs[reps - 1 - cut]
```
```python test
scores = [1] * 80 + [0] * 20
lo, hi = bootstrap_ci(scores, 1000, 0)
assert 0.70 <= lo <= 0.74 and 0.86 <= hi <= 0.89, "about 0.8 +/- 2 * 0.04"
assert lo < 0.8 < hi
assert bootstrap_ci([1] * 50, 200, 3) == (1.0, 1.0), "all right: no wobble to find"
assert bootstrap_ci(scores, 1000, 0) == (lo, hi), "the same seed gives the same interval"
lo4, hi4 = bootstrap_ci(scores * 4, 400, 1)
assert hi4 - lo4 < hi - lo, "four times the questions: a narrower interval"
```
