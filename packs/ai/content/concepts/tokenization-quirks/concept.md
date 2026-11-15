+++
slug = "tokenization-quirks"
tier = "core"
review = "draft"
code = ["tokenization-quirks"]

why = "Many odd model failures, from miscounted letters to costlier languages, start in the tokenizer, not the network."
key_points = ["Glitch tokens: in the vocabulary, (almost) never in training text", "The model sees token ids, so letters and digits hide inside", "The same sentence can cost several times more tokens in other languages"]

[pretest]
question = "A model can write the word \"strawberry\" but miscounts its r's. Why might that be?"
answer = "It sees one or a few token ids, not ten letters."

[mistake]
wrong = "Every token in the vocabulary was learned well, because the model trained on billions of tokens."
right = "A token can be common in the tokenizer's text but missing from the model's; its embedding row then barely trains."

[paper]
title = "Language Model Tokenizers Introduce Unfairness Between Languages"
authors = ["Aleksandar Petrov", "Emanuele La Malfa", "Philip H.S. Torr", "Adel Bibi"]
venue = "NeurIPS 2023"
year = 2023
arxiv = "2305.15425"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
rowLabels = ["English: the cat sat on the mat", "Greek: η γάτα κάθισε στο χαλί"]
colLabels = ["characters", "UTF-8 bytes", "tokens (toy BPE, 64 merges)"]
data = [[22, 22, 7], [22, 40, 40]]
showValues = true
caption = "Same length in characters. Greek letters take 2 bytes each, and merges learned on English text never fit Greek: 5.7 times the tokens."

[[cards]]
id = "predict-pre-tokenizer-cuts-digit"
type = "predict"
front = "A pre-tokenizer cuts digit runs into groups of up to 3, from the left. How does 1234567 split?"
back = "123 · 456 · 7."

[[cards]]
id = "why-can-glitch-token-s"
type = "why"
front = "Why can a glitch token's embedding row stay close to its random start?"
back = "It's in the vocabulary but rarely in training text, so its row gets little gradient."

[[cards]]
id = "code-write-digit-groups-number"
type = "code"
front = "Write `digit_groups(number, n)`: cut a digit string into groups of up to `n`, from the left."
exercise = "digit-groups"
back = "`[number[i:i + n] for i in range(0, len(number), n)]`."

[[explainers]]
title = "SolidGoldMagikarp (plus, prompt generation)"
by = "Jessica Rumbelow and Matthew Watkins (LessWrong)"
url = "https://www.lesswrong.com/posts/aPeJE8bSo6rAFoLqg/solidgoldmagikarp-plus-prompt-generation"
kind = "article"
note = "The original glitch-token find: strange tokens clustered in embedding space, and GPT-3's bizarre replies."

[[explainers]]
title = "Language Model Tokenizers Introduce Unfairness Between Languages"
by = "Aleksandar Petrov et al."
url = "https://aleksandarpetrov.github.io/tokenization-fairness/"
kind = "interactive"
note = "Pick two languages and a tokenizer; see how many more tokens the same sentences cost."
+++

## In one sentence
Models see token ids, not letters, so tokenizers cause odd failures: untrained glitch tokens, miscounted letters, digit slips, costlier languages.

## Picture it
Reading text where some words are stamps: you know the "strawberry" stamp's meaning but can't count its letters. Breaks down where: models learn some spellings from text that spells them out.

## How it works
**Glitch tokens.** GPT-2's tokenizer learned " SolidGoldMagikarp", a username frequent in its text (a Reddit counting thread), rare in the model's. Its row barely trained; GPT-3 acted strangely on it (Rumbelow & Watkins 2023).
**Letters.** " strawberry" is one or a few ids; its letters are hidden.
**Digits.** GPT-2 merges frequent digit pairs, so similar numbers split differently. LLaMA (2023) splits every digit; Llama 3 cuts groups of three.
**Languages.** The same text can cost up to 15 times more tokens than English (Petrov et al. 2023): more cost, less context.
**Spaces.** Tokens carry their leading space, so a prompt ending in one leaves a rare lone-space token.

## Worked example
Toy: the tokenizer's text adds 40 lines of "catnipking counted 1." …; the model's text doesn't.
" catnipking" gets id 270, which the model's text never produces: one backward pass leaves row 270's gradient at 0.
" strawberry" is the single id 331: the model gets 331, not s-t-r-a-w-b-e-r-r-y.
"1234567": GPT-2 keeps one chunk; LLaMA makes 7 tokens; Llama 3 makes 123 · 456 · 7.
`η γάτα κάθισε στο χαλί`, roughly the same sentence in Greek: 22 characters, 40 bytes, and no English merge fits: 40 tokens against 7, 5.7 times.
"the cat sat on the " ends in a lone " " token (id 32); with "mat" it ends in " mat".
```python check
import tokens_positions as tp
tok = tp.glitch_tokenizer()
assert tok.encode(" catnipking") == [270] and " catnipking" in tp.untrained_tokens(tok, tp.TOKENIZER_TEXT, tp.QUIRK_TEXT)
assert 270 not in tp.rows_with_gradient(tok, tp.QUIRK_TEXT) and tp.COUNTING.count("catnipking") == 40
assert tok.encode(" strawberry") == [331]
assert tp.split_digits("1234567") == ["1234567"] and len(tp.split_digits("1234567", 1)) == 7 and tp.split_digits("1234567", 3) == ["123", "456", "7"]
en = tp.toy_bpe(64)
assert (len(tp.GREEK), len(tp.GREEK.encode()), len(en.encode(tp.GREEK)), len(en.encode(tp.SENTENCE))) == (22, 40, 40, 7) and round(40 / 7, 1) == 5.7
assert tok.encode("the cat sat on the ")[-1] == 32 and tp.pieces(tok, "the cat sat on the mat")[-1] == " mat"
```

## The name
- **glitch token**: a vocabulary entry whose embedding barely trained.
- **language tax**: informal name for paying more tokens for the same meaning.

## Try it
```python
import tokens_positions as tp
tok = tp.glitch_tokenizer()
print("never in the model's text:", tp.untrained_tokens(tok, tp.TOKENIZER_TEXT, tp.QUIRK_TEXT))
for text in [" strawberry", "the cat sat on the ", "the cat sat on the mat"]:
    print(repr(text), "->", tp.pieces(tok, text))
for group in (None, 1, 3):
    print("digits, group", group, "->", tp.split_digits("2024000", group))
en = tp.toy_bpe(64)
print("Greek costs", round(tp.token_ratio(en, tp.GREEK), 1), "times the English tokens")
# Change: tp.glitch_tokenizer(48). Predict how " strawberry" splits with fewer merges.
```

## Break it
- Group digits from the right instead, like thousands separators: how does 1234567 split now, and why might it suit arithmetic better?

## Exercises

### digit-groups
Write `digit_groups(number, n)`: `number` is a string of digits. Cut it into groups of up to `n` digits, from the left, as Llama 3's pre-tokenizer does with n = 3. Return the list of groups.

```python
def digit_groups(number, n):
    ...
```
```python solution
def digit_groups(number, n):
    return [number[i:i + n] for i in range(0, len(number), n)]
```
```python test
got = digit_groups("1234567", 3)
assert got is not None, "return a list of strings"
assert got == ["123", "456", "7"], f"from the left: got {got}"
assert digit_groups("1234567", 1) == list("1234567"), "n = 1: every digit alone"
assert digit_groups("12", 3) == ["12"], "shorter than a group: one group"
assert digit_groups("", 3) == [], "no digits, no groups"
assert digit_groups("123456", 3) == ["123", "456"]
```
