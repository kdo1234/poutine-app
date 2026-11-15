+++
slug = "online-evals"
tier = "core"
review = "draft"
code = ["online-evals"]

why = "Your eval set can't see what real users ask or do; a live A/B test measures what actually matters."
key_points = ["Offline: a fixed eval set before release. Online: live traffic", "One primary metric; guardrails like latency, cost and complaints must hold", "Random, stable split; fixed length; an interval on B minus A"]

[pretest]
question = "Prompt v2 beats v1 on your eval set. Will users be happier with v2?"
answer = "Not necessarily: real users ask other things and react in ways your set can't see."

[mistake]
wrong = "Watch the A/B test daily and stop as soon as B looks better."
right = "Peeking many times finds luck. Fix the test's length up front, or use a method built for peeking."

[paper]
title = "Trustworthy Online Controlled Experiments: A Practical Guide to A/B Testing"
authors = ["Ron Kohavi", "Diane Tang", "Ya Xu"]
venue = "Cambridge University Press (book)"
year = 2020
arxiv = ""
doi = "10.1017/9781108653985"
url = "https://www.cambridge.org/core/books/trustworthy-online-controlled-experiments/D97B26382EB0EB2DC2019A7A7B518F59"

# B resolves 66% of chats without a human, A 62%: the 95% interval on the gain as traffic grows.
[viz]
primitive = "line"
[viz.params]
axes = { x = "chats per version", y = "B − A, share resolved without a human" }
[[viz.params.series]]
label = "high end of the 95% interval"
x = [500, 1000, 2000, 4000, 8000]
y = [0.099, 0.082, 0.07, 0.061, 0.055]
[[viz.params.series]]
label = "measured gain"
x = [500, 1000, 2000, 4000, 8000]
y = [0.04, 0.04, 0.04, 0.04, 0.04]
[[viz.params.series]]
label = "low end: above 0 from 2,000 chats"
x = [500, 1000, 2000, 4000, 8000]
y = [-0.019, -0.002, 0.01, 0.019, 0.025]

[[cards]]
id = "name-guardrail-metric-b-test"
type = "name"
front = "What is a guardrail metric in an A/B test?"
back = "A metric that must not get worse, such as latency, cost or complaints."

[[cards]]
id = "predict-b-resolves-4-points"
type = "predict"
front = "B resolves 4 points more; the 95% interval runs from −0.2 to +8.2 points. Ship?"
back = "Not yet: zero is inside the interval, so keep the test running."

[[cards]]
id = "code-write-diff-ci-ra"
type = "code"
front = "Write `diff_ci(ra, na, rb, nb)`: B's rate minus A's, with a 95% interval."
back = "d = rb/nb − ra/na; SE = √(pa(1−pa)/na + pb(1−pb)/nb); d ± 1.96 SE."
exercise = "diff-ci"

[[explainers]]
title = "How Not To Run an A/B Test"
by = "Evan Miller"
url = "https://www.evanmiller.org/how-not-to-run-an-ab-test.html"
kind = "article"
note = "Why stopping a test the moment it looks significant finds luck, and how to fix the length."

[[explainers]]
title = "Patterns for Building LLM-based Systems & Products: Collect user feedback"
by = "Eugene Yan"
url = "https://eugeneyan.com/writing/llm-patterns/#collect-user-feedback-to-build-our-data-flywheel"
kind = "article"
note = "Explicit and implicit feedback in real AI products: thumbs, edits, copies, retries."
+++

## In one sentence
Offline evals test a fixed set before release; online evals compare versions on live traffic, judged by what real users do.

## Picture it
A soft launch: half the diners get the new dish; count clean plates and complaints. Breaks down where: a coin flip per user, not the diner, picks the dish.

## How it works
Offline: your eval set, before release. Online: an A/B test splits live users randomly, stably by user id, between the current version (A) and a new one (B).

Pick one primary metric (chats resolved without a human) and guardrails that must not worsen: latency, cost, complaints. Watch user signals: thumbs, edits, retries, escalations.

Put an interval on B − A, as in eval statistics: ± 1.96 standard errors. Fix the length up front; stopping when it first looks good finds luck (Kohavi, Tang & Xu 2020).

They can disagree: users ask what your set lacks, and a correct but long answer can still send them to a person.

