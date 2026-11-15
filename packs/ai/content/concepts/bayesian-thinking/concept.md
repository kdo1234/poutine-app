+++
slug = "bayesian-thinking"
tier = "core"
review = "draft"
code = ["bayesian-thinking"]

why = "A model's answer is worth more with an honest \"how sure\"; Bayes' rule says how evidence should move that."
key_points = ["Posterior = likelihood × prior, divided by the evidence's total chance", "A rare condition stays unlikely after one positive test", "Weight decay is a prior; ensembles and dropout approximate a posterior"]

[pretest]
question = "1% of people have a condition. A test catches 95% of them and flags 5% of the healthy. You test positive. Chance you have it?"
answer = "About 16%: of 590 positives per 10,000 people, only 95 are sick."

[mistake]
wrong = "A 95%-accurate test that says yes means a 95% chance it's true."
right = "That ignores the base rate: for a 1-in-100 condition, false alarms from the healthy 99% outnumber true cases five to one."

[paper]
title = "An Essay towards solving a Problem in the Doctrine of Chances"
authors = ["Thomas Bayes", "Richard Price"]
venue = "Philosophical Transactions of the Royal Society of London, 53"
year = 1763
arxiv = ""
doi = "10.1098/rstl.1763.0053"
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "success rate", y = "belief (probability density)" }
series = [
  { label = "prior Beta(1, 1): no idea", x = [0.0, 0.025, 0.05, 0.075, 0.1, 0.125, 0.15, 0.175, 0.2, 0.225, 0.25, 0.275, 0.3, 0.325, 0.35, 0.375, 0.4, 0.425, 0.45, 0.475, 0.5, 0.525, 0.55, 0.575, 0.6, 0.625, 0.65, 0.675, 0.7, 0.725, 0.75, 0.775, 0.8, 0.825, 0.85, 0.875, 0.9, 0.925, 0.95, 0.975, 1.0], y = [1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0] },
  { label = "after 7 of 10: Beta(8, 4)", x = [0.0, 0.025, 0.05, 0.075, 0.1, 0.125, 0.15, 0.175, 0.2, 0.225, 0.25, 0.275, 0.3, 0.325, 0.35, 0.375, 0.4, 0.425, 0.45, 0.475, 0.5, 0.525, 0.55, 0.575, 0.6, 0.625, 0.65, 0.675, 0.7, 0.725, 0.75, 0.775, 0.8, 0.825, 0.85, 0.875, 0.9, 0.925, 0.95, 0.975, 1.0], y = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.01, 0.02, 0.03, 0.06, 0.1, 0.16, 0.23, 0.34, 0.47, 0.63, 0.82, 1.04, 1.29, 1.56, 1.83, 2.11, 2.36, 2.59, 2.77, 2.89, 2.94, 2.89, 2.75, 2.52, 2.21, 1.84, 1.43, 1.01, 0.63, 0.32, 0.12, 0.02, 0.0] },
  { label = "after 70 of 100: Beta(71, 31)", x = [0.0, 0.025, 0.05, 0.075, 0.1, 0.125, 0.15, 0.175, 0.2, 0.225, 0.25, 0.275, 0.3, 0.325, 0.35, 0.375, 0.4, 0.425, 0.45, 0.475, 0.5, 0.525, 0.55, 0.575, 0.6, 0.625, 0.65, 0.675, 0.7, 0.725, 0.75, 0.775, 0.8, 0.825, 0.85, 0.875, 0.9, 0.925, 0.95, 0.975, 1.0], y = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.02, 0.08, 0.32, 1.01, 2.54, 4.99, 7.59, 8.77, 7.51, 4.62, 1.94, 0.52, 0.08, 0.01, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0] },
]

[[cards]]
id = "predict-99-accurate-test-something"
type = "predict"
front = "A 99%-accurate test for something 1 in 10,000 people have says yes. Likely sick?"
back = "No, about 1%: false alarms among the healthy far outnumber true cases."

[[cards]]
id = "why-weight-decay-prior"
type = "why"
front = "Why is weight decay a prior?"
back = "Its penalty is minus the log of a Gaussian prior on each weight."

[[cards]]
id = "code-write-update-prior-hit"
type = "code"
front = "Write `update(prior, hit_rate, false_alarm_rate, positive)`: the belief after one test result."
exercise = "bayes-update"
back = "Multiply prior by the result's chance if sick, and 1 − prior by its chance if healthy; normalize."

[[explainers]]
title = "Bayes theorem, the geometry of changing beliefs"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=HZGCoVF3YvM"
kind = "video"
note = "Draws Bayes' rule as areas in a square, so the base-rate trap becomes visible."

[[explainers]]
title = "The medical test paradox, and redesigning Bayes' rule"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=lG4VkPoG3ko"
kind = "video"
note = "Why a positive from an accurate test can still mean unlikely, with odds-form updating."
+++

