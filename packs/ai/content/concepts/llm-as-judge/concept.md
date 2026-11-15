+++
slug = "llm-as-judge"
tier = "core"
review = "draft"
code = ["llm-as-judge"]

why = "Word overlap can't mark open-ended answers and people are slow; a strong model grades fast, with biases to correct."
key_points = ["Grade one answer on a rubric, or pick the better of two", "Biases: order, length, and the judge's own style", "Swap the order; check the judge against human labels first"]

[pretest]
question = "A model judge picks the better of two answers. You swap their order and ask again. Should the verdict change?"
answer = "No; if it does, position swayed the judge, so count a tie."

[mistake]
wrong = "A strong model's grades are as good as a person's, so you can trust them as they come."
right = "Judges favour the first answer, longer answers and their own style; measure agreement with human labels on your task first."

[paper]
title = "Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena"
authors = ["Lianmin Zheng", "Wei-Lin Chiang", "Ying Sheng", "Siyuan Zhuang", "Zhanghao Wu", "Yonghao Zhuang", "Zi Lin", "Zhuohan Li", "Dacheng Li", "Eric P. Xing", "Hao Zhang", "Joseph E. Gonzalez", "Ion Stoica"]
venue = "NeurIPS 2023 Datasets and Benchmarks Track"
year = 2023
arxiv = "2306.05685"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
showValues = true
data = [[1, 1, 1, 1], [1, 0, 0.5, 0], [1, 1, 1, 1], [0, 0, 0, 0]]
rowLabels = ["pair 1 (9 vs 5)", "pair 2 (6 vs 7)", "pair 3 (8 vs 3)", "pair 4 (2 vs 9)"]
colLabels = ["A shown first", "B shown first", "kept after swap", "human"]
caption = "A stand-in judge with a 1.5-point bonus for going first. 1 = A wins, 0 = B wins, 0.5 = tie. Pair 2 flips with the order, so it becomes a tie."

[[cards]]
id = "predict-judge-always-prefers-whichever"
type = "predict"
front = "A judge always prefers whichever answer it sees first. After the swap check, how many verdicts survive?"
back = "None: every verdict flips with the order, so all become ties."

[[cards]]
id = "name-position-bias-model-judge"
type = "name"
front = "What is position bias in a model judge?"
back = "Favouring an answer for where it is shown, not for what it says."

[[cards]]
id = "code-write-consistent-verdict-judge"
type = "code"
front = "Write `consistent_verdict(judge, a, b)`: ask in both orders; return \"A\" or \"B\" if they agree, else \"tie\"."
exercise = "consistent-verdict"
back = "Map `judge(a, b)` and `judge(b, a)` to \"A\"/\"B\"; return the shared verdict, or \"tie\" if they differ."

[[explainers]]
title = "Evaluating the Effectiveness of LLM-Evaluators (aka LLM-as-Judge)"
by = "Eugene Yan"
url = "https://eugeneyan.com/writing/llm-evaluators/"
kind = "article"
note = "Surveys judge set-ups, biases and how well judges agree with people, paper by paper."

[[explainers]]
title = "Using LLM-as-a-Judge For Evaluation: A Complete Guide"
by = "Hamel Husain"
url = "https://hamel.dev/blog/posts/llm-judge/"
kind = "article"
note = "A practitioner's recipe: label by hand first, then build and check a judge against those labels."
+++

## In one sentence
LLM-as-judge: a strong model grades answers, standing in for human graders where word overlap fails.

## Picture it
A senior colleague marking juniors' work: fast, usually right. Breaks down where: this marker favours the paper on top, the longer one, and writing like its own.

## How it works
Zheng et al. (2023) had GPT-4 grade chatbot answers two ways: single-answer (score one answer 1 to 10 against a rubric) and pairwise ("which of two is better?"). Strong judges agreed with human experts over 80% of the time, about as often as experts agreed with each other.

Known biases: position (the first-shown answer wins more), verbosity (longer wins), self-preference (its own answers win). Single-answer has no order to bias; pairwise spots finer differences. For position: ask twice, order swapped; keep only verdicts that survive, else call a tie.

