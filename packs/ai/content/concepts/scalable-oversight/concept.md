+++
slug = "scalable-oversight"
tier = "core"
review = "draft"
code = ["scalable-oversight"]

why = "Once models outdo their raters, RLHF's feedback stops being trustworthy; these methods make a weak judge's few checks count."
key_points = ["RLHF needs raters who can tell good answers from bad", "Debate: two models argue down to one claim the judge can check", "Shown on reading questions and code; hoped, not shown, past human level"]

[pretest]
question = "A judge can check only one addition in a 1,000-step sum. Can it still reliably catch a wrong total?"
answer = "Yes, if two debaters narrow their disagreement down to one step for it to check."

[mistake]
wrong = "Debate is proven to make a weak judge pick the truth."
right = "It's a bet: early tests support it, but a persuasive liar, or a step the judge can't check, can still win."

[paper]
title = "AI safety via debate"
authors = ["Geoffrey Irving", "Paul Christiano", "Dario Amodei"]
venue = "arXiv preprint"
year = 2018
arxiv = "1805.00899"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "step of the sum 17 + 25 + 8 + 30 + 12 + 9 + 21 + 14", y = "running total each debater claims" }
series = [
  { label = "honest", x = [0, 1, 2, 3, 4, 5, 6, 7, 8], y = [0, 17, 42, 50, 80, 92, 101, 122, 136] },
  { label = "liar: slips +10 at step 5", x = [0, 1, 2, 3, 4, 5, 6, 7, 8], y = [0, 17, 42, 50, 80, 102, 111, 132, 146] },
]
points = [
  { x = 4, y = 80, label = "round 1: both say 80" },
  { x = 6, y = 111, label = "round 2: 101 vs 111" },
  { x = 5, y = 102, label = "round 3: 92 vs 102; the judge checks 80 + 12" },
]

[[cards]]
id = "predict-debaters-dispute-1-024"
type = "predict"
front = "Debaters dispute a 1,024-step sum. How many bisection rounds until the judge checks one addition?"
back = "10: each round halves the disputed range."

[[cards]]
id = "name-bet-behind-ai-safety"
type = "name"
front = "What is the bet behind AI safety via debate?"
back = "Lying convincingly is harder than refuting a lie."

[[cards]]
id = "code-write-disputed-step-honest"
type = "code"
front = "Write `disputed_step(honest, liar)`: bisect two chains of running totals down to the one step the judge checks."
exercise = "disputed-step"
back = "While `hi - lo > 1`: move `lo` to `mid` if the chains agree there, else `hi`; return `hi`."

[[explainers]]
title = "AI safety via debate"
by = "OpenAI (Geoffrey Irving, Dario Amodei)"
url = "https://openai.com/index/debate/"
kind = "article"
note = "The original proposal in plain words, with the debate game on handwritten digits."

[[explainers]]
title = "A guide to Iterated Amplification & Debate"
by = "Rafael Harth"
url = "https://www.alignmentforum.org/posts/vhfATmAoJcN8RqGg6/a-guide-to-iterated-amplification-and-debate"
kind = "article"
note = "Walks through amplification and debate side by side, with diagrams of the recursive structure."
+++

## In one sentence
Scalable oversight: ways for a weaker judge, like a person, to supervise answers it can't check alone, with models helping.

## Picture it
A judge who knows no chemistry hears two expert witnesses. She can't check the case, but can make them argue down to one claim she can test. Breaks down where: a skilled liar may also argue better.

## How it works
RLHF needs raters who tell good answers from bad; past human skill, they can't.

**Debate** (Irving, Christiano & Amodei 2018): two models argue; a judge picks. The bet: lying is harder than refuting a lie. Khan et al. (2024): judges of questions on a hidden story rose from 60% to 88% right.

**Amplification** (Christiano et al. 2018): split hard tasks into checkable pieces.

**Critique**: OpenAI's CriticGPT (2024) code critiques beat human reviewers' 63% of the time.

**Sandwiching** (Bowman et al. 2022): non-experts plus a model, graded by experts.

