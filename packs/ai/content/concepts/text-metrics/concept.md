+++
slug = "text-metrics"
tier = "core"
review = "draft"
code = ["text-metrics"]

why = "Word-overlap scores are cheap and repeatable, but for open-ended answers they reward the wrong things."
key_points = ["BLEU: share of the answer's word runs found in a reference (precision)", "ROUGE: share of the reference's word runs the answer recovered (recall)", "Right paraphrases score low; wrong answers reusing words score high"]

[pretest]
question = "Reference: \"the cat sat on the mat\". Which shares more words: \"a kitten rested on the mat\" or \"the mat sat on the cat\"?"
answer = "The wrong one, \"the mat sat on the cat\": it reuses every word."

[mistake]
wrong = "A high BLEU or ROUGE score means the answer is correct."
right = "They only count shared words. Reorder the reference's words into nonsense and they still score high."

[paper]
title = "Bleu: a Method for Automatic Evaluation of Machine Translation"
authors = ["Kishore Papineni", "Salim Roukos", "Todd Ward", "Wei-Jing Zhu"]
venue = "ACL 2002 (40th Annual Meeting of the Association for Computational Linguistics)"
year = 2002
arxiv = ""
doi = "10.3115/1073083.1073135"
url = "https://aclanthology.org/P02-1040/"

[viz]
primitive = "matrix"
[viz.params]
showValues = true
data = [[0.45, 0.5, 0.4, 1], [0.89, 1.0, 0.8, 0], [0.14, 0.33, 0.2, 1]]
rowLabels = ["a kitten rested on the mat", "the mat sat on the cat", "the cat"]
colLabels = ["BLEU-2", "ROUGE-1", "ROUGE-2", "right? (1 = yes)"]
caption = "Three answers to \"Where did the cat sit?\", scored against \"the cat sat on the mat\". The wrong answer wins every metric."

[[cards]]
id = "predict-wrong-answer-uses-exactly"
type = "predict"
front = "A wrong answer uses exactly the reference's words, in a different order. What is its ROUGE-1?"
back = "1.0: ROUGE-1 checks which words appear, not their order."

[[cards]]
id = "name-bleu-s-brevity-penalty"
type = "name"
front = "What does BLEU's brevity penalty stop?"
back = "A very short answer scoring perfect precision by saying almost nothing."

[[cards]]
id = "code-write-rouge-1-candidate"
type = "code"
front = "Write `rouge_1(candidate, reference)`: the share of the reference's words the candidate also has, each counted at most as often as it appears."
exercise = "rouge-1"
back = "`sum(min(ref.count(w), cand.count(w)) for w in set(ref)) / len(ref)`, or 0.0 for an empty reference."

[[explainers]]
title = "BLEU (metric card)"
by = "Hugging Face Evaluate"
url = "https://huggingface.co/spaces/evaluate-metric/bleu"
kind = "docs"
note = "Clipped precision and brevity penalty explained, with a box to score your own sentences."

[[explainers]]
title = "ROUGE (metric card)"
by = "Hugging Face Evaluate"
url = "https://huggingface.co/spaces/evaluate-metric/rouge"
kind = "docs"
note = "ROUGE-1, ROUGE-2 and ROUGE-L side by side, with limitations spelled out."
+++

## In one sentence
BLEU and ROUGE score an answer by the word runs it shares with a human-written reference answer.

## Picture it
Marking an essay by highlighting phrases shared with the model answer. Breaks down where: "the mat sat on the cat" lights up fully, yet is wrong.

## How it works
An n-gram is a run of n words. BLEU (Bilingual Evaluation Understudy, Papineni et al. 2002), for machine translation: the share of the answer's 1- and 2-word runs found in a reference, its precision. Clipping counts a repeated word only as often as the reference does. BLEU takes the geometric mean of the shares (multiply, then root), times a brevity penalty against very short answers.

ROUGE (Recall-Oriented Understudy for Gisting Evaluation, Lin 2004), for summaries, flips it: the share of the reference's runs recovered, its recall.

Both work when good answers look alike. Open-ended answers don't, so chat evals moved to model judges.

