+++
slug = "diffusion"
tier = "core"
review = "checked"
code = ["diffusion"]

why = "Most image generators work this way: start from pure noise and remove a little noise many times."
key_points = ["Noising adds random numbers scaled by a noise size", "A network learns to guess the clean image from a noisy one", "Generation steps toward the guess repeatedly with less noise"]

[pretest]
question = "Jump from pure noise to an image in a single step. What comes out?"
answer = "A blurry average of the training images."

[mistake]
wrong = "To generate, the model keeps adding noise to an image until a picture appears."
right = "Noise is added only in training, to make practice examples. Generation runs backwards: start from pure noise and remove a little each step."

[paper]
title = "Denoising Diffusion Probabilistic Models"
authors = ["Jonathan Ho", "Ajay Jain", "Pieter Abbeel"]
venue = "NeurIPS 2020"
year = 2020
arxiv = "2006.11239"
doi = ""
url = ""

[viz]
bespoke = "denoise-2d"
[viz.params]
field = true

[[cards]]
id = "order-order-diffusion-sampling-run"
type = "order"
front = "In what order does diffusion sampling run these steps?"
items = ["start from pure noise", "guess the clean image", "step toward the guess, keeping less noise", "repeat until no noise is left"]
back = "Noise → guess → step with less noise → repeat."

[[cards]]
id = "predict-sample-giant-step-pure"
type = "predict"
front = "Sample in one giant step from pure noise, with a perfect denoiser. What comes out?"
back = "A blurry average of the training data, not a sharp image."

[[cards]]
id = "name-network-diffusion-model-actually"
type = "name"
front = "What does the network in a diffusion model actually learn?"
back = "To guess the clean image (or the noise) from a noisy one."

[[explainers]]
title = "But how do AI images and videos actually work? — Diffusion Models & DDPM, Learning Vector Fields"
by = "Welch Labs for 3Blue1Brown"
url = "https://www.youtube.com/watch?v=iv-5mZ_9CPY&t=496s"
kind = "video"
note = "Animates a 2-D toy's learned vector field pulling noise onto data; explains DDPM vs DDIM."

[[explainers]]
title = "Diffusion Explainer: Stable Diffusion Explained with Visualization"
by = "Polo Club of Data Science (Georgia Tech)"
url = "https://poloclub.github.io/diffusion-explainer/"
kind = "interactive"
note = "In-browser: watch a real image emerge step by step; change prompt, seed, steps."

[[explainers]]
title = "What are Diffusion Models?"
by = "Lilian Weng"
url = "https://lilianweng.github.io/posts/2021-07-11-diffusion-models/"
kind = "article"
note = "The standard reference for the maths: forward process, training objective, samplers."
+++

## In one sentence
A diffusion model learns to remove a little noise; starting from pure noise and removing it step by step produces a new image.

## Picture it
A sculptor who knows one move: chip the block toward the statue it probably hides, repeat. Breaks down where: nobody plans the statue; it emerges from many small guesses.

## How it works
Gaussian noise is random numbers from a bell curve: mostly small, rarely big (`torch.randn`). Noising an image adds it:

$$x_t = x_0 + \sigma_t \cdot \varepsilon$$

In words: the noisy image x_t is the clean image x_0 plus noise ε (epsilon) times σ_t (sigma), a size that grows with step t.

Training noises clean images by random amounts and trains a network to guess the clean image. To generate, start from pure noise, guess, step part of the way toward the guess, and repeat with less noise. Our toy skips training: for tiny data the best guess is a softmax-weighted average of the points.

## Worked example
Data: two tiny "images" of one number each, −1 and +1. Noisy x = 0.5 at noise size 1.
Closeness score = −(x − point) × (x − point) / 2, where 2 = 2 × noise size × noise size.
For −1: −1.5 × 1.5 / 2 = −1.125. For +1: −0.5 × 0.5 / 2 = −0.125.
Softmax: weights 0.27 and 0.73.
Best guess: 0.27 × (−1) + 0.73 × (+1) = 0.46, leaning toward +1.

```python check
import multimodal as mm
guess, w = mm.optimal_denoiser(torch.tensor([[0.5]]), 1.0, torch.tensor([[-1.0], [1.0]]))
assert [round(v, 2) for v in w[0].tolist()] == [0.27, 0.73]
assert round(guess.item(), 2) == 0.46
assert -1.5 * 1.5 / 2 == -1.125 and -0.5 * 0.5 / 2 == -0.125
```

## The name
- **diffusion**: physics' word for ink spreading through water, the noising direction. The model runs it backwards.
- **denoiser**: the network; guessing the clean image and guessing the noise are equivalent.

## Try it
```python
import multimodal as mm
data = torch.tensor(mm.TOY_DATA)                 # four 2-D "images"
noisy = mm.add_noise(data[:1], 1.0, torch.randn(1, 2))
guess, weights = mm.optimal_denoiser(noisy, 1.0, data)
print("weights over the 4 points:", weights)
print(mm.diffusion_sample(mm.toy_denoiser(data), n_samples=5))  # new samples
# Change: sigmas=mm.noise_levels(3). Predict whether samples still land on data.
```

## Break it
- Sample in one step, `sigmas=[10.0, 0.0]`: predict where the samples land, and why one huge jump gives a blurry average.
- Use one data point, `data[:1]`: predict every sample.
