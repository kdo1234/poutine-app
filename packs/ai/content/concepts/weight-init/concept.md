+++
slug = "weight-init"
tier = "core"
review = "draft"
code = ["weight-init"]

why = "A deep network whose signals blow up or fade before step 1 can't learn; the right starting scale prevents that."
key_points = ["Each layer multiplies the variance by fan_in × std²", "Xavier and He pick std near 1/√fan_in to keep it steady", "GPT-2: std 0.02, and 0.02/√(2 × n_layer) on residual projections"]

[pretest]
question = "A layer adds up 100 inputs, each times a random weight of spread 1. How much wider is the output's spread?"
answer = "About 10 times: the variance grows 100 times, the spread √100."

[mistake]
wrong = "Tiny starting weights are always the safe choice."
right = "Too small fails too: the signal and its gradients fade toward zero over many layers. The right scale depends on each layer's width."

[paper]
title = "Understanding the difficulty of training deep feedforward neural networks"
authors = ["Xavier Glorot", "Yoshua Bengio"]
venue = "AISTATS 2010, Proceedings of Machine Learning Research 9:249–256"
year = 2010
arxiv = ""
doi = ""
url = "https://proceedings.mlr.press/v9/glorot10a.html"

[viz]
primitive = "line"
[viz.params]
axes = { x = "layers passed", y = "spread of the signal (width 128)" }
series = [
  { label = "std 0.0625: variance × 0.5 per layer, fades", x = [0, 1, 2, 3, 4, 5, 6, 7, 8], y = [1.0, 0.707, 0.5, 0.354, 0.25, 0.177, 0.125, 0.088, 0.062] },
  { label = "std 1/√128 ≈ 0.088: variance × 1, steady", x = [0, 1, 2, 3, 4, 5, 6, 7, 8], y = [1, 1, 1, 1, 1, 1, 1, 1, 1] },
  { label = "std 0.125: variance × 2 per layer, blows up", x = [0, 1, 2, 3, 4, 5, 6, 7, 8], y = [1.0, 1.41, 2.0, 2.83, 4.0, 5.66, 8.0, 11.31, 16.0] },
]

[[cards]]
id = "predict-layer-400-inputs-starts"
type = "predict"
front = "A layer with 400 inputs starts with weights of std 0.1. Does the signal's spread grow or shrink?"
back = "Grows: variance × 400 × 0.01 = 4, so the spread doubles each layer."

[[cards]]
id = "formula-he-kaiming-initialization-relu"
type = "formula"
front = "He (Kaiming) initialization for a ReLU layer with fan_in inputs: std = ▢"
back = "√(2 / fan_in): the 2 makes up for ReLU zeroing about half the signal."

[[cards]]
id = "why-gpt-2-start-residual"
type = "why"
front = "Why does GPT-2 start its residual projections at 0.02 / √(2 × n_layer) instead of 0.02?"
back = "Each block adds two outputs to one stream; the shrink stops 24 additions piling up."

[[explainers]]
title = "Initializing neural networks"
by = "deeplearning.ai (AI Notes)"
url = "https://www.deeplearning.ai/ai-notes/initialization/"
kind = "interactive"
note = "Pick an initialization and watch activations and gradients vanish, explode or stay steady layer by layer."

[[explainers]]
title = "Building makemore Part 3: Activations & Gradients, BatchNorm"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=P6sfmUTpUmc"
kind = "video"
note = "Fixes a real network's starting scale by hand, deriving Kaiming init from activation histograms."
+++

## In one sentence
Weight initialization scales each weight's random starting value to the layer's width, so signals keep a steady size through every layer.

## Picture it
People passing on a message: each repeating it a little louder ends in a roar; a little softer, a whisper. Breaks down where: a layer blends hundreds of inputs at once, so its volume depends on how many it adds.

## How it works
A linear layer sums fan_in inputs times random weights. That multiplies the variance (the spread, squared) by fan_in × std², where std (standard deviation) is the weights' spread. Above 1, it compounds and explodes; below 1, it fades.

So pick std near 1/√fan_in. Xavier (Glorot) uses √(2 / (fan_in + fan_out)); He (Kaiming) uses √(2 / fan_in), since ReLU zeroes half the signal. GPT-2 uses 0.02, and shrinks the two projections each block adds to the residual stream by 1/√(2 × n_layer), so their sum stays small.

## Worked example
Width 768, as in GPT-2 small; the inputs have spread 1.
std 1: variance × 768 per layer, so the spread grows about 27.7 times per layer.
std 1/√768 ≈ 0.036: variance × 1, steady. GPT-2's 0.02 gives 768 × 0.0004 ≈ 0.31, and each block's LayerNorm resets its input anyway.
GPT-2 small's 12 blocks add 24 outputs to the stream. Unscaled, each of variance 1: 1 + 24 = 25. At 0.02 ÷ √24 ≈ 0.0041 each adds 1/24 as much: 1 + 1 = 2.
```python check
import math
import training_start as ts
assert ts.variance_gain(768, 1.0) == 768 and round(math.sqrt(768), 1) == 27.7
assert round(1 / math.sqrt(768), 3) == 0.036 and abs(ts.variance_gain(768, 1 / math.sqrt(768)) - 1) < 1e-12
assert round(ts.variance_gain(768, 0.02), 2) == 0.31 and abs(768 * 0.0004 - 0.3072) < 1e-12
assert round(ts.gpt2_std(12, residual_proj=True), 4) == 0.0041 and ts.gpt2_std(12) == 0.02
assert ts.residual_stream_var(12, scaled=False) == 25 and abs(ts.residual_stream_var(12) - 2) < 1e-12
assert abs(ts.xavier_std(768, 768) - 1 / math.sqrt(768)) < 1e-12 and ts.he_std(128) == math.sqrt(2 / 128)
for s, gain in [(0.0625, 0.5), (1 / math.sqrt(128), 1.0), (0.125, 2.0)]:   # the chart: spread = gain ** (k / 2)
    assert abs(ts.variance_gain(128, s) - gain) < 1e-12
assert [round(0.5 ** (k / 2), 3) for k in range(9)][-1] == 0.062 and round(2 ** 4, 2) == 16.0
```

## The name
- **fan-in / fan-out**: inputs per output and outputs per input: 768 and 3072 for the MLP's first layer.
- **Xavier / Kaiming**: first names of Glorot and He, who published the two rules.

## Try it
```python
import training_start as ts
width = 128
for s in [0.0625, 1 / width ** 0.5, 0.125]:
    spreads = ts.activation_stds(width, 8, s)
    print(f"std {s:.4f}, gain {ts.variance_gain(width, s):.2f}:", [round(v, 2) for v in spreads])
he = ts.he_std(width)
print("ReLU layers, He std", round(he, 4), [round(v, 2) for v in ts.activation_stds(width, 8, he, relu=True)])
print("GPT-2 small residual projections:", round(ts.gpt2_std(12, residual_proj=True), 4))
# Change: width to 512. Predict which std now keeps the spread near 1.
```

## Break it
- Use the steady std 1/√128 but with `relu=True`: predict whether the spread holds, shrinks or grows over 8 layers.
