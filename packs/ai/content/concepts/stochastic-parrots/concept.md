+++
slug = "stochastic-parrots"
tier = "core"
review = "draft"
code = ["stochastic-parrots"]

why = "Fluent text feels like understanding; this critique asks what it costs to build and whether anyone is behind the words."
key_points = ["Big models cost energy and money; their web data encodes bias", "Fluent text is not proof of meaning; readers supply the coherence", "Othello-GPT formed an internal board from moves alone; debate continues"]

[pretest]
question = "A program writes grammatical sentences it has never seen. Does that show it understands them?"
answer = "Not by itself: a word-pair counter does that too. For big models, it's debated."

[mistake]
wrong = "The stochastic parrots paper is only about whether models understand language."
right = "Much of it is about risks of ever-bigger models: energy and money, huge undocumented biased data, and fluent text mistaken for meaning."

[paper]
title = "On the Dangers of Stochastic Parrots: Can Language Models Be Too Big?"
authors = ["Emily M. Bender", "Timnit Gebru", "Angelina McMillan-Major", "Shmargaret Shmitchell"]
venue = "FAccT '21: ACM Conference on Fairness, Accountability, and Transparency, pp. 610–623"
year = 2021
arxiv = ""
doi = "10.1145/3442188.3445922"
url = ""

[viz]
primitive = "distribution"
[viz.params]
labels = ["cat", "dog", "mat", "rug", "fish"]
probs = [0.375, 0.25, 0.125, 0.125, 0.125]
highlight = 0

[[cards]]
id = "name-calling-language-model-stochastic"
type = "name"
front = "What does calling a language model a \"stochastic parrot\" claim it does?"
back = "Stitches together word forms by probability, with no reference to meaning."

[[cards]]
id = "why-othello-gpt-saw-only"
type = "why"
front = "Othello-GPT saw only lists of moves. Why do some read it as evidence against the parrot view?"
back = "A board could be read from its activations, and editing it changed its moves."

[[cards]]
id = "code-write-bigram-counts-words"
type = "code"
front = "Write `bigram_counts(words)`: for each word, how many times each other word came right after it."
exercise = "bigram-counts"
back = "Loop over `zip(words, words[1:])`; add 1 to `counts[a][b]`, creating inner dicts as needed."

[[explainers]]
title = "Stochastic parrot"
by = "Wikipedia"
url = "https://en.wikipedia.org/wiki/Stochastic_parrot"
kind = "article"
note = "The term's origin in the 2021 paper, its spread, and arguments on both sides since."

[[explainers]]
title = "Large Language Model: world models or surface statistics?"
by = "K. Li, The Gradient"
url = "https://thegradient.pub/othello/"
kind = "article"
note = "The Othello-GPT author explains the probes and the board edits in plain words."
+++

## In one sentence
"Stochastic parrot" is a 2021 critique: a language model stitches together word forms by probability, and fluency can hide that no meaning is behind it.

## Picture it
A parrot that overheard years of kitchen talk says "the kettle's boiling" at a plausible moment, knowing nothing of kettles. Breaks down where: whether big models are like this is exactly what's disputed.

## How it works
Bender, Gebru, McMillan-Major and Shmitchell asked whether ever-bigger language models are worth their risks:
- **Cost:** energy and money, with the climate harm landing hardest on people who benefit least.
- **Data:** web text overrepresents some voices, encodes their biases, and is too big to document.
- **Meaning:** models see only form, "without any reference to meaning"; readers supply the coherence.

The debate: Li et al. (2023) trained a GPT only on Othello move lists. Small add-on classifiers could read the board from its activations, and editing that internal board changed its moves. Whether this carries over to language and meaning is still argued.

## Worked example
A parrot: count which word follows which in 4 sentences, 26 words ("the cat sat on the mat . the dog sat on the rug . …").
After "the": cat 3 times, dog 2, mat, rug and fish once each: 8 in all, so the chance of "cat" is 3/8 = 0.375.
Sampling gives "the cat ate the mat .": all 5 of its word pairs are in the corpus; the sentence isn't.
After "the cat sat on the" and after "the dog chased the", its odds are identical: it only sees "the".

```python check
import framings as fr
words = fr.CORPUS.split(); counts = fr.bigram_counts(words)
assert len(words) == 26 and len(fr.corpus_sentences()) == 4
assert counts["the"] == {"cat": 3, "dog": 2, "mat": 1, "rug": 1, "fish": 1} and sum(counts["the"].values()) == 8
p = fr.next_word_probs(counts, "the"); assert p["cat"] == 3 / 8 == 0.375
assert [p[w] for w in ["cat", "dog", "mat", "rug", "fish"]] == [0.375, 0.25, 0.125, 0.125, 0.125]   # the chart
s = fr.babble(counts, seed=16); assert s == "the cat ate the mat ." and len(s.split()) - 1 == 5
assert fr.all_pairs_seen(s, counts) and s not in fr.corpus_sentences()
assert fr.next_word_probs(counts, "the cat sat on the".split()[-1]) == fr.next_word_probs(counts, "the dog chased the".split()[-1])
```

## The name
- **stochastic**: random, following probabilities.
- **parrot**: repeats sounds it has heard without, the authors argue, meaning anything by them.

## Try it
```python
import framings as fr
counts = fr.bigram_counts(fr.CORPUS.split())
print("after 'the':", fr.next_word_probs(counts, "the"))
seen = fr.corpus_sentences()
for seed in range(6):
    s = fr.babble(counts, seed=seed)
    print(f"{s:42s} new: {s not in seen}, every pair seen: {fr.all_pairs_seen(s, counts)}")
# Change: add " the fish sat on the dog ." to fr.CORPUS. Predict what new sentences appear.
```

## Break it
- Start the parrot at "sat" with `fr.babble(counts, start="sat")`: predict its next two words, and why they never vary.

## Exercises
### bigram-counts
Write `bigram_counts(words)`: return a dict mapping each word to a dict of `{next word: count}`, counting every neighbouring pair in `words`. A word that is never followed by anything (the last word) gets no entry of its own.

```python
def bigram_counts(words):
    ...
```
```python solution
def bigram_counts(words):
    counts = {}
    for a, b in zip(words, words[1:]):
        counts.setdefault(a, {})
        counts[a][b] = counts[a].get(b, 0) + 1
    return counts
```
```python test
c = bigram_counts("the cat sat on the mat".split())
assert c == {"the": {"cat": 1, "mat": 1}, "cat": {"sat": 1}, "sat": {"on": 1}, "on": {"the": 1}}
assert bigram_counts("a a a".split()) == {"a": {"a": 2}}, "a word can follow itself"
assert bigram_counts([]) == {} and bigram_counts(["alone"]) == {}, "no pairs, no counts"
assert bigram_counts("x y x y".split())["x"] == {"y": 2}
```
