+++
slug = "gan"
tier = "core"
review = "draft"
code = ["gan"]

why = "GANs made the first photo-real faces of nobody, and an adversarial loss still sharpens many image and audio decoders."
key_points = ["A generator makes fakes; a discriminator scores real vs fake", "Each trains on the other's mistakes, one step each in turn", "Unstable: the pair can circle, or the generator collapses to few fakes"]

[pretest]
question = "A forger learns only from an inspector's verdicts. What happens if the inspector is easily fooled?"
answer = "The forger stops improving: bad fakes already pass."

[mistake]
wrong = "A GAN's generator learns by copying the training images."
right = "It never sees one: its only signal is the discriminator's verdict on its fakes, passed back as a gradient."

[paper]
title = "Generative Adversarial Networks"
authors = ["Ian J. Goodfellow", "Jean Pouget-Abadie", "Mehdi Mirza", "Bing Xu", "David Warde-Farley", "Sherjil Ozair", "Aaron Courville", "Yoshua Bengio"]
venue = "NIPS 2014"
year = 2014
arxiv = "1406.2661"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "training step", y = "the generator's fake" }
[[viz.params.series]]
label = "the fake (starts at 0)"
x = [0, 20, 40, 60, 80, 100, 120, 140, 160, 180, 200, 220, 240, 260, 280, 300, 320, 340, 360, 380, 400]
y = [0.0, 1.58, 3.01, 3.99, 4.51, 4.54, 4.13, 3.43, 2.71, 2.25, 2.17, 2.43, 2.85, 3.25, 3.5, 3.54, 3.4, 3.15, 2.88, 2.71, 2.67]
[[viz.params.series]]
label = "the real data: 3"
x = [0, 400]
y = [3, 3]

[[cards]]
id = "predict-generator-starts-exactly-real"
type = "predict"
front = "The generator starts exactly on the real data, and the discriminator says 0.5 to everything. What happens next?"
back = "Nothing: neither can improve. It's the game's balance point."

[[cards]]
id = "why-gan-s-generator-never"
type = "why"
front = "Why does a GAN's generator never need to see a real image?"
back = "Its only signal is the discriminator's gradient on its fakes."

[[cards]]
id = "name-mode-collapse-gan"
type = "name"
front = "What is mode collapse in a GAN?"
back = "The generator makes only a few kinds of fakes that fool the discriminator."

[[explainers]]
title = "GAN Lab: Play with Generative Adversarial Networks in Your Browser!"
by = "Polo Club of Data Science (Georgia Tech) and Google"
url = "https://poloclub.github.io/ganlab/"
kind = "interactive"
note = "Train a tiny GAN on 2-D points and watch generator and discriminator move step by step."

[[explainers]]
title = "Generative Adversarial Networks"
by = "Google for Developers (Machine Learning course)"
url = "https://developers.google.com/machine-learning/gan"
kind = "course"
note = "Short chapters on generator, discriminator, loss functions and the common failure modes."
+++

## In one sentence
A GAN (generative adversarial network) trains a generator to turn noise into fakes and a discriminator to catch them, each improving against the other.

## Picture it
A forger and an art inspector: each gets better by beating the other. Breaks down where: the forger never sees a real painting, only the inspector's verdicts.

## How it works
The discriminator is a yes/no classifier giving P(real). Its cross-entropy loss uses label 1 for real images and 0 for fakes. The generator's loss labels its own fakes 1, so it improves exactly when the discriminator is fooled. They take turns, one step each: a minimax game, one minimizing what the other maximizes.

```python
d = -(torch.log(d_real) + torch.log(1 - d_fake)).mean()   # the discriminator's loss
g = -torch.log(d_fake).mean()                             # the generator's loss
```

Training is fragile: the pair can circle, or the generator can settle on a few fakes that work (mode collapse). StyleGAN (2019) made photo-real faces, but diffusion, a steadier plain denoising loss, has largely replaced GANs for images.

## Worked example
Real data: the number 3. A fake: 0. The discriminator: P(real) = sigmoid(1 × x − 1.5).
Real: sigmoid(1.5) = 0.82. Fake: sigmoid(−1.5) = 0.18.
Discriminator loss = −log 0.82 − log(1 − 0.18) = 0.20 + 0.20 = 0.40.
Generator loss = −log 0.18 = 1.70: it's being caught.
Its gradient is negative, so a descent step pushes the fake up, toward 3.

```python check
import math
import model_families as mf
d_real, d_fake = mf.discriminator(torch.tensor([3.0]), 1.0, -1.5), mf.discriminator(torch.tensor([0.0]), 1.0, -1.5)
assert round(d_real.item(), 2) == 0.82 and round(d_fake.item(), 2) == 0.18
assert round(-math.log(0.82), 2) == 0.2 and round(mf.d_loss(d_real, d_fake).item(), 2) == 0.40
assert round(mf.g_loss(d_fake).item(), 2) == 1.70
fake = torch.tensor([0.0], requires_grad=True)
mf.g_loss(mf.discriminator(fake, 1.0, -1.5)).backward()
assert fake.grad[0].item() < 0
```

## The name
- **adversarial**: the two networks are opponents: one's loss is the other's gain.
- **discriminator**: it tells real from fake; also called the critic.
- **mode collapse**: a mode is a common kind of example; the generator collapses onto a few.

## Try it
```python
import model_families as mf
history = mf.toy_gan(steps=200, lr=0.2)          # real data: the number 3
for step in range(0, 201, 20):
    b, w, c = history[step]                       # the fake, and the discriminator's two numbers
    p = mf.discriminator(torch.tensor(b), w, c).item()
    print(step, "fake:", round(b, 2), " P(real) for the fake:", round(p, 2))
# Change: lr=0.5. Predict whether the fake settles on 3 faster.
```

## Break it
- Start the generator on the answer, `mf.toy_gan(b=3.0)`: predict whether it ever moves, and what the discriminator outputs.
- Give the discriminator a head start, `mf.toy_gan(w=5.0, c=-10.0)`: predict how far past 3 the fake overshoots.
