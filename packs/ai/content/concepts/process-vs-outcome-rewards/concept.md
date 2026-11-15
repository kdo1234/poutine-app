+++
slug = "process-vs-outcome-rewards"
tier = "core"
review = "draft"
code = ["process-vs-outcome-rewards"]

why = "Rewarding only right answers also rewards lucky wrong reasoning; grading each step catches it and picks better solutions."
key_points = ["An outcome reward sees only the final answer", "A process reward model scores every step; one bad step sinks it", "Step labels cost far more to collect than answer checks"]

[pretest]
question = "Two solutions reach the right answer, but one has a wrong step. Can a final-answer check tell them apart?"
answer = "No: it sees only the answer. Grading each step can."

[mistake]
wrong = "If the final answer is right, the reasoning behind it must be right too."
right = "Not always: in Uesato et al. 2022, 14% of right answers still had a wrong step; step feedback cut that to 3.4%."

[paper]
title = "Let's Verify Step by Step"
authors = ["Hunter Lightman", "Vineet Kosaraju", "Yura Burda", "Harri Edwards", "Bowen Baker", "Teddy Lee", "Jan Leike", "John Schulman", "Ilya Sutskever", "Karl Cobbe"]
venue = "ICLR 2024"
year = 2023
arxiv = "2305.20050"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[0.9, 0.9, 1.0, 0.81, 1], [0.9, 0.1, 0.9, 0.081, 0], [0.9, 0.1, 0.5, 0.045, 1]]
rowLabels = ["A: 156, right", "B: 146, wrong", "C: 156, by luck"]
colLabels = ["step 1", "step 2", "step 3", "PRM score", "outcome"]
caption = "Three solutions to 12 × 13. The outcome reward ties A and C; the process score ranks C last."

[[cards]]
id = "predict-process-reward-model-gives"
type = "predict"
front = "A process reward model gives a solution's three steps 0.9, 0.1 and 0.9. What is the solution's score?"
back = "0.081: one doubtful step drags the whole product down."

[[cards]]
id = "name-process-reward-model-prm"
type = "name"
front = "What does a process reward model (PRM) score, that an outcome reward doesn't?"
back = "Each reasoning step, not only the final answer."

[[cards]]
id = "code-write-prm-best-solutions"
type = "code"
front = "Write `prm_best(solutions)`: each solution is a list of step probabilities; return the index with the highest product."
exercise = "prm-best"
back = "Multiply each list's probabilities, then return the index of the largest product."

[[explainers]]
title = "Improving mathematical reasoning with process supervision"
by = "OpenAI"
url = "https://openai.com/index/improving-mathematical-reasoning-with-process-supervision/"
kind = "article"
note = "The Let's Verify Step by Step results in plain words, with graded example solutions."

[[explainers]]
title = "RLHF Book — Reward Models: Process Reward Models"
by = "Nathan Lambert (rlhfbook.com)"
url = "https://rlhfbook.com/c/05-reward-models#process-reward-models"
kind = "article"
note = "Places outcome and process reward models side by side, with how each is trained and used."
+++

## In one sentence
An outcome reward grades only the final answer; a process reward model grades every step, so right answers from wrong reasoning stop scoring.

## Picture it
One maths teacher marks only the boxed answer; another marks every line of working. Breaks down where: the line-marker here is a learned model, so it can be wrong, or fooled.

## How it works
An outcome reward checks the final answer: a program, as in GRPO, or an outcome reward model (ORM) trained on right and wrong answers. A lucky answer from bad steps scores full marks.

A process reward model (PRM) learns from people marking each step of a chain of thought right or wrong. It gives each step a chance of being right; the solution's score is their product, so one bad step sinks it.

Best-of-N: sample N solutions, keep the grader's favourite. Lightman et al. (2023), best of 1,860 maths solutions: PRM 78.2% solved, ORM 72.4%. The price: PRM800K, 800,000 human step labels.

## Worked example
12 × 13, each solution starting "= 12 × 10 + 12 × 3". A: "= 120 + 36 = 156". B: "= 120 + 26 = 146". C: "= 120 + 26 = 156", two slips that cancel.
Outcome reward: A 1, B 0, C 1. A and C tie.
PRM steps, A: 0.9, 0.9, 1.0, so 0.9 × 0.9 × 1.0 = 0.81. B: 0.9, 0.1, 0.9 = 0.081. C: 0.9, 0.1, 0.5 = 0.045.
Best-of-3 by PRM picks A; C, right by luck, scores lowest.
```python check
import measuring as ms
sols = ms.toy_solutions()
assert 12 * 13 == 156 and 12 * 10 + 12 * 3 == 156 and 120 + 36 == 156 and 120 + 26 == 146
assert [ms.outcome_reward(ans, 156) for _, _, ans, _ in sols] == [1.0, 0.0, 1.0]
scores = [round(ms.process_score(p), 3) for _, _, _, p in sols]
assert [p for _, _, _, p in sols] == [[0.9, 0.9, 1.0], [0.9, 0.1, 0.9], [0.9, 0.1, 0.5]]
assert scores == [0.81, 0.081, 0.045] and ms.best_of_n(scores) == 0 and min(scores) == scores[2]
assert [s[1][1] for s in sols] == ["= 120 + 36", "= 120 + 26", "= 120 + 26"] and [s[2] for s in sols] == [156, 146, 156]
```

## The name
- **outcome / process**: graded on the result, or on the working.
- **best-of-N**: sample N answers, keep the one a grader scores highest.

## Try it
```python
import measuring as ms
for name, steps, answer, probs in ms.toy_solutions():
    print(name, " | ".join(steps), " outcome", ms.outcome_reward(answer, 156), " PRM", round(ms.process_score(probs), 3))
outcome = [ms.outcome_reward(a, 156) for _, _, a, _ in ms.toy_solutions()]
process = [ms.process_score(p) for _, _, _, p in ms.toy_solutions()]
print("best-of-3 by outcome picks", "ABC"[ms.best_of_n(outcome)], "(a tie with C)")
print("best-of-3 by PRM picks", "ABC"[ms.best_of_n(process)])
print("ten steps at 0.95 each:", round(ms.process_score([0.95] * 10), 3))
# Change: C's step probabilities to [0.9, 0.9, 0.95]. Predict which solution the PRM picks now.
```

## Break it
- Score solutions by the product with 40 careful steps at 0.97 each. Predict whether a sloppy 3-step solution beats it, and why.

## Exercises

### prm-best
Write `prm_best(solutions)`: each solution is a list of a PRM's step probabilities. Score each by the product of its steps and return the index of the best (the first on a tie).

```python
def prm_best(solutions):
    ...
```
```python solution
def prm_best(solutions):
    scores = []
    for steps in solutions:
        score = 1.0
        for p in steps:
            score *= p              # every step must be right
        scores.append(score)
    return scores.index(max(scores))
```
```python test
assert prm_best([[0.9, 0.9, 1.0], [0.9, 0.1, 0.9], [0.9, 0.1, 0.5]]) == 0
assert prm_best([[0.9, 0.1, 0.5], [0.8, 0.8]]) == 1, "one bad step sinks a solution"
assert prm_best([[0.5], [0.5]]) == 0, "a tie keeps the first"
assert prm_best([[0.99] * 40, [0.9, 0.9]]) == 1, "40 good steps (0.67) lose to 2 (0.81): the product favours short solutions"
assert prm_best([[1.0, 1.0], [1.0]]) == 0
```
