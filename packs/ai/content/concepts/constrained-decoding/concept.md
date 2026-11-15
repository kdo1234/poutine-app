+++
slug = "constrained-decoding"
tier = "core"
review = "draft"
code = ["constrained-decoding"]

# Willard & Louf 2023 (arXiv 2307.09702, abstract checked 2026-09-29): generation as transitions between
# the states of a finite-state machine; regular expressions and context-free grammars; an index over the
# vocabulary; little overhead; implemented in Outlines. llama.cpp's GBNF grammars and JSON-Schema-to-grammar
# conversion: grammars/README.md (checked 2026-09-29). API structured-output field names as on the
# api-features page (checked 2026-09-26).
why = "When code reads a model's reply, one stray character breaks it; a grammar mask rules that out."
key_points = ["A grammar becomes a state machine that says what may come next", "Each step, every token the machine refuses gets logit −∞", "Valid syntax is guaranteed; a correct answer is not"]

[pretest]
question = "A grammar forces {\"place\": \"<lowercase word>\"}. Can the model still answer \"moon\" when the right answer is mat?"
answer = "Yes: moon fits the grammar. Only the format is forced."

[mistake]
wrong = "If the output always parses as valid JSON, the answer inside must be right."
right = "The mask forces the shape only. {\"place\": \"moon\"} fits the grammar perfectly; checking the content is still your job."

[paper]
title = "Efficient Guided Generation for Large Language Models"
authors = ["Brandon T. Willard", "Rémi Louf"]
venue = "arXiv preprint"
year = 2023
arxiv = "2307.09702"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[0.03, 0.03, 0.57, 0.21, 0.03, 0.05, 0.08], [0.0, 0.0, 0.0, 0.66, 0.10, 0.0, 0.24]]
rowLabels = ["no mask", "grammar mask"]
colLabels = ["{\"place\": \"", "Sure! ", "Mat", "mat", "moon", "\"}", "mat\"}"]
caption = "Next-token probabilities after {\"place\": \" in the offline stand-in. The grammar wants lowercase letters, so Mat, the empty close and the rest get −∞; mat, moon and mat\"} share everything."

[[cards]]
id = "predict-grammar-allows-only-lowercase"
type = "predict"
front = "The grammar allows only lowercase place names, and the model's top choice is \"Mat\". What gets written?"
back = "A lowercase token instead: Mat's logit is −∞, so it's never sampled."

[[cards]]
id = "why-mask-run-every-character"
type = "why"
front = "Why does the mask run every character of a token through the state machine, not just the first?"
back = "One token can span grammar parts: mat\"} ends the word and closes the object."

[[cards]]
id = "code-write-walk-state-token"
type = "code"
front = "Write `walk(state, token)`: run each character through `ct.step`, returning the new state or None."
exercise = "walk-token"
back = "Loop over the characters; return None as soon as `ct.step` refuses one."

[[explainers]]
title = "A Guide to Structured Generation Using Constrained Decoding"
by = "Aidan Cooper"
url = "https://www.aidancooper.co.uk/constrained-decoding/"
kind = "article"
note = "JSON schemas, regular expressions and grammars in practice, with Outlines, SGLang and guidance examples."

[[explainers]]
title = "GBNF Guide"
by = "llama.cpp (ggml-org)"
url = "https://github.com/ggml-org/llama.cpp/blob/master/grammars/README.md"
kind = "docs"
note = "Write a grammar file for a local model, or convert a JSON Schema into one."
+++

## In one sentence
Constrained decoding: before each token, block every token that would break a required grammar, so the output always fits it.

## Picture it
A train on rails: the switches only let it onto lines that reach a station. Breaks down where: the rails guarantee arriving at a station, not at the one you wanted.

## How it works
A grammar (a JSON Schema, a regular expression) says which texts are allowed. It becomes a state machine: the state records how much is done and which characters may come next.

Each step, run every token's characters through the machine; if any is refused, its logit becomes −∞. Sample from the rest; move the state along.

Tokens don't line up with the grammar: `mat"}` ends a word and closes the object at once. Outlines (Willard & Louf 2023) works out each state's allowed tokens ahead of time, so a step is a lookup. API structured-output modes do the same.

