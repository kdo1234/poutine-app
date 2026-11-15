+++
slug = "diffusion-language-models"
tier = "core"
review = "checked"
code = ["diffusion-language-models"]

why = "A GPT writes one token per pass; un-masking writes several per pass, using words on both sides."
key_points = ["Start from all [MASK]; each step, guess every masked position", "Keep the most confident guesses; the rest stay masked", "Several tokens per step, two-sided context; fixed length, or block by block"]

[pretest]
question = "A model can fill a blank using the words on both sides of it. Must it write its answer left to right?"
answer = "No: it can fill the easiest blanks first, anywhere."

[mistake]
wrong = "A diffusion language model adds noise to word vectors, the way image diffusion adds noise to pixels."
right = "In LLaDA the noise is masking: tokens are hidden, not blurred, and un-masked a few at a time."

[paper]
title = "Large Language Diffusion Models"
authors = ["Shen Nie", "Fengqi Zhu", "Zebin You", "Xiaolu Zhang", "Jingyang Ou", "Jun Hu", "Jun Zhou", "Yankai Lin", "Ji-Rong Wen", "Chongxuan Li"]
venue = "arXiv preprint"
year = 2025
arxiv = "2502.09992"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[0.6, 0.5, 0.3, 0.2, 0.4], [0.0, 0.0, 0.5, 0.2, 0.4], [0.0, 0.0, 0.0, 0.6, 0.0]]
rowLabels = ["step 1", "step 2", "step 3"]
colLabels = ["it", "sat", "on", "the", "mat"]
caption = "The hand-made predictor's confidence in each still-masked word (0 = already un-masked). Each step keeps the top 2; \"the\" reaches 0.6 once both its neighbours are known."

[[cards]]
id = "why-diffusion-language-model-like"
type = "why"
front = "In a diffusion language model like LLaDA, what plays the part of noise?"
back = "Masking: tokens are hidden, then un-masked a few at a time."

[[cards]]
id = "predict-5-token-answer-all"
type = "predict"
front = "A 5-token answer, all 5 un-masked in one step. How many passes, and what's the risk?"
back = "One pass, but positions guessed together can mix two good answers."

[[cards]]
id = "code-write-pick-conf-known"
type = "code"
front = "Write `pick(conf, known, n)`: the positions of the `n` most confident guesses that are still masked."
exercise = "pick-to-unmask"
back = "`torch.topk(conf.masked_fill(known > 0, float(\"-inf\")), n).indices`: known positions can never win."

[[explainers]]
title = "How to Build a Diffusion Language Model"
by = "Kuleshov Group (Volodymyr Kuleshov et al.)"
url = "https://kuleshov-group.github.io/blog/blog/2026/how-to-build-a-diffusion-language-model/"
kind = "article"
note = "Illustrated path from image diffusion to masked 'unmasking transformers' and today's diffusion LLMs."

[[explainers]]
title = "Large Language Diffusion Models (LLaDA)"
by = "Nie et al., Renmin University and Ant Group"
url = "https://ml-gsai.github.io/LLaDA-demo/"
kind = "article"
note = "Project page with an animation of an 8B model un-masking an answer step by step."
+++

## In one sentence
A diffusion language model starts from a row of [MASK] tokens and un-masks its most confident guesses, several per step, until the answer is complete.

## Picture it
A crossword: fill in your surest answers first; each gives letters that make its neighbours easier. Breaks down where: you can erase a crossword answer; the model never erases a word it kept.

## How it works
Training is masked prediction with a random share hidden, from almost none to all, and no causal mask: every position sees both sides.

To generate, fix the length and start fully masked. Each step, the model guesses every masked position and keeps the most confident guesses; the rest stay masked. More per step means fewer passes but more parallel-decoding mix-ups. LLaDA (Large Language Diffusion with mAsking, 2025), at 8 billion parameters, rivalled autoregressive models its size.

Block diffusion (2025) removes the fixed length: it un-masks one block of tokens at a time, left to right, keeping finished blocks, so answers can run on.

## Worked example
"Where did the cat sit?" 5 masked slots; a hand-made predictor gives each a guess and a confidence; keep 2 per step.
Step 1: it 0.6, sat 0.5, on 0.3, the 0.2, mat 0.4. Keep "it" and "sat".
Each known neighbour adds 0.2. Step 2: on 0.3 + 0.2 = 0.5, the 0.2, mat 0.4. Keep "on" and "mat".
Step 3: the 0.2 + 0.2 + 0.2 = 0.6, helped by "on" on its left and "mat" on its right.
3 passes instead of 5, and "the" used the word after it.

```python check
import frontier as fr
words, base = fr.unmask_example()
steps = fr.unmask(base, per_step=2)
assert [picked for picked, _ in steps] == [[0, 1], [2, 4], [3]]
assert [conf for _, conf in steps] == [[0.6, 0.5, 0.3, 0.2, 0.4], [0.0, 0.0, 0.5, 0.2, 0.4], [0.0, 0.0, 0.0, 0.6, 0.0]]
assert round(0.3 + 0.2, 2) == 0.5 and round(0.2 + 0.2 + 0.2, 2) == 0.6
assert len(steps) == 3 and len(fr.unmask(base, per_step=1)) == 5
```

## The name
- **diffusion**: masking plays the part of noise; un-masking is denoising.
- **[MASK]**: a special token meaning "hidden: fill me in".

## Try it
```python
import frontier as fr
words, base = fr.unmask_example()        # "it sat on the mat"; confidences with no context
for per_step in [1, 2, 5]:
    steps = fr.unmask(base, per_step=per_step)
    print(f"{per_step} per step: {len(steps)} passes")
    for row in fr.show_steps(words, steps):
        print("   ", row)
# Change: boost=0.0 (neighbours don't help). Predict the order the words appear in.
```

## Break it
- Set `base = torch.tensor([0.2, 0.3, 0.4, 0.5, 0.6])` with one word per step. Predict: which word comes first, and does it write left to right?

## Exercises
### pick-to-unmask
Write `pick(conf, known, n)`: `conf` holds each position's confidence, `known` is 1.0 where the word is already un-masked. Return the positions of the `n` most confident masked ones.

```python
def pick(conf, known, n):
    ...
```
```python solution
def pick(conf, known, n):
    return torch.topk(conf.masked_fill(known > 0, float("-inf")), n).indices
```
```python test
conf = torch.tensor([0.9, 0.5, 0.3, 0.2, 0.8])
known = torch.tensor([1.0, 0.0, 0.0, 0.0, 0.0])
got = pick(conf, known, 2)
assert got is not None and sorted(got.tolist()) == [1, 4], "skip known positions, then take the most confident"
assert pick(conf, torch.zeros(5), 1).tolist() == [0]

# Big scores: subtracting a fixed amount from known positions isn't enough; they must never win.
assert sorted(pick(torch.tensor([50.0, 30.0, 45.0]), torch.tensor([0.0, 0.0, 1.0]), 2).tolist()) == [0, 1], "a known position must never be picked"
```
