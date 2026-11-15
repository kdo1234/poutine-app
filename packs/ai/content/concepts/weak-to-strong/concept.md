+++
slug = "weak-to-strong"
tier = "core"
review = "draft"
code = ["weak-to-strong"]

why = "Humans will supervise models smarter than they are; this asks, today, whether a strong student can outgrow a weak teacher."
key_points = ["Fine-tuned on a weak model's labels, a strong model often beats it", "PGR: the share of the weak-to-ceiling gap the student closes", "It fixes errors it can't fit; it copies rule-like ones"]

[pretest]
question = "A small model labels data for a much bigger one. Can the big model end up more accurate than its labels?"
answer = "Yes: it fixes errors it can't fit, but copies errors that look like a rule."

[mistake]
wrong = "A student trained on a teacher's labels can at best match the teacher."
right = "A stronger student can beat it: GPT-4 fine-tuned on GPT-2-level labels scored close to GPT-3.5."

[paper]
title = "Weak-to-Strong Generalization: Eliciting Strong Capabilities With Weak Supervision"
authors = ["Collin Burns", "Pavel Izmailov", "Jan Hendrik Kirchner", "Bowen Baker", "Leo Gao", "Leopold Aschenbrenner", "Yining Chen", "Adrien Ecoffet", "Manas Joglekar", "Jan Leike", "Ilya Sutskever", "Jeff Wu"]
venue = "ICML 2024"
year = 2023
arxiv = "2312.09390"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
rowLabels = ["truth", "weak teacher", "student fitted to the teacher", "student fitted to the truth"]
colLabels = ["0–0.1", "0.1–0.2", "0.2–0.3", "0.3–0.4", "0.4–0.5", "0.5–0.6", "0.6–0.7", "0.7–0.8", "0.8–0.9", "0.9–1"]
data = [
  [0, 0, 0, 0, 0, 1, 1, 1, 1, 1],
  [0, 1, 0, 0, 1, 1, 1, 0, 1, 1],
  [0, 0, 0, 0, 1, 1, 1, 1, 1, 1],
  [0, 0, 0, 0, 0, 1, 1, 1, 1, 1],
]
showValues = true
caption = "Each column is a band of x; 1 = says \"x > 0.5\". One cut can't copy the teacher's bands 0.1 and 0.7, so the student fixes them; it copies band 0.4."

[[cards]]
id = "predict-weak-teacher-scores-0"
type = "predict"
front = "A weak teacher scores 0.60; the student trained on its labels 0.75; on true labels 0.90. What's the PGR?"
back = "0.5: it closed half the gap from 0.60 to 0.90."

[[cards]]
id = "why-auxiliary-confidence-loss-help"
type = "why"
front = "Why does the auxiliary confidence loss help weak-to-strong training?"
back = "It lets the student trust its own confident predictions over wrong weak labels."

[[cards]]
id = "code-write-fit-cut-xs"
type = "code"
front = "Write `fit_cut(xs, labels, cuts)`: the cut `b` (rule \"x > b\") that disagrees with the fewest labels, the lowest on a tie."
exercise = "fit-cut"
back = "`min(cuts, key=lambda b: sum(int(x > b) != y for x, y in zip(xs, labels)))`"

[[explainers]]
title = "Weak-to-strong generalization"
by = "OpenAI"
url = "https://openai.com/index/weak-to-strong-generalization/"
kind = "article"
note = "The paper's own summary: the GPT-2-supervises-GPT-4 setup, PGR, and what the analogy misses."
+++

## In one sentence
Weak-to-strong generalization: a strong model fine-tuned on a weaker model's flawed labels can beat it, a stand-in for people supervising superhuman models.

## Picture it
A gifted pupil learning from a club player's chess notes still outplays the notes: she spots the blunders. Breaks down where: a blunder that looks like a sensible rule, she copies.

## How it works
Burns et al. (2023) fine-tuned big GPT-4-family models on small ones' labels; unlike distillation, the student is stronger.

**Performance gap recovered (PGR)**: the share of the gap between the weak teacher and the student trained on true labels (its ceiling) that the student closes.

On language tasks, plain fine-tuning recovered 20% to over 50%. An **auxiliary confidence loss**, rewarding the student for trusting its own confident predictions, reached about 80%: a GPT-2-level teacher brought GPT-4 near GPT-3.5. Reward modeling: about 10%.

