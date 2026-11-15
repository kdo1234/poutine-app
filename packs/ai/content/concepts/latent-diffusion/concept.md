+++
slug = "latent-diffusion"
tier = "core"
review = "checked"
code = ["latent-diffusion"]

why = "Running diffusion on squeezed images instead of pixels is what made high-resolution generation affordable."
key_points = ["An autoencoder squeezes images into a small latent once", "All noising and denoising happen on the latent", "The decoder turns the final latent into pixels once"]

[pretest]
question = "When is the decoder run: every denoising step, or once?"
answer = "Once, at the very end."

[mistake]
wrong = "Latent diffusion is a different kind of diffusion with its own way of removing noise."
right = "The diffusion is the same; only what it runs on changes: 16,384 latent numbers instead of 786,432 pixels."

[paper]
title = "High-Resolution Image Synthesis with Latent Diffusion Models"
authors = ["Robin Rombach", "Andreas Blattmann", "Dominik Lorenz", "Patrick Esser", "Björn Ommer"]
venue = "CVPR 2022"
year = 2021
arxiv = "2112.10752"
doi = ""
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [{ id = "noise", label = "noise 64×64×4" }, { id = "prompt", label = "prompt" }, { id = "denoise", label = "denoise ×50" }, { id = "decode", label = "decode once" }, { id = "image", label = "image 512×512×3" }]
edges = [{ from = "noise", to = "denoise" }, { from = "prompt", to = "denoise" }, { from = "denoise", to = "decode" }, { from = "decode", to = "image" }]

[[cards]]
id = "order-order-latent-diffusion-make"
type = "order"
front = "In what order does latent diffusion make an image?"
items = ["start from noise in latent space", "denoise step by step in latent space", "decode to pixels once"]
back = "Noise latent → denoise the latent → decode once."

[[cards]]
id = "predict-latent-has-48-times"
type = "predict"
front = "The latent has 48 times fewer numbers than the pixels. What happens to each denoising step's cost?"
back = "It drops sharply: each step processes 48 times fewer numbers."

[[cards]]
id = "name-latent-diffusion-latent"
type = "name"
front = "In latent diffusion, what is the latent?"
back = "The autoencoder's small middle representation, where all the diffusion runs."

[[explainers]]
title = "The Illustrated Stable Diffusion"
by = "Jay Alammar"
url = "https://jalammar.github.io/illustrated-stable-diffusion/"
kind = "article"
note = "Step-by-step drawings of text encoder, latent denoising loop and decoder, with tensor shapes."

[[explainers]]
title = "Diffusion Explainer: Stable Diffusion Explained with Visualization"
by = "Polo Club of Data Science (Georgia Tech)"
url = "https://poloclub.github.io/diffusion-explainer/"
kind = "interactive"
note = "Shows the 64×64 latent being refined each step, then decoded to the final image."
+++

## In one sentence
Latent diffusion runs all the noising and denoising in an autoencoder's small latent space, then decodes to pixels once at the end.

## Picture it
Planning a mural on a small sketch, then scaling it up once. Breaks down where: the decoder must invent the fine texture, so tiny details such as small text can come out garbled.

## How it works
Pixels are expensive, and diffusion runs its denoiser about 50 times. So train an autoencoder (a VAE) once, encode every training image, and train the diffusion model on the latents instead. To generate, start from noise in latent space and denoise step by step, with the prompt (as CLIP's text vectors) steering every step; then decode once:

```python
latents = ae.encode(images)                     # (M, 2): 2 numbers, not 4
z = diffusion_sample(toy_denoiser(latents), n_samples, dim=latents.size(1))
return ae.decode(z), z                          # decode only at the very end
```

The latent keeps layout and content; the decoder restores texture. Stable Diffusion works this way.

## Worked example
Pixels: 512 × 512 × 3 = 786,432 numbers.
The encoder turns each 8 × 8 square of pixels into 4 numbers: 512 / 8 = 64 squares per side.
Latent: 64 × 64 × 4 = 16,384 numbers.
786,432 / 16,384 = 48 times fewer numbers in every denoising step.
One image: 50 denoiser runs on 16,384 numbers each, then a single decoder run makes the 786,432 pixel values.

```python check
assert 512 // 8 == 64 and 512 * 512 * 3 == 786432 and 64 * 64 * 4 == 16384 and 786432 // 16384 == 48
import multimodal as mm
out, z = mm.latent_diffusion_sample(mm.toy_images(), mm.toy_autoencoder(), 2)
assert tuple(z.shape) == (2, 2) and tuple(out.shape) == (2, 4)
```

## The name
- **latent space**: every possible latent vector; "in latent space" means on the squeezed numbers, not the pixels.
- **Stable Diffusion**: a product name for one latent diffusion model.

## Try it
```python
import multimodal as mm
ae = mm.toy_autoencoder()
images = mm.toy_images()                     # four 4-pixel images
print("latents:", ae.encode(images).tolist())
out, z = mm.latent_diffusion_sample(images, ae, n_samples=3)
print("latents", tuple(z.shape), "-> images", tuple(out.shape))
print(out)
# Change: n_samples=8. Predict whether any image is new.
```

## Break it
- Diffuse on pixels instead, `mm.diffusion_sample(mm.toy_denoiser(images), 3, dim=4)`: predict whether the images differ, and what costs more.