## Worked example
Reference "the cat sat on the mat". Right, reworded: "a kitten rested on the mat" matches 3 of 6 words (0.5) and 2 of 5 word pairs (0.4).
BLEU-2 = √(0.5 × 0.4) = 0.45. ROUGE-1 = 3 ÷ 6 = 0.5.
Wrong: "the mat sat on the cat" matches 6 of 6 words and 4 of 5 pairs. BLEU-2 = √0.8 = 0.89, ROUGE-1 = 1.0.
Right but short: "the cat" matches all its words and pairs, but the brevity penalty e^(1 − 6 ÷ 2) = e^−2 = 0.14 sinks it.
Clipping: "the the the the the the the" against "the cat is on the mat" scores 2 ÷ 7, not 7 ÷ 7.
```python check
import math
import grading as gr
ref = gr.toy_reference()
assert gr.clipped_precision("a kitten rested on the mat", [ref], 1) == 0.5 and gr.clipped_precision("a kitten rested on the mat", [ref], 2) == 0.4
assert round(gr.bleu("a kitten rested on the mat", [ref]), 2) == 0.45 and gr.rouge_n("a kitten rested on the mat", ref, 1) == 0.5
assert gr.clipped_precision("the mat sat on the cat", [ref], 1) == 1.0 and gr.clipped_precision("the mat sat on the cat", [ref], 2) == 0.8
assert round(gr.bleu("the mat sat on the cat", [ref]), 2) == 0.89 and gr.rouge_n("the mat sat on the cat", ref, 1) == 1.0
assert gr.clipped_precision("the cat", [ref], 1) == 1.0 and gr.clipped_precision("the cat", [ref], 2) == 1.0
assert abs(gr.brevity_penalty(2, 6) - math.exp(-2)) < 1e-12 and round(gr.bleu("the cat", [ref]), 2) == 0.14
assert gr.clipped_precision("the the the the the the the", ["the cat is on the mat"], 1) == 2 / 7
table = [[round(b, 2), round(r1, 2), round(r2, 2), int(ok)] for _, b, r1, r2, ok in gr.metric_table()]
assert table == [[0.45, 0.5, 0.4, 1], [0.89, 1.0, 0.8, 0], [0.14, 0.33, 0.2, 1]]
```

## The name
- **BLEU**: a stand-in for a human judge; French for "blue".
- **ROUGE**: French for "red", beside BLEU.
- **precision / recall**: how much of what you said matched; how much of what you should say, you said.

## Try it
```python
import grading as gr
ref = gr.toy_reference()                                  # "the cat sat on the mat"
for label, answer, right in gr.toy_candidates():
    print(label, "| BLEU-2", round(gr.bleu(answer, [ref]), 3), "| ROUGE-1", round(gr.rouge_n(answer, ref, 1), 3), "| right?", right)
print("clipped:", gr.clipped_precision("the the the the the the the", ["the cat is on the mat"], 1))
two_refs = [ref, "a kitten rested on a rug"]              # a second reference that words it differently
print("paraphrase, one reference:", round(gr.bleu("a kitten rested on the mat", [ref]), 3))
print("paraphrase, two references:", round(gr.bleu("a kitten rested on the mat", two_refs), 3))
# Change: max_n=1 in bleu (words only, no pairs). Predict which answer gains most.
```

## Break it
- Score "mat mat mat mat mat mat" with ROUGE-1 and with BLEU-2. Predict both before running.

## Exercises

### rouge-1
Write `rouge_1(candidate, reference)`: split both into lower-case words with `.lower().split()`. Return the share of the reference's words that the candidate also has, counting each word at most as often as it appears in the candidate. An empty reference gives `0.0`.

```python
def rouge_1(candidate, reference):
    ...
```
```python solution
def rouge_1(candidate, reference):
    cand, ref = candidate.lower().split(), reference.lower().split()
    if not ref:
        return 0.0
    hits = sum(min(ref.count(w), cand.count(w)) for w in set(ref))   # clipped matches
    return hits / len(ref)
```
```python test
ref = "the cat sat on the mat"
assert rouge_1("a kitten rested on the mat", ref) == 0.5
assert rouge_1("the mat sat on the cat", ref) == 1.0, "order is invisible to ROUGE-1"
assert rouge_1("the the the the", ref) == 2 / 6, "clip: the reference has 'the' twice"
assert rouge_1("The CAT", ref) == 2 / 6, "case must not matter"
assert rouge_1("anything", "") == 0.0, "empty reference"
assert rouge_1("", ref) == 0.0
```
