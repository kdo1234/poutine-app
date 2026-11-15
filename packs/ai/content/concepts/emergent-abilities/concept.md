+++
slug = "emergent-abilities"
tier = "core"
review = "draft"
code = ["emergent-abilities"]

why = "\"This skill only appears in huge models\" drives what gets built; check whether the score or the skill jumped."
key_points = ["Some tasks score near zero, then rise sharply with scale", "All-or-nothing scoring turns smooth per-token gains into a jump", "Score per token too, before calling a jump real"]

[pretest]
question = "Each of 10 answer tokens is right 90% of the time. About how often is the whole answer exactly right?"
answer = "About 35%: 0.9 multiplied by itself 10 times."

[mistake]
wrong = "A sudden jump in a benchmark score means the model suddenly gained a new skill."
right = "Maybe. An all-or-nothing score can jump while per-token accuracy climbs smoothly; score per token before deciding."

[paper]
title = "Emergent Abilities of Large Language Models"
authors = ["Jason Wei", "Yi Tay", "Rishi Bommasani", "Colin Raffel", "Barret Zoph", "Sebastian Borgeaud", "Dani Yogatama", "Maarten Bosma", "Denny Zhou", "Donald Metzler", "et al."]
venue = "Transactions on Machine Learning Research (TMLR)"
year = 2022
arxiv = "2206.07682"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "model size, 10^x parameters", y = "accuracy" }
[[viz.params.series]]
label = "per token: smooth, +0.1 per 10 times the size"
x = [8, 8.5, 9, 9.5, 10, 10.5, 11, 11.5, 12, 12.5]
y = [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95]
[[viz.params.series]]
label = "exact match on a 10-token answer: the same model, scored all-or-nothing"
x = [8, 8.5, 9, 9.5, 10, 10.5, 11, 11.5, 12, 12.5]
y = [0.001, 0.003, 0.006, 0.013, 0.028, 0.056, 0.107, 0.197, 0.349, 0.599]

[[cards]]
id = "predict-per-token-accuracy-rises"
type = "predict"
front = "Per-token accuracy rises from 0.8 to 0.9. What happens to exact match on a 10-token answer?"
back = "It more than triples: from about 0.11 to about 0.35."

[[cards]]
id = "why-can-exact-match-jump"
type = "why"
front = "Why can exact match jump suddenly while per-token accuracy rises smoothly?"
back = "Every token must be right: p^k stays near 0 until p nears 1."

[[cards]]
id = "code-write-first-passing-ps"
type = "code"
front = "Write `first_passing(ps, k, target)`: the index of the first per-token accuracy whose exact match reaches `target`."
exercise = "first-passing"
back = "Loop with `enumerate(ps)`; return i once `p ** k >= target`, else None."

[[explainers]]
title = "Characterizing Emergent Phenomena in Large Language Models"
by = "Jason Wei and Yi Tay, Google Research"
url = "https://research.google/blog/characterizing-emergent-phenomena-in-large-language-models/"
kind = "article"
note = "The emergence paper's authors plot few-shot tasks that stay flat, then climb, as models grow."

[[explainers]]
title = "AI's Ostensible Emergent Abilities Are a Mirage"
by = "Stanford HAI"
url = "https://hai.stanford.edu/news/ais-ostensible-emergent-abilities-are-mirage"
kind = "article"
note = "The mirage paper's argument in plain words: change the metric and the jumps smooth out."
+++

## In one sentence
An emergent ability is a skill near zero in smaller models that appears in larger ones; sometimes the jump comes from the scoring rule.

## Picture it
A 10-digit lock: guessing each digit better still opens nothing, until suddenly it opens often. Breaks down where: a lock is all-or-nothing by design; a model might truly gain some skills abruptly.

## How it works
Wei et al. (2022) plotted many few-shot prompted tasks, such as arithmetic, against model scale: near-random scores, then a sharp rise. Schaeffer, Miranda and Koyejo (2023) asked whether the metric made the jump. If each answer token is right with chance p, independently, exact match on a k-token answer needs all k:

