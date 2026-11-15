+++
slug = "word2vec"
tier = "core"
review = "draft"
code = ["word2vec"]

why = "word2vec showed that predicting neighbours alone gives words useful vectors: the idea behind every embedding table."
key_points = ["Skip-gram: each word predicts the words near it", "Score = sigmoid of a dot product; random words serve as fake neighbours", "Words used in similar places end up with similar vectors"]

[pretest]
question = "Two words always appear next to the same neighbours. Should their vectors end up close or far apart?"
answer = "Close: training pushes both the same way."

[mistake]
wrong = "word2vec vectors capture meaning, so opposites like hot and cold end up far apart."
right = "They only reflect which words appear nearby; hot and cold share most neighbours, so their vectors end up close."

[paper]
title = "Distributed Representations of Words and Phrases and their Compositionality"
authors = ["Tomas Mikolov", "Ilya Sutskever", "Kai Chen", "Greg Corrado", "Jeffrey Dean"]
venue = "Advances in Neural Information Processing Systems 26 (NIPS 2013)"
year = 2013
arxiv = "1310.4546"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
equalAspect = true
yFromZero = false
axes = { x = "number 1", y = "number 2" }
points = [
  { x = 1.0, y = 0.4, label = "king" },
  { x = 0.8, y = -0.5, label = "queen" },
  { x = 0.3, y = 0.5, label = "man" },
  { x = 0.35, y = -0.15, label = "woman" },
  { x = -0.2, y = 0.9, label = "cat" },
  { x = -0.9, y = -0.2, label = "mat" },
]
arrows = [
  { from = [0.3, 0.5], to = [0.35, -0.15], label = "woman − man", dashed = true },
  { from = [1.0, 0.4], to = [1.05, -0.25], label = "king − man + woman" },
]

[[cards]]
id = "predict-ask-word-nearest-king"
type = "predict"
front = "Ask for the word nearest king − man + woman, allowing the three input words as answers. What often wins?"
back = "One of the inputs; the papers rule them out."

[[cards]]
id = "name-skip-gram-each-word"
type = "name"
front = "In skip-gram, what does each word try to predict?"
back = "The words near it, within a small window."

[[cards]]
id = "why-word2vec-score-few-random"
type = "why"
front = "Why does word2vec score a few random words instead of every word in the vocabulary?"
back = "Scoring a handful of fake neighbours is far cheaper than scoring the whole vocabulary."

[[explainers]]
title = "The Illustrated Word2vec"
by = "Jay Alammar"
url = "https://jalammar.github.io/illustrated-word2vec/#skipgram"
kind = "article"
note = "Pictures the sliding window, skip-gram pairs and negative sampling step by step."

[[explainers]]
title = "Word2Vec Tutorial - The Skip-Gram Model"
by = "Chris McCormick"
url = "https://mccormickml.com/2016/04/19/word2vec-tutorial-the-skip-gram-model/"
kind = "article"
note = "Plain walk-through of the training pairs and why the vectors end up meaningful."
+++

## In one sentence
word2vec learns a vector per word by predicting its neighbours, so words used in similar places get similar vectors.

## Picture it
You know people by the company they keep: strangers always seen with the same friends are likely alike. Breaks down where: word2vec sees only who sits nearby, never meaning, so "hot" and "cold" end up close.

## How it works
Skip-gram slides a window over text; each word predicts its neighbours. In "the cat sat on the mat", "sat" gives (sat, cat) and (sat, on).

Each word has a vector; a pair's score is their dot product, squashed by the sigmoid to a probability between 0 and 1. Negative sampling keeps it cheap: raise real pairs' scores, lower random words'.

After billions of words, dot products track how often words appear together, and differences carry meaning: king − man + woman lands near queen, once the three inputs are ruled out. GPT's embedding table learns likewise, but end to end from the next-token loss.

## Worked example
Two numbers per word: sat = [1, 2], cat = [0.5, 1], and a random word, moon = [1, −1].
sat · cat = 0.5 + 2 = 2.5, sigmoid 0.92: "probably a neighbour", and it is.
sat · moon = 1 − 2 = −1, sigmoid 0.27. Training nudges the vectors: 0.92 toward 1, 0.27 toward 0.
```python check
import before_transformers as bt
sat, cat, moon = [1.0, 2.0], [0.5, 1.0], [1.0, -1.0]
assert (sat[0] * cat[0] + sat[1] * cat[1]) == 2.5 and (sat[0] * moon[0] + sat[1] * moon[1]) == -1
assert round(bt.neighbour_prob(sat, cat).item(), 2) == 0.92
assert round(bt.neighbour_prob(sat, moon).item(), 2) == 0.27
assert ("sat", "cat") in bt.skipgram_pairs(bt.SENTENCE) and ("sat", "on") in bt.skipgram_pairs(bt.SENTENCE)
```

## The name
- **word2vec**: "word to vector", Google's 2013 tool.
- **skip-gram**: pairs that may skip the words between.
- **negative sampling**: random words as fake neighbours.

## Try it
```python
import before_transformers as bt
print(bt.skipgram_pairs(bt.SENTENCE, window=1)[:6])
print("real pair loss:", round(bt.sgns_loss([1.0, 2.0], [0.5, 1.0], [[1.0, -1.0]]).item(), 3))
for exclude in (True, False):
    best, scores = bt.analogy(bt.TOY_VECTORS, "man", "king", "woman", exclude=exclude)
    print("rule out inputs" if exclude else "allow inputs", "->", best, round(scores[best], 3))
# Change: window=2. Predict how many pairs "sat" now makes.
```

## Break it
- Make moon's vector equal to cat's: predict the negative-sampling loss, and why a fake neighbour now looks real.
- Ask `bt.analogy(bt.TOY_VECTORS, "cat", "mat", "man")`: predict whether the answer means anything, and why published analogies are the ones that worked.
