+++
slug = "long-context"
tier = "core"
review = "checked"
code = ["long-context"]

# Position interpolation, the first method: Chen, Wong, Chen, Tian, "Extending Context Window of Large
# Language Models via Positional Interpolation", arXiv 2306.15595 (June 2023); found independently by
# kaiokendev (SuperHOT) the same month.
why = "Slowing RoPE's turns lets a model trained on short text read documents many times longer."
key_points = ["Past its training length, slow RoPE pairs reach unseen angles", "Interpolation turns every pair slower, so angles stay familiar", "YaRN slows only the slow pairs, keeping neighbours distinct"]

[pretest]
question = "A model trained on 2,048 tokens reads position 8,000. Why might its attention break?"
answer = "Its slow RoPE pairs turn to angles it never saw in training."

[mistake]
wrong = "A model trained on 4,000 tokens can read 16,000 if you just give it a bigger window."
right = "Its slow RoPE pairs would reach angles never seen in training; positions must be squeezed back, plus a short fine-tune."

[paper]
title = "YaRN: Efficient Context Window Extension of Large Language Models"
authors = ["Bowen Peng", "Jeffrey Quesnelle", "Honglu Fan", "Enrico Shippole"]
venue = "ICLR 2024"
year = 2023
arxiv = "2309.00071"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "position", y = "angle of a slow pair (degrees)" }
series = [
  { label = "trained speed, 0.04° per position", x = [0, 2048, 4096, 6144, 8192], y = [0, 82, 164, 246, 328] },
  { label = "interpolated, 4 times slower", x = [0, 2048, 4096, 6144, 8192], y = [0, 20.5, 41, 61.4, 82] },
  { label = "largest angle seen in training", x = [0, 2048, 4096, 6144, 8192], y = [82, 82, 82, 82, 82] },
]
points = [
  { x = 2048, y = 82, label = "end of training text" },
  { x = 8192, y = 328, label = "never seen" },
  { x = 8192, y = 82, label = "familiar again" },
]

[[cards]]
id = "predict-slow-pair-turns-0"
type = "predict"
front = "A slow pair turns 0.04° per position and was trained on 2,048 tokens. What angle does position 8,192 reach?"
back = "About 328°, far past the 82° it saw in training."

[[cards]]
id = "name-called-position-interpolation"
type = "name"
front = "Why is it called position *interpolation*?"
back = "Squeezed positions land between trained ones: 8,001 ÷ 4 = 2,000.25."

[[cards]]
id = "why-yarn-leave-fastest-pairs"
type = "why"
front = "Why does YaRN leave the fastest pairs at full speed?"
back = "They already showed every angle in training; slowing them would blur neighbouring positions."

[[explainers]]
title = "Extending the RoPE"
by = "EleutherAI (Honglu Fan, Bowen Peng, Jeffrey Quesnelle)"
url = "https://blog.eleuther.ai/yarn/"
kind = "article"
note = "YaRN's authors walk from position interpolation through NTK-aware scaling to YaRN."

[[explainers]]
title = "Things I'm Learning While Training SuperHOT: Extending context to 8K"
by = "kaiokendev"
url = "https://kaiokendev.github.io/til#extending-context-to-8k"
kind = "article"
note = "The post that first divided RoPE positions by 4 to reach 8K tokens."
+++

## In one sentence
Long-context methods slow RoPE's turns so text longer than the training length lands on familiar angles.

## Picture it
A slow clock hand that only ever swept a quarter of the dial in training: past that, the model is lost. Turn it 4 times slower, and 4 times the text stays in that quarter. Breaks down where: slowing fast hands too blurs neighbouring ticks.

## How it works
Trained on 2,048 tokens, a model never saw its slow pairs turn further than position 2,048 takes them. Past that, attention scores go wrong.

Position interpolation (Chen et al. 2023) divides every position by 4, so position 8,000 turns like 2,000; a short fine-tune on long text follows. But fast pairs, which tell neighbours apart, now differ less between them. YaRN (Yet another RoPE extensioN method) slows only the slow pairs: fast ones already made many full turns in training, so every angle is familiar. DeepSeek-V3 and Qwen use YaRN to reach 128,000 tokens.

## Worked example
Trained on 2,048 tokens; the goal is 8,192, 4 times longer.
A slow pair turning 0.04° per position reached at most 2,048 × 0.04 ≈ 82° in training.
At position 8,192 it would reach 8,192 × 0.04 ≈ 328°, an angle it never saw.
Interpolated, 4 times slower: 8,192 × 0.01 ≈ 82°, back inside what it knows.
A fast pair turning 90° per position made 2,048 × 90 ÷ 360 = 512 full turns. Slowed to 22.5°, neighbours would sit 22.5° apart, not 90°; YaRN leaves it alone.

```python check
import serving as sv
assert round(sv.max_angle(0.04, 2048)) == 82 and round(sv.max_angle(0.04, 8192)) == 328
assert abs(sv.interpolate(torch.tensor([0.04]), 4).item() - 0.01) < 1e-9 and round(8192 * 0.01) == 82
assert 2048 * 90 / 360 == 512 and 90 / 4 == 22.5
y = sv.yarn(torch.tensor([90.0, 0.04]), 2048, 4)
assert abs(y[0].item() - 90.0) < 1e-4 and abs(y[1].item() - 0.01) < 1e-7
```

## The name
- **context extension**: reading text longer than the model was trained on.
- **interpolation**: filling in between known points; squeezed positions land between trained ones.

## Try it
```python
import serving as sv
speeds = sv.rope_speeds(head_size=8)                  # degrees per position, fastest pair first
print("speeds:        ", [round(s, 3) for s in speeds.tolist()])
print("turns in 2,048:", [round(s * 2048 / 360, 1) for s in speeds.tolist()])
print("interpolated:  ", [round(s, 3) for s in sv.interpolate(speeds, 4).tolist()])
print("YaRN:          ", [round(s, 3) for s in sv.yarn(speeds, 2048, 4).tolist()])
# Change: train_len=32768 in yarn. Predict which pairs YaRN now leaves alone.
```

## Break it
- Skip the slowing and read 8,192 tokens. Which pairs meet angles never seen in training: the fast ones or the slow ones?
- Interpolate by 400 instead of 4. Predict how far apart neighbouring positions end up for the fastest pair.