$$\text{exact match} = p^k$$

In words: multiply p by itself k times. As p climbs smoothly, p¹⁰ hugs zero, then shoots up. Scored with partial credit, many jumps become smooth. Not all: the critique shows a jump can be a mirage, not that every jump is.

## Worked example
A made-up model family: per-token accuracy 0.5 at 100 million parameters, 0.1 more for each 10 times the size.
Exact match on a 10-token answer: 0.5¹⁰ ≈ 0.001, 0.6¹⁰ ≈ 0.006, 0.7¹⁰ ≈ 0.028, 0.8¹⁰ ≈ 0.107, 0.9¹⁰ ≈ 0.349.
Per token, each step adds 0.1. Exact match adds about 0.005, then 0.022, 0.079, and 0.24: it looks like a sudden jump.
Exact match of 50% needs each token right 0.5^(1/10) ≈ 0.933 of the time.

```python check
import big_ideas as bi
table = bi.emergence_table()
assert [n for n, _, _ in table] == [1e8, 1e9, 1e10, 1e11, 1e12]
assert [round(p, 2) for _, p, _ in table] == [0.5, 0.6, 0.7, 0.8, 0.9]
assert [round(em, 3) for _, _, em in table] == [0.001, 0.006, 0.028, 0.107, 0.349]
ems = [em for _, _, em in table]
assert [round(b - a, 3) for a, b in zip(ems, ems[1:])][:3] == [0.005, 0.022, 0.079] and round(ems[4] - ems[3], 2) == 0.24
assert round(bi.per_token_needed(0.5, 10), 3) == 0.933 and abs(bi.exact_match(bi.per_token_needed(0.5, 10), 10) - 0.5) < 1e-12
assert [round(bi.exact_match(bi.per_token_accuracy(10 ** (8 + i / 2)), 10), 3) for i in range(10)] == [0.001, 0.003, 0.006, 0.013, 0.028, 0.056, 0.107, 0.197, 0.349, 0.599]
```

## The name
- **emergent**: from physics and biology, a whole doing what its parts don't; here, just "appears with scale".
- **mirage**: the jump is in the ruler, not in the skill.

## Try it
```python
import big_ideas as bi
k = 10                                          # answer length in tokens
for n in [1e8, 1e9, 1e10, 1e11, 1e12]:
    p = bi.per_token_accuracy(n)
    print(f"{n:.0e} parameters: per token {p:.2f}, exact match {bi.exact_match(p, k):.3f}")
print("per-token accuracy needed for 50% exact match:", round(bi.per_token_needed(0.5, k), 3))
# Change: k to 1, then 30. Predict which one looks most like a sudden jump.
```

## Break it
- Set `k = 1`: predict whether exact match still looks like it switches on.

## Exercises
### first-passing
Write `first_passing(ps, k, target)`: `ps` lists per-token accuracies for growing model sizes. Return the index of the first one whose exact match on a `k`-token answer, `p ** k`, is at least `target`, or `None` if none reach it.

```python
def first_passing(ps, k, target):
    ...
```
```python solution
def first_passing(ps, k, target):
    for i, p in enumerate(ps):
        if p ** k >= target:
            return i
    return None
```
```python test
ps = [0.5, 0.6, 0.7, 0.8, 0.9, 0.95]
assert first_passing(ps, 10, 0.3) == 4, "0.9 ** 10 = 0.349 is the first above 0.3"
assert first_passing(ps, 1, 0.3) == 0, "one token: exact match is just p"
assert first_passing(ps, 10, 0.5) == 5, "0.95 ** 10 = 0.599"
assert first_passing(ps, 30, 0.5) is None, "30 tokens: even 0.95 gives only 0.21"
assert first_passing([], 10, 0.1) is None
```
