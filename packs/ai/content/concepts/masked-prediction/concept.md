+++
slug = "masked-prediction"
tier = "core"
review = "checked"
code = ["masked-prediction"]

why = "GPT learned \"mat\" from plain text, with no labels; hiding parts of pictures lets images teach themselves too."
key_points = ["Hide part of the input; train the model to fill it in", "The data supplies its own answers, so nobody writes labels", "Score only the hidden parts; visible ones could just be copied"]

[pretest]
question = "You want to learn from \"the cat sat on the mat\" with no labels. What could you hide and ask for?"
answer = "A word, like \"mat\": the sentence itself holds the answer."

[mistake]
wrong = "Hide only a few patches, so the model has enough to go on."
right = "Pictures repeat themselves: with small gaps, neighbouring pixels give the answer away. A masked autoencoder hides 75%, which forces it to understand the scene."

[paper]
title = "Masked Autoencoders Are Scalable Vision Learners"
authors = ["Kaiming He", "Xinlei Chen", "Saining Xie", "Yanghao Li", "Piotr Dollár", "Ross Girshick"]
venue = "CVPR 2022"
year = 2021
arxiv = "2111.06377"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[9, 1, 1, 0], [1, 0, 0, 1], [1, 0, 0, 1], [0, 1, 1, 9]]
rowLabels = ["row 0", "row 1", "row 2", "row 3"]
colLabels = ["col 0", "col 1", "col 2", "col 3"]
hidden = [[0,0], [0,1], [0,2], [1,0], [1,2], [1,3], [2,0], [2,1], [2,3], [3,1], [3,2], [3,3]]
caption = "A 4 × 4 picture (brightness = row + column) with 12 of 16 cells hidden (dashed), each guessed by copying its visible neighbours. Each number is the squared error the loss counts. The 4 visible cells (row 1 col 1, row 2 col 2, top right, bottom left) are never scored. Corners with no visible neighbour cost 9. Loss 26 / 12 ≈ 2.17; with 15% hidden, copying averages about 0.19."

[[cards]]
id = "name-masked-prediction-called-self"
type = "name"
front = "Why is masked prediction called \"self-supervised\"?"
back = "The data supplies its own answers: the hidden part is the label."

[[cards]]
id = "predict-75-patches-hidden-guess"
type = "predict"
front = "75% of patches are hidden, and the guess for a visible patch is far off. Does the loss change?"
back = "No. Only hidden patches are scored."

[[cards]]
id = "code-write-masked-loss-pred"
type = "code"
front = "Write `masked_loss(pred, target, hidden)`: the squared error per patch, averaged over hidden patches only."
exercise = "masked-mse"
back = "`err = ((pred - target) ** 2).mean(dim=-1)`, then `err[hidden].mean()`."

[[explainers]]
title = "The Illustrated BERT, ELMo, and co. (How NLP Cracked Transfer Learning), section: Masked Language Model"
by = "Jay Alammar"
url = "https://jalammar.github.io/illustrated-bert/"
kind = "article"
note = "Clear figure of BERT hiding 15% of words and predicting each from both sides."

[[explainers]]
title = "Masked Autoencoders Are Scalable Vision Learners"
by = "Kaiming He et al. (Meta FAIR)"
url = "https://arxiv.org/abs/2111.06377"
kind = "article"
note = "Its figures show photos with 75% of patches hidden beside surprisingly good reconstructions."
+++

## In one sentence
Masked prediction hides part of the input and trains a model to fill it in, so the data supplies its own answers.

## Picture it
A fill-in-the-blanks sheet made by covering words in any book: the book is its own answer key. Breaks down where: in a picture, a small gap is filled from its neighbours, so image models cover most of it.

## How it works
No labels needed: hide part of each example and train the model to fill it in. GPT already does this: after "the cat sat on the", the hidden answer is "mat". BERT (Bidirectional Encoder Representations from Transformers) hides 15% of the words, guessing each from both sides. Hide 15% of a picture and each gap can be copied from its neighbours. So a masked autoencoder (MAE) hides 75% of an image's patches, encodes the visible quarter, and a decoder rebuilds the rest. Only hidden patches are scored (`err[hidden]` keeps their rows); visible ones could just be copied:

```python
err = ((pred - target) ** 2).mean(dim=-1)   # (N,) one error per patch
return err[hidden].mean()                   # average over hidden patches only
```

## Worked example
Four patches, one brightness number each: 5, 7, 6, 2. Hide 3 of the 4 (75%); patch 1 stays visible.
The model guesses 5, 6, 6, 4 (patch 1 just copied).
Hidden errors: (6 − 7)² = 1, (6 − 6)² = 0, (4 − 2)² = 4.
Loss = (1 + 0 + 4) / 3 ≈ 1.67. Patch 1 is never scored, whatever its guess.

```python check
import self_supervised as ss
target = torch.tensor([[5.0], [7.0], [6.0], [2.0]])
guess = torch.tensor([[5.0], [6.0], [6.0], [4.0]])
hidden = torch.tensor([False, True, True, True])
assert (6 - 7) ** 2 == 1 and (6 - 6) ** 2 == 0 and (4 - 2) ** 2 == 4 and round(5 / 3, 2) == 1.67
assert abs(ss.masked_loss(guess, target, hidden).item() - 5 / 3) < 1e-6
wild = torch.tensor([[99.0], [6.0], [6.0], [4.0]])        # a bad guess for the visible patch
assert abs(ss.masked_loss(wild, target, hidden).item() - 5 / 3) < 1e-6
```

## The name
- **self-supervised**: the right answers come from the data itself, not from people labelling it.
- **mask**: a cover over the hidden part, like masking tape.

## Try it
```python
import self_supervised as ss
picture = ss.ramp_picture()                               # 4 x 4, brightness = row + column
for ratio in (0.15, 0.75):
    losses = [ss.copy_loss(picture, ss.random_mask(16, ratio).view(4, 4)).item() for _ in range(100)]
    print(f"{ratio:.0%} hidden: copying neighbours scores {sum(losses) / 100:.2f} on average")
hidden = ss.random_mask(16, 0.75).view(4, 4)              # True = hidden
print(hidden.int())
print(ss.fill_from_neighbours(picture, hidden))           # no learning: copy visible neighbours
# Change: ratio 0.5. Predict where its average lands.
```

## Break it
- Set the ratio to 1.0: predict what copying can do when no cell is visible.
- Score every patch instead of `err[hidden]`: predict how a model could lower that loss without understanding anything.

## Exercises
### masked-mse
Write `masked_loss(pred, target, hidden)`: square each patch's errors, average them per patch, then average over the hidden patches only.

```python
def masked_loss(pred, target, hidden):
    ...
```
```python solution
def masked_loss(pred, target, hidden):
    err = ((pred - target) ** 2).mean(dim=-1)
    return err[hidden].mean()
```
```python test
target = torch.tensor([[5.0, 1.0], [7.0, 1.0], [6.0, 1.0], [2.0, 1.0]])
guess = torch.tensor([[99.0, 1.0], [6.0, 1.0], [6.0, 1.0], [4.0, 3.0]])
hidden = torch.tensor([False, True, True, True])
# Per-patch errors of the hidden patches: (1 + 0) / 2, 0, (4 + 4) / 2 -> mean 1.5.
out = masked_loss(guess, target, hidden)
assert out is not None and abs(out.item() - 1.5) < 1e-6, "average each patch's squared error, then over hidden patches only"
# Edge case: one hidden patch; the huge error on visible patch 1 must not count.
only_last = torch.tensor([False, False, False, True])
assert abs(masked_loss(guess, target, only_last).item() - 4.0) < 1e-6
```