## In one sentence
Treat a belief as a probability: start from a prior and update it with each piece of evidence by Bayes' rule.

## Picture it
A navigator: start from yesterday's position, shift it with each star sighting, keep a circle of doubt. Breaks down where: you must state a prior; a bad one misleads until evidence piles up.

## How it works
$$\text{posterior} = \frac{\text{likelihood} \times \text{prior}}{\text{evidence}}$$

In words: the evidence's chance if the hypothesis holds, times the hypothesis's earlier chance, over the evidence's total chance. Today's posterior is tomorrow's prior.

A Beta(a, b) belief in a success rate counts as a successes and b failures already seen; s successes and f failures more make Beta(a + s, b + f). Its spread is your uncertainty.

In training, weight decay is a Gaussian prior, so training finds the maximum a posteriori (MAP) weights. Ensembles and Monte Carlo (MC) dropout, left on when predicting (Gal and Ghahramani, 2016), approximate a posterior. Calibration checks the outcome.

## Worked example
1% have a condition; a test catches 95% of them and flags 5% of the healthy.
Per 10,000 people: 100 sick, 95 flagged; 9,900 healthy, 495 flagged. A positive means 95 / 590 = 16%, not 95%.
A second, independent positive: 16.1% becomes 78.5%.
3 successes in 3: the point estimate says 100%; prior Beta(1, 1) becomes Beta(4, 1), mean 4 / 5 = 0.8.
7 of 10: Beta(8, 4), mean 0.67, 90% credible interval 0.44–0.86. 70 of 100: 0.62–0.77.

```python check
import high_dims as hd
assert hd.counts_per(10000, 0.01, 0.95, 0.05) == (100.0, 95.0, 495.0) and round(95 / 590, 2) == 0.16
p = hd.posterior(0.01, 0.95, 0.05)
assert round(p, 3) == 0.161 and round(hd.posterior(p, 0.95, 0.05), 3) == 0.785
assert hd.beta_update(1, 1, 3, 0) == (4, 1) and hd.beta_mean(4, 1) == 0.8
assert hd.beta_update(1, 1, 7, 3) == (8, 4) and round(hd.beta_mean(8, 4), 2) == 0.67
assert [round(v, 2) for v in hd.credible_interval(8, 4)] == [0.44, 0.86]
assert hd.beta_update(1, 1, 70, 30) == (71, 31) and [round(v, 2) for v in hd.credible_interval(71, 31)] == [0.62, 0.77]
```

## The name
- **prior / posterior**: Latin: "before" and "after" the evidence.
- **likelihood**: the evidence's chance under a hypothesis, not the hypothesis's chance.
- **credible interval**: 90% sure the value is inside, given prior and data.

## Try it
```python
import high_dims as hd
p = 0.01                                        # prior: 1 in 100 have it
for test in range(1, 4):                        # three positive tests in a row
    p = hd.posterior(p, 0.95, 0.05)
    print(f"after positive {test}: {p:.3f}")
a, b = 1, 1                                     # flat prior on a success rate
for s, f in [(3, 0), (4, 3), (63, 27)]:         # evidence arrives in batches
    a, b = hd.beta_update(a, b, s, f)
    print(f"Beta({a}, {b}): mean {hd.beta_mean(a, b):.2f}, 90% interval {hd.credible_interval(a, b)}")
# Change: the prior p to 0.001. Predict: how many positives until you pass 50%?
```

## Break it
- Start with prior 0, or Beta(1, 0): predict what any amount of evidence does to the belief.

## Exercises
### bayes-update
Write `update(prior, hit_rate, false_alarm_rate, positive)`: the chance of the condition after one test. `hit_rate` is the chance a sick person tests positive, `false_alarm_rate` the chance a healthy one does, and `positive` says whether this result was positive (`True`) or negative (`False`).

```python
def update(prior, hit_rate, false_alarm_rate, positive):
    ...
```
```python solution
def update(prior, hit_rate, false_alarm_rate, positive):
    if positive:
        sick, healthy = prior * hit_rate, (1 - prior) * false_alarm_rate
    else:
        sick, healthy = prior * (1 - hit_rate), (1 - prior) * (1 - false_alarm_rate)
    return sick / (sick + healthy)
```
```python test
assert round(update(0.01, 0.95, 0.05, True), 3) == 0.161, "the base-rate example"
assert round(update(0.01, 0.95, 0.05, False), 5) == 0.00053, "a negative lowers it further"
assert update(0.0, 0.95, 0.05, True) == 0.0, "edge: a prior of 0 never moves"
assert abs(update(0.3, 0.6, 0.6, True) - 0.3) < 1e-12, "a test that can't tell: no change"
p = update(update(0.2, 0.9, 0.1, True), 0.9, 0.1, False)
assert abs(p - 0.2) < 1e-12, "one positive and one negative of equal strength cancel"
```
