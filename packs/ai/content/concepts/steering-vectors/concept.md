+++
slug = "steering-vectors"
tier = "core"
review = "draft"
code = ["steering-vectors"]

why = "One added vector changes behaviour with no training and no prompt, and comes off as fast as it went on."
key_points = ["Steering vector: activations for one prompt minus its opposite", "Add k times it at one layer while the model writes", "k is the knob: too big, and fluency breaks"]

[pretest]
question = "You have a model's activations for \"Love\" and for \"Hate\". How could you make it write more lovingly without training it?"
answer = "Add Love minus Hate to its activations while it writes."

[mistake]
wrong = "Steering a model means fine-tuning it toward the behaviour you want."
right = "Nothing is trained: a fixed vector is added to activations at run time, and removed just as fast."

[paper]
title = "Steering Language Models With Activation Engineering"
authors = ["Alexander Matt Turner", "Lisa Thiergart", "Gavin Leech", "David Udell", "Juan J. Vazquez", "Ulisse Mini", "Monte MacDiarmid"]
venue = "arXiv"
year = 2023
arxiv = "2308.10248"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "k, how many times the steering vector is added", y = "probability" }
[[viz.params.series]]
label = "sensible words (mat, rug, cozy)"
x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
y = [0.921, 0.902, 0.835, 0.733, 0.614, 0.494, 0.382, 0.287, 0.209, 0.15, 0.105]
points = [
  { x = 2, y = 0.835, label = "k = 2: \"cozy\" wins, still sensible" },
  { x = 8, y = 0.209, label = "k = 8: \"the cat sat on the love\"" },
]
[[viz.params.series]]
label = "\"love\""
x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
y = [0.04, 0.086, 0.162, 0.266, 0.386, 0.506, 0.618, 0.713, 0.791, 0.85, 0.895]

[[cards]]
id = "predict-keep-raising-k-well"
type = "predict"
front = "You keep raising k well past the point where the steered word wins. What happens to the text?"
back = "It stops making sense: the steered concept crowds out every sensible word."

[[cards]]
id = "why-average-difference-over-many"
type = "why"
front = "Why average the difference over many prompt pairs instead of using one pair?"
back = "One pair carries its own quirks; averaging keeps only the shared direction."

[[cards]]
id = "code-write-first-k-h"
type = "code"
front = "Write `first_k(h, v, W, words, target, ks)`: the first k in ks that makes `target` the top word, else None."
exercise = "steer-sweep"
back = "For each k, take `((h + k * v) @ W.T).argmax()`; return k when that word is the target."

[[explainers]]
title = "Steering GPT-2-XL by adding an activation vector"
by = "Alex Turner (TurnTrout) et al."
url = "https://www.lesswrong.com/posts/5spBue2z2tw4JuDCx/steering-gpt-2-xl-by-adding-an-activation-vector"
kind = "article"
note = "Dozens of side-by-side samples with and without the vector, including failures and the effect of k."

[[explainers]]
title = "Golden Gate Claude"
by = "Anthropic"
url = "https://www.anthropic.com/news/golden-gate-claude"
kind = "article"
note = "One SAE feature held high made Claude bring up the Golden Gate Bridge in nearly every answer."

[[explainers]]
title = "Persona vectors: Monitoring and controlling character traits in language models"
by = "Anthropic"
url = "https://www.anthropic.com/research/persona-vectors"
kind = "article"
note = "Directions for traits like sycophancy, used to watch a model and to stop fine-tuning from instilling them."
+++

## In one sentence
A steering vector is a direction added to a model's activations while it writes, pushing its behaviour with no training.

## Picture it
A pinch of spice added to each spoonful as it's served, recipe unchanged. Breaks down where: too much and the dish tastes only of spice; too much steering and sentences fall apart.

## How it works
Turner et al. (2023) ran "Love" and "Hate" through GPT-2, took the difference of their activations at one layer, and added k times it while the model wrote:

```python
def steer(h, v, k):              # h: (d,) activation; v: (d,) steering vector
    return h + k * v             # same model, same weights: k is the knob
```

