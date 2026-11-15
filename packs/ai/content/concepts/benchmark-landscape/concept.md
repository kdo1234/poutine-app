+++
slug = "benchmark-landscape"
tier = "core"
review = "draft"
code = ["benchmark-landscape"]

why = "Model launches quote a wall of benchmark names; knowing what each tests tells you what the numbers mean."
key_points = ["Knowledge, math, code, puzzles: each has a ladder of harder tests", "Benchmarks climb, saturate near a ceiling, then get replaced", "Flawed answer keys cap scores below 100%"]

[pretest]
question = "Every top model scores about 90% on a benchmark. What can it still tell you about them?"
answer = "Little: it's saturated, so gaps are mostly noise and flawed questions."

[mistake]
wrong = "A model scoring 90% on MMLU has 10% of the world's knowledge left to learn."
right = "MMLU is 57 subjects of four-option questions, and about 6.5% of them are flawed; near 90%, little room is left to measure anything."

[paper]
title = "Humanity's Last Exam"
authors = ["Long Phan", "Alice Gatti", "Ziwen Han", "et al."]
venue = "arXiv preprint"
year = 2025
arxiv = "2501.14249"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "year", y = "score, %" }
[[viz.params.series]]
label = "MMLU: GPT-3, then GPT-4"
x = [2020, 2023]
y = [43.9, 86.4]
[[viz.params.series]]
label = "HumanEval: Codex, then GPT-4"
x = [2021, 2023]
y = [28.8, 67.0]
[[viz.params.series]]
label = "ARC-AGI-1: GPT-4o, then o3 (December 2024)"
x = [2024.4, 2024.97]
y = [5.0, 75.7]
[[viz.params.series]]
label = "MMLU's rough ceiling: 6.49% of questions are flawed"
x = [2020, 2025]
y = [93.51, 93.51]

[[cards]]
id = "predict-about-6-5-mmlu"
type = "predict"
front = "About 6.5% of MMLU's questions are flawed. A model scores 90%. How much room is left?"
back = "About 3.5 points: the practical ceiling is near 93.5%."

[[cards]]
id = "name-makes-gpqa-google-proof"
type = "name"
front = "What makes GPQA \"Google-proof\"?"
back = "Skilled non-experts searching the web for 30+ minutes still score only 34%."

[[cards]]
id = "code-write-first-year-within"
type = "code"
front = "Write `first_year_within(history, ceiling, within)`: the first year whose best score is within `within` points of `ceiling`."
exercise = "first-year-within"
back = "Loop over `(year, best)`; return year once `best >= ceiling - within`, else None."

[[explainers]]
title = "Test scores of AI systems on various capabilities relative to human performance"
by = "Our World in Data (data: Kiela et al. 2023)"
url = "https://ourworldindata.org/grapher/test-scores-ai-capabilities-relative-human-performance"
kind = "interactive"
note = "One chart of the lifecycle: MMLU, GSM8K, HumanEval and older tests each climbing to human level."

[[explainers]]
title = "AI benchmarks & capabilities"
by = "Epoch AI"
url = "https://epoch.ai/benchmarks"
kind = "interactive"
note = "Up-to-date scores on today's hard tests: GPQA Diamond, FrontierMath, SWE-bench Verified, and more."

[[explainers]]
title = "What is ARC-AGI?"
by = "ARC Prize"
url = "https://arcprize.org/arc-agi"
kind = "interactive"
note = "Try the grid puzzles yourself: easy for people, long hard for models."
+++

## In one sentence
The benchmark landscape: a handful of famous public tests, each measuring one kind of skill, each climbing toward a ceiling and then replaced.

## Picture it
School exams from grade school to a PhD qualifier, each retired once the whole class aces it. Breaks down where: the class may have seen old papers (contamination), and some answer keys are wrong.

## How it works
- Knowledge: MMLU (2020, 57 subjects), MMLU-Pro (2024, ten options), then GPQA (Graduate-Level Google-Proof Q&A, 2023): science questions non-experts miss even with the web.
- Math: GSM8K (Grade School Math, 2021), MATH (2021, competition problems), then AIME (American Invitational Mathematics Examination) contests and FrontierMath (2024, unpublished research problems).
- Code: HumanEval (2021, 164 Python functions checked by tests), then SWE-bench (see agent evals).
- Puzzles: ARC-AGI (Abstraction and Reasoning Corpus for Artificial General Intelligence, 2019): grid puzzles people find easy.
- Broadest and hardest: Humanity's Last Exam (HLE, 2025), 2,500 expert questions.

