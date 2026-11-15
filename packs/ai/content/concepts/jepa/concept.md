+++
slug = "jepa"
tier = "core"
review = "checked"
code = ["jepa"]

why = "Predicting every pixel wastes effort on noise like leaf texture; predicting meaning lets a model learn what matters."
key_points = ["Encode the visible part and the hidden part separately", "Predict the hidden part's embedding, not its pixels", "The target encoder is a slow EMA copy with stop-gradient"]

[pretest]
question = "A leaf's exact texture can't be predicted from the rest of a photo. Must a good model predict it?"
answer = "No: predicting embeddings lets it drop what can't be predicted."

[mistake]
wrong = "A JEPA generates the next frames of a video, like a video model."
right = "It has no decoder: it predicts embeddings, never pixels. V-JEPA 2 plans robot actions with those predictions without drawing a frame."

[paper]
title = "Self-Supervised Learning from Images with a Joint-Embedding Predictive Architecture"
authors = ["Mahmoud Assran", "Quentin Duval", "Ishan Misra", "Piotr Bojanowski", "Pascal Vincent", "Michael Rabbat", "Yann LeCun", "Nicolas Ballas"]
venue = "CVPR 2023"
year = 2023
arxiv = "2301.08243"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
xRange = [0, 20]
[[viz.params.series]]
label = "encoder weight on shape (predictable)"
x = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20]
y = [1.0, 1.128, 1.227, 1.294, 1.339, 1.37, 1.391, 1.406, 1.417, 1.427, 1.437]
[[viz.params.series]]
label = "encoder weight on texture (unpredictable)"
x = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20]
y = [1.0, 0.698, 0.514, 0.376, 0.27, 0.189, 0.131, 0.088, 0.059, 0.039, 0.026]

[[cards]]
id = "predict-jepa-s-hidden-part"
type = "predict"
front = "A JEPA's hidden part has a random texture. After training, what weight does its encoder give texture?"
back = "Close to 0: nothing could predict it, so the encoder drops it."

[[cards]]
id = "name-jepa-predictor-predict"
type = "name"
front = "In JEPA, what does the predictor predict?"
back = "The hidden part's embedding, from the visible part's embedding."

[[cards]]
id = "code-write-jepa-loss-visible"
type = "code"
front = "Write `jepa_loss(visible, hidden, enc, predictor, target_enc)` with a stop-gradient on the target side."
exercise = "jepa-loss"
back = "`guess = visible @ enc.T @ predictor.T`, `goal = (hidden @ target_enc.T).detach()`, mean of summed squared differences."

[[explainers]]
title = "I-JEPA: The first AI model based on Yann LeCun's vision for more human-like AI"
by = "Meta AI"
url = "https://ai.meta.com/blog/yann-lecun-ai-model-i-jepa/"
kind = "article"
note = "Figures of context block, target blocks and predictor; decoded predictions show object parts, not pixels."

[[explainers]]
title = "Introducing the V-JEPA 2 world model and new benchmarks for physical reasoning"
by = "Meta AI"
url = "https://ai.meta.com/blog/v-jepa-2-world-model-benchmarks/"
kind = "article"
note = "Video JEPA plus 62 hours of robot data plans pick-and-place by imagining embeddings of outcomes."
+++

## In one sentence
A JEPA (joint-embedding predictive architecture) guesses a hidden part's embedding from the visible part: meaning, not pixels.

## Picture it
Cover half a photo of a tree and ask "what's behind my hand?". "More branches and leaves" is right; nobody could list every leaf. Breaks down where: the model answers with a vector, not words.

## How it works
Hide part of the input, as in masked prediction. A context encoder embeds the visible part. A target encoder, a slow EMA copy of it with stop-gradient as in BYOL, embeds the hidden part. A predictor guesses that embedding from the visible one; `.detach()` is the stop-gradient:

```python
guess = visible @ enc.T @ predictor.T      # (N, k) predicted embedding of hidden part
goal = (hidden @ target_enc.T).detach()    # (N, k) its real embedding, no gradient
return ((guess - goal) ** 2).sum(dim=-1).mean()
```