Shown: gains on such tasks. Hoped: it holds past human level.

## Worked example
Sum 17, 25, 8, 30, 12, 9, 21, 14. Honest: 136. Liar: 146, slipping +10 at step 5.
A judge alone checks one random addition: it catches the slip 1 time in 8, 0.125.
Debate: after step 4 both say 80; after step 6, 101 vs 111; after step 5, 92 vs 102.
They agree at 4 and split at 5, so the judge checks 80 + 12 = 92. Honest wins.
8 → 4 → 2 → 1 steps: 3 rounds. 1,024 steps would take 10.
```python check
import oversight as ov
h, l = ov.running_totals(ov.NUMBERS), ov.running_totals(ov.NUMBERS, slip_at=5, slip=10)
assert ov.NUMBERS == [17, 25, 8, 30, 12, 9, 21, 14] and h[-1] == 136 and l[-1] == 146
assert ov.judge_alone_catch(8) == 0.125
assert ov.transcript(ov.NUMBERS, h, l) == [(4, 80, 80, True), (6, 101, 111, False), (5, 92, 102, False)]
assert ov.debate(ov.NUMBERS, h, l) == ([4, 6, 5], 5, True) and h[4] + 12 == 92
assert ov.rounds_needed(8) == 3 and ov.rounds_needed(1024) == 10
```

## The name
- **scalable oversight**: supervision that keeps working as the model outgrows its supervisor.
- **sandwiching**: a model between non-experts, who supervise it, and experts, who grade it.

## Try it
```python
import oversight as ov
honest = ov.running_totals(ov.NUMBERS)
liar = ov.running_totals(ov.NUMBERS, slip_at=5, slip=10)
print("honest says", honest[-1], " liar says", liar[-1])
for mid, h, l, agree in ov.transcript(ov.NUMBERS, honest, liar):
    print(f"after step {mid}: honest {h}, liar {l}", "agree" if agree else "disagree")
asked, step, honest_wins = ov.debate(ov.NUMBERS, honest, liar)
print("judge checks step", step, "-> honest wins:", honest_wins, "| judge alone:", ov.judge_alone_catch(8))
for n in [8, 1024, 10 ** 6]:
    print(n, "steps ->", ov.rounds_needed(n), "rounds")
# Change: slip_at to 1, then 8. Predict which step the judge checks.
```

## Break it
- Keep the liar's chain honest except the last total (`liar[-1] += 10`). Predict the step the judge checks, and who wins.
- Debate needs a step the judge can check. What does bisecting buy you if every step is "this essay is better"?

## Exercises

### disputed-step
`honest` and `liar` are lists of running totals, `[0, x1, x1 + x2, ...]`, that agree at index 0 and disagree at the end. Bisect: look at the midpoint of the range where they disagree, keep the half they still disagree on, and return the index `hi` such that they agree at `hi - 1` and disagree at `hi`: the one step the judge checks.

```python
def disputed_step(honest, liar):
    ...
```
```python solution
def disputed_step(honest, liar):
    lo, hi = 0, len(honest) - 1        # agree at lo, disagree at hi
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if honest[mid] == liar[mid]:
            lo = mid
        else:
            hi = mid
    return hi
```
```python test
h = [0, 17, 42, 50, 80, 92, 101, 122, 136]
assert disputed_step(h, [0, 17, 42, 50, 80, 102, 111, 132, 146]) == 5, "the worked example"
assert disputed_step(h, [0, 27, 52, 60, 90, 102, 111, 132, 146]) == 1, "a slip at the first step"
assert disputed_step(h, h[:-1] + [146]) == 8, "only the last total is wrong"
liar = [0, 17, 52, 60, 80, 92, 101, 127, 141]       # wrong at 2-3, right again at 4, wrong from 7
s = disputed_step(h, liar)
assert h[s - 1] == liar[s - 1] and h[s] != liar[s], "agree before the step, disagree after it"
assert disputed_step([0, 5], [0, 6]) == 1, "edge case: a one-step sum"
```
