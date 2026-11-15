+++
slug = "image-tokens"
tier = "core"
review = "checked"
code = ["image-tokens"]

why = "Turning images into token ids lets the same next-token machinery that writes text also make pictures."
key_points = ["A codebook is a learned table of allowed vectors", "Each latent is replaced by its nearest entry", "That entry's index is the image token id"]

[pretest]
question = "A latent lies almost exactly between two codebook entries. What happens to it?"
answer = "It snaps to the nearer one; the small difference is lost."

[mistake]
wrong = "An image token still holds that patch's exact detail."
right = "It holds only the id of the nearest codebook entry: (0.8, 0.3) becomes id 1, the decoder sees (1, 0), and the difference is gone."

[paper]
title = "Neural Discrete Representation Learning"
authors = ["Aaron van den Oord", "Oriol Vinyals", "Koray Kavukcuoglu"]
venue = "NIPS 2017"
year = 2017
arxiv = "1711.00937"
doi = ""
url = ""

[viz]
bespoke = "codebook"
[viz.params]
mode = "nearest"
entries = [[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]]
latent = [0.8, 0.3]

[[cards]]
id = "predict-latent-sits-almost-exactly"
type = "predict"
front = "A latent sits almost exactly between two codebook entries. What does quantization do to it?"
back = "Snaps it to whichever entry is nearer; the small difference is lost."

[[cards]]
id = "name-table-allowed-vectors-called"
type = "name"
front = "Why is the table of allowed vectors called a codebook?"
back = "Each id (code) names one allowed vector, like a lookup table."

[[cards]]
id = "predict-32-32-grid-latents"
type = "predict"
front = "A 32 × 32 grid of latents is quantized. How many token ids is the image?"
back = "1,024: one per grid position."

[[explainers]]
title = "Understanding VQ-VAE (DALL-E Explained Pt. 1)"
by = "Machine Learning at Berkeley"
url = "https://mlberkeley.substack.com/p/vq-vae"
kind = "article"
note = "Illustrated codebook lookup and the losses that train it, aimed at newcomers."

[[explainers]]
title = "From Autoencoder to Beta-VAE — VQ-VAE and VQ-VAE-2"
by = "Lilian Weng"
url = "https://lilianweng.github.io/posts/2018-08-12-vae/#vq-vae-and-vq-vae-2"
kind = "article"
note = "Short, precise section: nearest-neighbour lookup, straight-through gradient, codebook loss."

[[explainers]]
title = "Generative modelling in latent space"
by = "Sander Dieleman"
url = "https://sander.ai/2025/04/15/latents.html"
kind = "article"
note = "Why images are tokenised before generation; discrete vs continuous latents, from a leading practitioner."
+++

## In one sentence
Vector quantization (VQ) replaces each squeezed patch vector with its nearest entry in a fixed codebook, so an image becomes a list of token ids.

## Picture it
Painting by numbers with 512 crayons: each patch gets the closest crayon, and you write down only its number. Breaks down where: the crayons (codebook entries) are learned, not bought.

## How it works
The encoder turns each patch into a latent vector. The codebook is a table of K vectors, like an embedding table. Each latent is swapped for the nearest codebook vector, and that row's number is its token id. For N latents of d numbers each (`argmin` gives the position of the smallest value):

```python
diff = z.view(z.size(0), 1, -1) - codebook.view(1, codebook.size(0), -1)  # (N, K, d)
dist = (diff * diff).sum(dim=-1)        # (N, K) squared distances
ids = dist.argmin(dim=-1)               # (N,) the nearest entry: a token id
```

The decoder rebuilds the image from the chosen entries, and next-token models can generate images as id sequences. Snapping to an entry has no useful gradient, so training copies the decoder's gradient straight past it to the encoder: the straight-through trick.

## Worked example
Codebook: 0 = (0, 0), 1 = (1, 0), 2 = (0, 1). Latent z = (0.8, 0.3).
Squared distance: square the difference in each coordinate, then add.
To 0: 0.8 × 0.8 + 0.3 × 0.3 = 0.73. To 1: 0.2 × 0.2 + 0.3 × 0.3 = 0.13. To 2: 0.8 × 0.8 + 0.7 × 0.7 = 1.13.
Nearest is entry 1: the token id is 1, and z is replaced by (1, 0).

```python check
import multimodal as mm
codebook = torch.tensor([[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]])
ids, entries = mm.quantize(torch.tensor([[0.8, 0.3]]), codebook)
assert ids.tolist() == [1] and entries.tolist() == [[1.0, 0.0]]
d = ((torch.tensor([0.8, 0.3]) - codebook) ** 2).sum(dim=-1)
assert torch.allclose(d, torch.tensor([0.73, 0.13, 1.13]))
```

## The name
- **quantize**: round to one of a few allowed values, like rounding 0.8 to 1, but for whole vectors.
- **codebook**: the table of allowed vectors: a learned vocabulary of image pieces.

## Try it
```python
import multimodal as mm
codebook = torch.tensor([[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]])
z = torch.tensor([[0.8, 0.3], [0.1, 0.9], [0.4, 0.4]])
ids, entries = mm.quantize(z, codebook)
print("token ids:", ids.tolist())
print("rebuilt from:", entries.tolist())
# Change: add a 4th entry (0.5, 0.5). Predict the third id.
```

## Break it
- Shrink the codebook to its first entry only: predict every token id, and what the decoder can still rebuild.
- Sum `mm.quantize_st(z.requires_grad_(), codebook)[1]`, call `.backward()`, and predict `z.grad`: what did the snap pass back?
