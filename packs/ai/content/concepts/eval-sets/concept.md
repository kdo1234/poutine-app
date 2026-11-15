+++
slug = "eval-sets"
tier = "core"
review = "draft"
code = ["eval-sets"]

why = "Without your own test cases, every prompt change is a guess, and a fix can quietly break a working answer."
key_points = ["Golden cases come from real failures in your traces", "Check with code where you can; check the judge against your labels", "Run on every change; block any case that passed and now fails"]

[pretest]
question = "A model judge agrees with your pass/fail labels on 80% of answers. Is it a good judge?"
answer = "Not necessarily: if 80% pass, always saying \"pass\" agrees 80% too."

[mistake]
wrong = "The new prompt's average score went up, so it's safe to ship."
right = "An average can rise while a case that worked breaks. Block any case that passed before and fails now."

[paper]
title = "A Coefficient of Agreement for Nominal Scales"
authors = ["Jacob Cohen"]
venue = "Educational and Psychological Measurement 20(1)"
year = 1960
arxiv = ""
doi = "10.1177/001316446002000104"
url = ""

# You and a model judge grade the same 10 answers: counts of each pair of labels.
[viz]
primitive = "matrix"
[viz.params]
showValues = true
data = [[7, 1], [1, 1]]
rowLabels = ["you: pass", "you: fail"]
colLabels = ["judge: pass", "judge: fail"]
caption = "Agreement 8 of 10 (0.8), but chance alone would give 0.68, so kappa is only 0.375."

[[cards]]
id = "name-cohen-s-kappa-0"
type = "name"
front = "What does Cohen's kappa of 0 mean for two graders?"
back = "They agree no more often than labelling at random would."

[[cards]]
id = "predict-pass-8-10-answers"
type = "predict"
front = "You pass 8 of 10 answers. A judge passes all 10. Agreement and kappa?"
back = "Agreement 0.8, kappa 0: it learned nothing about which answers fail."

[[cards]]
id = "code-write-cohens-kappa-b"
type = "code"
front = "Write `cohens_kappa(a, b)` for two lists of 0/1 labels."
back = "(agreement − chance) ÷ (1 − chance); chance = both pass + both fail rates multiplied."
exercise = "cohens-kappa"

[[explainers]]
title = "Your AI Product Needs Evals"
by = "Hamel Husain"
url = "https://hamel.dev/blog/posts/evals/"
kind = "article"
note = "A real bot's evals, from failures found in traces to code checks run like unit tests."

[[explainers]]
title = "Cohen's kappa"
by = "Wikipedia"
url = "https://en.wikipedia.org/wiki/Cohen%27s_kappa"
kind = "article"
note = "The formula with worked two-rater tables, and why raw agreement overstates it."
+++

## In one sentence
An eval set is your own list of real questions with checks, run on every change so a fix can't quietly break another answer.

## Picture it
A restaurant retasting every dish customers once sent back, after each recipe change. Breaks down where: some tasters are code, some a model, and the model taster needs tasting too.

## How it works
Start from traces: the questions the bot got wrong, plus everyday ones. Give each an expected outcome: the doc `sources` must cite, or "say you don't know". Check with code where you can; elsewhere use a model judge, after comparing it with a few dozen of your own labels.

Raw agreement flatters: if 80% of answers pass, a judge passing everything agrees 80%. Cohen's κ (kappa) = (agreement − chance agreement) ÷ (1 − chance agreement): 0 is chance, 1 perfect.

Run the set on every prompt or model change, like unit tests; block any case that passed before and fails now. Criteria shift as you read outputs: "criteria drift" (Shankar et al. 2024).

## Worked example
Prompt v1 passes 4 of 6 cases (0.667); v2 passes 5 (0.833) but fails case 5, "Do you sell gift cards?", which v1 passed: blocked.
You and the judge on 10 answers: both pass 7, both fail 1, disagree on 2: agreement 0.8.
Chance: you pass 8 of 10, the judge 8 of 10: 0.8 × 0.8 + 0.2 × 0.2 = 0.68.
κ = (0.8 − 0.68) ÷ (1 − 0.68) = 0.375.
A judge that passes everything: agreement 0.8, chance 0.8, κ = 0.

