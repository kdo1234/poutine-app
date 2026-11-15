+++
slug = "moravec-paradox"
tier = "core"
review = "draft"
code = ["moravec-paradox"]

why = "What feels hard to you is a poor guide for machines: seeing and grasping took decades longer than chess."
key_points = ["Chess and calculus fell to computers decades early", "Seeing, walking and grasping stayed hard far longer", "Moravec's reason: evolution had a billion years to polish them"]

[pretest]
question = "Which did computers master first: chess, or picking up an unfamiliar object?"
answer = "Chess, in 1997. Handling objects in unfamiliar homes is still mostly research as of 2026."

[mistake]
wrong = "What feels easy to people, like seeing or walking, should be easy to program."
right = "Often the reverse: calculus and chess fell decades before seeing and grasping, which feel effortless only because evolution did the work."

[paper]
title = "Mind Children: The Future of Robot and Human Intelligence"
authors = ["Hans Moravec"]
venue = "Harvard University Press (the paradox is on pp. 15–16)"
year = 1988
arxiv = ""
doi = ""
url = "https://www.hup.harvard.edu/books/9780674576186"

[viz]
primitive = "line"
[viz.params]
axes = { x = "year a computer matched skilled people", y = "1 = hard for people, 0 = easy for a toddler" }
xRange = [1955, 2030]
[[viz.params.points]]
x = 1961
y = 1
label = "freshman calculus (SAINT)"
[[viz.params.points]]
x = 1997
y = 1
label = "world chess champion (Deep Blue)"
[[viz.params.points]]
x = 2015
y = 0
label = "naming objects in photos (ResNet)"
[[viz.params.points]]
x = 2026
y = 0
label = "tidying an unfamiliar home: not yet"

[[cards]]
id = "why-according-moravec-seeing-moving"
type = "why"
front = "Why, according to Moravec, are seeing and moving hard for computers but easy for us?"
back = "Evolution polished them over about a billion years; abstract thought is new."

[[cards]]
id = "predict-fell-computers-first-freshman"
type = "predict"
front = "Which fell to computers first: freshman calculus or naming the object in a photo?"
back = "Calculus, in 1961; photos in 2015, 54 years later."

[[cards]]
id = "code-write-first-solved-milestones"
type = "code"
front = "Write `first_solved(milestones, kind)`: the earliest year a task of that kind was matched, or None."
exercise = "first-solved"
back = "Collect years for that kind, skipping None; return `min(years)` if any, else None."

[[explainers]]
title = "Moravec's paradox"
by = "Wikipedia"
url = "https://en.wikipedia.org/wiki/Moravec%27s_paradox"
kind = "article"
note = "Moravec's own wording, the evolutionary argument, and the similar points by Minsky, Brooks and Pinker."
+++

## In one sentence
Moravec's paradox: skills people find hard, like calculus and chess, came early to computers; skills every toddler has, like seeing and moving, stayed hard.

## Picture it
An iceberg: school maths is the visible tip; seeing, balancing and grasping are the far bigger part underwater. Breaks down where: an iceberg's shape is fixed, but what's hard for computers keeps shifting.

## How it works
Hans Moravec wrote in 1988 that adult-level performance on intelligence tests or checkers is comparatively easy for computers, and a one-year-old's perception and mobility hard. Marvin Minsky and Rodney Brooks made similar points.

His explanation is evolution: perception and movement carry about a billion years of refinement, while abstract thought is "a new trick, perhaps less than 100 thousand years old." It feels hard because we're new at it.

Learning from data with lots of compute later cracked perception: the bitter lesson again. Robots that grasp and tidy in unfamiliar places are improving but, as of 2026, still mostly research.

## Worked example
1961: SAINT solves 84 of 86 freshman-calculus integration problems.
1997: Deep Blue beats world chess champion Garry Kasparov.
2015: ResNet names ImageNet photos with 3.57% top-5 error (the right name missing from its 5 guesses), below the 5.1% a person scored.
Calculus to photos: 2015 − 1961 = 54 years. Chess to photos: 18. Tidying any home: not yet.

```python check
import framings as fr
M = fr.MILESTONES
assert [y for _, _, y in M] == [1961, 1997, 2015, None] and 84 < 86 and 3.57 < 5.1
assert [k for _, k, _ in M] == [fr.HARD_FOR_PEOPLE, fr.HARD_FOR_PEOPLE, fr.EASY_FOR_TODDLERS, fr.EASY_FOR_TODDLERS]
assert fr.years_apart(M, "integrate freshman calculus problems", "name the object in a photo") == 2015 - 1961 == 54
assert fr.years_apart(M, "beat the world chess champion", "name the object in a photo") == 18
assert fr.solved_by(M, 2026) == ["integrate freshman calculus problems", "beat the world chess champion", "name the object in a photo"]
```

## The name
- **paradox**: a surprise, not a contradiction: difficulty runs opposite ways for people and computers.
- **easy**: easy for us because evolution did the work.

## Try it
```python
import framings as fr
for task, who, year in fr.MILESTONES:
    print(f"{task:38s} {who:20s} {year or 'not yet (2026)'}")
for year in [1970, 2000, 2026]:
    print(year, "matched:", len(fr.solved_by(fr.MILESTONES, year)), "of", len(fr.MILESTONES))
gap = fr.years_apart(fr.MILESTONES, "integrate freshman calculus problems", "name the object in a photo")
print("calculus to photos:", gap, "years")
# Change: append ("walk on rough ground", fr.EASY_FOR_TODDLERS, None). Predict the 2026 count.
```

## Exercises
### first-solved
Write `first_solved(milestones, kind)`: `milestones` is a list of `(task, kind, year)`, where `year` is `None` for tasks not matched yet. Return the earliest year among tasks of that `kind`, or `None` if none of them has a year.

```python
def first_solved(milestones, kind):
    ...
```
```python solution
def first_solved(milestones, kind):
    years = [year for _, k, year in milestones if k == kind and year is not None]
    return min(years) if years else None
```
```python test
m = [("calculus", "hard", 1961), ("chess", "hard", 1997), ("photos", "easy", 2015), ("tidy", "easy", None)]
assert first_solved(m, "hard") == 1961
assert first_solved(m, "easy") == 2015, "skip tasks with no year"
assert first_solved([("tidy", "easy", None)], "easy") is None, "nothing matched yet"
assert first_solved(m, "other") is None and first_solved([], "hard") is None
assert first_solved([("b", "hard", 1997), ("a", "hard", 1961)], "hard") == 1961, "earliest, not first listed"
```
