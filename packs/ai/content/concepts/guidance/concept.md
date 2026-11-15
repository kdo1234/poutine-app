+++
slug = "guidance"
tier = "core"
review = "checked"
code = ["guidance"]

why = "It is the knob that makes an image actually follow its prompt, and why too much looks overcooked."
key_points = ["Make two denoising guesses: with the prompt and without it", "Move from the no-prompt guess past the prompt guess, scaled", "Higher scale follows the prompt more, with less variety"]

[pretest]
question = "With a guidance scale of 0, how much does the image follow its prompt?"
answer = "Not at all: it is an unprompted sample."

[mistake]
wrong = "A higher guidance scale always gives a better, more accurate image."
right = "Going past the prompt guess is the point, but too far ruins it: well above the usual 5 to 8, colours turn harsh, images samey."

[paper]
title = "Classifier-Free Diffusion Guidance"
authors = ["Jonathan Ho", "Tim Salimans"]
venue = "NeurIPS 2021 Workshop on Deep Generative Models and Downstream Applications"
year = 2022
arxiv = "2207.12598"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
equalAspect = true
points = [{ x = -2.0, y = 1.0, label = "top" }, { x = 2.0, y = 1.0, label = "top" }, { x = -1.0, y = -2.0, label = "bottom" }, { x = 1.0, y = -2.0, label = "bottom" }, { x = 1.0, y = 0.0, label = "noisy x" }]
arrows = [{ from = [1.0, 0.0], to = [1.59, 0.13], label = "u: no prompt" }, { from = [1.0, 0.0], to = [0.76, -2.0], label = "c: prompt 'bottom'" }, { from = [1.59, 0.13], to = [-0.89, -6.25], label = "g = u + 3(c − u)", dashed = true }]

[[cards]]
id = "predict-guidance-scale-0-much"
type = "predict"
front = "With guidance scale 0, how much does the image follow the prompt?"
back = "Not at all: it's a no-prompt sample."

[[cards]]
id = "predict-no-prompt-guess-1"
type = "predict"
front = "No-prompt guess 1, with-prompt guess 2, guidance scale 4. What is the guided guess?"
back = "5 = 1 + 4 × (2 − 1)."

[[cards]]
id = "name-called-classifier-free-guidance"
type = "name"
front = "Why is it called classifier-free guidance?"
back = "It steers with the model's own no-prompt guess, not a separate classifier."

[[explainers]]
title = "Guidance: a cheat code for diffusion models"
by = "Sander Dieleman"
url = "https://sander.ai/2022/05/26/guidance.html"
kind = "article"
note = "The best-known intuition piece: why guidance trades diversity for fidelity, with image grids."

[[explainers]]
title = "But how do AI images and videos actually work? — Guidance"
by = "Welch Labs for 3Blue1Brown"
url = "https://www.youtube.com/watch?v=iv-5mZ_9CPY&t=1802s"
kind = "video"
note = "Animates the with- and without-prompt arrows and the extended guided arrow; negative prompts too."

[[explainers]]
title = "Diffusion Explainer: Stable Diffusion Explained with Visualization"
by = "Polo Club of Data Science (Georgia Tech)"
url = "https://poloclub.github.io/diffusion-explainer/"
kind = "interactive"
note = "Slide the guidance scale and watch the same prompt's image change."
+++

## In one sentence
Classifier-free guidance (CFG) makes an image follow its prompt more strongly by exaggerating the difference between denoising with and without the prompt.

## Picture it
Seasoning to taste: compare the dish with and without garlic, then add more garlic than the recipe says. Breaks down where: too much ruins it: oversaturated colours and stiff, samey images.

## How it works
The denoiser is trained with the caption sometimes blanked, so it can make both guesses. At every sampling step, make both, then:

$$g = u + s \cdot (c - u)$$

In words: start from the no-prompt guess u and move s times the gap toward the with-prompt guess c. Scale s = 0 ignores the prompt, s = 1 is just the with-prompt guess, and image apps often use 5 to 8. It costs two denoiser runs per step. In the picture (noise size 1), g runs from u through c and far past it: scale 3 overshoots the data.

## Worked example
No-prompt guess u = 0.2, with-prompt guess c = 0.6, scale s = 3.
The gap c − u = 0.4.
Guided guess: 0.2 + 3 × 0.4 = 1.4, past c, further in the prompt's direction.
With s = 1: 0.2 + 1 × 0.4 = 0.6, just c.

```python check
import multimodal as mm
g = mm.guided_logits(torch.tensor([0.6]), torch.tensor([0.2]), 3.0)
assert round(g.item(), 4) == 1.4
assert round(mm.guided_logits(torch.tensor([0.6]), torch.tensor([0.2]), 1.0).item(), 4) == 0.6
```

## The name
- **classifier-free**: an older method steered with a separate classifier (a model that labels images); this needs none.
- **guidance scale**: the knob s, often labelled "CFG scale" in image apps.

## Try it
```python
import multimodal as mm
data, labels = torch.tensor(mm.TOY_DATA), mm.TOY_LABELS   # caption 1 = the bottom two points
for scale in (0.0, 1.0, 3.0):
    guide = lambda x, s: mm.guided_denoiser(x, s, data, labels, 1, scale)
    out = mm.diffusion_sample(guide, n_samples=6)
    print(scale, "share at the bottom:", (out[:, 1] < 0).float().mean().item())
# Change: scale -1. Predict where the samples end up.
```

## Break it
- Print `mm.guided_denoiser(torch.zeros(1, 2), 2.0, data, labels, 1, 30.0)`: predict how far past the data points the guess lands.
