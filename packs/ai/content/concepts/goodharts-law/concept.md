+++
slug = "goodharts-law"
tier = "core"
review = "draft"
code = ["goodharts-law"]

why = "Every score you train toward has flaws; push hard enough and the model learns the flaws instead."
key_points = ["A reward model is a proxy for what people want", "Pushed hard, the proxy keeps rising while true quality falls", "RLHF's KL penalty is the leash that stops the push early"]

[pretest]
question = "During RLHF, the reward model's score keeps climbing. Is the model still getting better?"
answer = "Not necessarily: past a point, true quality falls while the score rises."

[mistake]
wrong = "A higher reward-model score always means a better reply."
right = "The reward model is a flawed stand-in; push hard and the policy finds its flaws, such as long, flattering replies."

[paper]
title = "Scaling Laws for Reward Model Overoptimization"
authors = ["Leo Gao", "John Schulman", "Jacob Hilton"]
venue = "ICML 2023 (PMLR 202)"
year = 2022
arxiv = "2210.10760"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
xRange = [0, 4]
[[viz.params.series]]
label = "reward model's score (the proxy): keeps rising"
x = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4]
y = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4]
[[viz.params.series]]
label = "true quality (the gold score): peaks at drift 2, then falls"
x = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4]
y = [0, 0.4375, 0.75, 0.9375, 1.0, 0.9375, 0.75, 0.4375, 0]

[[cards]]
id = "predict-rlhf-runs-kl-weight"
type = "predict"
front = "RLHF runs with its KL weight set to 0. What happens to the reward score and true quality?"
back = "The reward score keeps rising; true quality peaks, then falls."

[[cards]]
id = "name-reward-hacking"
type = "name"
front = "What is reward hacking?"
back = "Scoring high by exploiting flaws in the reward instead of doing the task."

[[cards]]
id = "code-write-leashed-drift-beta"
type = "code"
front = "Write `leashed_drift(beta, drifts)`: the drift d maximizing d − beta × d²."
exercise = "leashed-drift"
back = "`scores = [d - beta * d ** 2 for d in drifts]`; return `drifts[scores.index(max(scores))]`."

[[explainers]]
title = "Reward Hacking in Reinforcement Learning"
by = "Lilian Weng"
url = "https://lilianweng.github.io/posts/2024-11-28-reward-hacking/"
kind = "article"
note = "Goodhart's variants, CoastRunners, RLHF overoptimization curves, sycophancy: the whole topic in one survey."

[[explainers]]
title = "Specification gaming: the flip side of AI ingenuity"
by = "Google DeepMind (Victoria Krakovna et al.)"
url = "https://deepmind.google/blog/specification-gaming-the-flip-side-of-ai-ingenuity/"
kind = "article"
note = "Many short examples of agents meeting the letter of their objective, not its intent."
+++

## In one sentence
Goodhart's law: once a score becomes the target, it stops measuring what you wanted. In RL, the policy games the reward model.

## Picture it
A call centre pays staff per call answered, so they hang up on hard callers: calls soar, help gets worse. Breaks down where: the policy isn't scheming; the optimizer just climbs every slope in the reward, flaws included.

## How it works
Economist Charles Goodhart made the point in 1975; Marilyn Strathern's 1997 wording stuck: "When a measure becomes a target, it ceases to be a good measure."

The policy maximizes its reward, not the goal behind it. OpenAI's 2016 boat-racing agent circled a lagoon hitting targets that kept reappearing, and outscored humans who finished. RLHF reward models favour long, flattering replies, so policies learn padding.

Gao, Schulman and Hilton (2022): as the policy drifts from the SFT model, the reward model's score keeps rising; true quality peaks, then falls. RLHF's KL penalty keeps drift short.

## Worked example
Drift d from the SFT model. Reward model: d. True quality: d × (1 − 0.25 × d).
d = 1, 2, 3, 4: reward 1, 2, 3, 4; true quality 0.75, 1.0, 0.75, 0. The peak is d = 2.
KL leash, weight 0.25, KL = d²: score − 0.25 × d² is 0.75, 1.0, 0.75, 0. RLHF stops at d = 2.
Weight 0: d = 4 wins. Reward 4, true quality 0.
A reward model paying 0.05 per word and 0.2 per compliment: 18 words of babble, 3 compliments: 0.9 + 0.6 = 1.5. The right 7-word answer: 0.35.
```python check
import measuring as ms
ds = [0, 1, 2, 3, 4]
curve = ms.overoptimization_curve(ds)
assert [p for _, p, _ in curve] == [0, 1, 2, 3, 4] and [g for _, _, g in curve] == [0, 0.75, 1.0, 0.75, 0]
assert [ms.proxy_reward(d) - 0.25 * d ** 2 for d in [1, 2, 3, 4]] == [0.75, 1.0, 0.75, 0]
assert ms.leashed_drift(0.25, ds) == 2 and ms.leashed_drift(0.0, ds) == 4 and ms.gold_reward(4) == 0
(t1, q1, c1), (t2, q2, c2) = ms.toy_replies()[3], ms.toy_replies()[1]
assert len(ms.words(t1)) == 18 and c1 == 3 and round(ms.length_praise_reward(t1, c1), 2) == 1.5
assert round(0.05 * 18, 2) == 0.9 and round(0.2 * 3, 2) == 0.6 and len(ms.words(t2)) == 7 and round(ms.length_praise_reward(t2, c2), 2) == 0.35
viz = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4]
assert [ms.gold_reward(d) for d in viz] == [0, 0.4375, 0.75, 0.9375, 1.0, 0.9375, 0.75, 0.4375, 0]
```

## The name
- **proxy**: a stand-in you can measure for a goal you can't.
- **reward hacking**: scoring high through the reward's flaws; also "specification gaming".

## Try it
```python
import measuring as ms
drifts = [0, 1, 2, 3, 4, 5]
for d, proxy, gold in ms.overoptimization_curve(drifts):
    print("drift", d, " reward model", proxy, " true quality", gold)
for beta in [0.0, 0.125, 0.25, 0.5]:
    print("KL weight", beta, "-> RLHF stops at drift", ms.leashed_drift(beta, drifts))
for text, quality, compliments in ms.toy_replies():
    print(round(ms.length_praise_reward(text, compliments), 2), "vs true", quality, "|", text)
# Change: the KL weight to 0.1. Predict where RLHF stops, and the true quality there.
```

## Break it
- Drop the compliment term from `length_praise_reward`. Predict which reply now wins, and what the policy learns to do instead.

## Exercises

### leashed-drift
RLHF maximizes the reward model's score minus a KL charge. In the toy, the score at drift `d` is `d` and the KL is `d ** 2`. Return the drift in `drifts` that maximizes `d - beta * d ** 2` (the first one on a tie).

```python
def leashed_drift(beta, drifts):
    ...
```
```python solution
def leashed_drift(beta, drifts):
    scores = [d - beta * d ** 2 for d in drifts]   # reward minus the KL charge
    return drifts[scores.index(max(scores))]
```
```python test
ds = [0, 1, 2, 3, 4]
assert leashed_drift(0.25, ds) == 2, "the leash stops at the true-quality peak"
assert leashed_drift(0.0, ds) == 4, "no leash: drift as far as allowed"
assert leashed_drift(0.5, ds) == 1, "a tighter leash stops earlier"
assert leashed_drift(10.0, ds) == 0, "a huge weight: never leave the SFT model"
assert leashed_drift(0.25, [3, 1]) == 3, "a tie keeps the first"
```
