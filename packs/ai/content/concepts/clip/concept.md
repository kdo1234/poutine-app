+++
slug = "clip"
tier = "core"
review = "checked"
code = ["clip"]

why = "Search, captioning and image generation all need to know which picture matches which words; this is how."
key_points = ["Encode images and captions into vectors of length 1", "Score every image against every caption with dot products", "Train so each true pair scores highest in its row and column"]

[pretest]
question = "In a batch of 32 image-caption pairs, how many wrong captions does each image compete against?"
answer = "31: every other caption in the batch."

[mistake]
wrong = "CLIP looks at a picture and writes a caption for it."
right = "It writes nothing; it only scores matches. Shown a cat photo, it rates \"a cat on a mat\" above \"a dog\"."

[paper]
title = "Learning Transferable Visual Models From Natural Language Supervision"
authors = ["Alec Radford", "Jong Wook Kim", "Chris Hallacy", "Aditya Ramesh", "Gabriel Goh", "et al."]
venue = "ICML 2021"
year = 2021
arxiv = "2103.00020"
doi = ""
url = ""

[viz]
bespoke = "similarity-grid"

[[cards]]
id = "predict-clip-batch-32-pairs"
type = "predict"
front = "In a CLIP batch of 32 pairs, how many wrong captions does each image compete against?"
back = "31: every other caption in the batch."

[[cards]]
id = "name-contrastive-mean-clip"
type = "name"
front = "What does \"contrastive\" mean in CLIP?"
back = "Learning by contrasting the true pair with the other pairs in the batch."

[[cards]]
id = "predict-lower-clip-s-temperature"
type = "predict"
front = "Lower CLIP's temperature. What happens to each image's softmax over captions?"
back = "It sharpens: the best-scoring caption takes more of the probability."

[[explainers]]
title = "CLIP: Connecting text and images"
by = "OpenAI"
url = "https://openai.com/index/clip/"
kind = "article"
note = "The authors' post: the N × N image–caption grid figure and zero-shot classification by captions."

[[explainers]]
title = "But how do AI images and videos actually work? — CLIP / Shared Embedding Space"
by = "Welch Labs for 3Blue1Brown"
url = "https://www.youtube.com/watch?v=iv-5mZ_9CPY&t=217s"
kind = "video"
note = "3Blue1Brown-style animation of image and caption vectors pulled together in one space."

[[explainers]]
title = "Multi-modal ML with OpenAI's CLIP"
by = "Pinecone"
url = "https://www.pinecone.io/learn/series/image-search/clip/"
kind = "article"
note = "Hands-on: encode images and text, then search and classify with the shared space."
+++

## In one sentence
CLIP (contrastive language–image pre-training) trains an image encoder and a text encoder so a picture and its caption land on similar vectors.

## Picture it
A party game: each photo must find its caption in a pile. Breaks down where: it learns what captions usually say, so it can miss counting, left versus right, and word order.

## How it works
Take a batch of N image–caption pairs. Encode them all, rescale each vector to length 1 so only its direction counts, and score every image against every caption with a dot product: an N × N grid whose diagonal holds the true pairs. Divide by a temperature to sharpen, use softmax and cross-entropy along every row and column, with the diagonal as the right answer. Other captions in the batch are free wrong answers. Once trained, it classifies with no labels: score a photo against "a photo of a cat", "a photo of a dog"… and pick the best.

## Worked example
Images (1, 0) and (0, 1); captions (0.8, 0.6) and (0.6, 0.8), all length 1 (0.8 × 0.8 + 0.6 × 0.6 = 1). Temperature 1.
Image 1 · caption 1 = 1 × 0.8 + 0 × 0.6 = 0.8, and · caption 2 = 0.6. Rows: [0.8, 0.6] and [0.6, 0.8].
Row 1 softmax: e^0.8 / (e^0.8 + e^0.6) = 2.23 / (2.23 + 1.82) = 0.55. Loss = −log 0.55 = 0.60.
Every row and column looks alike, so the whole loss is 0.60.
Swap the captions and the right one scores only 0.6: loss 0.80, worse.

```python check
import math, multimodal as mm
images = torch.tensor([[1.0, 0.0], [0.0, 1.0]])
loss, sims = mm.clip_loss(images, torch.tensor([[0.8, 0.6], [0.6, 0.8]]), temperature=1.0)
p = math.exp(0.8) / (math.exp(0.8) + math.exp(0.6))
assert round(math.exp(0.8), 2) == 2.23 and round(math.exp(0.6), 2) == 1.82
assert round(p, 2) == 0.55 and round(loss.item(), 2) == 0.60 and abs(loss.item() + math.log(p)) < 1e-5
swapped, _ = mm.clip_loss(images, torch.tensor([[0.6, 0.8], [0.8, 0.6]]), temperature=1.0)
assert round(swapped.item(), 2) == 0.80
```

## The name
- **contrastive**: it learns by contrast, the right pair versus the wrong pairs in the batch, with no labels.
- **pre-training**: a first big training run whose encoders others reuse.

## Try it
```python
import multimodal as mm
images = torch.tensor([[1.0, 0.0], [0.0, 1.0]])
captions = torch.tensor([[0.8, 0.6], [0.6, 0.8]])
for t in (1.0, 0.1):
    loss, sims = mm.clip_loss(images, captions, temperature=t)
    print(f"temperature {t}: loss {loss.item():.3f}")
print(sims)
best, scores = mm.zero_shot(images[0], captions)    # no labels: which caption fits image 0?
print("pick:", best, scores)
# Change: swap the two captions. Predict whether the loss rises, and the pick.
```

## Break it
- Make both captions identical: predict the loss, and why the pairs can no longer be told apart.
- Multiply one image vector by 10: predict whether the loss changes, given each vector is rescaled to length 1.
