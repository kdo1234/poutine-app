+++
slug = "autoencoder"
tier = "core"
review = "checked"
code = ["autoencoder"]

why = "Images hold far more numbers than text; squeezing them into a few numbers makes every later step cheaper."
key_points = ["An encoder squeezes input to a short latent vector", "A decoder rebuilds the input from the latent", "Training makes the rebuild match, so the latent keeps what matters"]

[pretest]
question = "If an image is squeezed to two numbers and rebuilt, what gets lost?"
answer = "Whatever two numbers can't describe; the rebuild blurs toward typical images."

[mistake]
wrong = "The latent is a tiny, blurry thumbnail of the image."
right = "It's a learned description, not pixels: [4, 2] means \"brightness 4, top brighter by 2\", which the decoder turns back into [3, 3, 1, 1]."

[paper]
title = "Reducing the Dimensionality of Data with Neural Networks"
authors = ["Geoffrey E. Hinton", "Ruslan R. Salakhutdinov"]
venue = "Science 313(5786)"
year = 2006
arxiv = ""
doi = "10.1126/science.1127647"
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[0.5, 0.5, 0.5, 0.5], [0.5, 0.5, -0.5, -0.5]]
rowLabels = ["latent 1: brightness", "latent 2: top vs bottom"]
colLabels = ["top-left", "top-right", "bottom-left", "bottom-right"]
diverging = true
caption = "The toy encoder's weights: each latent number measures how much of one pattern a 2 × 2 image contains. The decoder adds the patterns back."

[[cards]]
id = "predict-autoencoder-2-number-middle"
type = "predict"
front = "An autoencoder with a 2-number middle meets an image unlike its training data. What does the rebuild look like?"
back = "Blurred toward what the two numbers can describe; the rest is lost."

[[cards]]
id = "name-latent-mean-latent-space"
type = "name"
front = "What does \"latent\" mean in latent space?"
back = "Hidden: the compact middle description, not the pixels."

[[cards]]
id = "shape-10-images-4-pixels"
type = "shape"
front = "10 images of 4 pixels are squeezed to 2 numbers each. What shape is the latent?"
back = "(10, 2)"

[[explainers]]
title = "Introduction to autoencoders."
by = "Jeremy Jordan"
url = "https://www.jeremyjordan.me/autoencoders/"
kind = "article"
note = "Friendly diagrams of the bottleneck, undercomplete vs sparse vs denoising autoencoders."

[[explainers]]
title = "From Autoencoder to Beta-VAE"
by = "Lilian Weng"
url = "https://lilianweng.github.io/posts/2018-08-12-vae/#autoencoder"
kind = "article"
note = "Compact reference from plain autoencoder through VAE and VQ-VAE, one family tree."
+++

## In one sentence
An autoencoder squeezes data through a narrow middle and rebuilds it; the few numbers in the middle, the latent, are a compact description.

## Picture it
Describing a photo over the phone in ten words so a friend can sketch it back. Breaks down where: an autoencoder learns which ten words matter; nobody hands it a vocabulary.

## How it works
An encoder maps each input to a short vector, the latent; a decoder maps it back. Training makes the rebuild match the input, so the latent must keep what matters and drop the rest. A variational autoencoder (VAE) also makes nearby latents decode to similar images. Our toy is linear, so its best weights can be computed instead of trained. For M inputs of D numbers each:

```python
def encode(self, x):   # (M, D) -> (M, k): k numbers describe each input
    return x @ self.W.T
def decode(self, z):   # (M, k) -> (M, D): rebuild from the description
    return z @ self.W
```

## Worked example
A 2 × 2 grey image, flattened: [3, 3, 1, 1] (top row bright, bottom row dim).
The toy's two weight rows are patterns: brightness [.5, .5, .5, .5] and top-vs-bottom [.5, .5, −.5, −.5].
Encode = dot with each pattern: 3 × .5 + 3 × .5 + 1 × .5 + 1 × .5 = 4, and 1.5 + 1.5 − .5 − .5 = 2.
The latent is [4, 2]: four numbers became two.
Decode = 4 × brightness + 2 × top-vs-bottom = [2, 2, 2, 2] + [1, 1, −1, −1] = [3, 3, 1, 1]. Exact.

```python check
import multimodal as mm
ae = mm.toy_autoencoder()
x = torch.tensor([[3.0, 3.0, 1.0, 1.0]])
assert ae.encode(x).tolist() == [[4.0, 2.0]]
assert torch.allclose(ae.decode(ae.encode(x)), x)
```

## The name
- **latent**: Latin for "lying hidden": the middle numbers nobody looks at directly. "Latent space" is every possible latent.
- **auto**: the target is the input itself, so no labels are needed.

## Try it
```python
import multimodal as mm
ae = mm.toy_autoencoder()
for img in ([3.0, 3.0, 1.0, 1.0], [1.0, 0.0, 1.0, 0.0]):   # top-bright, then left-bright
    x = torch.tensor([img])
    print(ae.encode(x).tolist(), "->", ae.decode(ae.encode(x)).tolist())
# Change: try [2, 2, 2, 2]. Predict the latent.
```

## Break it
- Look at the left-bright image's rebuild: predict which difference is lost, and why two numbers can't keep everything.
- Build `mm.LinearAutoencoder(mm.pca_weights(mm.toy_images(), 1))` with only one number: predict its `reconstruction_error`.
