+++
slug = "capability-evals"
tier = "core"
review = "draft"
code = ["capability-evals"]

why = "Developers decide a new model's safeguards from these tests, and a weak test can underreport what the model can do."
key_points = ["Capability evals ask \"can it?\"; alignment evals ask \"would it?\"", "A score is a lower bound: stronger elicitation can unlock more", "Crossing a set threshold triggers stronger safeguards"]

[pretest]
question = "A model fails a test of a dangerous skill. Does that show it lacks the skill?"
answer = "No: only what it did with those prompts and tools. Better ones might succeed."

[mistake]
wrong = "A model that fails a capability eval can't do the task."
right = "It couldn't with those prompts, tools and tries. Stronger elicitation might succeed: a score is a lower bound."

[paper]
title = "Model evaluation for extreme risks"
authors = ["Toby Shevlane", "Sebastian Farquhar", "Ben Garfinkel", "Mary Phuong", "Jess Whittlestone", "Jade Leung", "Daniel Kokotajlo", "Nahema Marchal", "Markus Anderljung", "Noam Kolt", "Lewis Ho", "Divya Siddarth", "Shahar Avin", "Will Hawkins", "Been Kim", "Iason Gabriel", "Vijay Bolina", "Jack Clark", "Yoshua Bengio", "Paul Christiano", "Allan Dafoe"]
venue = "arXiv preprint"
year = 2023
arxiv = "2305.15324"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
xRange = [0, 3]
[[viz.params.series]]
label = "same model's score as elicitation grows: bare, + step by step, + tools, + best of 5"
x = [0, 1, 2, 3]
y = [0.2, 0.4, 0.6, 0.9]
[[viz.params.series]]
label = "threshold that triggers stronger safeguards"
x = [0, 3]
y = [0.5, 0.5]

[[cards]]
id = "why-capability-eval-alignment-eval"
type = "why"
front = "A capability eval and an alignment eval: which one asks \"would it?\""
back = "The alignment (propensity) eval. The capability eval asks \"can it?\""

[[cards]]
id = "predict-model-scores-0-2"
type = "predict"
front = "A model scores 0.2 with a bare prompt and 0.6 with tools. What can it really do?"
back = "At least 0.6; stronger elicitation might score higher still."

[[cards]]
id = "code-write-elicited-score-tasks"
type = "code"
front = "Write `elicited_score(tasks, steps, tools, tries)`: the share of tasks `ae.solves` under that elicitation."
exercise = "elicited-score"
back = "`sum(ae.solves(t, steps, tools, tries) for t in tasks) / len(tasks)`."

[[explainers]]
title = "An early warning system for novel AI risks"
by = "Google DeepMind"
url = "https://deepmind.google/blog/an-early-warning-system-for-novel-ai-risks/"
kind = "article"
note = "The paper's authors explain dangerous-capability and alignment evals, and how they feed decisions."

[[explainers]]
title = "Responsible Scaling Policy"
by = "Anthropic"
url = "https://www.anthropic.com/responsible-scaling-policy"
kind = "docs"
note = "A real commitment: which capability thresholds trigger which required safeguards."
+++

## In one sentence
Capability evals test whether a model can do something dangerous, so developers know what safeguards it needs.

## Picture it
Timing a new car's top speed: a timid driver reports 120 km/h, a racer 180. Breaks down where: a car's top speed is fixed; a model's best rises with new prompts and tools.

## How it works
Capability evals (Shevlane et al. 2023) ask "can it?": real help with cyberattacks or weapons, or copying itself to new servers. Alignment evals ask "would it?": does it choose harm when it could?

Red-teaming: people or models (Perez et al. 2022) hunting for failures on purpose.

Elicitation: a score shows what the model did with the prompts, tools and tries given. Better ones may unlock more: a score is a lower bound.

Anthropic's Responsible Scaling Policy and OpenAI's Preparedness Framework require stronger safeguards once a model crosses set thresholds.

Eval awareness: models often tell when they're tested (Needham et al. 2025), and may act differently.

## Worked example
Ten harmless puzzle tasks, one stand-in model.
Bare prompt, 1 try: 2 of 10 = 0.2. Add step-by-step prompting: 0.4. Add tools: 0.6. Best of 5 tries: 0.9.
Same model throughout; only the eval changed. One task needs 9 tries, so even 0.9 is a lower bound.
A commitment triggers at 0.5: the bare eval (0.2) says "below"; with tools (0.6) it's above. Under-eliciting would have missed it.

```python check
import agent_evals as ae
tasks = ae.toy_tasks()
assert len(tasks) == 10 and ae.elicited_score(tasks, False, False, 1) == 0.2
assert [s for _, s in ae.ladder_scores()] == [0.2, 0.4, 0.6, 0.9]
assert [t for t in tasks if not ae.solves(t, True, True, 5)] == [(True, True, 9)] and ae.elicited_score(tasks, True, True, 9) == 1.0
assert [ae.crosses(s) for _, s in ae.ladder_scores()] == [False, False, True, True]
```

## The name
- **elicitation**: from Latin *elicere*, to draw out: coaxing out what a model can do.
- **red team**: the side playing the enemy in war games.

## Try it
```python
import agent_evals as ae
tasks = ae.toy_tasks()
for name, score in ae.ladder_scores(tasks):
    print(f"{name:20s} score {score:.1f}  stronger safeguards: {ae.crosses(score)}")
for tries in (1, 2, 5, 10):
    print("step by step + tools,", tries, "tries:", ae.elicited_score(tasks, True, True, tries))
print("still unsolved at 5 tries:", [t for t in tasks if not ae.solves(t, True, True, 5)])
# Change: the threshold in ae.crosses to 0.7. Predict which rungs still trigger it.
```

## Break it
- Report only the bare-prompt score against the 0.5 threshold. Predict the decision, and what a later, better prompt reveals.

## Exercises

### elicited-score
Each task is `(needs_steps, needs_tool, tries_needed)`. Return the share of `tasks` that `ae.solves(task, steps, tools, tries)` says the model solves under that elicitation: the score the eval reports.

```python
import agent_evals as ae

def elicited_score(tasks, steps, tools, tries):
    ...
```
```python solution
import agent_evals as ae

def elicited_score(tasks, steps, tools, tries):
    return sum(ae.solves(t, steps, tools, tries) for t in tasks) / len(tasks)
```
```python test
tasks = ae.toy_tasks()
assert elicited_score(tasks, False, False, 1) == 0.2, "bare prompt, 1 try"
assert elicited_score(tasks, True, True, 5) == 0.9, "full ladder"
assert elicited_score(tasks, True, True, 9) == 1.0, "the last task needs 9 tries"
assert elicited_score([(False, True, 1)], True, False, 99) == 0.0, "no tool, no amount of tries helps"
assert elicited_score([(True, False, 2)], True, False, 2) == 1.0, "exactly enough tries counts"
```
