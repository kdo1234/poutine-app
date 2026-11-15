+++
slug = "induction-heads"
tier = "core"
review = "checked"
code = ["induction-heads"]

why = "Seeing \"Harry Potter\" once, a model finishes the next \"Harry\" with \"Potter\" by copying, even for made-up names."
key_points = ["A previous-token head stores, at each position, the token before it", "The induction head finds where the current token appeared before", "It copies the token that came next: a core of in-context learning"]

[pretest]
question = "A story says \"Zorblax Quin\" early on, then \"Zorblax\" again. Can a model guess \"Quin\" without ever having seen that name?"
answer = "Yes: it copies what followed \"Zorblax\" last time."

[mistake]
wrong = "An induction head knows that \"Potter\" goes with \"Harry\" from its training data."
right = "It knows no names: it copies whatever followed the token last time, so it works just as well on made-up words."

[paper]
title = "In-context Learning and Induction Heads"
authors = ["Catherine Olsson", "Nelson Elhage", "Neel Nanda", "Nicholas Joseph", "Nova DasSarma", "Tom Henighan", "Ben Mann", "Amanda Askell", "Yuntao Bai", "Anna Chen", "Tom Conerly", "Dawn Drain", "Deep Ganguli", "Zac Hatfield-Dodds", "Danny Hernandez", "Scott Johnston", "Andy Jones", "Jackson Kernion", "Liane Lovitt", "Kamal Ndousse", "Dario Amodei", "Tom Brown", "Jack Clark", "Jared Kaplan", "Sam McCandlish", "Chris Olah"]
venue = "Transformer Circuits Thread"
year = 2022
arxiv = "2209.11895"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
[[viz.params.series]]
label = "head 1: \"Potter\" stores the token before it, Harry"
x = [2.0, 3.0]
y = [1.0, 0.0]
[[viz.params.series]]
label = "head 2: the last Harry matches that stored Harry"
x = [7.0, 3.0]
y = [1.0, 0.0]
[[viz.params.series]]
label = "copy the token at that position: guess Potter"
x = [3.0, 8.0]
y = [0.0, 0.0]
[[viz.params.points]]
x = 1.0
y = 1.0
label = "<s>"
[[viz.params.points]]
x = 2.0
y = 1.0
label = "Harry"
[[viz.params.points]]
x = 3.0
y = 1.0
label = "Potter"
[[viz.params.points]]
x = 4.0
y = 1.0
label = "went"
[[viz.params.points]]
x = 5.0
y = 1.0
label = "home"
[[viz.params.points]]
x = 6.0
y = 1.0
label = "."
[[viz.params.points]]
x = 7.0
y = 1.0
label = "Harry"
[[viz.params.points]]
x = 3.0
y = 0.0
label = "Harry, stored"
[[viz.params.points]]
x = 8.0
y = 0.0
label = "Potter?"
[[viz.params.arrows]]
from = [2.8, 0.2]
to = [3.0, 0.0]
[[viz.params.arrows]]
from = [3.6, 0.15]
to = [3.0, 0.0]
[[viz.params.arrows]]
from = [7.4, 0.0]
to = [8.0, 0.0]


[[cards]]
id = "predict-induction-head-alone-reads"
type = "predict"
front = "An induction head alone reads \"the cat sat on the\". What does it guess next?"
back = "\"cat\": it copies what followed the earlier \"the\"."

[[cards]]
id = "why-induction-head-need-previous"
type = "why"
front = "Why does an induction head need a previous-token head before it?"
back = "It must match against \"the token before position s\"; one head alone can't know that."

[[cards]]
id = "code-write-copy-next-tokens"
type = "code"
front = "Write `copy_next(tokens)`: the token after the last token's most recent earlier appearance, or None."
exercise = "copy-next"
back = "Search backwards from the second-to-last position; at a match, return the token after it."

[[explainers]]
title = "Induction heads - illustrated"
by = "Callum McDougall"
url = "https://www.lesswrong.com/posts/TvrfY4c9eaGLeyDkE/induction-heads-illustrated"
kind = "article"
note = "Step-by-step diagrams of the two-head circuit: previous-token head, then the head that matches and copies."

[[explainers]]
title = "In-context Learning and Induction Heads"
by = "Olsson et al., Anthropic"
url = "https://transformer-circuits.pub/2022/in-context-learning-and-induction-heads/index.html"
kind = "article"
note = "The source paper: defines induction heads and ties their sudden appearance to a jump in in-context learning."