Too big a k breaks fluency. Averaging over many prompt pairs is steadier (Zou et al. 2023, representation engineering; Panickssery et al. 2023). An SAE feature's direction works too: Golden Gate Claude (2024) held one at 10 times its maximum. Unlike a prompt, it acts on activations, not words; unlike fine-tuning, it changes no weights and comes off instantly, but steers more coarsely. Persona vectors (Chen et al. 2025) track traits like sycophancy this way.

## Worked example
The stream at the last "the": h = [2, 0.5, 0, 0] (place, soft, positive, negative). Love − Hate: v = [0, 0, 1, −1].
Word rows: mat [1, 0.5, 0, 0], rug [1, 0, 0, 0], cozy [0.8, 0.5, 0.6, 0], love [0, 0, 1, 0], hate [0, 0, 0, 1].
k = 0: logits mat 2.25, rug 2, cozy 1.85, love 0, hate 0: "mat".
k = 2: h + 2v = [2, 0.5, 2, −2]: cozy 1.6 + 0.25 + 1.2 = 3.05 beats mat 2.25.
k = 8: love 8 beats cozy 6.65: "the cat sat on the love". The sensible words' share falls from 0.92 to 0.21.

```python check
import interp_more as im
h, love, hate, W = im.steer_toy()
v = love - hate
assert v.tolist() == [0.0, 0.0, 1.0, -1.0] and h.tolist() == [2.0, 0.5, 0.0, 0.0]
assert [round(x, 4) for x in im.steer_logits(h, v, W, 0).tolist()] == [2.25, 2.0, 1.85, 0.0, 0.0] and im.top_word(h, v, W, 0) == "mat"
assert im.steer(h, v, 2).tolist() == [2.0, 0.5, 2.0, -2.0] and round(im.steer_logits(h, v, W, 2)[2].item(), 4) == 3.05 and im.top_word(h, v, W, 2) == "cozy"
assert [round(x, 4) for x in im.steer_logits(h, v, W, 8).tolist()[2:4]] == [6.65, 8.0] and im.top_word(h, v, W, 8) == "love"
assert round(im.sensible_share(h, v, W, 0), 2) == 0.92 and round(im.sensible_share(h, v, W, 8), 2) == 0.21
```

## The name
- **steering vector**: a direction that steers, added at one layer.
- **activation addition**: Turner et al.'s name: add to activations, not weights.

## Try it
```python
import interp_more as im
h, love, hate, W = im.steer_toy()                  # "the cat sat on the": place, soft, +, -
v = love - hate                                    # the steering vector
for k in (0, 1, 2, 4, 8):
    print(f"k={k}: top {im.top_word(h, v, W, k):5s} sensible share {im.sensible_share(h, v, W, k):.2f}")
print("the other way, k=-3:", im.top_word(h, v, W, -3))
print("Love alone, k=2:", im.top_word(h, love, W, 2), "| logits", [round(x, 2) for x in im.steer_logits(h, love, W, 2).tolist()])
# Change: k=-2 instead of -3. Predict the top word, and why "hate" needs a bigger push than "cozy".
```

## Break it
- Set k = 50: predict the sensible words' share, and why a bigger push isn't a stronger version of the same behaviour.

## Exercises
### steer-sweep
Write `first_k(h, v, W, words, target, ks)`: try each k in `ks` in order, steer `h` by `k * v`, score the words with the rows of `W`, and return the first k whose top word is `target`; `None` if none is.

```python
def first_k(h, v, W, words, target, ks):
    ...
```
```python solution
def first_k(h, v, W, words, target, ks):
    for k in ks:
        top = ((h + k * v) @ W.T).argmax().item()
        if words[top] == target:
            return k
    return None
```
```python test
import interp_more as im
h, love, hate, W = im.steer_toy()
v, words = love - hate, im.STEER_WORDS
assert first_k(h, v, W, words, "cozy", [0, 1, 2, 3]) == 1, "at k=1 cozy reads 2.45, mat 2.25"
assert first_k(h, v, W, words, "love", list(range(11))) == 5, "love passes cozy once k > 4.6"
assert first_k(h, v, W, words, "mat", [0, 1]) == 0, "k=0 is no steering"
assert first_k(h, v, W, words, "hate", list(range(11))) is None, "pushing toward love never gives hate"
assert first_k(h, v, W, words, "hate", [-1, -2, -3]) == -3, "a negative k steers the other way"
```
