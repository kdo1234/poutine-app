+++
slug = "decision-models"
tier = "core"
review = "checked"
code = ["decision-models"]

# No Jev paper exists: TypeSafe AI, "Introducing System One models and Jev" (blog, 15 September 2026)
# describes the product; its architecture and weights are unpublished. The paper chip is the scoring-rule
# theory its training reward relies on. Every Jev-specific claim on this page is attributed to TypeSafe.
why = "Software often needs a quick, honest \"yes, 73%\", not a paragraph; decision models answer typed questions directly."
key_points = ["State plus typed questions in; probabilities for every answer out", "All questions answered in one parallel pass, no text generated", "The reward scores each probability against the real outcome"]

[pretest]
question = "A model can only answer yes or no, with a probability. Can it still be wrong?"
answer = "Yes: the type is always valid, but the answer can be wrong."

[mistake]
wrong = "\"0% hallucination\" means a decision model's answers are always right."
right = "It means every answer has the right type, a probability or a listed option; that option can still be wrong."

[paper]
title = "Strictly Proper Scoring Rules, Prediction, and Estimation"
authors = ["Tilmann Gneiting", "Adrian E. Raftery"]
venue = "Journal of the American Statistical Association 102(477)"
year = 2007
arxiv = ""
doi = "10.1198/016214506000001437"
url = ""

[viz]
primitive = "line"
[viz.params]
xRange = [0.05, 0.95]
[[viz.params.series]]
label = "log-score reward, averaged, when \"yes\" really happens 70% of the time"
x = [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95]
y = [-2.112, -1.643, -1.377, -1.194, -1.057, -0.950, -0.864, -0.795, -0.738, -0.693, -0.658, -0.632, -0.616, -0.611, -0.617, -0.639, -0.683, -0.765, -0.935]
[[viz.params.series]]
label = "right-or-wrong reward: the same 0.7 for any report above 0.5"
x = [0.05, 0.5, 0.5, 0.95]
y = [0.3, 0.3, 0.7, 0.7]
[[viz.params.series]]
label = "honest report 0.7: the log score's peak"
x = [0.7, 0.7]
y = [-2.112, -0.611]

[[cards]]
id = "why-reward-probability-proper-scoring"
type = "why"
front = "Why reward a probability with a proper scoring rule rather than right-or-wrong?"
back = "A proper rule pays most, on average, for honest odds; right-or-wrong rewards bluffing."

[[cards]]
id = "predict-yes-really-happens-70"
type = "predict"
front = "\"Yes\" really happens 70% of the time. Which report earns the highest average log-score reward?"
back = "0.7: exactly the true chance."

[[cards]]
id = "name-jev-called-system-model"
type = "name"
front = "Jev is called a \"System One\" model. What does System One mean?"
back = "Kahneman's fast, intuitive judgment, versus slow step-by-step System Two, like reasoning models."

[[explainers]]
title = "Introducing System One Models & Jev"
by = "TypeSafe AI"
url = "https://typesafe.ai/blog/introducing-system-one-models-and-jev"
kind = "article"
note = "Official announcement: typed decisions instead of text, RLCD training, claimed 70-500 ms responses."

[[explainers]]
title = "How good are your beliefs? Part 1: Scoring Rules"
by = "Sebastian Nowozin"
url = "https://www.nowozin.net/sebastian/blog/how-good-are-your-beliefs-part-1-scoring-rules.html"
kind = "article"
note = "Plots expected score against reported probability, showing why log and Brier scores reward honesty."
+++

## In one sentence
A decision model reads a state and typed questions, and returns probabilities for every answer in one pass, no text.

## Picture it
A referee's instant call from a fixed list, not a written ruling. Breaks down where: a referee can explain a call; the model gives only numbers, so test it for bias.

## How it works
In September 2026 TypeSafe AI announced Jev, its first "System One model". You send a state (text or data) and typed questions: yes/no, pick one, or a score in a range. TypeSafe says Jev answers them all in one parallel pass.

TypeSafe calls its training Reinforcement Learning for Calibrated Decisions (RLCD): the reward scores each probability against the real outcome with a proper scoring rule such as log loss, not human preference as in RLHF. A proper rule pays most, on average, for honest odds.

TypeSafe claims 40–200 times frontier chat models' speed. Its design is unpublished; our code is only a toy.

## Worked example
The toy head from the classification-head page, h = [2, 1], answers three questions at once: animal? 0.73; where? mat 0.66; calm (0 to 10)? 5.
Log-score reward for "yes, 0.8": log 0.8 = −0.22 if yes happened, log 0.2 = −1.61 if not.
Truth: yes 70% of the time. Report 0.7: 0.7 × log 0.7 + 0.3 × log 0.3 = −0.25 − 0.36 = −0.61 on average.
Report 0.99: 0.7 × log 0.99 + 0.3 × log 0.01 = −0.01 − 1.38 = −1.39, worse.
A right-or-wrong reward (1 if the side you leaned to happened) pays 0.7 on average for both: no reason to be honest.

```python check
import math
import decisions as dm
out = dm.decide(dm.example_state(), dm.example_questions())
assert round(out["animal mentioned?"], 2) == 0.73 and round(out["where is the cat?"]["mat"], 2) == 0.66 and round(out["how calm, 0-10?"], 2) == 5.0
assert round(math.log(0.8), 2) == -0.22 and round(math.log(0.2), 2) == -1.61
assert round(0.7 * math.log(0.7), 2) == -0.25 and round(0.3 * math.log(0.3), 2) == -0.36 and round(dm.expected_reward(0.7, 0.7), 2) == -0.61
assert round(0.7 * math.log(0.99), 2) == -0.01 and round(0.3 * math.log(0.01), 2) == -1.38 and round(dm.expected_reward(0.99, 0.7), 2) == -1.39
assert dm.expected_reward(0.7, 0.7, dm.right_or_wrong_reward) == dm.expected_reward(0.99, 0.7, dm.right_or_wrong_reward) == 0.7
```

## The name
- **System One**: Kahneman's fast, intuitive thinking; reasoning models do slow System Two.
- **"0% hallucination"**: TypeSafe's claim that answers always fit their type, not that they're right.

## Try it
```python
import decisions as dm
h = torch.tensor([2.0, 1.0])                    # one state vector
print(dm.decide(h, dm.example_questions()))     # three typed answers, one pass
for report in [0.5, 0.7, 0.9, 0.99]:            # the truth: "yes" 70% of the time
    print(report, round(dm.expected_reward(report, 0.7), 3),
          dm.expected_reward(report, 0.7, dm.right_or_wrong_reward))
print("best report:", dm.best_report(0.7))
# Change: the truth to 0.9 in best_report. Predict the best report.
```

## Break it
- Pass `dm.right_or_wrong_reward` to `best_report(0.7, ...)`: predict what it returns, and why that reward invites bluffing.
- A reviewer found Jev scored "good city?" with no reason given. Describe a test (an eval) that would reveal a bias.
