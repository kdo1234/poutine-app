+++
slug = "gpt-overview"
tier = "core"
review = "checked"

why = "Every later page is one station of this line from 'the cat sat on the' to 'mat'."
key_points = ["Text becomes tokens, then vectors, then passes through stacked blocks", "The output is a probability for every possible next token", "Training nudges numbers so the real next token gets higher probability"]

[pretest]
question = "Does a GPT output one next word, or something else?"
answer = "A probability for every possible next token; one is then picked."

[mistake]
wrong = "A GPT looks up the answer in a stored copy of the text it was trained on."
right = "It keeps no text, only numbers tuned by training; from 'the cat sat on the' it computes mat 0.66 fresh each time."

[paper]
title = "Language Models are Unsupervised Multitask Learners"
authors = ["Alec Radford", "Jeffrey Wu", "Rewon Child", "David Luan", "Dario Amodei", "Ilya Sutskever"]
venue = "OpenAI technical report, 2019"
year = 2019
arxiv = ""
doi = ""
url = "https://cdn.openai.com/better-language-models/language_models_are_unsupervised_multitask_learners.pdf"

[viz]
primitive = "graph"
[viz.params]
nodes = [{ id = "n0", label = "text" }, { id = "n1", label = "tokens" }, { id = "n2", label = "vectors" }, { id = "n3", label = "transformer blocks" }, { id = "n4", label = "probabilities" }, { id = "n5", label = "next token" }]
edges = [{ from = "n0", to = "n1" }, { from = "n1", to = "n2" }, { from = "n2", to = "n3" }, { from = "n3", to = "n4" }, { from = "n4", to = "n5" }, { from = "n5", to = "n0", op = "append, repeat", back = true }]

[[cards]]
id = "name-g-gpt-stand"
type = "name"
front = "What does the G in GPT stand for, and why?"
back = "Generative: it writes text one token at a time."

[[cards]]
id = "order-put-gpt-s-pipeline"
type = "order"
front = "Put a GPT's pipeline in order: vectors · next token · text · probabilities · transformer blocks · tokens?"
items = ["text", "tokens", "vectors", "transformer blocks", "probabilities", "next token"]
back = "text → tokens → vectors → transformer blocks → probabilities → next token."

[[cards]]
id = "why-training-adds-thing-pipeline"
type = "why"
front = "Training adds one thing the pipeline alone doesn't have. What?"
back = "A comparison against the real next word, so the model knows which way to nudge."

[[explainers]]
title = "Transformers, the tech behind LLMs | Deep Learning Chapter 5"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=wjZofJX0v4M"
kind = "video"
note = "Animated end-to-end tour: predict, sample, repeat; embeddings to softmax, with GPT-3's real sizes."

[[explainers]]
title = "Transformer Explainer: LLM Transformer Model Visually Explained"
by = "Polo Club of Data Science, Georgia Tech"
url = "https://poloclub.github.io/transformer-explainer/"
kind = "interactive"
note = "Live GPT-2 in the browser: type text, watch every stage and the next-token probabilities."

[[explainers]]
title = "The Illustrated GPT-2 (Visualizing Transformer Language Models)"
by = "Jay Alammar"
url = "https://jalammar.github.io/illustrated-gpt2/#part-1-gpt2-and-language-modeling-"
kind = "article"
note = "Friendly diagrams of tokens flowing up the block stack and one word coming out."
+++

## In one sentence
A GPT turns text into tokens (word pieces), then vectors (lists of numbers), mixes them in stacked blocks, and scores every possible next token.

## Picture it
An assembly line: text goes in, each station reshapes it, and a guess for the next word comes out. Training is a supervisor comparing the guess to the real word and tightening screws. Breaks down where: a GPT has millions of screws, all turned at once.

## How it works
Every later page is one station: text splits into tokens, each token becomes a list of numbers, blocks mix information between tokens, and the last station gives every possible next token a probability (a chance from 0 to 1; all of them add up to 1). Pick one, append it, and run the whole line again for the token after that.

Training adds a check: compare the guess with the real next token, then nudge every station's numbers so the next guess lands closer. Repeat over huge amounts of text.

## Worked example
Running example, used on every page: "the cat sat on the ___".
Guess for the next word: mat 0.66, rug 0.24, moon 0.10 (sums to 1).
Real next word: mat. It got 0.66, not 1: room to improve.
Nudge the numbers so mat's 0.66 rises a little and the others fall.
Writing: pick mat, append it, and run "the cat sat on the mat" again for the next word.
```python check
mat, rug, moon = 0.66, 0.24, 0.10
assert abs((mat + rug + moon) - 1.0) < 1e-9
assert mat == max(mat, rug, moon) and mat < 1
assert "the cat sat on the" + " mat" == "the cat sat on the mat"
```

## The name
- **GPT**: Generative Pre-trained Transformer: it *generates* text, is *pre-trained* on lots of it, and is built from *Transformer* blocks.

## Try it
```python
stations = ["text", "tokens", "vectors", "blocks", "probabilities", "next token"]
for i, station in enumerate(stations):
    print(i, station)
text = "the cat sat on the"
for picked in ["mat", "."]:        # pretend each run of the line picked this token
    text = text + " " + picked     # append it, then run the whole line again
    print(text)
# Change: add a station "pick one at random". Predict: which two stations does it go between?
```

## Break it
- Swap "probabilities" and "next token" in the list — why can't a GPT pick a token before it has scored them all?
