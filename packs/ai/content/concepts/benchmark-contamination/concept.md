+++
slug = "benchmark-contamination"
tier = "core"
review = "draft"
code = ["benchmark-contamination"]

why = "A leaked benchmark rewards memory, so a score means little until you know the test was unseen."
key_points = ["Test questions on the web end up in pretraining text", "Find leaks by shared word runs, canary strings, fresh questions", "Only questions written after training are surely unseen"]

[pretest]
question = "A model aces a benchmark but stumbles on newly written questions of the same kind. What might explain it?"
answer = "The benchmark leaked into its training text, and it memorized the answers."

[mistake]
wrong = "Deleting exact copies of the test questions from the training text removes contamination."
right = "Reworded copies, translations and answer keys slip past exact and n-gram checks; only questions written after training are surely unseen."

[paper]
title = "Language Models are Few-Shot Learners"
authors = ["Tom B. Brown", "Benjamin Mann", "Nick Ryder", "Melanie Subbiah", "Jared Kaplan", "Prafulla Dhariwal", "et al."]
venue = "NeurIPS 2020"
year = 2020
arxiv = "2005.14165"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[1, 1, 1, 1, 1, 1], [0, 0, 0, 1, 1, 1], [0, 0, 0, 0, 0, 0]]
rowLabels = ["copied", "reworded", "fresh"]
colLabels = ["run 1", "run 2", "run 3", "run 4", "run 5", "run 6"]
caption = "Each test item's six 3-word runs: 1 = also in the training text. Overlap 1.0, 0.5 and 0."

[[cards]]
id = "predict-test-item-has-6"
type = "predict"
front = "A test item has 6 three-word runs, and 3 appear in the training text. What is its overlap?"
back = "0.5: half of its word runs were already read in training."

[[cards]]
id = "name-canary-string"
type = "name"
front = "What is a canary string?"
back = "A fixed sentence planted in benchmark files so crawlers can find and drop them."

[[cards]]
id = "code-write-ngram-overlap-test"
type = "code"
front = "Write `ngram_overlap(test_item, training_text, n)`: the share of the item's n-grams found in the training text."
exercise = "ngram-overlap"
back = "Build both n-gram sets; return `len(test & train) / len(test)`, or 0.0 if the item has none."

[[explainers]]
title = "LiveCodeBench: Holistic and Contamination Free Evaluation of Large Language Models for Code"
by = "LiveCodeBench (Naman Jain et al.)"
url = "https://livecodebench.github.io/"
kind = "interactive"
note = "A leaderboard with a date slider: watch scores fall on problems published after a model's cut-off."

[[explainers]]
title = "Benchmark Data Contamination of Large Language Models: A Survey"
by = "Cheng Xu, Shuhao Guan, Derek Greene, M-Tahar Kechadi"
url = "https://arxiv.org/abs/2406.04244"
kind = "article"
note = "Surveys how leaks happen and every detection method: n-grams, perplexity, canaries, fresh benchmarks."
+++

## In one sentence
Benchmark contamination: test questions leak into the training text, so the score measures memory, not skill.

## Picture it
A student finds last year's exam online, and this year's paper is the same. Breaks down where: nobody cheated on purpose; the questions sat on public web pages the crawler scraped.

## How it works
Benchmarks get published; pretraining scrapes the web. Ways to catch a leak:

1. Shared word runs (n-grams, the shingles of data curation). GPT-3 marked a test item dirty if any 13-word run also appeared in its training text, then compared scores on dirty and clean items.
2. Canary strings. BIG-bench (Beyond the Imitation Game) files carry one fixed sentence: filter out any page containing it; a model that can recite it has read them.
3. Fresh questions. LiveCodeBench dates every problem; some models scored far lower on problems published after their training cut-off.

Rewording slips past n-gram checks, so the safest test is written after training.

## Worked example
Training text: "… finish the sentence the cat sat on the mat …".
"Finish the sentence: the cat sat on the" has 6 three-word runs (3-grams); all 6 are in the training text: overlap 6 ÷ 6 = 1.0, dirty.
Reworded, "Complete this line: the cat sat on the": only "the cat sat", "cat sat on", "sat on the" match, 3 ÷ 6 = 0.5.
"Where did the big dog sleep last night?": 0 of 6, clean.
Old questions 8 of 10 right, new ones 5 of 10: a 30-point drop hints at memory.
```python check
import measuring as ms
train = ms.toy_training_text()
(_, copied), (_, reworded), (_, fresh) = ms.toy_test_items()
assert len(ms.ngrams(copied, 3)) == 6 and ms.ngram_overlap(copied, train) == 1.0
assert [r for r, s in ms.seen_runs(reworded, train) if s] == ["the cat sat", "cat sat on", "sat on the"]
assert len(ms.ngrams(reworded, 3)) == 6 and ms.ngram_overlap(reworded, train) == 0.5
assert len(ms.ngrams(fresh, 3)) == 6 and ms.ngram_overlap(fresh, train) == 0.0
assert [[s for _, s in ms.seen_runs(item, train)] for _, item in ms.toy_test_items()] == [[1] * 6, [0, 0, 0, 1, 1, 1], [0] * 6]
old, new, gap = ms.score_gap([1] * 8 + [0] * 2, [1] * 5 + [0] * 5)
assert old == 0.8 and new == 0.5 and round(gap, 2) == 0.3
```

## The name
- **contamination**: the test "dirties" the training data. Items are "dirty" or "clean".
- **n-gram**: a run of n words (or tokens).
- **canary**: after the canaries miners carried to warn of gas.

## Try it
```python
import measuring as ms
train = ms.toy_training_text()
for label, item in ms.toy_test_items():
    print(label, [round(ms.ngram_overlap(item, train, n), 2) for n in (2, 3, 5)], "13-gram dirty:", ms.is_dirty(item, train))
print(ms.seen_runs("Complete this line: the cat sat on the", train))   # above: all 3 items are too short for a 13-gram
crawl = ms.toy_crawl()
print(len(crawl), "pages ->", len(ms.drop_canaries(crawl)), "after the canary filter")
print("old vs new questions:", ms.score_gap([1] * 8 + [0] * 2, [1] * 5 + [0] * 5))
# Change: add 7 to (2, 3, 5). Predict which items still share a run with training.
```

## Break it
- Run the canary filter, then check `ngram_overlap` on the pages it kept. Predict whether the leaked quiz survives, and why.

## Exercises

### ngram-overlap
Write `ngram_overlap(test_item, training_text, n)`: split both texts into lower-case words with `.lower().split()`, take every run of `n` words, and return the share of the test item's runs that also appear in the training text. An item shorter than `n` words gives `0.0`.

```python
def ngram_overlap(test_item, training_text, n):
    ...
```
```python solution
def ngram_overlap(test_item, training_text, n):
    def grams(text):
        w = text.lower().split()
        return {tuple(w[i:i + n]) for i in range(len(w) - n + 1)}
    test = grams(test_item)
    if not test:
        return 0.0
    return len(test & grams(training_text)) / len(test)
```
```python test
train = "a quiz finish the sentence the cat sat on the mat"
assert ngram_overlap("finish the sentence the cat sat on the", train, 3) == 1.0
assert ngram_overlap("complete this line the cat sat on the", train, 3) == 0.5
assert ngram_overlap("where did the big dog sleep last night", train, 3) == 0.0
assert ngram_overlap("The Cat Sat", train, 3) == 1.0, "case must not matter"
assert ngram_overlap("the cat", train, 3) == 0.0, "shorter than n: nothing to match"
assert ngram_overlap("the the the the", "the the", 2) == 1.0, "count each distinct run once"
```