```python check
import app_evals as ae
v1, v2 = ae.run_eval(ae.scripted_bot(1)), ae.run_eval(ae.scripted_bot(2))
assert ae.gate(v1, v2) == (0.667, 0.833, [5], False) and ae.GOLDEN[4]["question"] == "Do you sell gift cards?"
assert ae.confusion(ae.HUMAN, ae.JUDGE) == [[7, 1], [1, 1]] and ae.percent_agreement(ae.HUMAN, ae.JUDGE) == 0.8
assert abs(ae.chance_agreement(ae.HUMAN, ae.JUDGE) - 0.68) < 1e-12 and abs(0.8 * 0.8 + 0.2 * 0.2 - 0.68) < 1e-12
assert abs(ae.cohens_kappa(ae.HUMAN, ae.JUDGE) - 0.375) < 1e-12 and abs((0.8 - 0.68) / (1 - 0.68) - 0.375) < 1e-12
assert ae.percent_agreement(ae.HUMAN, ae.ALWAYS_PASS) == 0.8 and ae.chance_agreement(ae.HUMAN, ae.ALWAYS_PASS) == 0.8
assert ae.cohens_kappa(ae.HUMAN, ae.ALWAYS_PASS) == 0
```

## The name
- **golden set**: trusted cases with known right outcomes ("gold standard").
- **regression**: something that worked, then slipped back.

## Real code
A Langfuse dataset experiment, Python SDK v4 as documented in October 2026 (not run here; it needs keys). `support_bot` stands for your app.

```python
from langfuse import get_client, Evaluation

langfuse = get_client()
dataset = langfuse.get_dataset("support-bot-golden")

def task(*, item, **kwargs):
    return support_bot(item.input)                      # returns an Answer

def cites_expected_doc(*, input, output, expected_output, metadata, **kwargs):
    ok = expected_output["source"] in output.sources
    return Evaluation(name="cites_expected_doc", value=1.0 if ok else 0.0)

result = dataset.run_experiment(name="prompt v2", task=task, evaluators=[cites_expected_doc])
print(result.format())
```

## Try it
```python
import app_evals as ae
v1, v2 = ae.run_eval(ae.scripted_bot(1)), ae.run_eval(ae.scripted_bot(2))
print("v1", v1, "\nv2", v2)                        # case id: 1 = pass
print("before, after, regressions, ship?", ae.gate(v1, v2))
print("you vs judge, pass/fail counts:", ae.confusion(ae.HUMAN, ae.JUDGE))
for name, judge in [("judge", ae.JUDGE), ("always pass", ae.ALWAYS_PASS)]:
    k = ae.cohens_kappa(ae.HUMAN, judge)
    print(name, "agreement", ae.percent_agreement(ae.HUMAN, judge), "kappa", round(k, 3))
# Change: set the judge's last label to 1. Predict agreement and kappa.
```

## Break it
- Ship on the average alone: v2 scores higher. Predict what a user asking "Do you sell gift cards?" now sees, and which doc it cites.

## Exercises
### cohens-kappa
Write `cohens_kappa(a, b)` for two equal-length lists of 0/1 labels. Agreement is the share of positions where they match; chance is (share of 1s in `a` × share in `b`) + (share of 0s in `a` × share in `b`). Return (agreement − chance) ÷ (1 − chance), or 1.0 when chance is 1.

```python
def cohens_kappa(a, b):
    ...
```
```python solution
def cohens_kappa(a, b):
    n = len(a)
    agree = sum(x == y for x, y in zip(a, b)) / n
    pa, pb = sum(a) / n, sum(b) / n
    chance = pa * pb + (1 - pa) * (1 - pb)
    return 1.0 if chance == 1 else (agree - chance) / (1 - chance)
```
```python test
you = [1, 1, 1, 1, 1, 1, 1, 1, 0, 0]
judge = [1, 1, 1, 1, 1, 1, 1, 0, 1, 0]
got = cohens_kappa(you, judge)
assert got is not None, "return a number"
assert abs(got - 0.375) < 1e-12, f"expected 0.375, got {got}"
assert cohens_kappa(you, [1] * 10) == 0, "always pass: no better than chance"
assert cohens_kappa(you, you) == 1.0
assert cohens_kappa(you, [1 - x for x in you]) < 0, "always disagreeing is worse than chance"
assert cohens_kappa([1, 1, 1], [1, 1, 1]) == 1.0, "everything passes for both: no division by zero"
```