Each goes through release, climb, saturate, replace.

## Worked example
MMLU (2020): GPT-3 scored 43.9%, 18.9 points above guessing's 25%; GPT-4 scored 86.4% (2023).
About 6.49% of MMLU questions are flawed, so roughly 93.5% is a ceiling: GPT-4 had 7.1 points left; 90% leaves 3.5.
HumanEval (2021): GPT-3 0%, Codex 28.8%; GPT-4 67.0% (2023). GSM8K: GPT-4 92.0% (2023).
GPQA (2023): skilled non-experts with the web 34%, GPT-4 39%, PhD experts 65%.
ARC-AGI-1: GPT-4o 5% (2024), o3 75.7% (December 2024): 70.7 points in one year.
HLE (2025): GPT-4o 2.7%, o1 8.0%. FrontierMath (2024): under 2% at release.

```python check
import eval_stats as es
assert [(y, s) for y, _, s in es.scores_for("MMLU")] == [(2020, 43.9), (2023, 86.4)] and round(43.9 - es.MMLU_GUESS, 1) == 18.9
assert es.headroom(86.4) == 7.11 and round(100 - es.MMLU_FLAWED, 1) == 93.5 and es.headroom(90.0) == 3.51
assert [(y, s) for y, _, s in es.scores_for("HumanEval")] == [(2021, 0.0), (2021, 28.8), (2023, 67.0)] and es.scores_for("GSM8K")[0][::2] == (2023, 92.0)
assert [(y, s) for y, _, s in es.scores_for("GPQA")] == [(2023, 34.0), (2023, 39.0), (2023, 65.0)]
arc = [s for _, _, s in es.scores_for("ARC-AGI")]
assert arc == [5.0, 75.7] and round(arc[1] - arc[0], 1) == 70.7
assert [s for _, _, s in es.scores_for("Humanity's Last Exam")] == [2.7, 8.0]
years = {n: y for n, y, _, _ in es.BENCHMARKS}
assert (years["MMLU"], years["HumanEval"], years["GPQA"], years["Humanity's Last Exam"], years["FrontierMath"]) == (2020, 2021, 2023, 2025, 2024)
assert es.FRONTIERMATH_AT_RELEASE == "under 2%" and [y for y, _, _ in es.scores_for("ARC-AGI")] == [2024, 2024]
```

## The name
- **saturated**: soaked full: top models all score near the ceiling, so the test can't separate them.
- **Google-proof**: searching the web doesn't turn up the answer.

## Try it
```python
import eval_stats as es
for name, year, area, tests in es.table():
    print(year, f"{name:22}", f"{area:10}", tests)
for name in ("MMLU", "HumanEval", "ARC-AGI"):
    print(name, es.scores_for(name))
for score in (43.9, 86.4, 90.0, 93.0):
    print(f"MMLU {score}%: {es.headroom(score)} points left before the rough ceiling")
# Change: headroom(90.0, flawed=1.0). Predict when a cleaner test saturates.
```

## Break it
- Run `headroom(95.0)`: predict the sign, and what a score above the ceiling might mean (think contamination).

## Exercises
### first-year-within
Write `first_year_within(history, ceiling, within)`: `history` lists `(year, best score)` pairs in time order. Return the first year whose best score is at least `ceiling - within`, or `None` if it never gets there.

```python
def first_year_within(history, ceiling, within):
    ...
```
```python solution
def first_year_within(history, ceiling, within):
    for year, best in history:
        if best >= ceiling - within:
            return year
    return None
```
```python test
climb = [(2020, 43.9), (2023, 86.4), (2025, 90.5)]
assert first_year_within(climb, 93.5, 5) == 2025, "90.5 is within 5 points of 93.5"
assert first_year_within(climb, 93.5, 10) == 2023, "86.4 is within 10"
assert first_year_within(climb, 93.5, 1) is None, "never within 1 point"
assert first_year_within([(2024, 88.5)], 93.5, 5) == 2024, "exactly at the edge counts"
assert first_year_within([], 93.5, 5) is None
```
