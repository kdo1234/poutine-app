+++
slug = "logit-lens"
tier = "core"
review = "checked"
code = ["logit-lens"]

why = "Reading the middle layers shows where \"mat\" starts to win inside the model, not only the final answer."
key_points = ["Send a middle layer's stream through the final LayerNorm and unembedding", "Early guesses are rough and sharpen toward the real answer", "A probe is a tiny classifier trained on one layer's vectors"]

[pretest]
question = "Only block 1 of 2 has run on \"the cat sat on the\". Can you already ask which word it would predict?"
answer = "Yes: apply the final read-out to its vector. It says \"rug\"."

[mistake]
wrong = "If a probe can read a property from a layer, the model uses that property there."
right = "It only shows the information is readable. The probe learned to read it; the model itself may never look."

[paper]
title = "Eliciting Latent Predictions from Transformers with the Tuned Lens"
authors = ["Nora Belrose", "Igor Ostrovsky", "Lev McKinney", "Zach Furman", "Logan Smith", "Danny Halawi", "Stella Biderman", "Jacob Steinhardt"]
venue = "arXiv preprint"
year = 2023
arxiv = "2303.08112"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
rowLabels = ["after the embedding", "after block 1", "after block 2 (last)"]
colLabels = ["mat", "rug", "moon"]
data = [
  [0.33, 0.33, 0.33],
  [0.21, 0.58, 0.21],
  [0.66, 0.24, 0.10],
]
caption = "The logit lens on the toy stream at the last \"the\": each row is what the model would predict if it stopped there. No preference, then \"rug\", then the real answer \"mat\"."

[[cards]]
id = "predict-multiply-middle-layer-s"
type = "predict"
front = "You multiply a middle layer's stream by 10 before the logit lens. Does its guess change?"
back = "No: the final LayerNorm rescales it to spread 1 first."

[[cards]]
id = "why-tuned-lens-add-small"
type = "why"
front = "Why does the tuned lens add a small learned correction for each layer?"
back = "Middle layers don't quite use the final layer's format; the correction translates."

[[cards]]
id = "code-write-lens-guess-h"
type = "code"
front = "Write `lens_guess(h, W, words)`: LayerNorm `h`, score every word with `W`, return the top word."
exercise = "lens-guess"
back = "`u = (h - h.mean()) / h.var(unbiased=False).sqrt()`, then `words[(W @ u).argmax().item()]`."

[[explainers]]
title = "interpreting GPT: the logit lens"
by = "nostalgebraist (LessWrong)"
url = "https://www.lesswrong.com/posts/AcKRB8wDpdaN6v6ru/interpreting-gpt-the-logit-lens"
kind = "article"
note = "The original post: GPT-2's guess at every layer, drawn as grids that sharpen toward the output."

[[explainers]]
title = "Tuned Lens"
by = "Belrose et al. (EleutherAI)"
url = "https://tuned-lens.readthedocs.io/en/latest/"
kind = "docs"
note = "Diagram of the logit lens next to the tuned lens's per-layer translators, with code to try both."

[[explainers]]
title = "Do Large Language Models learn world models or just surface statistics?"
by = "K. Li (The Gradient)"
url = "https://thegradient.pub/othello/"
kind = "article"
note = "Probes read an Othello board from a model's activations; editing them changes its moves."
+++

## In one sentence
The logit lens reads a middle layer's residual stream with the model's own final read-out: what would it predict if it stopped here?

## Picture it
Peeking at a student's scratch paper halfway through a sum: the answer is taking shape. Breaks down where: scratch paper uses the answer's notation; middle layers only roughly use the final layer's format, so early readings can mislead.

## How it works
Every block adds its edits to one residual stream. After the last block, the final LayerNorm and the unembedding (`lm_head`) turn it into logits. The logit lens (nostalgebraist, 2020) applies that read-out after a middle block:

```python
def logit_lens(H, W):   # H: (L, C) the stream after each layer; W: (V, C) unembedding
    return torch.softmax(final_norm(H) @ W.T, dim=-1)   # (L, V): each layer's guess
```

