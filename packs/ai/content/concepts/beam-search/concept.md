+++
slug = "beam-search"
tier = "core"
review = "checked"
code = ["beam-search"]

# Beam search itself is older: Lowerre 1976, the Harpy speech-recognition system (CMU PhD thesis).
why = "Picking the top token every step can miss a likelier sentence; keeping a few drafts can find it."
key_points = ["Keep the k likeliest drafts, not just one", "A draft's score is its tokens' log-probabilities added up", "Chat models mostly sample: the likeliest text is often bland"]

[pretest]
question = "Greedy picks mat at 0.66. Could a draft starting with rug at 0.24 still be likelier overall?"
answer = "Yes, if the words after rug are much surer than after mat."

[mistake]
wrong = "Beam search always finds the single most likely sentence."
right = "It keeps only k drafts, so the best can be dropped early; and the likeliest sentence is often dull."

[paper]
title = "Sequence to Sequence Learning with Neural Networks"
authors = ["Ilya Sutskever", "Oriol Vinyals", "Quoc V. Le"]
venue = "NeurIPS 2014 (then called NIPS)"
year = 2014
arxiv = "1409.3215"
doi = ""
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [
  { id = "p", label = "…sat on the" },
  { id = "mat", label = "mat 0.66 ✓" },
  { id = "rug", label = "rug 0.24 ✓" },
  { id = "moon", label = "moon 0.10 ✗" },
  { id = "matdot", label = "mat . 0.20 ✓" },
  { id = "matand", label = "mat and 0.17 ✗" },
  { id = "rugdot", label = "rug . 0.22 ✓" },
]
edges = [
  { from = "p", to = "mat" }, { from = "p", to = "rug" }, { from = "p", to = "moon" },
  { from = "mat", to = "matdot", op = "× 0.30" }, { from = "mat", to = "matand", op = "× 0.26" },
  { from = "rug", to = "rugdot", op = "× 0.90" },
]

[[cards]]
id = "predict-greedy-takes-mat-0"
type = "predict"
front = "Greedy takes mat (0.66), then \".\" (0.30). A beam also tries rug (0.24), then \".\" (0.90). Which draft wins?"
back = "rug .: 0.24 × 0.90 ≈ 0.22 beats 0.66 × 0.30 ≈ 0.20."

[[cards]]
id = "name-beam-search-beam-width"
type = "name"
front = "What is beam search with a beam width of 1?"
back = "Greedy decoding: only the single likeliest token is kept each step."

[[cards]]
id = "why-chat-models-mostly-sample"
type = "why"
front = "Why do chat models mostly sample instead of using beam search?"
back = "Likeliest text is often bland and repetitive; k drafts also cost k times the work."

[[explainers]]
title = "How to generate text: using different decoding methods for language generation with Transformers (Beam search)"
by = "Hugging Face (Patrick von Platen)"
url = "https://huggingface.co/blog/how-to-generate#beam-search"
kind = "article"
note = "Tree diagram of a beam of 2 keeping a likelier sentence that greedy misses."

[[explainers]]
title = "C5W3L03 Beam Search"
by = "DeepLearningAI (Andrew Ng)"
url = "https://www.youtube.com/watch?v=RLWuzLLSIgw"
kind = "video"
note = "Works a beam of 3 through a translation, one step at a time."

[[explainers]]
title = "Beam Search (Dive into Deep Learning, 10.8)"
by = "Zhang, Lipton, Li and Smola"
url = "https://d2l.ai/chapter_recurrent-modern/beam-search.html"
kind = "course"
note = "Compares greedy, exhaustive and beam search on worked probabilities, with their costs."
+++

## In one sentence
Beam search keeps the k likeliest drafts instead of one, extends each by every next token, and keeps the k best again.

## Picture it
A chess player keeping the three most promising lines in mind at each move, not just the best-looking one. Breaks down where: drafts are judged only by probability, and likely text isn't always good text.

## How it works
Greedy takes the top token and never looks back, so a strong word now can lead into weak ones. Beam search keeps k drafts, the beam. Each step it extends every draft by every token and scores each by its whole probability: its tokens' probabilities multiplied. Code adds their logs instead: same ranking, no tiny numbers. It keeps the k best and repeats.

It suits tasks with one right answer, like translation; Sutskever et al. (2014) used it there. Chat models mostly sample: the likeliest text is often bland and repetitive, and k drafts cost k times the work.

## Worked example
After "the cat sat on the": mat 0.66, rug 0.24, moon 0.10. Greedy keeps mat; a beam of k = 2 keeps mat and rug.
Next, after "mat" the model is unsure ("." 0.30, "and" 0.26, …); after "rug" it is sure ("." 0.90).
Whole drafts: "mat ." = 0.66 × 0.30 ≈ 0.20; "mat and" = 0.66 × 0.26 ≈ 0.17; "rug ." = 0.24 × 0.90 ≈ 0.22.
Keep the best 2: "rug ." and "mat .". Greedy's "mat ." was not the likeliest pair.
In logs: log 0.24 + log 0.90 ≈ −1.43 − 0.11 = −1.53, higher than "mat ." at log 0.198 ≈ −1.62.

```python check
import math, serving as sv
assert round(0.66 * 0.30, 2) == 0.2 and round(0.66 * 0.26, 2) == 0.17 and round(0.24 * 0.90, 2) == 0.22
assert round(math.log(0.24), 2) == -1.43 and round(math.log(0.9), 2) == -0.11
assert round(math.log(0.24) + math.log(0.9), 2) == -1.53 and round(math.log(0.66 * 0.3), 2) == -1.62 and round(0.66 * 0.3, 3) == 0.198
model = sv.table_model(sv.BEAM_TABLE, sv.BEAM_VOCAB)
assert sv.words(sv.greedy(model, 2)[0]) == "mat ."
assert [sv.words(t) for t, _ in sv.beam_search(model, 2, 2)] == ["rug .", "mat ."]
```

## The name
- **beam**: the k drafts kept, like a torch beam lighting a few paths; k is the beam width.
- **greedy**: beam search with k = 1.

## Try it
```python
import serving as sv
model = sv.table_model(sv.BEAM_TABLE, sv.BEAM_VOCAB)   # the worked example's probabilities
toks, lp = sv.greedy(model, steps=2)
print("greedy:", sv.words(toks), " total log-prob:", round(lp, 2))
for k in [1, 2, 3]:
    best = sv.beam_search(model, k, steps=2)
    print(f"beam of {k}:", [(sv.words(t), round(total, 2)) for t, total in best])
# Change: steps=3. Predict whether "rug ." still leads.
```

## Break it
- In `BEAM_TABLE`, give mat 0.70 and rug 0.20 after the prompt. Predict which pair the beam of 2 ranks first now.
- Set k to 7, the whole vocabulary. What does the beam keep after 2 steps, and what does that cost for long replies?
