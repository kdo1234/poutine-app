+++
slug = "vae"
tier = "core"
review = "draft"
code = ["vae"]

why = "Stable Diffusion squeezes images with a VAE, and \"draw a random latent, decode it\" is how many generators start."
key_points = ["The encoder outputs a mean and a spread per latent number", "z = mean + spread × noise lets gradients reach both", "A KL penalty packs every cloud near the standard bell curve"]

[pretest]
question = "An autoencoder squeezes faces into 2 numbers. You pick 2 random numbers and decode them. Do you get a face?"
answer = "Usually not: random points land in gaps no training face used."

[mistake]
wrong = "A VAE is an autoencoder with noise added to its input."
right = "The noise goes into the latent: the encoder outputs a mean and a spread, and a penalty packs every input's cloud near the centre."

[paper]
title = "Auto-Encoding Variational Bayes"
authors = ["Diederik P. Kingma", "Max Welling"]
venue = "ICLR 2014"
year = 2013
arxiv = "1312.6114"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "spread σ of one latent number", y = "KL penalty" }
[[viz.params.series]]
label = "mean 0"
x = [0.1, 0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 2.5, 3.0]
y = [1.808, 0.918, 0.318, 0.069, 0.0, 0.22, 0.807, 1.709, 2.901]
[[viz.params.series]]
label = "mean 1"
x = [0.1, 0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 2.5, 3.0]
y = [2.308, 1.418, 0.818, 0.569, 0.5, 0.72, 1.307, 2.209, 3.401]
[[viz.params.points]]
x = 1.0
y = 0.0
label = "the standard bell curve: no penalty"
[[viz.params.points]]
x = 0.5
y = 0.818
label = "worked example: mean 1, spread 0.5"

[[cards]]
id = "predict-drop-kl-penalty-train"
type = "predict"
front = "Drop the KL penalty and train a VAE only to rebuild its inputs. What happens to each spread σ?"
back = "It shrinks toward 0: every cloud becomes a point, a plain autoencoder again."

[[cards]]
id = "why-draw-z-instead-drawing"
type = "why"
front = "Why draw z as μ + σ · ε instead of drawing z straight from the bell curve?"
back = "Then z is a plain sum, so gradients flow back to μ and σ."

[[cards]]
id = "shape-vae-encoder-gives-each"
type = "shape"
front = "A VAE encoder gives each of 16 images a 4-number latent. What shapes are μ and σ?"
back = "(16, 4) each: a mean and a spread for every latent number."

[[explainers]]
title = "Variational autoencoders."
by = "Jeremy Jordan"
url = "https://www.jeremyjordan.me/variational-autoencoders/"
kind = "article"
note = "Pictures of latent clouds, why the KL term fills the gaps, and the reparameterization trick."

[[explainers]]
title = "Variational Autoencoders"
by = "Arxiv Insights"
url = "https://www.youtube.com/watch?v=9zKuYvjFFS8"
kind = "video"
note = "Fifteen-minute animated walk from plain autoencoders to VAEs and sampling new images."
+++

## In one sentence
A variational autoencoder (VAE) encodes each input as a small cloud of latents, not one point, so random latents decode to new, sensible outputs.

## Picture it
A map where each town is a smudge, not a dot, all crowded around the centre. Breaks down where: the map has one direction per latent number, not two.

## How it works
A plain autoencoder's latents can scatter, leaving gaps that decode to junk. A VAE's encoder outputs a mean μ (mu) and a spread σ (sigma) for each latent number, then draws

$$z = \mu + \sigma \cdot \varepsilon$$

In words: z is the mean plus the spread times ε (epsilon), fresh noise from `torch.randn`. Drawing ε apart is the reparameterization trick: z is a plain sum, so gradients reach μ and σ. The loss is rebuild error plus a KL divergence penalty pulling each cloud toward the standard bell curve (mean 0, spread 1). Packed clouds leave no gaps, so any `torch.randn` latent decodes sensibly.

## Worked example
The encoder's output for one image: μ = [1, 0], σ = [0.5, 1]. The noise: ε = [2, −1].
z = [1 + 0.5 × 2, 0 + 1 × (−1)] = [2, −1].
Penalty per latent number: ½ × (μ² + σ² − 1) − log σ.
First: ½ × (1 + 0.25 − 1) − log 0.5 = 0.125 + 0.693 = 0.82.
Second: ½ × (0 + 1 − 1) − log 1 = 0: already the standard bell curve. Total 0.82.

```python check
import math
import model_families as mf
mu, sigma = torch.tensor([[1.0, 0.0]]), torch.tensor([[0.5, 1.0]])
assert mf.sample_latent(mu, sigma, torch.tensor([[2.0, -1.0]])).tolist() == [[2.0, -1.0]]
assert round(0.5 * (1 + 0.25 - 1) - math.log(0.5), 3) == 0.818 and round(0.125 + 0.693, 2) == 0.82
assert round(mf.kl_to_standard_normal(mu, sigma).item(), 2) == 0.82
assert mf.kl_to_standard_normal(torch.tensor([0.0]), torch.tensor([1.0])).item() == 0.0
assert [round(v, 3) for v in mf.kl_curve([0.5, 1.0], mu=1.0)] == [0.818, 0.5]
```

## The name
- **variational**: from variational inference: fitting a simple stand-in distribution, here each input's cloud.
- **reparameterization**: rewriting the draw as mean + spread × noise, so the randomness sits off the gradient's path.

## Try it
```python
import model_families as mf
mu = torch.tensor([1.0, 0.0], requires_grad=True)
sigma = torch.tensor([0.5, 1.0], requires_grad=True)
z = mf.sample_latent(mu, sigma, torch.tensor([2.0, -1.0]))   # eps drawn outside
z.sum().backward()
print("z:", z.tolist(), " grad mu:", mu.grad.tolist(), " grad sigma:", sigma.grad.tolist())
for s in (1.0, 0.5, 0.1, 0.01):                                # one cloud shrinking to a point
    print("spread", s, "penalty", round(mf.kl_to_standard_normal(torch.tensor([0.0]), torch.tensor([s])).item(), 2))
# Change: mu = 3 with spread 1. Predict the penalty.
```

## Break it
- Draw `z` with `torch.randn` directly instead of `sample_latent`: predict what `mu.grad` becomes.
- Set every spread to 0.01: predict the penalty, and why the VAE is pushed away from being a plain autoencoder.
