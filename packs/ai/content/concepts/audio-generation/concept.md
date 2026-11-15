+++
slug = "audio-generation"
tier = "core"
review = "checked"
code = ["audio-generation"]

why = "Music and sound effects reuse the same two ideas, sound tokens or diffusion, guided by text or video."
key_points = ["Predict codec tokens with the description read through cross-attention", "A delay pattern predicts all levels of a moment in one step", "Guidance on the scores follows the description more closely"]

[pretest]
question = "With 4 codebook levels, why not predict one level per step?"
answer = "It takes four times as many steps; a delay pattern avoids it."

[mistake]
wrong = "A music model writes notes like sheet music, then plays them on instruments."
right = "It predicts codec tokens, 50 frames a second, straight into sound. No notes or instruments exist inside, only patterns in tokens."

[paper]
title = "Simple and Controllable Music Generation"
authors = ["Jade Copet", "Felix Kreuk", "Itai Gat", "Tal Remez", "David Kant", "Gabriel Synnaeve", "Yossi Adi", "Alexandre Défossez"]
venue = "NeurIPS 2023"
year = 2023
arxiv = "2306.05284"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[1, 2, 3, -1, -1], [-1, 4, 5, 6, -1], [-1, -1, 7, 8, 9]]
rowLabels = ["level 1", "level 2", "level 3"]
colLabels = ["step 1", "step 2", "step 3", "step 4", "step 5"]
caption = "The delay pattern: 3 frames × 3 codebook levels, level k shifted k steps right (−1 = empty). Each step predicts one column."

[[cards]]
id = "predict-4-codebook-levels-500"
type = "predict"
front = "4 codebook levels, 500 frames, with the delay pattern: how many generation steps?"
back = "503."

[[cards]]
id = "name-conditioning-audio-generation"
type = "name"
front = "What is \"conditioning\" in audio generation?"
back = "The input the sound must match: a description, a melody, or video."

[[cards]]
id = "predict-raise-guidance-scale-music"
type = "predict"
front = "Raise the guidance scale on a music model's logits. What happens?"
back = "It follows the description more closely, with less variety."

[[explainers]]
title = "MusicGen: Simple and Controllable Music Generation (AudioCraft docs)"
by = "Meta FAIR (AudioCraft)"
url = "https://github.com/facebookresearch/audiocraft/blob/main/docs/MUSICGEN.md"
kind = "docs"
note = "Official docs: delay pattern gives 50 steps per second of audio; runnable text-to-music code."

[[explainers]]
title = "AudioCraft: A simple one-stop shop for audio modeling"
by = "Meta AI"
url = "https://ai.meta.com/blog/audiocraft-musicgen-audiogen-encodec-generative-ai-audio/"
kind = "article"
note = "Listen to text-prompted music and sound effects; diagram of EnCodec tokens feeding the language model."
+++

## In one sentence
Music and sound-effect generators reuse the same ideas, codec tokens or diffusion, conditioned on a text description or on a video's frames.

## Picture it
A film's foley artist: watches the scene and makes footsteps, doors and rain to match. Breaks down where: the model has no idea why a sound fits; it matches patterns, so rhythm and lyrics can drift.

## How it works
MusicGen, the paper above, predicts codec tokens autoregressively and reads the description through cross-attention. Each step predicts one token for every level. Level 1 isn't shifted, level 2 starts 1 step later, and so on: the delay pattern. So a moment's finer token comes after its coarser one is written:

```python
rows = [[pad] * k + codes[k].tolist() + [pad] * (L - 1 - k) for k in range(L)]   # L levels, pad = empty
```

Guidance, u + s · (c − u) on logits made with (c) and without (u) the description, makes the music follow it more closely. Meta's Movie Gen audio model instead runs flow matching on audio latents conditioned on the video, so sounds land on what's on screen.

## Worked example
10 seconds at 50 codec frames per second, 4 levels: 500 × 4 = 2,000 tokens.
One level per step would take 2,000 steps.
With the delay pattern, all 4 levels per step: 500 + 3 = 503 steps.

```python check
import multimodal as mm
assert 10 * 50 * 4 == 2000
steps = mm.delay_pattern(torch.zeros(4, 500, dtype=torch.long)).shape[1]
assert steps == 503
```

## The name
- **conditioning**: whatever the output must match (text, melody, video), fed in as extra input.
- **foley**: film sound effects recorded to match the picture.

## Try it
```python
import multimodal as mm
codes = torch.tensor([[1, 2, 3], [4, 5, 6], [7, 8, 9]])   # 3 levels x 3 frames
print(mm.delay_pattern(codes))                   # level k shifted right by k
cond, uncond = torch.tensor([2.0, 0.0]), torch.tensor([1.0, 1.0])   # logits: drums, piano
for scale in (1.0, 3.0):
    print(scale, torch.softmax(mm.guided_logits(cond, uncond, scale), dim=-1))
# Change: 4 levels. Predict the number of steps for 3 frames.
```

## Break it
- Predict all levels of a frame at once with no delay: predict why the fine levels can no longer depend on the coarse one.