The syntax is guaranteed; the content isn't.

## Worked example
Grammar: `{"place": "`, then one or more lowercase letters, then `"}`. After the opening, logits: Mat 3, mat 2, `mat"}` 1, `"}` 0.5, moon 0.1, the other two 0.
"Mat" fails at M; `"}` would leave the word empty; the other two fail at their first character. All get −∞.
`mat"}` passes: m, a, t join the word, then `"` and `}` close the object. One token, two grammar parts.
Softmax of what's left (2, 1, 0.1): mat 0.66, `mat"}` 0.24, moon 0.10.
So 1 time in 10 the stand-in picks moon and writes `{"place": "moon"}`: valid JSON, wrong place.

```python check
import json
import context_tools as ct
state = ct.walk(ct.START, '{"place": "')
logits = ct.next_logits('{"place": "')
got = {t: round(x, 4) for t, x in zip(ct.VOCAB, logits.tolist())}
assert got == {'{"place": "': 0.0, "Sure! ": 0.0, "Mat": 3.0, "mat": 2.0, "moon": 0.1, '"}': 0.5, 'mat"}': 1.0}
assert ct.walk(state, "Mat") is None and ct.walk(state, '"}') is None and ct.walk(state, "Sure! ") is None
assert ct.walk(state, '{"place": "') is None and ct.allowed(state) == ["mat", "moon", 'mat"}']
assert ct.walk(state, "mat") == (1, 1) and ct.done(ct.walk(state, 'mat"}'))
p = dict(zip(ct.VOCAB, [round(x, 2) for x in torch.softmax(ct.masked_logits(logits, state), dim=-1).tolist()]))
assert (p["mat"], p['mat"}'], p["moon"]) == (0.66, 0.24, 0.1) and p["Mat"] == 0 and p['"}'] == 0
assert ct.fits('{"place": "moon"}') and json.loads('{"place": "moon"}') == {"place": "moon"}
```

## The name
- **constrained**: the choices are limited each step; the model itself is unchanged.
- **grammar**: rules for which strings are allowed, as for a programming language.

## Try it
```python
import context_tools as ct
print("no mask:", ct.generate(constrained=False))            # chats, and capitalises
print("grammar:", ct.generate())
state = ct.walk(ct.START, '{"place": "')                     # after the opening
probs = torch.softmax(ct.masked_logits(ct.next_logits('{"place": "'), state), dim=-1)
print(ct.allowed(state), [round(p, 2) for p in probs.tolist()])
print("sampled, mask:    parses, says mat =", ct.valid_share(n=200))
print("sampled, no mask: parses, says mat =", ct.valid_share(n=200, constrained=False))
print("validate and retry (text, tries):", ct.validate_and_retry(seed=0))
# Change: seed=1, 2, 3 in validate_and_retry. Predict how many tries each takes.
```

## Break it
- Let the word take capitals: `ct.PARTS[1] = ("word", ct.LOWER + "M")`. Predict what `ct.generate()` writes now.
- Call `ct.generate(max_steps=2)`: predict whether the output still fits the grammar, and why a token limit matters.

## Exercises
### walk-token
Write `walk(state, token)`: feed the token's characters one at a time to `ct.step(state, ch)`, which returns the next state or None if the grammar refuses that character. Return the final state, or None if any character was refused.

```python
import context_tools as ct

def walk(state, token):
    ...
```
```python solution
import context_tools as ct

def walk(state, token):
    for ch in token:
        state = ct.step(state, ch)
        if state is None:
            return None
    return state
```
```python test
opening = walk(ct.START, '{"place": "')
assert opening == (1, 0), f"after the opening the machine is at the word's start, got {opening}"
assert walk(opening, "mat") == (1, 1)
assert ct.done(walk(opening, 'mat"}')), 'mat"} ends the word and closes the object'
assert walk(opening, "Mat") is None, "capital M is refused"
# Edge cases: an empty word can't be closed, and a finished output takes nothing more.
assert walk(opening, '"}') is None
assert walk(walk(opening, 'mat"}'), "mat") is None
```