The tuned lens (Belrose et al., 2023) first sends each layer through a small learned correction. A probe (Alain and Bengio, 2016) asks a narrower question: train a tiny classifier on one layer's vectors, leaving the model unchanged. If it reads "is this a noun?", that information is there.

## Worked example
Unembedding rows (C = 4): mat [1, 1, 0, 0], rug [1, 0, 0, 0], moon [0.05, 0.05, 0, 0].
After block 1, the stream at the last "the" is [2, −2, 2, −2]: mean 0, spread 2, so LayerNorm halves it: [1, −1, 1, −1].
Logits: mat 1 − 1 = 0, rug 1, moon 0. Softmax: rug e¹ ÷ (e⁰ + e¹ + e⁰) = e ÷ (1 + e + 1) ≈ 0.58. Block 1 would say "rug".
After block 2: [4, 4, −4, −4] → LayerNorm [1, 1, −1, −1] → mat 2, rug 1, moon 0.1 → 0.66, 0.24, 0.10: "mat".

```python check
import math
import interpretability as ip
W, H = ip.lens_toy()
assert torch.allclose(ip.final_norm(H[1:2]), torch.tensor([[1.0, -1.0, 1.0, -1.0]]), atol=1e-4)
assert torch.allclose(ip.final_norm(H[1:2]) @ W.T, torch.tensor([[0.0, 1.0, 0.0]]), atol=1e-4)
assert round(math.e / (math.e + 2), 2) == 0.58 and ip.lens_table(H, W)[1]["rug"] == 0.58
assert torch.allclose(ip.final_norm(H[2:3]) @ W.T, torch.tensor([[2.0, 1.0, 0.1]]), atol=1e-4)
assert ip.lens_table(H, W)[2] == {"mat": 0.66, "rug": 0.24, "moon": 0.1}
```

## The name
- **logit lens**: a lens onto the stream, made from the logits step.
- **probe**: an instrument pushed in to measure one thing, like a thermometer.
- **tuned lens**: the logit lens plus a learned correction per layer.

## Try it
```python
import interpretability as ip
W, H = ip.lens_toy()                   # unembedding (mat, rug, moon); the stream after 3 layers
for name, row in zip(["embedding", "block 1", "block 2"], ip.lens_table(H, W)):
    print(name, row)
print("block 1, stream x 10:", ip.lens_table(10 * H, W)[1])
tokens, Hp, noun = ip.probe_data()     # block 1's stream at each token; 1 = noun
w, b = ip.train_probe(Hp, noun)
print("probe weights:", [round(v, 2) for v in w.tolist()])
print("probe accuracy:", ip.probe_accuracy(Hp, noun, w, b))
# Change: steps=0 in train_probe. Predict the accuracy.
```

## Break it
- Skip the LayerNorm (`torch.softmax(H @ W.T, dim=-1)`): predict how sure block 2 looks about "mat" now, and why that reading is off.

## Exercises
### lens-guess
Write `lens_guess(h, W, words)`: apply the final LayerNorm to one stream vector `h` (subtract its mean, divide by its spread), score every word with the rows of `W`, and return the word with the highest score.

```python
def lens_guess(h, W, words):
    ...
```
```python solution
def lens_guess(h, W, words):
    u = (h - h.mean()) / h.var(unbiased=False).sqrt()   # final LayerNorm: mean 0, spread 1
    scores = W @ u                                       # one logit per word
    return words[scores.argmax().item()]
```
```python test
import interpretability as ip
W, H = ip.lens_toy()
words = ["mat", "rug", "moon"]
assert lens_guess(H[1], W, words) is not None
assert lens_guess(H[1], W, words) == "rug", "block 1 would say rug"
assert lens_guess(H[2], W, words) == "mat", "block 2: the real answer"
assert lens_guess(100 * H[1], W, words) == "rug", "LayerNorm removes the size"
assert lens_guess(H[1] + 5, W, words) == "rug", "subtract the mean too: [7, 3, 7, 3] would say mat"
assert lens_guess(torch.tensor([3.0, 1.0, -1.0, -3.0]), W, words) == "mat"
```