Before trusting a judge, measure its agreement with hand labels. A judge is a reward model you prompt instead of train.

## Worked example
A stand-in judge: true quality, plus 1.5 points for being shown first. People picked A, B, A, B on four pairs.
Asked once: A, A, A, B. Pair 2 (6 vs 7) goes to whichever is first: 6 + 1.5 ≥ 7. Agreement 3 ÷ 4 = 0.75.
Swapped, pair 2 flips, so it's a tie; the 3 kept verdicts all match: 3 ÷ 3.
Over both orders, the first-shown answer wins 5 of 8 times (0.625), not half.
Add 0.5 points a word: "On the mat." (quality 9, 3 words) gets 10.5; a 12-word wrong answer (quality 5) gets 11 and wins, in both orders.
```python check
import grading as gr
raw, swap, human = gr.judge_report()
assert human == ["A", "B", "A", "B"] and raw == ["A", "A", "A", "B"] and 6 + 1.5 >= 7
assert gr.agreement(raw, human) == (0.75, 4) and swap == ["A", "tie", "A", "B"] and gr.agreement(swap, human) == (1.0, 3)
assert gr.first_shown_win_rate(gr.toy_pairs()) == 0.625 == 5 / 8
short, padded = ("On the mat.", 9), ("Well, after much thought, I really believe it sat on the dog.", 5)
assert gr.judge_score(*short, 0.5) == 10.5 and len(gr.words(padded[0])) == 12 and gr.judge_score(*padded, 0.5) == 11
assert gr.swapped_verdict(short, padded, position_bias=0.0, length_bias=0.5) == "B"
b_first = [gr.biased_judge((b, qb), (a, qa)) for a, qa, b, qb, _ in gr.toy_pairs()]
assert [0 if v == "first" else 1 for v in b_first] == [1, 0, 1, 0]
```

## The name
- **judge**: the grader; here a model.
- **rubric**: the marking scheme: what earns points.
- **position bias**: favouring an answer for where it sits, not what it says.

## Try it
```python
import grading as gr
for bias in [0.0, 1.5, 3.0]:                     # points for being shown first
    raw, swap, human = gr.judge_report(position_bias=bias)
    print("bias", bias, "| once:", raw, gr.agreement(raw, human), "| swapped:", swap, gr.agreement(swap, human))
print("first-shown win rate:", gr.first_shown_win_rate(gr.toy_pairs()))
short, padded = ("On the mat.", 9), ("Well, after much thought, I really believe it sat on the dog.", 5)
for lb in [0.0, 0.5]:                            # points per word
    print("length bias", lb, "->", gr.swapped_verdict(short, padded, position_bias=0.0, length_bias=lb))
# Change: position_bias=5.0. Predict how many verdicts survive the swap.
```

## Break it
- Give the judge `length_bias=0.5` and no position bias. Predict whether the swap check catches the padded answer, and why.

## Exercises

### consistent-verdict
`judge(first, second)` returns `"first"` or `"second"`. Write `consistent_verdict(judge, a, b)`: ask with `a` first, then with `b` first. Return `"A"` or `"B"` if both runs pick the same answer, else `"tie"`.

```python
def consistent_verdict(judge, a, b):
    ...
```
```python solution
def consistent_verdict(judge, a, b):
    ab = "A" if judge(a, b) == "first" else "B"
    ba = "B" if judge(b, a) == "first" else "A"     # b was shown first this time
    return ab if ab == ba else "tie"
```
```python test
fair = lambda x, y: "first" if x >= y else "second"
assert consistent_verdict(fair, 9, 5) == "A"
assert consistent_verdict(fair, 2, 9) == "B"
always_first = lambda x, y: "first"
assert consistent_verdict(always_first, 9, 5) == "tie", "pure position bias: every verdict flips"
always_second = lambda x, y: "second"
assert consistent_verdict(always_second, 2, 9) == "tie"
nudged = lambda x, y: "first" if x + 1.5 >= y else "second"
assert consistent_verdict(nudged, 6, 7) == "tie" and consistent_verdict(nudged, 8, 3) == "A"
```