The loss compares embeddings, so the encoder can drop detail nobody could predict, like leaf texture; a masked autoencoder pays for it forever. Turned into pictures by a separate decoder, predictions show a dog's head in the right pose, not its exact fur. V-JEPA 2, for video, predicts the embedding after a robot's action, and plans with it.

## Worked example
Visible part [2, 1], hidden [2, −1], each [shape, texture]. Encoder [a, b] gives a × shape + b × texture; the predictor multiplies by 1.
Encoder [1, 1] keeps texture: guess 2 + 1 = 3, goal 2 − 1 = 1, loss (3 − 1)² = 4.
Encoder [1, 0] keeps only shape: guess 2, goal 2, loss 0.
Predicting pixels instead, a coin-flip texture (1 or −1) can't be guessed: the best guess, 0, always costs 1.
Encoder [0, 0] also scores 0: collapse, which the slow target helps prevent.

```python check
import self_supervised as ss
v, h, one = torch.tensor([[2.0, 1.0]]), torch.tensor([[2.0, -1.0]]), torch.tensor([[1.0]])
keep, shape = torch.tensor([[1.0, 1.0]]), torch.tensor([[1.0, 0.0]])
assert 2 + 1 == 3 and 2 - 1 == 1 and (3 - 1) ** 2 == 4
assert abs(ss.jepa_loss(v, h, keep, one, keep).item() - 4.0) < 1e-6
assert ss.jepa_loss(v, h, shape, one, shape).item() == 0.0
assert abs(ss.best_pixel_loss(*ss.toy_pictures()) - 1.0) < 1e-6 and (0 - (-1)) ** 2 == 1
zero = torch.tensor([[0.0, 0.0]])
assert ss.jepa_loss(v, h, zero, one, zero).item() == 0.0
```

## The name
- **joint embedding**: both parts become embeddings and are compared there.
- **predictive**: one embedding is predicted from the other, not matched as in CLIP.

## Try it
```python
import self_supervised as ss
enc, predictor, target_enc, history = ss.jepa_train(steps=20)   # 8 toy pictures
for step in (0, 5, 10, 20):
    loss, shape_w, texture_w = history[step]
    print(f"step {step}: loss {loss:.3f}, weight on shape {shape_w:.2f}, on texture {texture_w:.2f}")
print("best possible pixel loss:", ss.best_pixel_loss(*ss.toy_pictures()))
# Change: decay=0.99, closer to real runs. Predict why the loss falls more slowly.
```

## Break it
- Start with `enc=(0.0, 1.0)`, no weight on shape: predict whether training ever finds the shape, when the target knows none either.

## Exercises
### jepa-loss
Write `jepa_loss(visible, hidden, enc, predictor, target_enc)`: embed and predict from the visible part, embed the hidden part with the target encoder under a stop-gradient, and return the mean over rows of the summed squared differences.

```python
def jepa_loss(visible, hidden, enc, predictor, target_enc):
    ...
```
```python solution
def jepa_loss(visible, hidden, enc, predictor, target_enc):
    guess = visible @ enc.T @ predictor.T
    goal = (hidden @ target_enc.T).detach()
    return ((guess - goal) ** 2).sum(dim=-1).mean()
```
```python test
v = torch.tensor([[2.0, 1.0], [-2.0, 1.0]])
h = torch.tensor([[2.0, -1.0], [-2.0, -1.0]])
enc = torch.tensor([[1.0, 1.0], [0.0, 1.0]], requires_grad=True)
target_enc = torch.tensor([[1.0, 1.0], [0.0, 1.0]], requires_grad=True)
predictor = torch.tensor([[1.0, 0.0], [0.0, 0.5]])
loss = jepa_loss(v, h, enc, predictor, target_enc)
# Row 1: guess [3, 0.5], goal [1, -1] -> 4 + 2.25; row 2: guess [-1, 0.5], goal [-3, -1] -> 4 + 2.25.
assert loss is not None and abs(loss.item() - 6.25) < 1e-6, "sum squared differences per row, then average rows"
loss.backward()
assert target_enc.grad is None, "the target side must get no gradient: use .detach()"
assert enc.grad is not None
```
