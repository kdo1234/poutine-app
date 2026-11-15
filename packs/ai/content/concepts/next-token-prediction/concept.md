+++
slug = "next-token-prediction"
tier = "core"
review = "checked"
code = ["next-token-prediction"]

why = "It is the only task a GPT is trained on: after 'the cat sat on the', guess the next word."
key_points = ["The model outputs a probability for every possible next token", "Targets are the input text shifted one token later", "No human labels are needed; the text labels itself"]

[pretest]
question = "Where do the right answers for training come from, if nobody labels the text?"
answer = "The text itself: each target is simply the next token."

[mistake]
wrong = "Each sentence is one training example: the model only learns to guess its last word."
right = "Every position is an example: 'the'→cat, 'the cat'→sat, up to 'the cat sat on the'→mat. One sentence gives five guesses."

[paper]
title = "A Mathematical Theory of Communication"
authors = ["Claude E. Shannon"]
venue = "The Bell System Technical Journal, vol. 27"
year = 1948
arxiv = ""
doi = "10.1002/j.1538-7305.1948.tb01338.x"
url = ""

[viz]
primitive = "distribution"
[viz.params]
labels = ["mat", "rug", "moon"]
probs = [0.66, 0.24, 0.10]
highlight = 0

[[cards]]
id = "name-language-model-next-token"
type = "name"
front = "\"Language model\" and \"next-token prediction\" — same thing or different?"
back = "Same thing: a language model is anything that predicts the next token."

[[cards]]
id = "shape-inputs-x-targets-y"
type = "shape"
front = "Inputs `x` and targets `y` are cut from one text. How does `y[t]` relate to `x[t]`?"
back = "`y[t]` is always the token that comes right after `x[t]` in the real text."

[[cards]]
id = "predict-cat-sat-model-s"
type = "predict"
front = "\"The cat sat on the ___\": is the model's output one word, or something else?"
back = "A full probability over every token in the vocabulary, not one word."

[[explainers]]
title = "What Is ChatGPT Doing … and Why Does It Work?"
by = "Stephen Wolfram"
url = "https://writings.stephenwolfram.com/2023/02/what-is-chatgpt-doing-and-why-does-it-work/#its-just-adding-one-word-at-a-time"
kind = "article"
note = "Real ranked next-word probability tables; shows always picking the top word gives flat, repetitive text."

[[explainers]]
title = "The spelled-out intro to language modeling: building makemore"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=PaCmpygFfXo"
kind = "video"
note = "Builds the simplest next-character model by counting pairs, making 'predict the next token' concrete."

[[explainers]]
title = "Transformers, the tech behind LLMs | Deep Learning Chapter 5"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=wjZofJX0v4M"
kind = "video"
note = "Opening 'Predict, sample, repeat' animates a distribution over next words becoming generated text."
+++

## In one sentence
Given the tokens so far, a language model outputs a probability for every possible next token, all summing to 1.

## Picture it
Like phone autocomplete: type "The cat sat on the" and it shows several guesses, each with a confidence, not just one forced answer. Breaks down where: it scores the *entire* vocabulary at once, not a handful of suggestions.

## How it works
Training targets need no human labels: shift the text itself by one position. Given ids `[10, 20, 30, 40, 50]`, the inputs are every token except the last (`[10, 20, 30, 40]`) and the targets are every token except the first (`[20, 30, 40, 50]`). Position by position, the target is just the input one step later — the text labels itself.

The model's job at each position is to put high probability on whatever token actually comes next, and low probability elsewhere. Training doesn't grade only the top guess; it shifts the whole set of probabilities toward the real next token, across huge amounts of text.

## Worked example
"the cat sat on the mat" = ids `[0, 1, 2, 3, 0, 4]`.
Inputs `[0, 1, 2, 3, 0]` (the cat sat on the); targets `[1, 2, 3, 0, 4]` (cat sat on the mat).
After "the cat sat on the" (the last input), the target is "mat".
A good guess there: mat 0.66, rug 0.24, moon 0.10, summing to 1.
```python check
ids = [0, 1, 2, 3, 0, 4]
x, y = ids[:-1], ids[1:]
assert x == [0, 1, 2, 3, 0] and y == [1, 2, 3, 0, 4]
assert y[-1] == 4
assert abs(0.66 + 0.24 + 0.10 - 1.0) < 1e-9
```

## The name
- **language model**: anything that gives probabilities for the next token — a GPT is one example.
- **prediction**: the whole set of probabilities here, not a single guess.

## Try it
```python
stream = list(range(10, 60, 10))
x, y = stream[:-1], stream[1:]
print("x:", x)
print("y:", y)
print("shifted match:", y[:-1] == x[1:])
```

## Break it
- Change `y` to `stream[2:]` (shift by two instead of one) — why does `y[:-1] == x[1:]` now fail?