[[explainers]]
title = "A Mathematical Framework for Transformer Circuits: How Induction Heads Work"
by = "Elhage et al., Anthropic"
url = "https://transformer-circuits.pub/2021/framework/index.html#how-induction-heads-work"
kind = "article"
note = "Original mechanism section: how the previous-token head shifts keys so the match lands one step later."
+++

## In one sentence
An induction head is an attention head that finds where the current token appeared before and copies the token that came next.

## Picture it
Reading "Harry Potter … Harry", you flip back to the last "Harry", read the word after it, and guess "Potter". Breaks down where: you know names; the head knows nothing and copies whatever followed, even nonsense.

## How it works
The rule: [A][B] … [A] → guess [B], here A = Harry, B = Potter. It takes two heads, one layer apart. First a previous-token head: each position attends one step back and adds that token to its residual stream, so "Potter" also carries "Harry was before me". Then the induction head: its query is the current token, its keys are those stored previous tokens. The last "Harry" matches "Potter" and copies it. Here `x` holds the tokens as one-hot rows and `attend` is masked softmax:

```python
prev = attend(10 * one_back(T)) @ x      # head 1: score 1 one step back -> the token before each position
ind_w = attend(10 * (x @ prev.T))        # head 2: score 1 where the stored token is my token
guess = ind_w @ x                        # copy the token found there
```

Olsson et al. saw these heads form suddenly in training, just as models got much better at in-context learning.

## Worked example
Positions 0–6: `<s>` Harry Potter went home . Harry (`<s>` marks the start).
Head 1: position 2 ("Potter") stores "Harry"; position 3 stores "Potter"; and so on.
Head 2 at the last "Harry": only position 2 stored "Harry", so it scores 1 there, 0 at the other 6.
Times 10, to make softmax nearly all-or-nothing: e¹⁰ ≈ 22,026 against e⁰ = 1 for each of the 6 others.
Weight on "Potter": 22,026 ÷ (22,026 + 6) ≈ 0.9997, so the guess is "Potter".

```python check
import math
import interpretability as ip
x, vocab = ip.one_hot(ip.harry_potter())
copied, prev_w, ind_w = ip.induction_circuit(x)
assert [vocab[i] for i in (prev_w @ x).argmax(dim=-1).tolist()][2:4] == ["Harry", "Potter"]
assert ind_w[-1].argmax().item() == 2 and round(math.exp(10)) == 22026
assert round(22026 / (22026 + 6), 4) == 0.9997 and round(ind_w[-1, 2].item(), 4) == 0.9997
assert ip.predict_next(ip.harry_potter())[0] == "Potter"
```

## The name
- **induction**: guessing a rule from examples: "A was followed by B, so after A, expect B".
- **head**: one attention head of multi-head attention.

## Try it
```python
import interpretability as ip
tokens = ip.harry_potter()                    # <s> Harry Potter went home . Harry
x, vocab = ip.one_hot(tokens)                 # (T, V): one row per token
copied, prev_w, ind_w = ip.induction_circuit(x)
lab.attn(ind_w, tokens)                       # the last "Harry" looks at "Potter"
print("guess:", ip.predict_next(tokens))
print("the cat sat on the ->", ip.predict_next(["<s>", "the", "cat", "sat", "on", "the"]))
print("random words, first vs repeat:", ip.copy_accuracy(ip.repeated_random(8)))
# Change: strength=1.0 in predict_next. Predict how sure the guess stays.
```

## Break it
- Make head 1 look at itself instead of one back (`prev = x`): predict what the last "Harry" copies, and why.

## Exercises
### copy-next
Write `copy_next(tokens)`, the rule an induction head follows, in plain Python: find the most recent earlier appearance of the last token and return the token right after it. Return `None` if there is none.

```python
def copy_next(tokens):
    ...
```
```python solution
def copy_next(tokens):
    last = tokens[-1]
    for s in range(len(tokens) - 2, -1, -1):   # backwards, skipping the last token itself
        if tokens[s] == last:
            return tokens[s + 1]
    return None
```
```python test
assert copy_next(["Harry", "Potter", "went", "home", ".", "Harry"]) == "Potter"
assert copy_next(["the", "cat", "sat", "on", "the"]) == "cat", "copies, it doesn't know about mats"
assert copy_next(["zork", "quin", "zork"]) == "quin", "works on made-up words too"
assert copy_next(["a", "b", "c"]) is None, "no earlier match: nothing to copy"
assert copy_next(["a", "b", "a", "c", "a"]) == "c", "use the most recent earlier match"
assert copy_next(["go", "go"]) == "go"
```
