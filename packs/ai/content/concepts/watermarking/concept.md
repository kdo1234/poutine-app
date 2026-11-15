+++
slug = "watermarking"
tier = "core"
review = "draft"
code = ["watermarking"]

why = "Guessing from style can't reliably tell AI text from human text; a watermark adds a signal you can count."
key_points = ["The previous token and a key split the vocabulary: green, red", "Sampling nudges green logits up by δ", "Detection counts green tokens; paraphrasing weakens the signal"]

[pretest]
question = "Can a program reliably tell whether a paragraph was written by a model, just from its style?"
answer = "No: style-based detectors misfire often; a watermark planted during sampling is far easier to check."

[mistake]
wrong = "AI-text detectors can reliably tell whether any text was written by a model."
right = "Without a watermark they guess from style and misfire; OpenAI withdrew its classifier in 2023 for low accuracy."

[paper]
title = "A Watermark for Large Language Models"
authors = ["John Kirchenbauer", "Jonas Geiping", "Yuxin Wen", "Jonathan Katz", "Ian Miers", "Tom Goldstein"]
venue = "ICML 2023"
year = 2023
arxiv = "2301.10226"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
xRange = [6, 36]
[[viz.params.series]]
label = "watermarked text (δ = 4): z grows with length"
x = [6, 12, 18, 24, 30, 36]
y = [2.45, 3.46, 3.77, 4.49, 5.11, 5.67]
[[viz.params.series]]
label = "unmarked text (δ = 0): z stays near 0"
x = [6, 12, 18, 24, 30, 36]
y = [0.0, 0.58, 0.47, 0.41, 0.0, 0.33]
[[viz.params.series]]
label = "flag above z = 4"
x = [6, 36]
y = [4, 4]

[[cards]]
id = "predict-paraphraser-rewrites-every-other"
type = "predict"
front = "A paraphraser rewrites every other word of watermarked text. What happens to its z-score?"
back = "It falls toward 0: swapped tokens, and the tokens after them, lose the green bias."

[[cards]]
id = "name-green-list-watermark-detector"
type = "name"
front = "What does a green-list watermark detector need?"
back = "The secret key and the text; not the model."

[[cards]]
id = "code-write-z-score-green"
type = "code"
front = "Write `z_score(green, T, gamma)`: how far a green count sits above chance, in typical wobbles."
exercise = "watermark-z"
back = "`(green - gamma * T) / math.sqrt(T * gamma * (1 - gamma))`, and `0.0` when `T == 0`."

[[explainers]]
title = "A Watermark for LLMs"
by = "Tom Goldstein's group, University of Maryland (Hugging Face Space)"
url = "https://huggingface.co/spaces/tomg-group-umd/lm-watermarking"
kind = "interactive"
note = "Generate with and without the watermark, then run the detector and read the z-score."

[[explainers]]
title = "Introducing SynthID Text"
by = "Hugging Face and Google DeepMind"
url = "https://huggingface.co/blog/synthid-text"
kind = "article"
note = "How Google's production text watermark works, and how to apply and detect it in Transformers."
+++

## In one sentence
A watermark hides a statistical signal in generated text by nudging each token choice; anyone with the key can detect it by counting.

## Picture it
A dealer quietly deals red cards a little more often than chance. One hand proves nothing; 36 cards show the tilt. Breaks down where: swap enough cards (paraphrase) and the tilt fades.

## How it works
Green-list watermark (Kirchenbauer et al. 2023), each step:
1. Hash the previous token with a secret key to seed a random split: a share γ of the vocabulary is green.
2. Add δ to every green logit; softmax and sample as usual.

To detect, count green tokens g among T, using only the key:

$$z = \frac{g - \gamma T}{\sqrt{T \gamma (1 - \gamma)}}$$

In words: how far the count sits above chance, in typical wobbles. Above 4 is flagged.

Paraphrasing erases the signal. Google's SynthID-Text (Dathathri et al. 2024) watermarks Gemini's replies. Without a watermark, detectors guess from style; OpenAI withdrew its classifier in 2023 for low accuracy.

## Worked example
36 scored tokens, γ = 0.5: chance gives 18 green, give or take √(36 × 0.5 × 0.5) = 3.
Watermarked (δ = 4): 35 green. z = (35 − 18) ÷ 3 ≈ 5.67, above 4: flagged.
Unmarked (δ = 0): 19 green, z = (19 − 18) ÷ 3 ≈ 0.33.
Every 4th token replaced: 26 green, z = (26 − 18) ÷ 3 ≈ 2.67: missed.
```python check
import math
import trust as tr
assert math.sqrt(36 * 0.5 * 0.5) == 3 and 0.5 * 36 == 18
marked, plain = tr.generate(36, 4.0), tr.generate(36, 0.0)
assert tr.count_green(marked) == (35, 36) and round(tr.detect(marked)[0], 2) == 5.67 and tr.detect(marked)[1]
assert tr.count_green(plain) == (19, 36) and round(tr.detect(plain)[0], 2) == 0.33
para = tr.paraphrase(marked, every=4)
assert tr.count_green(para) == (26, 36) and round(tr.detect(para)[0], 2) == 2.67 and not tr.detect(para)[1]
curve = [[round(tr.detect(ids[:T + 1])[0], 2) for T in (6, 12, 18, 24, 30, 36)] for ids in (marked, plain)]
assert curve == [[2.45, 3.46, 3.77, 4.49, 5.11, 5.67], [0.0, 0.58, 0.47, 0.41, 0.0, 0.33]]
```

## The name
- **watermark**: after the faint mark pressed into paper; here, hidden in token choices.
- **green list**: the tokens favoured at this step; the rest are the red list.

## Try it
```python
import trust as tr
print("green after 'the':", sorted(tr.VOCAB[i] for i in tr.green_list(0)))
for delta in [0.0, 1.0, 2.0, 4.0]:
    ids = tr.generate(36, delta)
    z, flagged = tr.detect(ids)
    print(f"delta {delta}: {tr.count_green(ids)[0]} of 36 green, z {z:.2f}, flagged {flagged}")
marked = tr.generate(36, 4.0)
print("text:", tr.words(marked[:10]), "...")
print("paraphrased z:", round(tr.detect(tr.paraphrase(marked, every=4))[0], 2), " wrong key z:", round(tr.detect(marked, key=7)[0], 2))
# Change: every=4 to every=8. Predict whether the paraphrased text is flagged.
```

## Break it
- Detect the δ = 4 text with `gamma=0.25`, though it was made with 0.5. Predict whether it is still flagged.

## Exercises

### watermark-z
Write `z_score(green, T, gamma)`: with `T` scored tokens, unmarked text has about `gamma * T` green tokens, give or take `math.sqrt(T * gamma * (1 - gamma))`. Return how many of those wobbles `green` sits above chance, or `0.0` when `T` is 0. `math` is imported.

```python
import math

def z_score(green, T, gamma):
    ...
```
```python solution
import math

def z_score(green, T, gamma):
    if T == 0:
        return 0.0
    return (green - gamma * T) / math.sqrt(T * gamma * (1 - gamma))
```
```python test
assert z_score(18, 36, 0.5) == 0.0, "exactly chance"
assert z_score(30, 36, 0.5) == 4.0, "6 above chance, wobble 3"
assert round(z_score(35, 36, 0.5), 2) == 5.67
assert z_score(12, 36, 0.5) == -2.0, "fewer green than chance: negative"
assert z_score(25, 100, 0.25) == 0.0, "another green share"
assert z_score(0, 0, 0.5) == 0.0, "no tokens: no evidence"
```