Limits: students copy errors they can imitate, and pretraining already taught them human concepts; superhuman knowledge may be harder to draw out.

## Worked example
Truth: x > 0.5. The weak teacher flips labels in bands 0.1–0.2, 0.4–0.5 and 0.7–0.8: accuracy 0.70.
The student, one cut "x > b", fitted to its labels cuts at 0.4: accuracy 0.90. Fitted to the truth: 0.5, accuracy 1.00.
PGR = (0.90 − 0.70) / (1.00 − 0.70) = 0.20 / 0.30 ≈ 0.67.
One cut can't copy the far bands, so it fixes them; band 0.4–0.5 looks like the rule moved, so it's copied.
Teacher wrong only in 0.4–0.5: 0.90 → 0.90, PGR 0. Only in 0.1–0.2 and 0.7–0.8: 0.80 → 1.00, PGR 1.
```python check
import oversight as ov
assert ov.experiment((1, 4, 7)) == (0.7, 0.4, 0.9, 0.5, 1.0, ov.pgr(0.7, 0.9, 1.0))
assert round(0.9 - 0.7, 2) == 0.2 and round(1.0 - 0.7, 2) == 0.3 and round(ov.pgr(0.7, 0.9, 1.0), 2) == 0.67
w, b, s, _, c, g = ov.experiment((4,))
assert (w, b, s, c, round(g, 6)) == (0.9, 0.4, 0.9, 1.0, 0.0)
w, b, s, _, c, g = ov.experiment((1, 7))
assert (w, b, s, c, round(g, 6)) == (0.8, 0.5, 1.0, 1.0, 1.0)
assert round(ov.pgr(0.6, 0.75, 0.9), 6) == 0.5
```

## The name
- **weak-to-strong**: a weak supervisor, a strong student.
- **performance gap recovered (PGR)**: 0 = no better than the teacher; 1 = as good as true labels.

## Try it
```python
import oversight as ov
for bands in [(1, 4, 7), (1, 7), (4,)]:
    weak, cut, w2s, _, ceiling, gap = ov.experiment(bands)
    print(f"teacher wrong in bands {bands}: teacher {weak:.2f}, student cuts at {cut} -> {w2s:.2f},",
          f"ceiling {ceiling:.2f}, PGR {gap:.2f}")
labels = [ov.weak_label(x) for x in ov.TRAIN_X]
for b in [0.3, 0.4, 0.5, 0.6]:
    print("cut", b, "disagrees with", ov.disagreements(b, ov.TRAIN_X, labels), "of 20 teacher labels")
# Change: bands to (2, 8). Predict the student's cut and the PGR first.
```

## Break it
- Give the student room to copy every label: score `ov.weak_label` itself with `ov.accuracy`. Predict its accuracy and PGR. What did one cut buy?

## Exercises

### fit-cut
The student can only say "x > b" for one cut `b`. Return the cut in `cuts` that disagrees with the fewest of the teacher's `labels` (0 or 1) on the points `xs`; on a tie, the first such cut in `cuts`.

```python
def fit_cut(xs, labels, cuts):
    ...
```
```python solution
def fit_cut(xs, labels, cuts):
    def disagreements(b):
        return sum(int(x > b) != y for x, y in zip(xs, labels))
    return min(cuts, key=disagreements)        # min keeps the first on a tie
```
```python test
import oversight as ov
weak = [ov.weak_label(x) for x in ov.TRAIN_X]
assert fit_cut(ov.TRAIN_X, weak, ov.CUTS) == 0.4, "copies the band next to 0.5, fixes the far ones"
assert fit_cut(ov.TRAIN_X, [ov.truth(x) for x in ov.TRAIN_X], ov.CUTS) == 0.5, "true labels: the ceiling"
assert fit_cut([0.2, 0.8], [0, 1], [0.1, 0.3, 0.5, 0.9]) == 0.3, "a tie keeps the first"
assert fit_cut([0.2, 0.4, 0.6], [1, 0, 1], [0.1, 0.5]) == 0.1, "one label it can't fit"
assert fit_cut([], [], [0.5, 0.7]) == 0.5, "edge case: no labels"
```