## Worked example
1,000 chats each: A resolves 620 (0.62), B 660 (0.66), a gain of 0.04.
SE = √(0.62 × 0.38 ÷ 1,000 + 0.66 × 0.34 ÷ 1,000) = 0.0214.
95%: 0.04 ± 1.96 × 0.0214 = −0.002 to 0.082. Zero is inside: keep running.
4,000 each, same rates: 0.019 to 0.061, above zero, guardrails held: ship.
Complaints rising from 2.0% to 3.1% would break a 0.5-point guardrail: don't ship.

```python check
import math
import app_evals as ae
se = math.sqrt(0.62 * 0.38 / 1000 + 0.66 * 0.34 / 1000)
assert round(se, 4) == 0.0214 and ae.diff_ci(620, 1000, 660, 1000) == (0.04, -0.002, 0.082)
assert round(0.04 - 1.96 * se, 3) == -0.002 and round(0.04 + 1.96 * se, 3) == 0.082
assert ae.decide(ae.diff_ci(620, 1000, 660, 1000)) == "keep running"
assert ae.diff_ci(2480, 4000, 2640, 4000) == (0.04, 0.019, 0.061) and ae.decide(ae.diff_ci(2480, 4000, 2640, 4000)) == "ship"
bad = dict(ae.GUARDRAILS, **{"complaint rate": (0.020, 0.031, 0.005)})
assert ae.decide(ae.diff_ci(2480, 4000, 2640, 4000), bad) == "don't ship: guardrail"
assert [ae.diff_ci(int(0.62 * n), n, int(0.66 * n), n)[1] for n in (500, 1000, 2000, 4000, 8000)] == [-0.019, -0.002, 0.01, 0.019, 0.025]
assert [ae.diff_ci(int(0.62 * n), n, int(0.66 * n), n)[2] for n in (500, 1000, 2000, 4000, 8000)] == [0.099, 0.082, 0.07, 0.061, 0.055]
```

## The name
- **A/B test**: version A against version B, live, at the same time.
- **guardrail**: a metric that must only hold steady, like a road barrier.

## Try it
```python
import app_evals as ae
print("of 1,000 users,", [ae.arm(u) for u in range(1000)].count("A"), "land in A")
for n in (1000, 4000):
    ci = ae.diff_ci(int(0.62 * n), n, int(0.66 * n), n)
    print(n, "chats each: B - A, low, high =", ci, "->", ae.decide(ci))
print("guardrails broken:", ae.broken_guardrails())
bad = dict(ae.GUARDRAILS, **{"complaint rate": (0.020, 0.031, 0.005)})
print("with more complaints:", ae.decide(ae.diff_ci(2480, 4000, 2640, 4000), bad))
print(ae.user_signals(["thumbs_up", "retry", "retry", "escalate"]))
# Change: n = 250. Predict the interval's width.
```

## Break it
- Peek every day and stop the first time the interval clears zero: predict how often a useless change "wins", and why.

## Exercises
### diff-ci
Write `diff_ci(ra, na, rb, nb)`: A resolved `ra` of `na` chats, B `rb` of `nb`. Return `(d, low, high)`: d is B's rate minus A's, and low/high are d ∓ 1.96 standard errors, where SE = √(pa(1 − pa)/na + pb(1 − pb)/nb).

```python
import math

def diff_ci(ra, na, rb, nb):
    ...
```
```python solution
import math

def diff_ci(ra, na, rb, nb):
    pa, pb = ra / na, rb / nb
    se = math.sqrt(pa * (1 - pa) / na + pb * (1 - pb) / nb)
    d = pb - pa
    return d, d - 1.96 * se, d + 1.96 * se
```
```python test
got = diff_ci(620, 1000, 660, 1000)
assert got is not None, "return (d, low, high)"
d, lo, hi = got
assert abs(d - 0.04) < 1e-12 and round(lo, 3) == -0.002 and round(hi, 3) == 0.082, f"got {got}"
d4, lo4, hi4 = diff_ci(2480, 4000, 2640, 4000)
assert lo4 > 0 and hi4 - lo4 < hi - lo, "four times the traffic: a narrower interval, now above zero"
d0, lo0, hi0 = diff_ci(500, 1000, 500, 1000)
assert d0 == 0 and lo0 < 0 < hi0, "no difference: the interval straddles zero"
assert diff_ci(0, 10, 0, 10) == (0.0, 0.0, 0.0), "no successes anywhere: zero width"
```
